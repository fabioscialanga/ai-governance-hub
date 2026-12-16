import { createHash } from 'node:crypto';
import { TEST_PREFIX } from './config.js';
import { api } from './http.js';

/** PDF minimo valido, unico per chiamata (così l'hash cambia a ogni esecuzione). */
export function minimalPdf(): Uint8Array {
  const marker = `${TEST_PREFIX} ${crypto.randomUUID()}`;
  const text = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
% ${marker}
trailer << /Root 1 0 R >>
%%EOF
`;
  return new TextEncoder().encode(text);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface UploadInput {
  controlId?: string;
  title?: string;
  filename: string;
  content: Uint8Array;
  contentType: string;
  extraFields?: Record<string, string>;
}

/** Upload multipart: i campi precedono il file (necessario con @fastify/multipart in streaming). */
export async function uploadEvidence(user: string | null, systemId: string, input: UploadInput) {
  const form = new FormData();
  if (input.controlId !== undefined) form.append('controlId', input.controlId);
  if (input.title !== undefined) form.append('title', input.title);
  for (const [k, v] of Object.entries(input.extraFields ?? {})) form.append(k, v);
  form.append('file', new Blob([input.content as BlobPart], { type: input.contentType }), input.filename);
  return api('POST', `/systems/${systemId}/evidence`, { user, form });
}

export const HOSTILE_FILES = {
  html: {
    filename: 'report.html',
    contentType: 'text/html',
    content: new TextEncoder().encode('<html><body><script>alert(document.cookie)</script></body></html>'),
  },
  svg: {
    filename: 'diagramma.svg',
    contentType: 'image/svg+xml',
    content: new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ),
  },
  exe: {
    filename: 'evidenza.exe',
    contentType: 'application/x-msdownload',
    content: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00]),
  },
  /** Eseguibile travestito: estensione e Content-Type da PDF, magic bytes MZ. */
  exeDisguisedAsPdf: {
    filename: 'contratto.pdf',
    contentType: 'application/pdf',
    content: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0xff, 0xff]),
  },
} as const;

export const TRAVERSAL_NAMES = [
  '../../../../etc/passwd',
  '..\\..\\..\\windows\\win.ini',
  '/etc/shadow',
  'C:\\Windows\\System32\\drivers\\etc\\hosts',
  '....//....//evil.pdf',
  '%2e%2e%2f%2e%2e%2fevil.pdf',
  'evil\u0000.pdf',
  'documento\u202Efdp.exe',
];
