/**
 * «Sicurezza degli accessi» — GET /security-events e GET /security-events/attention (sola lettura).
 * Chi legge (CAIO, Security, chi amministra gli accessi; il vertice solo il conteggio), isolamento per organizzazione
 * (anche le righe senza organizzazione non escono), niente segreti in uscita, indirizzi solo nel blocco tecnico, frasi
 * dal glossario, testi memorizzati identici, regole «da guardare», filtri, paginazione, la lettura non lascia traccia.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TENANT, TEST_ADMIN_DB, USER } from './helpers.js';
import { textProblems } from '../src/text/glossary.js';

let app: FastifyInstance;
let admin: pg.Pool;
const j = (r: { body: any }) => JSON.stringify(r.body);
const K = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const SUBJECT = K('soggetto-segreto-della-prova');
const sql = async (q: string, p: unknown[] = []) => (await admin.query(q, p)).rows;
let marcoName = '';
let segSummary = '';

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  marcoName = (await sql(`select name from users where id = $1`, [USER.marco]))[0].name;
  // accessi: 6 tentativi non riusciti sull'account di Marco nello stesso quarto d'ora (da guardare)
  await sql(
    `insert into security_events (agg_key, bucket_start, kind, tenant_id, user_id, subject_hash, source_ip, user_agent) values ($1, date_trunc('hour', now()), 'auth.login_failed', $2, $3, $4, '203.0.113.47', 'Mozilla/5.0 (prova)')`,
    [K('se-marco'), TENANT.alfa, USER.marco, SUBJECT],
  );
  await sql(`update security_events set count = count + 5, last_at = now() where agg_key = $1`, [K('se-marco')]);
  // un tentativo isolato (non da guardare) e un rifiuto CSRF
  await sql(`insert into security_events (agg_key, bucket_start, kind, tenant_id, user_id, source_ip) values ($1, now(), 'auth.login_failed', $2, $3, '192.0.2.10')`, [K('se-laura'), TENANT.alfa, USER.laura]);
  await sql(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip) values ($1, now(), 'auth.csrf_rejected', $2, '192.0.2.11')`, [K('se-csrf'), TENANT.alfa]);
  // canarini: l'altra organizzazione e una riga senza organizzazione
  await sql(`insert into security_events (agg_key, bucket_start, kind, tenant_id, user_id, source_ip, user_agent) values ($1, now(), 'auth.login_failed', $2, $3, '198.51.100.250', 'CANARY-BETA-UA')`, [K('se-beta'), TENANT.beta, USER.luca]);
  await sql(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip, user_agent) values ($1, now(), 'auth.login_failed_unknown', null, '198.51.100.251', 'CANARY-NULL-UA')`, [K('se-null')]);
  // un tipo che ha già la sua voce nel registro: non si ripete
  await sql(`insert into security_events (agg_key, bucket_start, kind, tenant_id, user_id, source_ip) values ($1, now(), 'auth.role_proposed', $2, $3, '192.0.2.12')`, [K('se-role'), TENANT.alfa, USER.fserra]);
  // registro: account bloccato (da guardare) e tre tentativi respinti per separazione dei compiti della stessa persona oggi
  await sql(`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary) values ($1, 'Sistema', 'auth.login_locked', 'user', $2, $3)`, [TENANT.alfa, USER.marco, `Accesso bloccato per 60 secondi dopo troppi tentativi sull’account di ${marcoName}`]);
  segSummary = 'Tentativo respinto per segregazione dei compiti: chi esegue un’azione non la verifica (regola SoD-VER-1)';
  for (let i = 0; i < 3; i++) {
    await sql(`insert into audit_events (tenant_id, actor_id, actor_name, actor_role, action, entity_type, entity_id, summary, after) values ($1, $2, 'Giulia Moretti', 'system_owner', 'security.segregation_denied', 'action', $3, $4, '{"code":"SEGREGATION_OF_DUTIES"}')`, [TENANT.alfa, USER.giulia, crypto.randomUUID(), segSummary]);
  }
  // catena: una verifica non riuscita seguita da una riuscita (non più da guardare); giro automatico fermo da 3 giri
  await sql(`insert into event_chain_checks (tenant_id, chain_table, ok, rows_checked, broken_at_seq, detail, checked_at) values ($1, 'security_events', false, 10, 4, 'impronta che non corrisponde al contenuto (riga alterata)', now() - interval '2 hours')`, [TENANT.alfa]);
  await sql(`insert into event_chain_checks (tenant_id, chain_table, ok, rows_checked, checked_at) values ($1, 'security_events', true, 11, now() - interval '1 hour')`, [TENANT.alfa]);
  await sql(`insert into event_chain_checks (tenant_id, chain_table, ok, rows_checked, broken_at_seq, detail, checked_at) values ($1, 'audit_events', false, 50, 7, 'posizione mancante (riga tolta)', now() - interval '30 minutes')`, [TENANT.alfa]);
  await sql(`insert into job_item_failures (tenant_id, item_key, job, entity_type, entity_id, category, message, first_failed_at, last_failed_at, consecutive) values ($1, 'prova:1', 'lapses.sweep', 'task', $2, 'prova', 'dato anomalo', now() - interval '1 hour', now(), 3)`, [TENANT.alfa, crypto.randomUUID()]);
}, 180_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('GET /security-events', () => {
  it('CAIO: voci leggibili, «da guardare» calcolato dal server, indirizzi solo nel blocco tecnico', async () => {
    const r = await call(app, 'GET', '/security-events?period=7d&limit=100', USER.fserra);
    expect(r.status, j(r)).toBe(200);
    const b = r.body;
    expect(b).toMatchObject({ period: '7d', retentionDays: 90, truncated: false });
    expect(Object.keys(b.counts).sort()).toEqual(['access', 'chain', 'credentials', 'jobs', 'roles', 'segregation']);
    const failed = b.items.find((i: any) => i.technical.kind === 'auth.login_failed' && i.personName === marcoName);
    expect(failed).toMatchObject({ group: 'access', count: 6, attention: true, technical: { source: 'security_events', sourceIp: '203.0.113.47', userAgent: 'Mozilla/5.0 (prova)' } });
    expect(failed.sentence).toContain('6 tentativi di accesso non riusciti');
    expect(failed.sentence).toContain(marcoName);
    expect(failed.link).toEqual({ label: 'Apri Utenti e accessi', href: '/utenti' });
    // il tentativo isolato non è da guardare
    expect(b.items.find((i: any) => i.technical.sourceIp === '192.0.2.10')).toMatchObject({ attention: false, count: 1 });
    // blocco dell'account: da guardare, testo memorizzato identico nel blocco tecnico
    const locked = b.items.find((i: any) => i.technical.kind === 'auth.login_locked');
    expect(locked).toMatchObject({ group: 'access', attention: true, personName: marcoName });
    expect(locked.technical.summary).toBe(`Accesso bloccato per 60 secondi dopo troppi tentativi sull’account di ${marcoName}`);
    // separazione dei compiti: 3 nello stesso giorno → da guardare; testo memorizzato identico (anche la sigla, che
    // nella frase leggibile non c'è)
    const seg = b.items.filter((i: any) => i.group === 'segregation' && i.technical.summary === segSummary);
    expect(seg.length).toBe(3);
    for (const s of seg) {
      expect(s).toMatchObject({ attention: true, personName: 'Giulia Moretti', link: { href: '/azioni' } });
      expect(s.technical.summary).toBe(segSummary);
      expect(s.sentence).not.toMatch(/SoD/);
    }
    // catena: la verifica rotta e poi riuscita non è più da guardare; quella rotta e ultima sì; una sola «andata bene»
    const chain = b.items.filter((i: any) => i.group === 'chain');
    expect(chain.filter((c: any) => c.technical.kind === 'event_chain_check.ok').length).toBe(1);
    expect(chain.find((c: any) => c.technical.detail === 'posizione mancante (riga tolta)')).toMatchObject({ attention: true });
    expect(chain.find((c: any) => c.technical.detail === 'impronta che non corrisponde al contenuto (riga alterata)')).toMatchObject({ attention: false });
    expect(b.items.find((i: any) => i.group === 'jobs')).toMatchObject({ attention: true, count: 3, technical: { detail: 'dato anomalo' } });
    // il tipo duplicato del registro non c'è
    expect(b.items.some((i: any) => i.technical.kind === 'auth.role_proposed')).toBe(false);
    // conteggio «da guardare» (regola del server): almeno 6 tentativi + blocco + 3 separazioni + catena + giro = 7
    // (il seed della demo può aggiungerne); è il numero delle voci segnate, su tutti i gruppi
    expect(b.attention.count).toBeGreaterThanOrEqual(7);
    expect(b.attention.count).toBe(b.items.filter((i: any) => i.attention).length);
    expect(b.attention.heading).toBe(`Ci sono ${b.attention.count} cose da guardare adesso`);
    expect(b.attention.sentence).toBe(b.items.find((i: any) => i.attention).sentence);
    expect(b.counts.segregation).toBeGreaterThanOrEqual(3);
  });

  it('niente segreti, niente altre organizzazioni, niente righe senza organizzazione; frasi dal glossario', async () => {
    const r = await call(app, 'GET', '/security-events?period=90d&limit=100', USER.fserra);
    expect(r.status).toBe(200);
    const raw = r.raw;
    for (const bad of [SUBJECT, K('se-marco'), 'CANARY-BETA-UA', 'CANARY-NULL-UA', '198.51.100.250', '198.51.100.251', 'subject_hash', 'agg_key', 'prev_hash', 'password_hash', 'mfa_secret', 'token_hash', '"after"', '"before"']) {
      expect(raw, bad).not.toContain(bad);
    }
    // nessuna e-mail delle persone
    expect(raw).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
    // indirizzi di rete e programmi SOLO nel blocco tecnico
    for (const i of r.body.items) {
      const visible = JSON.stringify({ ...i, technical: undefined });
      expect(visible).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
      expect(visible).not.toContain('Mozilla');
      for (const f of ['sentence', 'meaning', 'todo']) expect(textProblems(i[f]), `${i.technical.kind}.${f}: ${i[f]}`).toEqual([]);
      expect(i.technical.kind).toMatch(/^[a-z_.]+$/);
      expect(Object.keys(i.technical).sort()).toEqual(['detail', 'kind', 'source', 'sourceIp', 'summary', 'userAgent']);
    }
  });

  it('chi legge: CAIO, Security, chi amministra gli accessi; gli altri 403; altra organizzazione isolata', async () => {
    expect((await call(app, 'GET', '/security-events', USER.paolo)).status).toBe(200);
    for (const u of [USER.laura, USER.elena, USER.roberto, USER.marco, USER.chiara, USER.davide]) {
      const r = await call(app, 'GET', '/security-events', u);
      expect([r.status, r.body.error?.code], `${u}: ${j(r)}`).toEqual([403, 'FORBIDDEN']);
    }
    const beta = await call(app, 'GET', '/security-events?period=90d', USER.anna);
    expect(beta.status).toBe(200);
    expect(beta.raw).not.toContain('203.0.113.47');
    expect(beta.raw).not.toContain(marcoName);
    expect(beta.raw).not.toContain('CANARY-NULL-UA');
    expect(beta.body.items.find((i: any) => i.technical.sourceIp === '198.51.100.250')).toBeTruthy();
    // chi amministra gli accessi (Compliance con il flag): ammesso; il cambio fatto a mano nel database è da guardare
    await sql(`update auth_accounts set is_admin = true where user_id = $1`, [USER.laura]);
    try {
      const r = await call(app, 'GET', '/security-events?group=roles', USER.laura);
      expect(r.status, j(r)).toBe(200);
      const db = r.body.items.find((i: any) => i.technical.kind === 'db.role_or_admin_changed');
      expect(db, j(r)).toMatchObject({ group: 'roles', attention: true });
      expect(db.sentence).toMatch(/fuori dalla piattaforma/);
    } finally {
      await sql(`update auth_accounts set is_admin = false where user_id = $1`, [USER.laura]);
    }
  });

  it('il vertice vede solo il conteggio «da guardare», senza persone né indirizzi', async () => {
    const r = await call(app, 'GET', '/security-events/attention?period=7d', USER.roberto);
    expect(r.status, j(r)).toBe(200);
    expect(r.body.attention.count).toBeGreaterThanOrEqual(7);
    expect(Object.keys(r.body).sort()).toEqual(['attention', 'counts', 'from', 'period', 'to', 'truncated']);
    expect(r.raw).not.toContain(marcoName);
    expect(r.raw).not.toContain('Giulia');
    expect(r.raw).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(textProblems(r.body.attention.sentence)).toEqual([]);
    expect((await call(app, 'GET', '/security-events/attention', USER.fserra)).status).toBe(200);
    for (const u of [USER.laura, USER.elena, USER.marco]) expect((await call(app, 'GET', '/security-events/attention', u)).status).toBe(403);
  });

  it('filtri, paginazione con cursore, limiti e validazione', async () => {
    const all = (await call(app, 'GET', '/security-events?period=30d&limit=100', USER.fserra)).body;
    const acc = await call(app, 'GET', '/security-events?period=30d&group=access', USER.fserra);
    expect(acc.body.items.every((i: any) => i.group === 'access')).toBe(true);
    // i conteggi e «da guardare» non dipendono dal filtro
    expect(acc.body.counts).toEqual(all.counts);
    expect(acc.body.attention).toEqual(all.attention);
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < 100; n++) {
      const page: any = await call(app, 'GET', `/security-events?period=30d&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, USER.fserra);
      expect(page.status, j(page)).toBe(200);
      expect(page.body.items.length).toBeLessThanOrEqual(2);
      ids.push(...page.body.items.map((i: any) => i.id));
      cursor = page.body.nextCursor;
      if (!cursor) break;
    }
    expect(ids).toEqual(all.items.map((i: any) => i.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const bad of ['period=1y', 'group=altro', 'limit=0', 'limit=101', 'cursor=xyz', 'tenantId=' + TENANT.beta]) {
      const r = await call(app, 'GET', `/security-events?${bad}`, USER.fserra);
      expect([r.status, r.body.error?.code], bad).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('la lettura non lascia traccia nel registro (come /audit-trail e /audit-chain) e non scrive niente', async () => {
    const count = async () => Number((await sql(`select (select count(*) from audit_events) + (select count(*) from security_events) + (select count(*) from event_chain_checks) as n`))[0].n);
    const before = await count();
    await call(app, 'GET', '/security-events', USER.fserra);
    await call(app, 'GET', '/security-events/attention', USER.roberto);
    expect(await count()).toBe(before);
  });
});
