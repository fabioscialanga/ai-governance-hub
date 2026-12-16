/**
 * Giro 19 — T-211: il glossario si applica alla fonte, quando il server genera un testo; mai in uscita su ciò che è
 * memorizzato. (a) proprietà di andata e ritorno: su ogni rotta che accetta testo libero, ciò che una persona scrive
 * (anche con tutti i termini ritirati, i codici interni, le sigle delle regole e «il 8 marzo») torna identico;
 * (b) `/audit-trail`, il registro dell'impiego e la storia del fornitore coincidono con le righe memorizzate.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, SYSTEM, TEST_ADMIN_DB, upload, USER } from './helpers.js';
import { RETIRED_TERMS } from '../src/text/glossary.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';
import { TEST_STORAGE } from './helpers.js';

let app: FastifyInstance;
let admin: pg.Pool;
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

beforeAll(async () => {
  app = await freshApp();
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
}, 240_000);
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

/** Testo libero «cattivo»: ogni termine ritirato, un codice interno, una sigla di regola, un articolo davanti a una data. */
const FREE = [
  'Report al board: evidenza del ticket INC-2031-007 (SoD-RED-1), il sistema Alfa',
  'Shadow AI, audit, procurement, system owner, l’evidenza, un’evidenza, Sistema 123',
  'Tocca a te rivedere entro il 8 marzo AZ-2026-0004 · VER-2026-002',
].join(' — ');
/** Titolo (al più 200 caratteri) con i casi principali. */
const TITLE = 'Report al board: evidenza del ticket INC-2031-007 (SoD-RED-1), il sistema Alfa, Shadow AI, entro il 8 marzo';

