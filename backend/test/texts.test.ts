/**
 * audit-0.10.3 (voci 2–5, 13, 16, 17): i testi che il server restituisce sono già pronti per le schermate. Con tutte le
 * persone del seed, sulle rotte principali (elenchi, dettagli, attività, avvisi, storia): nessun codice interno nei
 * testi (i codici stanno nei campi `code`), nessun termine ritirato dal glossario, «Tocca a te» sempre con «:» e un
 * verbo, `nextStep.heading` mai una frase senza verbo nota.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { GENERATED_TEXT_FIELDS, INTERNAL_CODE, RETIRED_TERMS, TEXT_FIELDS, textProblems, withoutQuoted } from '../src/text/glossary.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
}, 240_000);
afterAll(async () => {
  await app?.close();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTS = ['/dashboard', '/systems', '/incidents?status=all&limit=100', '/actions?filter=all', '/tasks?filter=todo&limit=200', '/tasks?filter=waiting&limit=200', '/tasks?filter=done&limit=200', '/notifications', '/audit-trail?limit=100', '/vendors', '/oversight', '/audit/overview', '/wizard/sessions', '/modules'];
const DETAILS: [string, (id: string) => string][] = [
  ['/systems', (id) => `/systems/${id}`],
  ['/incidents?status=all&limit=100', (id) => `/incidents/${id}`],
  ['/actions?filter=all', (id) => `/actions/${id}`],
  ['/tasks?filter=todo&limit=200', (id) => `/tasks/${id}`],
  ['/vendors', (id) => `/vendors/${id}`],
];

/**
 * T-211: il controllo vale per i campi GENERATI (lista positiva `GENERATED_TEXT_FIELDS`) e, sulle rotte i cui oggetti
 * sono generati dal server, per `title`/`note` nei percorsi elencati qui. Le parti tra «…» sono testo delle persone.
 * Mai sui sotto-alberi dei registri (`history`) né sui campi scritti dalle persone.
 */
const GENERATED_PATHS: [RegExp, RegExp][] = [
  [/^\/tasks/, /^(?:\[\]|\.items\[\])?\.(?:title|note)$/],
  [/^\/notifications/, /^\.items\[\]\.title$/],
  [/^\/dashboard/, /^\.(?:workflows\[\]\.(?:title|note)|portfolio\[\]\.note)$/],
  [/^\/systems$/, /^\[\]\.note$/],
];
const REGISTER_SUBTREES = new Set(['history']);

function collect(v: unknown, path: string, out: { path: string; text: string }[], url = '') {
  if (Array.isArray(v)) v.forEach((x, i) => collect(x, `${path}[${i}]`, out, url));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (REGISTER_SUBTREES.has(k)) continue;
      const p = `${path}.${k}`;
      const generated = GENERATED_TEXT_FIELDS.has(k) || GENERATED_PATHS.some(([u, f]) => u.test(url) && f.test(p.replace(/\[\d+\]/g, '[]')));
      if (typeof x === 'string' && generated) out.push({ path: p, text: withoutQuoted(x) });
      else collect(x, p, out, url);
    }
  }
}

it('la lista positiva dei campi generati è dentro i campi di testo e non contiene campi scritti dalle persone', () => {
  for (const k of ['title', 'note', 'message', 'summary', 'rationale', 'name', 'description']) expect(GENERATED_TEXT_FIELDS.has(k), k).toBe(false);
  for (const k of GENERATED_TEXT_FIELDS) if (!['presentation', 'displayTitle'].includes(k)) expect(TEXT_FIELDS.has(k), k).toBe(true);
});

