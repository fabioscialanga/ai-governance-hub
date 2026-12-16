/**
 * Fase 10 — contratto 0.6.5 (mai verificato prima in modo indipendente): consultazioni del racconto registrate
 * (T-105, SEC-W28) e segnali del campione calcolati dal server (T-104). Sessioni proprie, concluse alla fine.
 */
import { afterAll, describe, expect, test } from 'vitest';
import { api, asList, describe as d } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { cleanupSessions, drive, lyingHR, newSession, submit, U } from '../src/wizard.js';

afterAll(cleanupSessions, 240_000);

const MARK = 'TESTO-PRIVATO-DEL-RACCONTO';
const STORY = `Il sistema legge i CV dei candidati e assegna un punteggio. ${MARK} riguarda la candidata Anna Verdi.`;

async function submitted(label: string) {
  const sid = await newSession(U.marco, label, STORY);
  await drive(U.marco, sid, lyingHR);
  const s = (await submit(U.marco, sid)).body;
  const rv = s.review.assigneeId as string;
  return { sid, s, rv, other: (rv === U.laura ? U.fserra : U.laura) as string };
}

/** Eventi del registro dell'organizzazione su un'entità (prime pagine, i più recenti per primi). */
async function eventsOn(entityId: string): Promise<any[]> {
  const out: any[] = [];
  let before: string | undefined;
  for (let i = 0; i < 5; i++) {
    const r = await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 100, scope: 'all', before } });
    out.push(...asList(r.body));
    before = r.body?.nextBefore ?? r.headers.get('x-next-cursor') ?? undefined;
    if (!before) break;
  }
  return out.filter((e) => e.entityId === entityId);
}

describe('[0.6.5] AB.1 consultazioni del racconto nel registro', () => {
  test('[SEC-W28] ogni apertura della vista dell\'auditor scrive wizard.audit_viewed, senza il testo del racconto', async ({ skip }) => {
    await needSeed(skip);
    const { sid } = await submitted('audit viewed');
    for (let i = 0; i < 2; i++) expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.elena })).status).toBe(200);
    const ev = (await eventsOn(sid)).filter((e) => e.action === 'wizard.audit_viewed' && e.actorId === U.elena);
    expect(ev).toHaveLength(2);
    expect(ev[0].after?.via).toBe('audit');
    expect(ev[0].after?.readOnly).toBe(true);
    expect(JSON.stringify(ev)).not.toContain(MARK);
  });

  test('wizard.exam_viewed per chi apre un esame non suo; nessun evento per l\'assegnatario, per i 403 e per l\'altro tenant', async ({ skip }) => {
    await needSeed(skip);
    const { sid, rv, other } = await submitted('exam viewed');
    expect((await api('GET', `/wizard/sessions/${sid}/exam`, { user: rv })).status).toBe(200);
    expect((await api('GET', `/wizard/sessions/${sid}/exam`, { user: other })).status).toBe(200);
    expect((await api('GET', `/wizard/sessions/${sid}/exam`, { user: U.roberto })).status).toBe(403);
    expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.roberto })).status).toBe(403);
    expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.anna })).status).toBe(404);
    const ev = (await eventsOn(sid)).filter((e) => ['wizard.exam_viewed', 'wizard.audit_viewed'].includes(e.action));
    expect(ev.map((e) => [e.action, e.actorId])).toEqual([['wizard.exam_viewed', other]]);
    expect(ev[0].after?.via).toBe('exam');
    expect(JSON.stringify(ev)).not.toContain(MARK);
  });

  test('[DIFETTO T-111] il racconto letto da Compliance o dal CAIO con GET /wizard/sessions/:id deve lasciare traccia', async ({ skip }) => {
    await needSeed(skip);
    const { sid, other } = await submitted('lettura senza traccia');
    const r = await api('GET', `/wizard/sessions/${sid}`, { user: other });
    expect(r.status).toBe(200);
    const leaked = JSON.stringify(r.body).includes(MARK);
    const ev = (await eventsOn(sid)).filter((e) => e.actorId === other && /viewed|consult/.test(e.action));
    expect(!leaked || ev.length > 0, `${other} legge il racconto (dati personali) dalla vista della sessione senza alcun evento di consultazione`).toBe(true);
  });
});

describe('[0.6.5] AB.2 segnali del campione calcolati dal server', () => {
  test('esame deciso in fretta con nota breve: fast_decision e short_note; flagged filtra prima della paginazione', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s, rv } = await submitted('segnali');
    expect((await api('POST', `/wizard/sessions/${sid}/story-read`, { user: rv, json: { note: 'Letto il racconto', quote: 'legge i CV dei candidati' } })).status).toBe(200);
    expect((await api('POST', `/tasks/${s.review.taskId}/decision`, { user: rv, json: { action: 'approve', rationale: 'Confermo esito basso' } })).status).toBe(200);
    const all = await api('GET', '/wizard/audit/reviews', { user: U.elena, query: { outcome: 'all', limit: 100 } });
    const entry = asList(all.body).find((x) => x.sessionId === sid);
    expect(entry, d(all)).toBeDefined();
    const codes = entry.signals.map((x: any) => x.code);
    expect(codes).toContain('fast_decision');
    expect(codes).toContain('short_note');
    expect(entry.signals.every((x: any) => typeof x.text === 'string' && x.text.length > 0)).toBe(true);
    const flagged = await api('GET', '/wizard/audit/reviews', { user: U.elena, query: { outcome: 'all', flagged: 'true', limit: 1 } });
    expect(Number(flagged.headers.get('x-total-count'))).toBeGreaterThanOrEqual(1);
    expect(asList(flagged.body).every((x) => x.signals.length > 0)).toBe(true);
    const clean = asList((await api('GET', '/wizard/audit/reviews', { user: U.elena, query: { outcome: 'all', flagged: 'false', limit: 100 } })).body);
    expect(clean.map((x) => x.sessionId)).not.toContain(sid);
    expect(clean.every((x) => x.signals.length === 0)).toBe(true);
    // i segnali non si chiedono né si impongono dal client
    expect((await api('GET', '/wizard/audit/reviews', { user: U.elena, query: { signals: 'none' } })).status).toBe(400);
  });
});
