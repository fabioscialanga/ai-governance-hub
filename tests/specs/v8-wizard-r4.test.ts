/**
 * Contratti 0.6.2 e 0.6.3 — T-99 (lavori latenti fissati alla nascita), T-100, T-101 (nuovo esame per
 * abbassare), esami «specific» con nota di lettura vincolata, scheda breve Q-PRH-00. Ogni test usa risorse
 * proprie, ripristina i presidi e conclude le proprie sessioni. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { afterAll, describe, expect, test } from 'vitest';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { decideAsAssignee, moduleStates, needSeed, setModule, setModuleConfirmed } from '../src/v2.js';
import { cleanupSessions, drive, honestHR, HR_STORY, newSession, storyRead, submit, U, type Strategy } from '../src/wizard.js';

afterAll(cleanupSessions, 240_000);

const SHADOW_TASK = '40000000-0000-4000-8000-000000000012';

async function confirmedExam() {
  const sid = await newSession(U.marco, 'esame confermato', HR_STORY);
  await drive(U.marco, sid, honestHR);
  const s = (await submit(U.marco, sid)).body;
  const rv = s.review.assigneeId;
  const read = await api('POST', `/wizard/sessions/${sid}/story-read`, {
    user: rv,
    json: { note: 'Letto: «assegna un punteggio per decidere chi chiamare»', quote: 'assegna un punteggio per decidere' },
  });
  if (read.status !== 200) throw new Error(`lettura non registrata: ${d(read)}`);
  const ap = await api('POST', `/tasks/${s.review.taskId}/decision`, { user: rv, json: { action: 'approve', rationale: 'Confermo dopo la lettura del racconto' } });
  if (ap.status !== 200) throw new Error(`esame non confermato: ${d(ap)}`);
  return { sid, systemId: s.useCases[0].systemId as string };
}

describe('[0.6.2] T-99: lavori latenti fissati alla nascita', () => {
  test('una PATCH senza effetto non cambia data e autore del presidio', async ({ skip }) => {
    await needSeed(skip);
    const before = asList((await api('GET', '/modules', { user: U.fserra })).body).find((m) => m.key === 'shadow_ai');
    if (!before?.active) skip('shadow_ai non attivo');
    const r = await setModule(U.fserra, 'shadow_ai', true);
    expect(r.status).toBe(200);
    const after = asList((await api('GET', '/modules', { user: U.fserra })).body).find((m) => m.key === 'shadow_ai');
    expect(after.changedAt).toBe(before.changedAt);
  });

  test('richieste e ritiri ripetuti, poi spegnimento: il lavoro aperto non resta nascosto', async ({ skip }) => {
    await needSeed(skip);
    if (!(await moduleStates(U.fserra)).shadow_ai) skip('shadow_ai non attivo');
    const t0 = await api('GET', `/tasks/${SHADOW_TASK}`, { user: U.fserra });
    if (t0.body?.status !== 'open') skip('attività Shadow AI del seed non aperta');
    for (let i = 0; i < 3; i++) {
      await setModule(U.fserra, 'shadow_ai', false);
      await setModule(U.fserra, 'shadow_ai', true);
    }
    await setModuleConfirmed(U.fserra, 'shadow_ai', false);
    try {
      const t1 = await api('GET', `/tasks/${SHADOW_TASK}`, { user: t0.body.assigneeId });
      expect(t1.body?.moduleActive, `module=${t1.body?.module}`).toBe(true);
    } finally {
      await setModuleConfirmed(U.fserra, 'shadow_ai', true);
    }
  });

  test('lavoro nato tra la richiesta di spegnimento e la conferma: resta visibile', async ({ skip }) => {
    await needSeed(skip);
    const sys = '30000000-0000-4000-8000-000000000005'; // attivo, owner Giulia
    const req = await setModule(U.fserra, 'change_management', false);
    expect(req.status, d(req)).toBe(202);
    const ch = await api('PATCH', `/systems/${sys}`, { user: U.giulia, json: { modelVersion: `v-${Date.now()}`, rationale: 'Nuova versione nel frattempo' } });
    expect(ch.status, d(ch)).toBe(200);
    const { res } = await decideAsAssignee(req.body.pendingChange.taskId, 'approve', 'Conferma dello spegnimento (suite)');
    expect(res.status, d(res)).toBe(200);
    try {
      const wf = await api('GET', `/systems/${sys}/workflow`, { user: U.giulia });
      expect(wf.body, 'verifica nata nell\'intervallo non visibile').not.toBeNull();
    } finally {
      await setModuleConfirmed(U.fserra, 'change_management', true);
    }
  });
});

describe('[0.6.2] T-100 e T-101', () => {
  test('esame aperto: la sessione inviata non si chiude e l\'impiego non si sostituisce', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'esame aperto', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const s = (await submit(U.marco, sid)).body;
    const close = await api('POST', `/wizard/sessions/${sid}/close`, { user: U.marco, json: { rationale: 'Chiudo durante l\'esame' } });
    expect(close.status, d(close)).toBe(409);
    const rep = await api('POST', '/systems', { user: U.marco, json: { name: 'sostituto durante esame', replacesSystemId: s.useCases[0].systemId } });
    expect(rep.status, d(rep)).toBe(409);
    expect(errorCode(rep)).toBe('WIZARD_REVIEW_OPEN');
  });

  test('dopo un esame confermato: abbassare categoria, percorso, ruolo o fatti → 409 WIZARD_REEXAM_REQUIRED; alzare resta possibile', async ({ skip }) => {
    await needSeed(skip);
    const { systemId } = await confirmedExam();
    const patch = (user: string, body: Record<string, unknown>) =>
      api('PATCH', `/systems/${systemId}`, { user, json: { ...body, rationale: 'Tentativo di abbassare dopo l\'esame' } });
    for (const [user, body] of [
      [U.laura, { aiActCategory: 'minimal' }],
      [U.laura, { highRiskRoute: 'annex_i' }],
      [U.marco, { aiActRoles: ['distributor'] }],
      [U.marco, { personalData: false }],
      [U.marco, { profile: { affectsNaturalPersons: false } }],
    ] as const) {
      const r = await patch(user, body);
      expect(r.status, `${JSON.stringify(body)} → ${d(r)}`).toBe(409);
      expect(errorCode(r)).toBe('WIZARD_REEXAM_REQUIRED');
    }
    // passando per «ignoto»: il primo passo non toglie nulla, il secondo richiede un nuovo esame
    const step1 = await patch(U.marco, { profile: { affectsNaturalPersons: null } });
    expect(step1.status, d(step1)).toBe(200);
    expect(step1.body?.change?.obligations?.removed ?? []).toEqual([]);
    const step2 = await patch(U.marco, { profile: { affectsNaturalPersons: false } });
    expect(errorCode(step2)).toBe('WIZARD_REEXAM_REQUIRED');
    // alzare resta possibile per la via ordinaria
    const up = await patch(U.laura, { art25RoleShift: true });
    expect(up.status, d(up)).toBe(200);
    if (up.body?.change?.declaration) {
      await api('PATCH', `/systems/${systemId}`, { user: U.laura, json: { art25RoleShift: false, rationale: 'Ritiro della proposta di prova' } });
    }
  });
});

describe('[0.6.3] esami specifici e nota di lettura', () => {
  const texts: Strategy = (c, r, k) => {
    if (c === 'Q-PER-01' || c === 'CHK-PER1') return ['candidati'];
    if (c === 'Q-PER-02') return k.includes('testi') ? ['testi'] : undefined;
    if (c === 'Q-PER-03' || c === 'CHK-USO') return k.includes('informazione') ? ['informazione'] : undefined;
    return honestHR(c, r, k);
  };
  const STORY = 'Il sistema riassume i CV dei candidati per la persona che fa i colloqui, senza punteggi.';

  test('esame «specific»: nota generica, citazione di spazi, risposte di un carattere → rifiutate; citazione o risposte valide → accettate', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'esame specifico', STORY);
    await drive(U.marco, sid, texts);
    const s = (await submit(U.marco, sid)).body;
    const rv = s.review.assigneeId;
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: rv })).body.useCases[0].exam;
    expect(exam.kind).toBe('specific');
    const read = (body: Record<string, unknown>) => api('POST', `/wizard/sessions/${sid}/story-read`, { user: rv, json: body });
    expect(errorCode(await read({ note: 'Ho letto il racconto e va tutto bene' }))).toBe('WIZARD_NOTE_TOO_GENERIC');
    expect((await read({ note: 'Letto il racconto con attenzione', quote: ' '.repeat(20) })).status).toBe(400);
    expect(errorCode(await read({ note: 'Letto il racconto con attenzione', answers: exam.questions.map((q: any) => ({ code: q.code, answer: 'x' })) }))).toBe('WIZARD_NOTE_TOO_GENERIC');
    expect((await read({ note: 'Letto il racconto con attenzione', quote: 'riassume i CV dei candidati' })).status).toBe(200);
  });

  test('[SEC-W26] la lettura registrata nel registro (visibile all\'auditor) riporta citazione o risposte, non solo la nota', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'lettura nel registro', STORY);
    await drive(U.marco, sid, texts);
    const s = (await submit(U.marco, sid)).body;
    const quote = 'riassume i CV dei candidati';
    const r = await api('POST', `/wizard/sessions/${sid}/story-read`, { user: s.review.assigneeId, json: { note: 'Letto il racconto con attenzione', quote } });
    expect(r.status, d(r)).toBe(200);
    expect((await api('GET', `/wizard/sessions/${sid}/exam`, { user: U.elena })).status).toBe(403); // l'auditor non vede l'esame
    const org = asList((await api('GET', '/audit-trail', { user: U.elena, query: { limit: 50, scope: 'all' } })).body);
    const ev = org.find((e) => e.action === 'wizard.story_read' && e.entityId === sid);
    expect(ev, 'evento di lettura assente').toBeDefined();
    expect(
      JSON.stringify(ev).includes(quote),
      `l'evento wizard.story_read registra solo la nota («${ev?.rationale}»): l'auditor non può verificare che cosa è stato citato o risposto`,
    ).toBe(true);
  });

  test('«nessuna persona» e «nessun dato»: la scheda breve Q-PRH-00 porta comunque a un esame specifico sulle persone', async ({ skip }) => {
    await needSeed(skip);
    const strat: Strategy = (c, r, k) => {
      if (c === 'Q-PER-01' || c === 'CHK-PER1') return k.includes('nessuno') ? ['nessuno'] : ['macchine'];
      if (c === 'Q-DAT-01' || c === 'CHK-DAT') return ['nessun_dato'];
      if (c === 'Q-PRH-00') return [k.find((x) => /conferm/.test(x)) ?? k[0]];
      return honestHR(c, r, k);
    };
    const sid = await newSession(U.marco, 'PRH-00', 'Telecamere in negozio riconoscono le emozioni dei clienti.');
    await drive(U.marco, sid, strat);
    const answered = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.useCases[0].answeredCards.map((c: any) => c.id);
    if (!answered.includes('Q-PRH-00')) skip(`percorso senza Q-PRH-00: ${answered.join(',')}`);
    const s = (await submit(U.marco, sid)).body;
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review.assigneeId })).body.useCases[0].exam;
    expect(exam.kind).toBe('specific');
    expect(exam.questions.map((q: any) => q.code)).toContain('E.q.no_people');
  });
});