describe('testi alla fonte (generato su tutte le persone del seed)', () => {
  it('il glossario e il controllo dei testi riconoscono i casi noti', () => {
    expect(INTERNAL_CODE.test('Incidente INC-2026-001 · risposte sbagliate')).toBe(true);
    expect(INTERNAL_CODE.test('Rilievo del 12 dicembre')).toBe(false);
    expect(textProblems('Report al board · seduta').length).toBeGreaterThan(0);
    expect(textProblems('Tocca a te rivedere la bozza').length).toBeGreaterThan(0);
    expect(textProblems('Tocca a te: rivedi la bozza della relazione al vertice')).toEqual([]);
    expect(RETIRED_TERMS.length).toBeGreaterThan(5);
  });

  it('nessun codice interno, nessun termine ritirato, «Tocca a te:» con un verbo', async () => {
    const found = new Map<string, string>();
    for (const [who, userId] of Object.entries(USER)) {
      const bodies: [string, unknown][] = [];
      for (const url of LISTS) {
        const r = await call(app, 'GET', url, userId);
        if (r.status === 200) bodies.push([url, r.body]);
      }
      for (const [list, detail] of DETAILS) {
        const r = await call(app, 'GET', list, userId);
        if (r.status !== 200) continue;
        const rows = (Array.isArray(r.body) ? r.body : r.body?.items ?? []).filter((x: any) => UUID.test(x?.id ?? '')).slice(0, 6);
        for (const x of rows) {
          const d = await call(app, 'GET', detail(x.id), userId);
          if (d.status === 200) bodies.push([detail(':id'), d.body]);
        }
      }
      for (const [url, body] of bodies) {
        const texts: { path: string; text: string }[] = [];
        collect(body, '', texts, url);
        for (const t of texts) {
          for (const p of textProblems(t.text)) {
            const key = `${url} ${t.path.replace(/\[\d+\]/g, '[]')} — ${p}`;
            if (!found.has(key)) found.set(key, `${who}: «${t.text.slice(0, 120)}»`);
          }
        }
      }
    }
    const list = [...found].map(([k, v]) => `${k} (${v})`).sort();
    expect(list).toEqual([]);
  }, 600_000);
});

/* ------------------------------------------------------------------ Wizard e catalogo (giro 18, voce 15) */

/** Rimandi di legge: nel Wizard e nel catalogo stanno solo nei campi `reference`. */
const LEGAL_REF = /\b(?:art\.|artt\.|articol[oi]\b|[Aa]llegat[oi] [IVX]+|par\.|paragraf[oi]\b|d\.lgs\.|considerando\b)|\b\d+\(\d+\)/;
/** Nel catalogo il riepilogo dei requisiti (`summary`) è la sintesi giuridica collegata a `reference` (voce 19). */
const CATALOG_LEGAL_SUMMARY = new Set(['/catalog/requirements']);
/** Voce unica: il Wizard parla al plurale («ti avvisiamo»), mai in prima persona singolare. */
const SINGULAR_VOICE = /\b(?:Ti avviso io|[Mm]i fermo|[Hh]o avvisato|ti farò|salvo tutto|mi hai detto|[Hh]o letto|[Hh]o trovato|[Hh]o aggiunto|non l’ho seguita|l’ho segnalata|le ho prese|li tratto)\b/;
const WIZARD_TEXT_KEYS = new Set([
  ...TEXT_FIELDS,
  'text', 'headline', 'why', 'what', 'tomorrow', 'question', 'kindText', 'noteRule', 'categoryText', 'outcomeText', 'detail', 'ifYes', 'ifNo', 'yes', 'no',
  'gdprRoleText', 'phaseText', 'confirmEffect', 'notice', 'kindText', 'whatWouldChange', 'warnings', 'body', 'lastOutcomeText',
]);
/** Sotto-alberi scritti dalle persone (racconto, messaggi, note di lettura, rimandi) o dati grezzi: non si controllano. */
const PERSON_SUBTREES = new Set(['story', 'assistant', 'storyReads', 'returned', 'raw', 'answers', 'decisionRationale', 'closedReason', 'quote', 'note', 'versions', 'reference', 'references', 'title', 'rationale']);

function collectWizard(v: unknown, path: string, out: { path: string; text: string }[], key = '') {
  if (PERSON_SUBTREES.has(key)) return;
  if (typeof v === 'string') {
    if (WIZARD_TEXT_KEYS.has(key)) out.push({ path, text: v });
  } else if (Array.isArray(v)) v.forEach((x, i) => collectWizard(x, `${path}[${i}]`, out, typeof x === 'string' ? key : ''));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) collectWizard(x, `${path}.${k}`, out, k);
}

