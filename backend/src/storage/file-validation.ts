/**
 * Validazione dei file caricati: il tipo si ricava dai magic bytes, non dal Content-Type
 * né dall'estensione dichiarati dal client. Il nome originale è solo un'etichetta ripulita.
 */

import { inflateRawSync } from 'node:zlib';

export type DetectedType = { mime: string; label: string; ext: string };

const ZIP_OFFICE: Record<string, DetectedType> = {
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'DOCX', ext: 'docx' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'XLSX', ext: 'xlsx' },
};

function startsWith(buf: Buffer, bytes: number[]): boolean {
  return bytes.every((b, i) => buf[i] === b);
}

function isUtf8Text(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  // niente caratteri di controllo diversi da tab/CR/LF
  for (const b of buf) {
    if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) return false;
  }
  return true;
}

/** Markup attivo in un punto QUALSIASI del testo (non solo all'inizio): rifiutato (T-80). */
const MARKUP_RE = /<\s*(script|html|svg|iframe|object|embed|body|head|meta|link|style|img|a\s+href|form|base|xml|!doctype|\?xml)|javascript:|\bon(load|error|click|mouseover)\s*=/i;
function containsMarkup(buf: Buffer): boolean {
  return MARKUP_RE.test(buf.toString('utf8'));
}

type ZipEntry = { name: string; method: number; compSize: number; size: number; localOffset: number };

/** Legge la directory centrale di uno ZIP; null se la struttura non è valida (EOCD, voci, intestazioni locali). */
export function readZipEntries(buf: Buffer): ZipEntry[] | null {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0 || count > 10_000 || cdOffset + cdSize > eocd) return null;
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) return null;
    entries.push({ name, method, compSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf: Buffer, e: ZipEntry): Buffer | null {
  const nameLen = buf.readUInt16LE(e.localOffset + 26);
  const extraLen = buf.readUInt16LE(e.localOffset + 28);
  const start = e.localOffset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + e.compSize);
  if (e.size > 5 * 1024 * 1024) return null;
  try {
    if (e.method === 0) return data;
    if (e.method === 8) return inflateRawSync(data, { maxOutputLength: 5 * 1024 * 1024 });
  } catch {
    return null;
  }
  return null;
}

/**
 * Documento Office OOXML VERIFICATO: struttura ZIP valida, `[Content_Types].xml` leggibile e coerente, parte
 * principale presente, nessuna macro (`vbaProject.bin`, tipi `macroEnabled`), nessun oggetto incorporato eseguibile.
 */
function detectOoxml(buf: Buffer): DetectedType | null {
  const entries = readZipEntries(buf);
  if (!entries) return null;
  const names = new Set(entries.map((e) => e.name));
  if (entries.some((e) => /vbaProject\.bin$/i.test(e.name) || /\.(exe|dll|bin|js|vbs|ps1|bat|cmd|scr)$/i.test(e.name))) return null;
  const ct = entries.find((e) => e.name === '[Content_Types].xml');
  if (!ct) return null;
  const ctXml = readZipEntry(buf, ct)?.toString('utf8');
  if (!ctXml || !ctXml.includes('<Types') || /macroEnabled|vbaProject/i.test(ctXml)) return null;
  if (names.has('word/document.xml') && ctXml.includes('wordprocessingml.document.main+xml')) return ZIP_OFFICE.docx;
  if (names.has('xl/workbook.xml') && ctXml.includes('spreadsheetml.sheet.main+xml')) return ZIP_OFFICE.xlsx;
  return null;
}

/** Restituisce il tipo riconosciuto oppure null se non ammesso (PDF, DOCX, XLSX, PNG, JPEG, TXT, CSV). */
export function detectAllowedType(buf: Buffer, clientFilename: string): DetectedType | null {
  if (buf.length === 0) return null;
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: 'application/pdf', label: 'PDF', ext: 'pdf' };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', label: 'PNG', ext: 'png' };
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', label: 'JPEG', ext: 'jpg' };
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return detectOoxml(buf);
  if (isUtf8Text(buf) && !containsMarkup(buf)) {
    const ext = clientFilename.toLowerCase().split('.').pop();
    return ext === 'csv' ? { mime: 'text/csv', label: 'CSV', ext: 'csv' } : { mime: 'text/plain', label: 'TXT', ext: 'txt' };
  }
  return null;
}

/** Nome da conservare e da usare nel download: base ripulita + estensione del tipo RILEVATO (T-80). */
export function storedFilename(clientName: string | undefined | null, detected: { ext: string }): string {
  const base = sanitizeFilename(clientName).replace(/\.[^.]{1,10}$/, '') || 'evidenza';
  return `${base.slice(0, 180)}.${detected.ext}`;
}

/** Riduce il nome del client a un'etichetta innocua: basename, senza separatori, controlli, bidi, `..`. */
export function sanitizeFilename(name: string | undefined | null): string {
  if (!name) return 'file';
  let n = String(name);
  n = n.split(/[\\/]/).pop() ?? '';
  n = n
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+/, '')
    .trim();
  if (n.length > 200) n = n.slice(0, 200);
  return n || 'file';
}
