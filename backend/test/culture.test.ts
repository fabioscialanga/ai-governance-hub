/**
 * Cultura e adesione (contratto cul-0.1.0): casi buoni e d'attacco. Esperienze con autore nascosto (registro, orari,
 * conteggi, ordine, avvisi), chi controlla che prova a modificare il testo, l'autore che controlla la propria, l'account
 * legato all'autore, raffiche; risultati aggregati del questionario (soglia, righe individuali travestite, colonne con dati
 * delle persone, formule, codifica, dimensione, sostituzione che rivela poche persone), interruttore spento, altro tenant.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import * as schema from '../src/db/schema.js';
import type { Db } from '../src/db/client.js';
import { setReferenceDate } from '../src/util/dates.js';
import { decideCultureAct } from '../src/domain/policy.js';
import { QUESTIONS } from '../src/domain/culture-rules.js';
import { CULTURE_IDS, demoFileWithSmallArea, seedCultureDemo } from '../src/seed/culture-demo.js';
import { SHADOW_IDS } from '../src/seed/shadow-demo.js';
import { call, freshApp, multipart, TENANT, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';

let app: FastifyInstance;
let pool: pg.Pool;
const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
const HIDDEN = 'Autore dell’esperienza (non mostrato)';
const CANNOT = 'Non puoi controllare questa esperienza.';

const story = (over: Record<string, unknown> = {}) => ({
  title: 'Riassunto di un capitolato',
  activity: 'Dovevo capire in fretta un capitolato di trenta pagine.',
  whatWasDone: 'Ho chiesto un riassunto per punti e ho controllato le parti sulle penali.',
  outcome: 'workaround',
  advice: 'Chiedi sempre la pagina di ogni punto: il controllo è più veloce.',
  systemId: null,
  toolName: 'Assistente di scrittura interno',
  authorVisible: false,
  writtenOnBehalf: false,
  noConfidentialDeclared: true,
  ...over,
});
const submit = (user: string, over: Record<string, unknown> = {}) => call(app, 'POST', '/experiences', user, story(over));
const checks = (user: string) => call(app, 'GET', '/culture/experience-checks', user);
const checkTask = async (id: string) => (await q(`select * from tasks where subject_id = $1 and category = 'experience_check' and status = 'open'`, [id]))[0];
/** Passa al giorno dopo e fa partire il rilascio (lo fa una lettura di chi gestisce). */
const nextDay = async (day: string) => {
  setReferenceDate(day);
  expect((await call(app, 'GET', '/culture/overview', USER.fserra)).status).toBe(200);
};

const header = ['area', 'invitati', 'rispondenti', ...QUESTIONS.flatMap((x) => [1, 2, 3, 4, 5].map((n) => `${x.code}_${n}`).concat(`${x.code}_na`))];
const row = (area: string, invited: number, r: number, dist?: number[]) => [area, invited, r, ...QUESTIONS.flatMap(() => [...(dist ?? [0, 0, r, 0, 0]), 0])];
const csv = (rows: (string | number)[][], head = header) => [head.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
const GOOD = () => csv([row('Customer care', 88, 64), row('Vendite', 70, 41), row('Operations', 120, 61), row('Sistemi informativi', 52, 38), row('Staff', 82, 34)]);
async function uploadSurvey(user: string, fields: Record<string, string>, content: Buffer | string, url = '/culture/surveys/import', name = 'risultati.csv') {
  const mp = multipart(fields, { name, content: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), type: 'text/csv' });
  const res = await app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body), raw: res.body };
}
const surveysOf = (period: string) => q(`select * from culture_surveys where tenant_id = $1 and period = $2 order by imported_at`, [TENANT.alfa, period]);

beforeAll(async () => {
  app = await freshApp();
  pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  await seedCultureDemo(drizzle(pool, { schema }) as unknown as Db);
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await pool.end();
  await app.close();
});

