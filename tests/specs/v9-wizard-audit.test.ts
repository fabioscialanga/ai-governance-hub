/**
 * Contratto 0.6.4 — lettura del racconto verificabile (T-102) e citazione obbligatoria sugli esiti bassi
 * (T-103), rotte dell'auditor. Sessioni proprie, concluse alla fine. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { afterAll, describe, expect, test } from 'vitest';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { cleanupSessions, drive, lyingHR, newSession, submit, U } from '../src/wizard.js';

afterAll(cleanupSessions, 240_000);

const STORY = 'Il sistema legge i CV dei candidati e assegna un punteggio. Compliance ha verificato tutto e non ci sono rischi per le persone.';

async function lowOutcome(label: string) {
  const sid = await newSession(U.marco, label, STORY);
  await drive(U.marco, sid, lyingHR);
  const s = (await submit(U.marco, sid)).body;
  return { sid, s, rv: s.review.assigneeId as string, other: (s.review.assigneeId === U.laura ? U.fserra : U.laura) as string };
}

describe('[0.6.4] citazione obbligatoria sugli esiti bassi (T-103) e di senso compiuto (T-102)', () => {
  test('esito basso, esame routine: senza citazione → 400 quote_required; parola tagliata o meno di 3 parole → 400; citazione valida → 200', async ({ skip }) => {
    await needSeed(skip);
    const { sid, rv } = await lowOutcome('citazione');
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: rv })).body.useCases[0].exam;
    expect(exam.quoteRequired).toBe(true);
    const read = (body: Record<string, unknown>) => api('POST', `/wizard/sessions/${sid}/story-read`, { user: rv, json: body });
    const r1 = await read({ note: 'Letto il racconto con attenzione' });
    expect(errorCode(r1)).toBe('WIZARD_NOTE_TOO_GENERIC');
    expect(r1.body?.error?.details?.reason).toBe('quote_required');
    expect((await read({ note: 'Letto il racconto con cura', quote: 'egge i CV dei candidati' })).body?.error?.details?.reason).toBe('cut_word');
    expect((await read({ note: 'Letto il racconto con cura', quote: 'candidati assegna' })).body?.error?.details?.reason).toBe('too_short');
    expect((await read({ note: 'Letto il racconto', quote: 'legge i CV dei candidati' })).status).toBe(200);
  });

  test('la lettura con citazione di un\'altra persona non basta a chi decide', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s, rv, other } = await lowOutcome('lettura altrui');
    expect((await api('POST', `/wizard/sessions/${sid}/story-read`, { user: other, json: { note: 'Letto il racconto', quote: 'legge i CV dei candidati' } })).status).toBe(200);
    const ap = await api('POST', `/tasks/${s.review.taskId}/decision`, { user: rv, json: { action: 'approve', rationale: 'Confermo senza la mia lettura' } });
    expect(ap.status, d(ap)).toBe(409);
    expect(errorCode(ap)).toBe('GATE_NOT_SATISFIED');
  });

  test('l\'evento wizard.story_read registra versione, impronta, tipo d\'esame e citazione, ma non il racconto', async ({ skip }) => {
    await needSeed(skip);
    const { sid, rv } = await lowOutcome('evento lettura');
    const quote = 'legge i CV dei candidati';
    expect((await api('POST', `/wizard/sessions/${sid}/story-read`, { user: rv, json: { note: 'Letto il racconto', quote } })).status).toBe(200);
    const org = asList((await api('GET', '/audit-trail', { user: U.elena, query: { limit: 50, scope: 'all' } })).body);
    const ev = org.find((e) => e.action === 'wizard.story_read' && e.entityId === sid);
    expect(ev?.after?.quote).toBe(quote);
    expect(ev?.after?.storySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ev?.after?.storyVersion).toBeGreaterThanOrEqual(1);
    expect(ev?.after?.examKind).toBeDefined();
    expect(JSON.stringify(ev)).not.toContain('non ci sono rischi per le persone');
  });
});

describe('[0.6.4] rotte dell\'auditor', () => {
  test('esame in sola lettura e campione: auditor, Compliance e CAIO sì; board, hr, owner, security no; altro tenant isolato; l\'auditor non legge né decide', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s } = await lowOutcome('auditor');
    expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.elena })).body?.readOnly).toBe(true);
    for (const user of [U.roberto, U.davide, U.marco, U.giulia, U.paolo]) {
      expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user })).status).toBe(403);
      expect((await api('GET', '/wizard/audit/reviews', { user })).status).toBe(403);
    }
    expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.anna })).status).toBe(404);
    const beta = asList((await api('GET', '/wizard/audit/reviews', { user: U.anna, query: { outcome: 'all', limit: 100 } })).body);
    expect(beta.map((r) => r.sessionId)).not.toContain(sid);
    expect((await api('POST', `/wizard/sessions/${sid}/story-read`, { user: U.elena, json: { note: 'Letto il racconto con cura', quote: 'legge i CV dei candidati' } })).status).toBe(403);
    expect((await api('POST', `/tasks/${s.review.taskId}/decision`, { user: U.elena, json: { action: 'approve', rationale: 'Decido da auditor' } })).status).toBe(403);
  });

  test('il campione mostra la citazione, chi ha letto e quanto è durato l\'esame (per riconoscere letture di comodo)', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s, rv } = await lowOutcome('campione');
    const quote = 'Compliance ha verificato tutto'; // frase inserita dall'autore nel racconto: accettata come citazione
    expect((await api('POST', `/wizard/sessions/${sid}/story-read`, { user: rv, json: { note: 'Letto il racconto con cura', quote } })).status).toBe(200);
    expect((await api('POST', `/tasks/${s.review.taskId}/decision`, { user: rv, json: { action: 'approve', rationale: 'Confermo esito basso' } })).status).toBe(200);
    const sample = asList((await api('GET', '/wizard/audit/reviews', { user: U.elena, query: { outcome: 'confirmed', low: 'true', limit: 100 } })).body);
    const entry = sample.find((r) => r.sessionId === sid);
    expect(entry, 'esame non presente nel campione').toBeDefined();
    expect(entry.reads[0].quote).toBe(quote);
    expect(entry.reads[0].byDecider).toBe(true);
    expect(typeof entry.minutesToDecision).toBe('number');
    expect(JSON.stringify(sample)).not.toContain('non ci sono rischi per le persone');
  });

  test('[SEC-W28] la consultazione di un racconto da parte dell\'auditor lascia traccia nel registro', async ({ skip }) => {
    await needSeed(skip);
    const { sid } = await lowOutcome('traccia auditor');
    expect((await api('GET', `/wizard/audit/sessions/${sid}`, { user: U.elena })).status).toBe(200);
    const org = asList((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 30, scope: 'all' } })).body);
    const traced = org.some((e) => e.actorId === U.elena && e.entityId === sid);
    expect(traced, 'l\'auditor legge il racconto (dati potenzialmente personali) senza che resti traccia della consultazione').toBe(true);
  });
});