type Rows = Record<string, string[]>;
/** Risponde alle schede nell'ordine del server: le risposte date per scheda, altrimenti la prima voce di ogni riga visibile. */
async function drive(id: string, user: string, given: Record<string, Rows>, max = 40) {
  for (let i = 0; i < max; i++) {
    const s = (await call(app, 'GET', `/wizard/sessions/${id}`, user)).body;
    const card = s?.useCases?.find((u: any) => u.nextCard)?.nextCard;
    if (!card) return;
    let rows: Rows = given[card.id] ?? {};
    if (!given[card.id]) {
      for (const r of card.rows) {
        const vis = !r.visibleWhen || r.visibleWhen.some((c: Record<string, string | null>) => Object.entries(c).every(([rid, val]) => (val === null ? !rows[rid] : rows[rid]?.includes(val))));
        if (!vis) continue;
        rows[r.id] = r.input === 'date' ? ['2027-06-01'] : r.input === 'lines' ? ['Un solo lavoro'] : [r.options.find((o: any) => o.key !== 'non_so')?.key ?? r.options[0].key];
      }
    }
    const a = await call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId: card.id, rows });
    if (a.status !== 200) throw new Error(`${card.id}: ${JSON.stringify(a.body).slice(0, 300)}`);
  }
}

describe('testi del Wizard e del catalogo (giro 18)', () => {
  it('nessun codice, nessun termine ritirato, voce unica al plurale, rimandi di legge solo nei campi `reference`', async () => {
    const STA = { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] };
    const scenarios: { who: string; story: string; given: Record<string, Rows> }[] = [
      // punteggio ai clienti per offerte commerciali: minimo con esame (domande su credito, manipolazione, decisione)
      { who: USER.giulia, story: 'Un modulo che dà ai reclami dei clienti un punteggio di priorità per decidere chi richiamare e a chi offrire uno sconto.', given: { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['clienti'] }, 'Q-PRH-01': { risposta: ['nessuna'] }, 'Q-PER-02': { risposta: ['punteggio'] }, 'Q-PER-03': { risposta: ['commerciale'] } } },
      // selezione del personale: alto rischio
      { who: USER.marco, story: 'Un programma che legge i CV dei candidati e assegna un punteggio per decidere chi chiamare al colloquio.', given: { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['candidati'] }, 'Q-PRH-01': { risposta: ['nessuna'] }, 'Q-PER-02': { risposta: ['punteggio'] }, 'Q-PER-03': { risposta: ['lavoro_selezione'] } } },
      // emozioni dei dipendenti: possibile uso vietato
      { who: USER.sara, story: 'Un sistema che dal tono di voce degli operatori del call center misura quanto sono stressati durante le chiamate.', given: { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['dipendenti'] }, 'Q-PRH-01': { risposta: ['f'] } } },
      // altre persone e prestazioni
      { who: USER.giulia, story: 'Un assistente che risponde alle domande di chi chiede un contributo e segnala le pratiche da controllare.', given: { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['altre'] }, 'Q-PRH-01': { risposta: ['nessuna'] }, 'Q-PER-02': { risposta: ['segnalazione'] }, 'Q-PER-03': { risposta: ['prestazioni'] } } },
    ];
    const ids: string[] = [];
    for (const sc of scenarios) {
      const c = await call(app, 'POST', '/wizard/sessions', sc.who, {});
      expect(c.status, JSON.stringify(c.body)).toBe(201);
      const id = c.body.id;
      await call(app, 'PUT', `/wizard/sessions/${id}/story`, sc.who, { text: sc.story, title: 'Progetto di prova' });
      await drive(id, sc.who, sc.given);
      await call(app, 'POST', `/wizard/sessions/${id}/submit`, sc.who, { declaration: true });
      ids.push(id);
    }
    // esiti dell'esame (voci 21, 22, 28): rimando e chiusura della prima, conferma della seconda
    const read = (id: string, story: string) => call(app, 'POST', `/wizard/sessions/${id}/story-read`, USER.laura, { note: 'Racconto letto, persone e finalità verificate', quote: story.split(' ').slice(0, 6).join(' ') });
    expect((await read(ids[0], scenarios[0].story)).status).toBe(200);
    const ret = await call(app, 'POST', `/wizard/sessions/${ids[0]}/return`, USER.laura, { cardId: 'Q-PER-03', quote: '', note: 'Rivedi a che cosa serve il punteggio.' });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect((await call(app, 'POST', `/wizard/sessions/${ids[0]}/close`, USER.laura, { rationale: 'Progetto sostituito da uno nuovo, chiuso su richiesta.' })).status).toBe(200);
    const closed = (await call(app, 'GET', `/wizard/sessions/${ids[0]}`, USER.giulia)).body;
    expect(closed.closure).toMatchObject({ kind: 'closed_without_submit', byName: 'Laura Conti', byAuthor: false, reason: 'Progetto sostituito da uno nuovo, chiuso su richiesta.' });
    expect((await read(ids[1], scenarios[1].story)).status).toBe(200);
    const second = (await call(app, 'GET', `/wizard/sessions/${ids[1]}`, USER.marco)).body;
    expect((await call(app, 'POST', `/tasks/${second.review.taskId}/decision`, USER.laura, { action: 'approve', rationale: 'Racconto e risposte coerenti: alto rischio confermato.' })).status).toBe(200);
    const notes = (who: string) => call(app, 'GET', '/notifications', who).then((r) => (r.body?.items ?? r.body ?? []) as any[]);
    const giulia = await notes(USER.giulia);
    const marco = await notes(USER.marco);
    expect(giulia.find((n) => n.event === 'wizard.returned')).toMatchObject({ link: { kind: 'wizard_session', id: ids[0] } });
    expect(giulia.find((n) => n.event === 'wizard.session_closed_by_other')?.body).toContain('Progetto sostituito');
    expect(marco.find((n) => n.event === 'wizard.review_confirmed')).toMatchObject({ link: { kind: 'wizard_session', id: ids[1] } });
    const found = new Map<string, string>();
    const check = (url: string, who: string, body: unknown) => {
      const texts: { path: string; text: string }[] = [];
      collectWizard(body, '', texts);
      for (const t of texts) {
        const problems = [...textProblems(t.text)];
        if (LEGAL_REF.test(t.text) && !(CATALOG_LEGAL_SUMMARY.has(url) && t.path.endsWith('.summary'))) problems.push('rimando di legge fuori da `reference`');
        if (SINGULAR_VOICE.test(t.text)) problems.push('prima persona singolare');
        for (const p of problems) {
          const key = `${url} ${t.path.replace(/\[\d+\]/g, '[]')} — ${p}`;
          if (!found.has(key)) found.set(key, `${who}: «${t.text.slice(0, 140)}»`);
        }
      }
    };
    for (const [who, userId] of Object.entries(USER)) {
      for (const url of ['/wizard/sessions', '/wizard/reviews?status=all', '/catalog/requirements', '/catalog/profile-facts', '/notifications']) {
        const r = await call(app, 'GET', url, userId);
        if (r.status === 200) check(url, who, r.body);
      }
      const mine = (await call(app, 'GET', '/wizard/sessions', userId)).body?.items ?? [];
      const reviews = (await call(app, 'GET', '/wizard/reviews?status=all', userId)).body?.items ?? [];
      const sids = new Set<string>([...mine.map((x: any) => x.id), ...reviews.map((x: any) => x.sessionId), ...ids]);
      for (const sid of sids) {
        for (const url of [`/wizard/sessions/${sid}`, `/wizard/sessions/${sid}/exam`]) {
          const r = await call(app, 'GET', url, userId);
          if (r.status === 200) check(url.replace(sid, ':id'), who, r.body);
        }
      }
    }
    const bank = await call(app, 'GET', '/catalog/wizard-bank', USER.laura);
    if (bank.status === 200) check('/catalog/wizard-bank', 'laura', { cards: bank.body?.bank?.cards ?? [] });
    const list = [...found].map(([k, v]) => `${k} (${v})`).sort();
    expect(list).toEqual([]);
  }, 600_000);
});