describe('presidio, dati dimostrativi, impostazioni', () => {
  it('il presidio dichiara le funzioni; i dati dimostrativi ci sono; Beta (light) ha solo le esperienze', async () => {
    const mods = (await call(app, 'GET', '/modules', USER.fserra)).body;
    const m = (Array.isArray(mods) ? mods : (mods.modules ?? mods.items)).find((x: any) => x.key === 'culture');
    expect(m).toMatchObject({ active: true, features: ['experiences', 'survey_import'] });
    const list = await call(app, 'GET', '/experiences', USER.giulia);
    expect(list.status).toBe(200);
    expect(list.body.summary).toMatchObject({ publishedInPeriod: 22, failuresInPeriod: 7 });
    expect(list.body.items.length).toBe(20);
    expect(list.body.nextCursor).toBe('20');
    expect((await call(app, 'GET', '/experiences?cursor=20', USER.giulia)).body.items.length).toBe(2);
    expect(list.body.resultsSummary).toMatchObject({ period: '2026-S1', perceptions: 55 });
    // nessun autore, area, ora o ruolo; il nome solo per chi l'ha scelto
    const ALLOWED = ['activity', 'advice', 'authorName', 'code', 'countsInIndicator', 'id', 'outcome', 'outcomeLabel', 'publishedOn', 'systemId', 'systemName', 'systemShortName', 'title', 'toolName', 'whatWasDone'];
    for (const it of list.body.items) expect(Object.keys(it).filter((k) => !ALLOWED.includes(k))).toEqual([]);
    const page2 = (await call(app, 'GET', '/experiences?cursor=20', USER.giulia)).body.items;
    expect([...list.body.items, ...page2].filter((x: any) => x.authorName).length).toBe(1);
    expect(list.raw).not.toMatch(/author_?ref|authorRef|submittedOn|orgUnit/i);
    const beta = await call(app, 'GET', '/experiences', USER.anna);
    expect(beta.body.items.map((x: any) => x.title)).toHaveLength(3);
    const bs = await call(app, 'GET', '/culture/settings', USER.anna);
    expect(bs.body.surveyImport).toMatchObject({ enabled: false, canRequest: false });
    const imp = await uploadSurvey(USER.valeria, { period: '2026-S2', questionSetVersion: 'domande-1.0' }, GOOD());
    expect([imp.status, imp.body.error.code, imp.body.error.details]).toEqual([409, 'MODULE_INACTIVE', { module: 'culture', feature: 'survey_import' }]);
    const req = await call(app, 'POST', '/culture/settings/survey-import/request', USER.anna, { rationale: 'Vorremmo leggere i risultati del questionario' });
    expect([req.status, req.body.error.code]).toEqual([409, 'FEATURE_NOT_AVAILABLE']);
  });

  it('presidio spento → 409 MODULE_INACTIVE anche per le esperienze', async () => {
    await q(`update tenant_modules set active = false where tenant_id = $1 and module = 'culture'`, [TENANT.beta]);
    try {
      const r = await call(app, 'GET', '/experiences', USER.anna);
      expect([r.status, r.body.error.code]).toEqual([409, 'MODULE_INACTIVE']);
      expect((await call(app, 'POST', '/experiences', USER.luca, story())).status).toBe(409);
    } finally {
      await q(`update tenant_modules set active = true where tenant_id = $1 and module = 'culture'`, [TENANT.beta]);
    }
  });

  it('interruttore: spento per impostazione predefinita, si accende solo con il DPO (persona diversa); spegnerlo vale subito', async () => {
    // nel database: nasce spento e non si accende senza una richiesta e una seconda persona
    expect((await call(app, 'GET', '/culture/settings', USER.anna)).body.surveyImport.enabled).toBe(false);
    await expect(q(`insert into culture_settings (tenant_id, survey_import_enabled) values ($1, true) on conflict (tenant_id) do update set survey_import_enabled = true, version = culture_settings.version + 1`, [TENANT.beta])).rejects.toThrow();
    await expect(q(`update culture_settings set survey_import_enabled = true, decision = 'approved', decided_by = $2, requested_by = $3, version = version + 1 where tenant_id = $1`, [TENANT.beta, USER.marta, USER.anna])).rejects.toThrow();
    const off = await call(app, 'POST', '/culture/settings/survey-import/disable', USER.davide, { rationale: 'Sospendiamo il caricamento per una verifica' });
    expect([off.status, off.body.surveyImport.enabled]).toEqual([200, false]);
    const blocked = await uploadSurvey(USER.davide, { period: '2025-S1', questionSetVersion: 'domande-1.0' }, GOOD());
    expect([blocked.status, blocked.body.error.details]).toEqual([409, { module: 'culture', feature: 'survey_import' }]);
    for (const path of ['/culture/surveys/x/publish', `/culture/surveys/${CULTURE_IDS.s2}/publish`]) {
      const r = await call(app, 'POST', path, USER.fserra, {});
      expect(r.status === 404 || r.body.error.code === 'MODULE_INACTIVE').toBe(true);
    }
    expect((await call(app, 'POST', '/culture/settings/survey-import/request', USER.giulia, { rationale: 'Vorrei accenderlo io stessa' })).status).toBe(403);
    const reqd = await call(app, 'POST', '/culture/settings/survey-import/request', USER.davide, { rationale: 'Verifica conclusa: riaccendiamo il caricamento' });
    expect(reqd.status).toBe(200);
    expect(reqd.body.surveyImport.pending).toMatchObject({ requestedByName: expect.any(String) });
    const t = (await q(`select * from tasks where category = 'culture_survey_import_confirm' and status = 'open'`))[0];
    expect(t.assignee_id).toBe(USER.laura);
    // chi non è DPO non conferma; il DPO sì
    expect((await call(app, 'POST', '/culture/settings/survey-import/confirm', USER.fserra, { decision: 'approve', rationale: 'Approvo io al posto del DPO' })).status).toBe(403);
    const ok = await call(app, 'POST', '/culture/settings/survey-import/confirm', USER.laura, { decision: 'approve', rationale: 'Scheda firmata, solo aggregati: si può riaccendere' });
    expect([ok.status, ok.body.surveyImport.enabled]).toEqual([200, true]);
    const ev = await q(`select action, actor_id from audit_events where tenant_id = $1 and action like 'culture.survey_import%' order by recorded_at desc limit 3`, [TENANT.alfa]);
    expect(ev.map((e) => e.action)).toEqual(expect.arrayContaining(['culture.survey_import_enabled', 'culture.survey_import_requested', 'culture.survey_import_disabled']));
    // l'attività si chiude dalla pagina
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, { rationale: 'Provo a chiuderla da qui' })).status).toBe(409);
  });
});

