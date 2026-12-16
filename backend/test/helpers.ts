import 'dotenv/config';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';

export { USER, SYSTEM, TASK, WORKFLOW, PROPOSAL, TENANT, APPLICATION } from '../src/seed/ids.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh_test';
export const TEST_ADMIN_DB = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/agh_test';
// cartella delle evidenze di test: sovrascrivibile per far girare più suite in parallelo su database diversi
export const TEST_STORAGE = path.resolve(process.env.TEST_STORAGE_DIR ?? './storage-test');
export const MAX_UPLOAD = 256 * 1024;

/** Azzera il database di test, applica migrazioni e seed, e costruisce l'app (senza rete). */
export async function freshApp(): Promise<FastifyInstance> {
  // il seed è costruito sulla data dei mockup
  setReferenceDate('2026-11-30');
  await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
  return buildApp(
    loadConfig({
      nodeEnv: 'test',
      authMode: 'demo',
      databaseUrl: TEST_DB,
      storageDir: TEST_STORAGE,
      logLevel: (process.env.TEST_LOG_LEVEL as 'silent' | 'error' | undefined) ?? 'silent',
      referenceDate: '2026-11-30',
      maxUploadBytes: MAX_UPLOAD,
      rateLimitMax: 100_000,
    }),
  );
}

/** giro 24 (voce 4): le sperimentazioni scadute le chiude il giro automatico, non più una lettura. */
export async function runPilotExpiry(tenantId: string): Promise<number> {
  const { createDb, withTenant } = await import('../src/db/client.js');
  const { expirePilots } = await import('../src/domain/jobs.js');
  const d = createDb(TEST_DB);
  try {
    return await withTenant(d.db, tenantId, (tx) => expirePilots(tx, tenantId));
  } finally {
    await d.pool.end();
  }
}

export async function call(app: FastifyInstance, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, user?: string, body?: unknown) {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...(user ? { 'x-demo-user': user } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = res.body ? JSON.parse(res.body) : null;
  } catch {
    json = res.body;
  }
  return { status: res.statusCode, body: json, headers: res.headers, raw: res.body };
}

/** Costruisce un corpo multipart/form-data. */
export function multipart(fields: Record<string, string>, file?: { name: string; content: Buffer; type?: string; field?: string }) {
  const boundary = '----agh' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? 'file'}"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/octet-stream'}\r\n\r\n`,
      ),
    );
    chunks.push(file.content, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function upload(app: FastifyInstance, systemId: string, user: string, fields: Record<string, string>, file?: Parameters<typeof multipart>[1]) {
  const mp = multipart(fields, file);
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/systems/${systemId}/evidence`,
    headers: { 'x-demo-user': user, 'content-type': mp.contentType },
    payload: mp.payload,
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

export const MIN_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

/**
 * Svuota `security_events` in un test (solo superutente): dalla migrazione 0031 la tabella è nella catena delle impronte
 * e la cancellazione diretta è vietata; qui si spegne il guardiano per la sola istruzione, nella stessa transazione.
 */
export const WIPE_SECURITY_EVENTS =
  'begin; alter table security_events disable trigger security_events_guard; delete from security_events; alter table security_events enable trigger security_events_guard; commit';