describe('T-211 (a): il testo scritto da una persona torna identico', () => {
  it('il testo di prova contiene davvero ogni termine ritirato', () => {
    for (const t of RETIRED_TERMS) expect(t.re.test(FREE), t.re.source).toBe(true);
  });

  it('prova: titolo e nota (caricamento, dettaglio, elenco dei documenti del controllo)', async () => {
    const chain = (await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra)).body;
    const controlId = ([] as any[]).concat(chain?.rows ?? chain ?? []).map((x: any) => x?.control?.id).find(Boolean);
    expect(controlId).toBeTruthy();
    const up = await upload(app, SYSTEM.smartHub, USER.paolo, { controlId, title: TITLE, note: FREE }, { name: 'e.pdf', content: MIN_PDF });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect({ title: up.body.title, note: up.body.note }).toEqual({ title: TITLE, note: FREE });
    const d = await call(app, 'GET', `/evidence/${up.body.id}`, USER.fserra);
    expect(d.status).toBe(200);
    expect({ title: d.body.title, note: d.body.note }).toEqual({ title: TITLE, note: FREE });
    // il titolo umano dentro un testo generato (attività di revisione) resta com'è, tra «…»
    const [t] = await q(`select title from tasks where evidence_id = $1`, [up.body.id]);
    if (t) {
      const r = (await call(app, 'GET', '/tasks?filter=todo&limit=200', USER.laura)).body as any[];
      const row = (Array.isArray(r) ? r : []).find((x) => x.title === t.title);
      if (row) expect(row.title).toContain(`«${TITLE}»`);
    }
  });

  it('incidente: titolo e racconto (creazione e dettaglio)', async () => {
    const r = await call(app, 'POST', '/incidents', USER.davide, {
      systemId: SYSTEM.supportoClienti, title: TITLE, whatHappened: FREE, detectedBy: 'user_report', urgencyHint: 'unknown', detectedAt: '2026-11-20T09:00:00.000Z',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.id ?? r.body.incident?.id;
    const d = await call(app, 'GET', `/incidents/${id}`, USER.fserra);
    expect(d.status).toBe(200);
    expect(d.body.title).toBe(TITLE);
    expect(JSON.stringify(d.body)).toContain(JSON.stringify(FREE).slice(1, -1));
  });

  it('impiego: nome e finalità (creazione, dettaglio, elenco)', async () => {
    const name = 'Report al board, il sistema Alfa (Shadow AI) il 8 marzo';
    const c = await call(app, 'POST', '/systems', USER.fserra, { name, purpose: FREE, description: FREE, lifecycleStatus: 'draft' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const d = await call(app, 'GET', `/systems/${c.body.id}`, USER.fserra);
    expect(d.body.name).toBe(name);
    expect(d.body.description).toBe(FREE);
    expect(d.body.purpose?.purpose ?? d.body.purpose).toBe(FREE);
    const list = (await call(app, 'GET', '/systems', USER.fserra)).body as any[];
    expect(list.find((s) => s.id === c.body.id)?.name).toBe(name);
  });

  it('motivazione di una decisione: nel registro esce identica', async () => {
    const tasks = (await call(app, 'GET', '/tasks?filter=todo&limit=200', USER.fserra)).body as any[];
    const t = tasks.find((x) => x.kind === 'decision' && (x.allowedActions ?? []).includes('reject'));
    if (!t) return;
    const r = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'reject', rationale: FREE });
    if (r.status !== 200) return;
    const org = (await call(app, 'GET', '/audit-trail?limit=50', USER.fserra)).body.items as any[];
    expect(org.some((e) => e.rationale === FREE)).toBe(true);
  });
});

describe('T-211 (b): le viste dei registri coincidono con le righe memorizzate', () => {
  const same = async (items: any[]) => {
    expect(items.length).toBeGreaterThan(0);
    const rows = await q(`select id, summary, rationale, before, after, actor_name, action from audit_events where id = any($1::uuid[])`, [items.map((i) => i.id)]);
    const byId = new Map(rows.map((r: any) => [r.id, r]));
    let differ = 0;
    for (const it of items) {
      const r: any = byId.get(it.id);
      expect(r, it.id).toBeTruthy();
      const masked = it.actorName === 'Una persona dell’organizzazione' && r.action === 'incident.reported';
      const ok = it.summary === r.summary && it.technicalSummary === r.summary && it.rationale === r.rationale
        && JSON.stringify(it.before) === JSON.stringify(r.before) && JSON.stringify(it.after) === JSON.stringify(r.after)
        && (masked || it.actorName === r.actor_name);
      if (!ok) differ++;
    }
    expect(differ).toBe(0);
  };

  it('/audit-trail (tutte le pagine lette) e /systems/:id/audit-trail', async () => {
    let before: number | null = null;
    for (let page = 0; page < 5; page++) {
      const r: any = await call(app, 'GET', `/audit-trail?limit=100${before ? `&before=${before}` : ''}`, USER.fserra);
      expect(r.status).toBe(200);
      await same(r.body.items);
      before = r.body.nextBefore;
      if (!before) break;
    }
    for (const s of [SYSTEM.smartHub, SYSTEM.supportoClienti]) {
      const r = await call(app, 'GET', `/systems/${s}/audit-trail?limit=100`, USER.fserra);
      await same(r.body.items);
    }
  });

  it('storia del fornitore', async () => {
    const vendors = (await call(app, 'GET', '/vendors', USER.fserra)).body;
    const list = Array.isArray(vendors) ? vendors : vendors?.items ?? [];
    for (const v of list.slice(0, 3)) {
      const r = await call(app, 'GET', `/vendors/${v.id}/history?limit=50`, USER.fserra);
      if (r.status === 200 && r.body.items?.length) await same(r.body.items);
    }
  });

  it('una voce con termini ritirati e codici scritta nel registro esce identica (anche «il 8 marzo»)', async () => {
    const [e] = await q(`select id, summary from audit_events where tenant_id = (select tenant_id from users where id = $1) and summary ~ '(Evidenza|board|[A-Z]{2,3}-[0-9]{4}-)' order by seq desc limit 1`, [USER.fserra]);
    if (!e) return;
    const r = await call(app, 'GET', '/audit-trail?limit=100', USER.fserra);
    const it = (r.body.items as any[]).find((x) => x.id === e.id);
    if (it) expect(it.summary).toBe(e.summary);
  });
});