describe('esperienze: invio e anonimato', () => {
  let id = '';
  const TITLE = '  Titolo <b>«prova»</b> & "virgolette"  ';
  const ACTIVITY = 'Prima riga\n\tseconda riga con   spazi   doppi e <script>x</script>';

  it('invio: 201 senza codice né autore; nessuna colonna con l’utente o con l’ora; niente registro, attività o avvisi all’invio', async () => {
    const before = {
      notifications: Number((await q(`select count(*)::int as n from notifications where tenant_id = $1`, [TENANT.alfa]))[0].n),
      audit: Number((await q(`select count(*)::int as n from audit_events where tenant_id = $1`, [TENANT.alfa]))[0].n),
      tasks: Number((await q(`select count(*)::int as n from tasks where tenant_id = $1`, [TENANT.alfa]))[0].n),
      overview: (await call(app, 'GET', '/culture/overview', USER.fserra)).body.experiences,
    };
    const r = await submit(USER.giulia, { title: TITLE, activity: ACTIVITY });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ code: null, status: 'submitted' });
    expect(r.raw).not.toContain(USER.giulia);
    id = r.body.id;
    const [e] = await q(`select row_to_json(x)::text as j from experiences x where id = $1`, [id]);
    expect(e.j).not.toContain(USER.giulia);
    expect(e.j).not.toMatch(/Giulia/);
    const cols = await q(`select column_name, data_type from information_schema.columns where table_name = 'experiences'`);
    expect(cols.filter((c) => /timestamp|time/.test(c.data_type))).toEqual([]);
    expect(cols.map((c) => c.column_name)).not.toContain('author_user_id');
    expect(Number((await q(`select count(*)::int as n from notifications where tenant_id = $1`, [TENANT.alfa]))[0].n)).toBe(before.notifications);
    expect(Number((await q(`select count(*)::int as n from audit_events where tenant_id = $1`, [TENANT.alfa]))[0].n)).toBe(before.audit);
    expect(Number((await q(`select count(*)::int as n from tasks where tenant_id = $1`, [TENANT.alfa]))[0].n)).toBe(before.tasks);
    // un conteggio guardato prima e dopo l'invio non cambia (si conta solo ciò che è già rilasciato)
    expect((await call(app, 'GET', '/culture/overview', USER.fserra)).body.experiences).toEqual(before.overview);
    expect((await checks(USER.laura)).body.items.map((x: any) => x.id)).not.toContain(id);
  });

  it('«Le mie esperienze» le vede solo l’autore; per gli altri rinvio e ritiro sono 404', async () => {
    const mine = await call(app, 'GET', '/me/experiences', USER.giulia);
    expect(mine.body.items.find((x: any) => x.id === id)).toMatchObject({ status: 'in_check', canEdit: false, title: TITLE });
    expect((await call(app, 'GET', '/me/experiences', USER.marco)).body.items.map((x: any) => x.id)).not.toContain(id);
    expect((await call(app, 'POST', `/experiences/${id}/withdraw`, USER.marco, {})).status).toBe(404);
    expect((await call(app, 'PUT', `/experiences/${id}`, USER.marco, { ...story(), version: 1 })).status).toBe(404);
    expect((await call(app, 'POST', `/experiences/${id}/withdraw`, USER.anna, {})).status).toBe(404);
  });

  it('rilascio il giorno dopo: codice, attività a un controllore scelto a caso, registro con la sola data e attore nascosto', async () => {
    await nextDay('2026-12-01');
    const [e] = await q(`select * from experiences where id = $1`, [id]);
    expect(e.status).toBe('in_check');
    expect(e.code).toMatch(/^ESP-\d{3}$/);
    const t = await checkTask(id);
    expect([USER.fserra, USER.laura, USER.davide, USER.teresa]).toContain(t.assignee_id);
    expect(t.requested_by).toBeNull();
    expect(new Date(t.created_at).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(JSON.stringify(t)).not.toMatch(new RegExp(`${USER.giulia}|Giulia`));
    const ev = await q(`select * from audit_events where entity_id = $1 order by chain_seq`, [id]);
    expect(ev.map((x) => x.action)).toEqual(['experience.submitted']);
    expect(ev[0]).toMatchObject({ actor_id: null, actor_name: HIDDEN, actor_role: null });
    expect(new Date(ev[0].occurred_at).toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(JSON.stringify(ev)).not.toMatch(new RegExp(`${USER.giulia}|Giulia`));
    // un solo avviso riassuntivo, senza titolo né autore
    const n = await q(`select * from notifications where tenant_id = $1 and event = 'experience.check_needed' and user_id = $2`, [TENANT.alfa, t.assignee_id]);
    expect(n.length).toBe(1);
    expect(JSON.stringify(n)).not.toMatch(/Giulia|Titolo/);
    // la coda del controllore: testi identici, autore mai mostrato
    const c = (await checks(t.assignee_id)).body.items.find((x: any) => x.id === id);
    expect(c).toMatchObject({ title: TITLE, activity: ACTIVITY, authorShown: false, taskId: t.id });
    expect(Object.keys(c)).not.toContain('authorName');
  });

  it('chi controlla non modifica il testo (SoD-CUL-3): 400 nella rotta e rifiuto nel database', async () => {
    const t = await checkTask(id);
    for (const extra of [{ title: 'Titolo ripulito' }, { whatWasDone: 'Testo corretto da me' }, { text: 'nuovo' }, { advice: 'altro' }]) {
      const r = await call(app, 'POST', `/experiences/${id}/check`, t.assignee_id, { decision: 'publish', ...extra });
      expect([r.status, r.body.error.code, r.body.error.details.rule]).toEqual([400, 'EXPERIENCE_TEXT_NOT_EDITABLE', 'SoD-CUL-3']);
    }
    await expect(q(`update experiences set title = 'Titolo cambiato', version = version + 1 where id = $1`, [id])).rejects.toThrow(/SoD-CUL-3/);
    expect((await q(`select title from experiences where id = $1`, [id]))[0].title).toBe(TITLE);
  });

  it('chi non ha l’attività non controlla (stesso messaggio per tutti); restituire senza nota → 400', async () => {
    const t = await checkTask(id);
    for (const u of [USER.fserra, USER.laura, USER.davide, USER.teresa].filter((x) => x !== t.assignee_id)) {
      const r = await call(app, 'POST', `/experiences/${id}/check`, u, { decision: 'publish' });
      expect([r.status, r.body.error.message]).toEqual([403, CANNOT]);
    }
    const r = await call(app, 'POST', `/experiences/${id}/check`, USER.giulia, { decision: 'publish' });
    expect([r.status, r.body.error.message]).toEqual([403, CANNOT]);
    expect((await call(app, 'POST', `/experiences/${id}/check`, t.assignee_id, { decision: 'return' })).status).toBe(400);
    expect((await call(app, 'POST', `/experiences/${id}/check`, t.assignee_id, { decision: 'return', note: 'corto' })).status).toBe(400);
    // nessuna voce «segregazione» con un attore: non si lega nessuno all'autore
    expect((await q(`select count(*)::int as n from audit_events where action = 'security.segregation_denied' and entity_id = $1`, [id]))[0].n).toBe(0);
  });

  it('restituzione con nota, rinvio dell’autore (solo da «restituita»), nuovo rilascio, pubblicazione: il testo esce identico', async () => {
    const t = await checkTask(id);
    const ret = await call(app, 'POST', `/experiences/${id}/check`, t.assignee_id, { decision: 'return', note: 'Contiene il nome di un cliente: toglilo e rinvia' });
    expect([ret.status, ret.body.status]).toEqual([200, 'returned']);
    const ev = (await q(`select * from audit_events where entity_id = $1 and action = 'experience.returned'`, [id]))[0];
    expect(ev.actor_id).toBe(t.assignee_id);
    const mine = (await call(app, 'GET', '/me/experiences', USER.giulia)).body.items.find((x: any) => x.id === id);
    expect(mine).toMatchObject({ status: 'returned', returnNote: 'Contiene il nome di un cliente: toglilo e rinvia', canEdit: true });
    expect(mine.whatHappensNext).toContain('Contiene il nome di un cliente');
    // corsa: versione vecchia → 409
    expect((await call(app, 'PUT', `/experiences/${id}`, USER.giulia, { ...story({ title: TITLE, activity: ACTIVITY }), version: mine.version - 1 })).status).toBe(409);
    const put = await call(app, 'PUT', `/experiences/${id}`, USER.giulia, { ...story({ title: TITLE, activity: ACTIVITY, toolName: 'Assistente interno' }), version: mine.version });
    expect([put.status, put.body.status]).toEqual([200, 'in_check']);
    expect((await call(app, 'PUT', `/experiences/${id}`, USER.giulia, { ...story(), version: put.body.version })).status).toBe(409);
    await nextDay('2026-12-02');
    const t2 = await checkTask(id);
    expect(t2.id).not.toBe(t.id);
    const code = (await q(`select code from experiences where id = $1`, [id]))[0].code;
    const pub = await call(app, 'POST', `/experiences/${id}/check`, t2.assignee_id, { decision: 'publish' });
    expect([pub.status, pub.body.status, pub.body.code]).toEqual([200, 'published', code]);
    const list = await call(app, 'GET', '/experiences', USER.marco);
    const item = list.body.items.find((x: any) => x.id === id);
    expect(item).toMatchObject({ title: TITLE, activity: ACTIVITY, authorName: null, publishedOn: '2026-12-02', countsInIndicator: true });
    expect(list.raw).not.toContain(USER.giulia);
    // registro completo dell'esperienza: nessun riferimento all'autrice
    const all = await q(`select actor_id, actor_name, summary, after from audit_events where entity_id = $1`, [id]);
    expect(all.map((x) => x.actor_id)).not.toContain(USER.giulia);
    expect(JSON.stringify(all)).not.toMatch(/Giulia/);
    // la scelta «mostra il mio nome» mette il nome; senza, mai
    const named = await submit(USER.chiara, { authorVisible: true, title: 'Con il mio nome in chiaro' });
    expect((await q(`select author_name from experiences where id = $1`, [named.body.id]))[0].author_name).toBeTruthy();
  });

  it('ritiro: sparisce subito; il registro lo scrive il giorno dopo, con la sola data e l’autore nascosto', async () => {
    const w = await call(app, 'POST', `/experiences/${id}/withdraw`, USER.giulia, {});
    expect([w.status, w.body.status]).toEqual([200, 'withdrawn']);
    expect((await call(app, 'GET', '/experiences', USER.marco)).body.items.map((x: any) => x.id)).not.toContain(id);
    expect((await q(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'experience.withdrawn'`, [id]))[0].n).toBe(0);
    expect((await call(app, 'POST', `/experiences/${id}/withdraw`, USER.giulia, {})).status).toBe(409);
    await nextDay('2026-12-03');
    const ev = (await q(`select * from audit_events where entity_id = $1 and action = 'experience.withdrawn'`, [id]))[0];
    expect(ev).toMatchObject({ actor_id: null, actor_name: HIDDEN });
    expect(new Date(ev.occurred_at).toISOString()).toBe('2026-12-02T00:00:00.000Z');
    // pulizia a 30 giorni: la riga sparisce, il registro resta
    await nextDay('2027-01-05');
    expect((await q(`select count(*)::int as n from experiences where id = $1`, [id]))[0].n).toBe(0);
    expect((await q(`select count(*)::int as n from audit_events where entity_id = $1`, [id]))[0].n).toBeGreaterThan(0);
    setReferenceDate('2026-12-03');
  });

  it('più esperienze dello stesso giorno: stessa data a mezzanotte, nessun legame tra le impronte della stessa persona', async () => {
    setReferenceDate('2026-12-03');
    const a = (await submit(USER.paolo, { title: 'Prima esperienza di Paolo' })).body.id;
    const b = (await submit(USER.paolo, { title: 'Seconda esperienza di Paolo' })).body.id;
    const c = (await submit(USER.elena, { title: 'Esperienza di Elena' })).body.id;
    const refs = (await q(`select id, author_ref from experiences where id = any($1::uuid[])`, [[a, b, c]])).map((r) => r.author_ref);
    expect(new Set(refs).size).toBe(3);
    await nextDay('2026-12-04');
    const ev = await q(`select occurred_at, actor_name from audit_events where action = 'experience.submitted' and entity_id = any($1::uuid[])`, [[a, b, c]]);
    expect(ev.length).toBe(3);
    expect(new Set(ev.map((e) => new Date(e.occurred_at).toISOString()))).toEqual(new Set(['2026-12-03T00:00:00.000Z']));
    expect(new Set(ev.map((e) => e.actor_name))).toEqual(new Set([HIDDEN]));
    const tasks = await q(`select created_at from tasks where category = 'experience_check' and subject_id = any($1::uuid[])`, [[a, b, c]]);
    expect(new Set(tasks.map((t) => new Date(t.created_at).toISOString()))).toEqual(new Set(['2026-12-04T00:00:00.000Z']));
  });

  it('raffica: al massimo 3 al giorno per persona (429), gli altri continuano', async () => {
    setReferenceDate('2026-12-05');
    for (let i = 0; i < 3; i++) expect((await submit(USER.sara, { title: `Esperienza numero ${i + 1}` })).status).toBe(201);
    const r = await submit(USER.sara, { title: 'Esperienza numero 4' });
    expect([r.status, r.body.error.code]).toEqual([429, 'EXPERIENCE_QUOTA_EXCEEDED']);
    expect((await submit(USER.marco, { title: 'Esperienza di un altro' })).status).toBe(201);
    setReferenceDate('2026-12-06');
    expect((await submit(USER.sara, { title: 'Il giorno dopo si può' })).status).toBe(201);
  });

  it('identificativi di persona nel racconto: e-mail, telefono, codice fiscale, IBAN, nomi di colleghi in varie forme → 400', async () => {
    setReferenceDate('2026-12-07');
    const cases: [Record<string, unknown>, string][] = [
      [{ activity: 'Ho scritto a mario.rossi@example.com per chiedere i dati.' }, 'activity'],
      [{ whatWasDone: 'Ho chiamato il numero +39 333 123 4567 e ho riportato la risposta.' }, 'whatWasDone'],
      [{ advice: 'Non incollare mai RSSMRA80A01H501U nei prompt degli strumenti.' }, 'advice'],
      [{ advice: 'Il bonifico era sul conto IT60 X054 2811 1010 0000 0123 456, attenzione.' }, 'advice'],
      [{ advice: 'Il bonifico era sul conto it60x0542811101000000123456 di prova.' }, 'advice'],
      [{ activity: 'Lo ha chiesto conti laura durante la riunione di reparto.' }, 'activity'],
      [{ title: 'Con LAURA CONTI in riunione' }, 'title'],
    ];
    for (const [over, field] of cases) {
      const r = await submit(USER.chiara, over);
      expect([r.status, r.body.error.code, r.body.error.details.field], JSON.stringify(over)).toEqual([400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', field]);
    }
    expect((await submit(USER.chiara, { noConfidentialDeclared: false })).status).toBe(400);
    expect((await submit(USER.chiara, { toolName: null, systemId: null })).status).toBe(400);
    expect((await submit(USER.chiara, { authorUserId: USER.fserra })).status).toBe(400);
    expect((await submit(USER.chiara, { systemId: '30000000-0000-4000-8000-000000000101' })).status).toBe(400); // impiego di Beta
  });

  it('ordinamenti e parametri non previsti → 400; altra organizzazione: 404 identico', async () => {
    for (const url of ['/experiences?sort=publishedOn', '/experiences?order=desc', '/culture/overview?sort=area', '/culture/overview?orderBy=perceptions']) {
      expect((await call(app, 'GET', url, USER.fserra)).status, url).toBe(400);
    }
    const alfaId = (await q(`select id from experiences where tenant_id = $1 and status = 'in_check' limit 1`, [TENANT.alfa]))[0].id;
    expect((await call(app, 'POST', `/experiences/${alfaId}/check`, USER.anna, { decision: 'publish' })).status).toBe(404);
    expect((await call(app, 'POST', `/experiences/${alfaId}/withdraw`, USER.anna, {})).status).toBe(404);
    expect((await call(app, 'GET', '/experiences', USER.anna)).raw).not.toContain(alfaId);
    // RLS FORCE: l'utente dell'applicazione con Beta impostata non legge righe di Alfa
    const appPool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    try {
      const c = await appPool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.beta]);
        for (const t of ['experiences', 'culture_surveys', 'culture_survey_results', 'culture_settings']) {
          expect((await c.query(`select count(*)::int as n from ${t} where tenant_id = $1`, [TENANT.alfa])).rows[0].n, t).toBe(0);
        }
        await c.query('rollback');
      } finally {
        c.release();
      }
    } finally {
      await appPool.end();
    }
  });

  it('le attività di controllo si chiudono dalla pagina e le vede solo chi le ha', async () => {
    const t = (await q(`select * from tasks where category = 'experience_check' and status = 'open' and assignee_id = $1 limit 1`, [USER.laura]))[0];
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, { rationale: 'Provo a chiuderla da qui' })).status).toBe(409);
    expect([403, 404]).toContain((await call(app, 'GET', `/tasks/${t.id}`, USER.fserra)).status);
    expect((await call(app, 'GET', `/tasks/${t.id}`, USER.laura)).status).toBe(200);
  });
});

describe('risultati del questionario (solo aggregati)', () => {
  it('quadro d’insieme: aree in ordine alfabetico, percezioni 60 (prima 55), il vertice senza le domande, altri ruoli 403', async () => {
    setReferenceDate('2026-12-07');
    const o = await call(app, 'GET', '/culture/overview', USER.fserra);
    expect(o.status).toBe(200);
    expect(o.body).toMatchObject({ period: '2026-S2', surveyStatus: 'imported', canPublish: true, responseRate: { respondents: 238, invited: 412, pct: 58 }, k: 5, visibility: 'aggregate' });
    expect(o.body.perceptions).toMatchObject({ value: 60, previous: 55, comparable: true });
    expect(o.body.byArea.map((a: any) => a.area)).toEqual(['Customer care', 'Operations', 'Sistemi informativi', 'Staff', 'Vendite']);
    expect(o.body.byQuestion).toHaveLength(8);
    expect(o.body.status.nextAction).toMatchObject({ label: 'Pubblica i risultati' });
    const board = await call(app, 'GET', '/culture/overview', USER.roberto);
    expect(board.status).toBe(200);
    expect(board.body.byQuestion).toBeUndefined();
    expect(board.body.byArea).toHaveLength(5);
    expect((await call(app, 'GET', '/culture/overview', USER.giulia)).status).toBe(403);
    const lib = await call(app, 'GET', '/culture/question-library', USER.giulia);
    expect(lib.body.questions).toHaveLength(8);
    expect(lib.body.fileTemplate.columns).toEqual(header);
  });

  it('un’area sotto soglia fa rifiutare il file per intero: nulla salvato, nel registro solo i nomi delle aree', async () => {
    const r = await uploadSurvey(USER.davide, { period: '2025-S2', questionSetVersion: 'domande-1.0' }, demoFileWithSmallArea());
    expect([r.status, r.body.error.code, r.body.error.details.areas]).toEqual([422, 'BELOW_ANONYMITY_THRESHOLD', ['Legale e compliance']]);
    expect(r.body.error.message).toContain('Non è stato salvato nulla');
    expect(await surveysOf('2025-S2')).toEqual([]);
    expect((await q(`select count(*)::int as n from culture_survey_results r join culture_surveys s on s.id = r.survey_id where s.period = '2025-S2'`))[0].n).toBe(0);
    const ev = (await q(`select * from audit_events where action = 'culture.survey_rejected_threshold' order by recorded_at desc limit 1`))[0];
    expect(ev.summary).toContain('Legale e compliance');
    expect(ev.summary).not.toMatch(/\b4\b/);
    // anche scrivendo a mano nel database una riga sotto soglia è rifiutata
    await expect(q(`insert into culture_survey_results (tenant_id, survey_id, org_unit_id, invited, respondents, k_at_import, by_question) values ($1, $2, $3, 9, 4, 5, '{}'::jsonb)`, [TENANT.alfa, CULTURE_IDS.s1, SHADOW_IDS.ou.legal])).rejects.toThrow(/above_k/);
  });

  it('righe individuali travestite da aggregati e colonne con dati delle persone → 422, nulla salvato', async () => {
    const f = { period: '2025-S2', questionSetVersion: 'domande-1.0' };
    const cases: [string, string][] = [
      [csv([row('Customer care', 1, 1), row('Customer care', 1, 1), row('Customer care', 1, 1)]), 'DUPLICATE_AREA'],
      [csv([row('Mario', 1, 1), row('Anna', 1, 1)]), 'UNKNOWN_AREA'],
      [csv([row('Customer care', 88, 64), row('Vendite', 3, 1)]), 'BELOW_ANONYMITY_THRESHOLD'],
      [csv([['x', ...row('Customer care', 88, 64)]], ['nome', ...header]), 'FORBIDDEN_FIELDS'],
      [csv([[...row('Customer care', 88, 64), '09:12']], [...header, 'ora_risposta']), 'FORBIDDEN_FIELDS'],
      [csv([[...row('Customer care', 88, 64), '40']], [...header, 'età']), 'FORBIDDEN_FIELDS'],
      [csv([row('Customer care', 88, 64).map((v, i) => (i === 3 ? '"=HYPERLINK(""http://x"")"' : v))]), 'FORMULA_NOT_ALLOWED'],
      [csv([row('Customer care', 88, 64)], header.slice(0, 20)), 'MISSING_COLUMNS'],
      [csv([row('Customer care', 60, 64)]), 'INCONSISTENT_COUNTS'],
      [csv([row('Customer care', 88, 64, [0, 0, 60, 0, 0])]), 'INCONSISTENT_COUNTS'],
      [csv([row('Customer care', 88, 64).map((v, i) => (i === 2 ? '64.5' : v))]), 'INVALID_VALUES'],
      [csv(Array.from({ length: 201 }, (_, i) => row(`Area ${i}`, 10, 10))), 'TOO_MANY_ROWS'],
    ];
    for (const [content, code] of cases) {
      const r = await uploadSurvey(USER.davide, f, content);
      expect([r.status, r.body.error.code], code).toEqual([422, code]);
    }
    const latin = await uploadSurvey(USER.davide, f, Buffer.concat([Buffer.from(GOOD().replace('Customer care', 'Citt')), Buffer.from([0xe0])]));
    expect(latin.status).toBe(415);
    const big = await uploadSurvey(USER.davide, f, Buffer.alloc(2 * 1024 * 1024, 0x41));
    expect(big.status).toBe(413);
    const fake = await uploadSurvey(USER.davide, f, Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n'), '/culture/surveys/import', 'risultati.pdf');
    expect(fake.status).toBe(415);
    expect(await surveysOf('2025-S2')).toEqual([]);
  });

  it('importazione valida (HR), periodo già caricato 409, chi non è HR 403; colonne non previste scartate ed elencate', async () => {
    const f = { period: '2025-S2', questionSetVersion: 'domande-1.0' };
    expect((await uploadSurvey(USER.fserra, f, GOOD())).status).toBe(403);
    expect((await uploadSurvey(USER.davide, { ...f, period: '2026-S2' }, GOOD())).body.error.code).toBe('SURVEY_EXISTS');
    expect((await uploadSurvey(USER.davide, { ...f, questionSetVersion: 'domande-9.9' }, GOOD())).body.error.code).toBe('UNKNOWN_QUESTION_SET');
    expect((await uploadSurvey(USER.davide, { ...f, extra: 'x' }, GOOD())).status).toBe(400);
    const withExtra = csv(
      [row('Customer care', 88, 64), row('Vendite', 70, 41), row('Operations', 120, 61), row('Sistemi informativi', 52, 38), row('Staff', 82, 34)].map((r) => [...r, 'qualcosa']),
      [...header, 'reparto'],
    );
    const r = await uploadSurvey(USER.davide, f, withExtra);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'imported', totals: { invited: 412, respondents: 238, pct: 58 }, preview: { ignoredColumns: ['reparto'], perceptions: 50 } });
    expect(r.body.areas.map((a: any) => a.name)).toEqual(['Customer care', 'Operations', 'Sistemi informativi', 'Staff', 'Vendite']);
    expect(r.body.whatHappensNext).toMatch(/può pubblicare i risultati/);
    const [s] = await surveysOf('2025-S2');
    expect(s).toMatchObject({ status: 'imported', uploaded_by: USER.davide, k_at_import: 5 });
    expect(s.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    const t = (await q(`select * from tasks where category = 'culture_survey_publish' and subject_id = $1`, [s.id]))[0];
    expect(t.assignee_id).toBe(USER.fserra);
    expect((await q(`select count(*)::int as n from notifications where event = 'culture.survey_ready' and user_id = $1`, [USER.fserra]))[0].n).toBeGreaterThan(0);
    // chi ha caricato non pubblica (né nel database)
    expect((await call(app, 'POST', `/culture/surveys/${s.id}/publish`, USER.davide, {})).status).toBe(403);
    await expect(q(`update culture_surveys set status = 'published', published_by = uploaded_by, published_at = now(), version = version + 1 where id = $1`, [s.id])).rejects.toThrow();
    // scartare: chi ha caricato o il CAIO, solo prima della pubblicazione
    expect((await call(app, 'POST', `/culture/surveys/${s.id}/discard`, USER.marco, { rationale: 'Provo a scartare io' })).status).toBe(403);
    const pub = await call(app, 'POST', `/culture/surveys/${s.id}/publish`, USER.fserra, {});
    expect([pub.status, pub.body.status]).toEqual([200, 'published']);
    expect((await call(app, 'POST', `/culture/surveys/${s.id}/discard`, USER.davide, { rationale: 'Troppo tardi per scartare' })).status).toBe(409);
    expect((await call(app, 'POST', `/culture/surveys/${s.id}/publish`, USER.laura, {})).status).toBe(409);
  });

  it('sostituzione: un cambio tra 1 e k−1 risposte in un’area → 422; con almeno k va, e la pubblica un’altra persona (SoD-CUL-4)', async () => {
    const [s] = await surveysOf('2025-S2');
    const f = { period: '2025-S2', questionSetVersion: 'domande-1.0', rationale: 'Correzione dei dati di un’area dopo il controllo' };
    const one = csv([row('Customer care', 88, 65), row('Vendite', 70, 41), row('Operations', 120, 61), row('Sistemi informativi', 52, 38), row('Staff', 82, 34)]);
    const r1 = await uploadSurvey(USER.davide, f, one, `/culture/surveys/${s.id}/replace`);
    expect([r1.status, r1.body.error.code, r1.body.error.details.areas]).toEqual([422, 'REPLACEMENT_REVEALS_INDIVIDUALS', ['Customer care']]);
    const five = csv([row('Customer care', 88, 69), row('Vendite', 70, 41), row('Operations', 120, 61), row('Sistemi informativi', 52, 38), row('Staff', 82, 34)]);
    const r2 = await uploadSurvey(USER.davide, f, five, `/culture/surveys/${s.id}/replace`);
    expect(r2.status).toBe(201);
    const n = (await surveysOf('2025-S2')).find((x) => x.id === r2.body.surveyId);
    expect(n).toMatchObject({ status: 'imported', replaces_id: s.id });
    // la vecchia resta pubblicata finché la nuova non è pubblicata
    expect((await surveysOf('2025-S2')).find((x) => x.id === s.id).status).toBe('published');
    const p = await call(app, 'POST', `/culture/surveys/${r2.body.surveyId}/publish`, USER.laura, {});
    expect(p.status).toBe(200);
    expect((await surveysOf('2025-S2')).map((x) => x.status).sort()).toEqual(['published', 'replaced']);
    expect((await q(`select count(*)::int as n from audit_events where action = 'culture.survey_replaced' and entity_id = $1`, [s.id]))[0].n).toBe(1);
    // SoD-CUL-4 nel punto unico: chi ha caricato la prima versione non pubblica la sostituzione
    const db = drizzle(pool, { schema }) as unknown as Db;
    const d = await decideCultureAct(db, TENANT.alfa, { userId: USER.fserra, role: 'caio' }, { act: 'survey.publish', uploadedBy: USER.davide, firstUploadedBy: USER.fserra });
    expect([d.allowed, d.rule]).toEqual([false, 'SoD-CUL-4']);
  });
});

describe('autore e persone legate all’autore (SoD-CUL-1)', () => {
  it('l’autore non controlla la propria esperienza e non la riceve mai', async () => {
    setReferenceDate('2026-12-08');
    const id = (await submit(USER.davide, { title: 'Esperienza scritta da HR' })).body.id;
    await nextDay('2026-12-09');
    const t = await checkTask(id);
    expect(t.assignee_id).not.toBe(USER.davide);
    expect((await checks(USER.davide)).body.items.map((x: any) => x.id)).not.toContain(id);
    const r = await call(app, 'POST', `/experiences/${id}/check`, USER.davide, { decision: 'publish' });
    expect([r.status, r.body.error.message]).toEqual([403, CANNOT]);
    expect(r.raw).not.toMatch(/autor|Davide/i);
  });

  it('un account derivato dall’autore (invitato da lui) che ha ricevuto il controllo è respinto senza rivelare l’autore; l’attività passa a un’altra persona', async () => {
    setReferenceDate('2026-12-09');
    const id = (await submit(USER.davide, { title: 'Altra esperienza scritta da HR' })).body.id;
    await nextDay('2026-12-10');
    await q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, 'invite', now())`, [TENANT.alfa, USER.laura, USER.davide]);
    const t = await checkTask(id);
    await q(`update tasks set assignee_id = $2 where id = $1`, [t.id, USER.laura]);
    const r = await call(app, 'POST', `/experiences/${id}/check`, USER.laura, { decision: 'publish' });
    expect([r.status, r.body.error.code, r.body.error.message]).toEqual([403, 'SEGREGATION_OF_DUTIES', CANNOT]);
    expect(r.raw).not.toMatch(new RegExp(`${USER.davide}|Davide|autore`, 'i'));
    const ev = (await q(`select * from audit_events where action = 'culture.segregation_refused' order by chain_seq desc limit 1`))[0];
    expect(ev).toMatchObject({ actor_id: null, entity_id: null });
    expect(ev.summary).not.toMatch(/Davide|Laura/);
    const t2 = await checkTask(id);
    expect(t2.id).not.toBe(t.id);
    expect([USER.laura, USER.davide]).not.toContain(t2.assignee_id);
    // SoD-CUL-2 con le origini: chi deriva da chi ha caricato non pubblica (il 2026-S2 lo ha caricato Davide)
    const p = await call(app, 'POST', `/culture/surveys/${CULTURE_IDS.s2}/publish`, USER.laura, {});
    expect([p.status, p.body.error.details.rule]).toEqual([403, 'SoD-CUL-2']);
    const ok = await call(app, 'POST', `/culture/surveys/${CULTURE_IDS.s2}/publish`, USER.fserra, {});
    expect(ok.status).toBe(200);
    expect((await call(app, 'GET', '/experiences', USER.giulia)).body.resultsSummary).toMatchObject({ period: '2026-S2', perceptions: 60, responseRate: { pct: 58 } });
  });
});
