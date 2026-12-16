/** Lettore CSV minimo (RFC 4180): virgolette, separatore `,` o `;` (Excel italiano), BOM, CRLF. Nessuna dipendenza. */

export type CsvResult = { header: string[]; rows: string[][]; separator: string };

export class CsvError extends Error {}

export function parseCsv(text: string, maxRows: number): CsvResult {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const separator = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    record.push(field);
    field = '';
  };
  const pushRecord = () => {
    pushField();
    if (!(record.length === 1 && record[0].trim() === '')) records.push(record);
    record = [];
    if (records.length > maxRows + 1) throw new CsvError(`troppe righe: massimo ${maxRows}`);
  };
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      if (field.trim() !== '') throw new CsvError('virgolette in mezzo a un campo');
      field = '';
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === separator) {
      pushField();
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      pushRecord();
      if (ch === '\r' && src[i + 1] === '\n') i++;
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (inQuotes) throw new CsvError('virgolette non chiuse');
  if (field !== '' || record.length) pushRecord();
  if (records.length === 0) throw new CsvError('file vuoto');
  const [header, ...rows] = records;
  return { header: header.map((h) => h.trim()), rows, separator };
}

/** Nome di colonna confrontabile: minuscole, senza accenti, separatori come `_`. */
export function normalizeColumn(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Cella che un foglio di calcolo eseguirebbe come formula (SEC-59): `=`, `+`, `@`, tabulazione, oppure `-` non numerico. */
export function looksLikeFormula(v: string): boolean {
  const s = v.trimStart();
  if (!s) return false;
  if (/^[=+@\t\r]/.test(s)) return true;
  return s.startsWith('-') && !/^-\d+([.,]\d+)?$/.test(s);
}

/** Neutralizza una cella per un export CSV (SEC-59). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (looksLikeFormula(s)) s = `'${s}`;
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
