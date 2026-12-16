/** Aiuti dei test di MVP 3: database `agh_mvp3` (proprio di MVP 3), seed completo (MVP 1 + Wizard + MVP 3). */
import path from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';

export const MVP3_DB = process.env.MVP3_DATABASE_URL ?? 'postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh_mvp3';
export const MVP3_ADMIN_DB = process.env.MVP3_DATABASE_ADMIN_URL ?? 'postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/agh_mvp3';
export const MVP3_STORAGE = path.resolve(process.env.MVP3_STORAGE_DIR ?? './storage-mvp3-test');

// solo database di MVP 3 (agh_mvp3 o una sua copia agh_mvp3_<nome> per esecuzioni parallele)
if (!/\/agh_mvp3(_[a-z0-9]+)?$/.test(MVP3_DB) || !/\/agh_mvp3(_[a-z0-9]+)?$/.test(MVP3_ADMIN_DB)) throw new Error('I test di MVP 3 girano solo sul database agh_mvp3');

export const T = { alfa: '10000000-0000-4000-8000-000000000001', beta: '10000000-0000-4000-8000-000000000002' };
export const U = {
  fserra: '20000000-0000-4000-8000-000000000001', // caio
  laura: '20000000-0000-4000-8000-000000000002', // compliance, DPO
  marco: '20000000-0000-4000-8000-000000000003', // system_owner (Analisi Documenti)
  giulia: '20000000-0000-4000-8000-000000000004', // system_owner (Selezione CV)
  sara: '20000000-0000-4000-8000-000000000005', // system_owner
  paolo: '20000000-0000-4000-8000-000000000006', // security
  chiara: '20000000-0000-4000-8000-000000000007', // procurement
  elena: '20000000-0000-4000-8000-000000000008', // auditor
  davide: '20000000-0000-4000-8000-000000000009', // hr
  roberto: '20000000-0000-4000-8000-000000000010', // board
  teresa: '20000000-0000-4000-8000-000000000011', // hr (giro 23: seconda persona HR senza legami)
  anna: '20000000-0000-4000-8000-000000000101', // caio Beta
  marta: '20000000-0000-4000-8000-000000000103', // compliance Beta, DPO
  valeria: '20000000-0000-4000-8000-000000000107', // hr Beta
};
export const S = {
  smartHub: '30000000-0000-4000-8000-000000000014',
  analisiDocumenti: '30000000-0000-4000-8000-000000000013',
  selezioneCv: '30000000-0000-4000-8000-000000000011',
  risposteHr: '30000000-0000-4000-8000-000000000009',
  scoring: '30000000-0000-4000-8000-000000000007',
};

export async function freshApp(): Promise<FastifyInstance> {
  setReferenceDate('2026-11-30');
  await resetAndSeed(MVP3_ADMIN_DB, MVP3_STORAGE);
  return buildApp(
    loadConfig({
      nodeEnv: 'test',
      authMode: 'demo',
      databaseUrl: MVP3_DB,
      storageDir: MVP3_STORAGE,
      logLevel: 'silent',
      referenceDate: '2026-11-30',
      maxUploadBytes: 4 * 1024 * 1024,
      rateLimitMax: 100_000,
    }),
  );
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
  return { status: res.statusCode, body: json, raw: res.body };
}

export async function uploadCsv(app: FastifyInstance, user: string, kind: string, csv: string, filename = 'ruoli.csv') {
  const boundary = '----mvp3' + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/csv\r\n\r\n`),
    Buffer.from(csv, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/imports',
    headers: { 'x-demo-user': user, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

/** Connessione diretta al database di MVP 3 con l'utente applicativo (soggetto a RLS) o proprietario. */
export async function withPg<T>(admin: boolean, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: admin ? MVP3_ADMIN_DB : MVP3_DB });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export const RAT = 'Motivazione di prova sufficientemente lunga';

/** Scheda di rilevazione attiva per il registro delle qualificazioni (HR crea e firma, il DPO firma). */
export async function activateRegister(app: FastifyInstance, tenant: 'alfa' | 'beta' = 'alfa') {
  const hr = tenant === 'alfa' ? U.davide : U.valeria;
  const dpo = tenant === 'alfa' ? U.laura : U.marta;
  const created = await call(app, 'POST', '/worker-data-collections', hr, {
    purpose: 'qualification_register',
    title: 'Registro delle qualificazioni',
    description: 'Chi svolge un ruolo critico, la verifica e la validità.',
    dataItems: ['display_name', 'employment_type', 'vendor_name', 'role_profile', 'system', 'basis', 'assessment_method', 'assessment_date', 'assessment_outcome', 'assessor', 'evidence_kind', 'qualification_validity', 'training_participation'],
    legalBasisNote: 'Obbligo di legge e legittimo interesse (nota del DPO).',
    noticeReference: 'Informativa al personale v1',
    noticeGivenOn: '2026-11-15',
    statuteArt4Assessment: 'not_applicable',
    retentionMonths: 36,
  });
  if (created.status !== 201) throw new Error(`scheda non creata: ${JSON.stringify(created.body)}`);
  const id = created.body.id;
  const s1 = await call(app, 'POST', `/worker-data-collections/${id}/sign`, hr, { as: 'hr' });
  if (s1.status !== 200) throw new Error(`firma HR: ${JSON.stringify(s1.body)}`);
  const s2 = await call(app, 'POST', `/worker-data-collections/${id}/sign`, dpo, { as: 'dpo' });
  if (s2.status !== 200 || s2.body.status !== 'active') throw new Error(`firma DPO: ${JSON.stringify(s2.body)}`);
  return id as string;
}

export async function roleId(app: FastifyInstance, name: string, user = U.davide): Promise<string> {
  const r = await call(app, 'GET', '/people/role-profiles', user);
  const found = r.body.find((x: any) => x.name === name);
  if (!found) throw new Error(`ruolo ${name} assente`);
  return found.id;
}

export async function addPerson(app: FastifyInstance, displayName: string, roleProfileId: string, opts: { systemId?: string; basis?: string; userId?: string; user?: string } = {}) {
  return call(app, 'POST', '/people/person-roles', opts.user ?? U.davide, {
    newPerson: { displayName, employmentType: 'employee', ...(opts.userId ? { userId: opts.userId } : {}) },
    roleProfileId,
    ...(opts.systemId ? { systemId: opts.systemId } : {}),
    basis: opts.basis ?? 'activity',
    rationale: RAT,
  });
}
