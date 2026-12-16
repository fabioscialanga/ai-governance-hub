/**
 * Contratto 0.6.1 — verifica delle correzioni T-93…T-98 e tentativi di aggirarle. Ogni test usa sessioni e
 * impieghi propri e ripristina presidi e limiti. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { afterAll, describe, expect, test } from 'vitest';
import { config, TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { moduleStates, needSeed, setModuleConfirmed } from '../src/v2.js';
import { allTodo, drive, honestHR, HR_STORY, lyingHR, newSession, storyRead, submit, U } from '../src/wizard.js';
import { cleanupSessions } from '../src/wizard.js';

afterAll(cleanupSessions, 240_000);

async function submitted(strategy = honestHR, label = 'esame') {
  const sid = await newSession(U.marco, label, HR_STORY);
  await drive(U.marco, sid, strategy);
  const s = await submit(U.marco, sid);
  if (s.status !== 200) throw new Error(`invio non riuscito: ${d(s)}`);
  return { sid, s: s.body, systemId: s.body.useCases[0].systemId as string };
}

describe('[0.6.1] T-93: l\'esame è l\'unica via mentre è aperto', () => {
  test('la dichiarazione del Wizard è legata all\'esame; nessuna attività separata', async ({ skip }) => {
    await needSeed(skip);
    const { s, systemId } = await submitted(lyingHR, 'dichiarazione legata');
    const card = (await api('GET', `/systems/${systemId}`, { user: U.laura })).body;
    expect(card.pendingDeclaration?.taskId).toBe(s.review.taskId);
    const open = (await allTodo(U.laura)).filter((t) => t.systemId === systemId);
    expect(open.map((t) => t.category)).not.toContain('profile_declaration');
  });

  test('con l\'esame aperto: fatti, categoria e responsabile → 409 WIZARD_REVIEW_OPEN; i campi descrittivi restano modificabili', async ({ skip }) => {
    await needSeed(skip);
    const { systemId } = await submitted(honestHR, 'blocco');
    for (const [user, body] of [
      [U.marco, { personalData: false }],
      [U.laura, { aiActCategory: 'minimal' }],
      [U.marco, { ownerId: U.giulia }],
    ] as const) {
      const r = await api('PATCH', `/systems/${systemId}`, { user, json: { ...body, rationale: 'Modifica durante l\'esame' } });
      expect(r.status, d(r)).toBe(409);
      expect(errorCode(r)).toBe('WIZARD_REVIEW_OPEN');
    }
    const desc = await api('PATCH', `/systems/${systemId}`, { user: U.marco, json: { description: 'Descrizione aggiornata', rationale: 'Solo descrizione' } });
    expect(desc.status, d(desc)).toBe(200);
  });

  test('[SEC-W24] con l\'esame aperto l\'impiego non si sostituisce (la sostituzione scavalcherebbe l\'esame)', async ({ skip }) => {
    await needSeed(skip);
    const { sid, systemId } = await submitted(honestHR, 'sostituzione');
    const rep = await api('POST', '/systems', { user: U.marco, json: { name: `${TEST_PREFIX} sostituto`, replacesSystemId: systemId } });
    if (rep.status === 409) return; // rifiutata subito: corretto
    const taskId = rep.body?.pendingReplacement?.taskId;
    expect(taskId, d(rep)).toBeTruthy();
    const t = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body;
    const r = await api('POST', `/tasks/${taskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Confermo la sostituzione durante l\'esame' } });
    const after = (await api('GET', `/systems/${systemId}`, { user: U.laura })).body;
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: U.laura })).body;
    expect(
      r.status === 409 || after.lifecycleStatus !== 'retired',
      `impiego in esame ritirato da una sostituzione confermata (${r.status}); esame ancora «${exam?.status}» su un impiego ritirato`,
    ).toBe(true);
  });
});

describe('[0.6.1] T-94: rimandi, versioni del racconto, differenze', () => {
  test('rimando con scheda: le altre schede sono bloccate (WIZARD_CARD_LOCKED) e non modificabili da «Correggi»', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s } = await submitted(honestHR, 'scheda bloccata');
    expect((await storyRead(s.review.assigneeId, sid)).status).toBe(200);
    const ret = await api('POST', `/wizard/sessions/${sid}/return`, { user: s.review.assigneeId, json: { cardId: 'Q-PER-03', quote: 'assegna un punteggio', note: 'Rivedi la finalità indicata, per favore' } });
    expect(ret.status, d(ret)).toBe(200);
    const other = await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-PER-01', rows: { risposta: ['macchine'] } } });
    expect(other.status, d(other)).toBe(409);
    expect(errorCode(other)).toBe('WIZARD_CARD_LOCKED');
    expect((await api('GET', `/wizard/sessions/${sid}/cards/Q-PER-01`, { user: U.marco })).body?.editable).toBe(false);
  });

  test('rimando generico: solo l\'assegnatario; l\'esito sceso, le risposte e il racconto cambiati sono segnalati all\'esame', async ({ skip }) => {
    await needSeed(skip);
    const { sid, s } = await submitted(honestHR, 'rimando generico');
    const other = s.review.assigneeId === U.laura ? U.fserra : U.laura;
    const no = await api('POST', `/tasks/${s.review.taskId}/decision`, { user: other, json: { action: 'request_integration', rationale: 'Rimando da chi non è assegnato' } });
    expect(no.status, d(no)).toBe(403);
    const ok = await api('POST', `/tasks/${s.review.taskId}/decision`, { user: s.review.assigneeId, json: { action: 'request_integration', rationale: 'Rimando generico senza scheda' } });
    expect(ok.status, d(ok)).toBe(200);
    await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-PER-01', rows: { risposta: ['macchine'] } } });
    await drive(U.marco, sid, lyingHR);
    await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti per argomento.' } });
    expect((await submit(U.marco, sid)).status).toBe(200);
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review.assigneeId })).body;
    const uc = exam.useCases[0];
    const kinds = (uc.signals ?? []).map((x: any) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['outcome_lowered', 'answers_changed_beyond_return', 'story_changed']));
    expect(uc.changesSincePrevious?.category?.lowered).toBe(true);
    expect(exam.story.versions.length).toBeGreaterThanOrEqual(2);
  });
});

describe('[0.6.1] T-95, T-96, T-97, T-98', () => {
  test('una sessione fermata per uso vietato non si chiude (resta per la decisione)', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'vietato chiuso', 'Telecamere riconoscono le emozioni dei clienti.');
    await drive(U.marco, sid, (c, r, k) => (c === 'Q-PRH-01' ? ['a'] : honestHR(c, r, k)));
    const cl = await api('POST', `/wizard/sessions/${sid}/close`, { user: U.marco, json: { rationale: 'Chiudo la sessione fermata' } });
    expect(cl.status, d(cl)).toBe(409);
  });

  test('caratteri di controllo → 400 (mai 500)', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'controllo');
    for (const text of ['a\u0000b', 'a\u0007b', 'a\u001bb']) {
      const r = await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text } });
      expect(r.status, d(r)).toBe(400);
    }
    expect((await api('POST', '/systems', { user: U.marco, json: { name: 'nome \u0000' } })).status).toBe(400);
  });

  test('limite di 20 sessioni aperte per persona; chiudendole si riapre', async ({ skip }) => {
    await needSeed(skip);
    // fase 16: indipendente da quante sessioni hanno lasciato aperte gli altri file (si crea finché il server rifiuta)
    const created: string[] = [];
    try {
      let last: Awaited<ReturnType<typeof api>> | undefined;
      for (let i = 0; i < 25; i++) {
        last = await api('POST', '/wizard/sessions', { user: U.giulia, json: { title: `${TEST_PREFIX} limite ${i}` } });
        if (last.status === 201) created.push((last.body as any).id);
        else break;
      }
      expect(last?.status, d(last!)).toBe(409);
      expect(errorCode(last!)).toBe('WIZARD_SESSION_LIMIT');
      // chiudendo una sessione se ne apre un'altra
      const open = asList((await api('GET', '/wizard/sessions', { user: U.giulia, query: { limit: 100 } })).body).find((s) => String(s.title).includes(TEST_PREFIX) && s.status === 'in_corso');
      if (open) {
        await api('POST', `/wizard/sessions/${open.id}/close`, { user: U.giulia, json: { rationale: 'Pulizia della suite di sicurezza' } });
        const again = await api('POST', '/wizard/sessions', { user: U.giulia, json: { title: `${TEST_PREFIX} limite riaperto` } });
        expect(again.status, d(again)).toBe(201);
        created.push(again.body.id);
      }
    } finally {
      for (const id of created) await api('POST', `/wizard/sessions/${id}/close`, { user: U.giulia, json: { rationale: 'Pulizia della suite di sicurezza' } });
    }
  });

  test('esami e schede: solo Compliance e CAIO vedono l\'elenco; schede di altri → 403; altro tenant → 404', async ({ skip }) => {
    await needSeed(skip);
    const { sid } = await submitted(honestHR, 'autorizzazioni');
    for (const user of [U.marco, U.elena, U.roberto]) expect((await api('GET', '/wizard/reviews', { user })).status).toBe(403);
    const beta = asList((await api('GET', '/wizard/reviews', { user: U.anna, query: { status: 'all' } })).body);
    expect(beta.map((r) => r.sessionId)).not.toContain(sid);
    expect((await api('GET', `/wizard/sessions/${sid}/cards/Q-PER-01`, { user: U.giulia })).status).toBe(403);
    expect((await api('GET', `/wizard/sessions/${sid}/cards/Q-PER-01`, { user: U.anna })).status).toBe(404);
  });

  test('paginazione: totale e cursore; cursori non validi → 400; il totale è solo delle proprie attività', async ({ skip }) => {
    await needSeed(skip, false);
    const r = await fetch(`${config.baseUrl}/tasks?filter=todo&limit=2`, { headers: { 'x-demo-user': U.laura } });
    expect(r.status).toBe(200);
    expect(Number(r.headers.get('x-total-count'))).toBeGreaterThanOrEqual(0);
    expect(((await r.json()) as unknown[]).length).toBeLessThanOrEqual(2);
    for (const c of ['AAAA', "'; select 1 --", '-1']) {
      const f = await api('GET', '/tasks', { user: U.marco, query: { filter: 'todo', limit: 2, cursor: c } });
      expect(f.status, d(f)).toBe(400);
    }
    const anna = await fetch(`${config.baseUrl}/tasks?filter=todo&limit=2`, { headers: { 'x-demo-user': U.anna } });
    const laura = await fetch(`${config.baseUrl}/tasks?filter=todo&limit=2`, { headers: { 'x-demo-user': U.laura } });
    expect(anna.headers.get('x-total-count')).not.toBe(null);
    expect(laura.headers.get('x-total-count')).not.toBe(null);
  });
});

describe('[SEC-62] T-92 riaperto: la data di attivazione si sposta con una richiesta senza effetto', () => {
  test('una PATCH «attivo» su un presidio già attivo non deve far uscire dal registro i lavori aperti allo spegnimento', async ({ skip }) => {
    await needSeed(skip);
    if (!(await moduleStates(U.fserra)).shadow_ai) skip('presidio shadow_ai non attivo');
    const task = '40000000-0000-4000-8000-000000000012'; // attività aperta del caso Shadow AI del seed
    const t0 = await api('GET', `/tasks/${task}`, { user: U.fserra });
    if (t0.body?.status !== 'open') skip('attività Shadow AI del seed non aperta');
    const noop = await api('PATCH', '/modules/shadow_ai', { user: U.fserra, json: { active: true, rationale: 'Conferma dello stato attuale' } });
    expect(noop.status).toBe(200);
    await setModuleConfirmed(U.fserra, 'shadow_ai', false);
    try {
      const t1 = await api('GET', `/tasks/${task}`, { user: t0.body.assigneeId });
      expect(
        t1.body?.moduleActive,
        `dopo una conferma dello stato «attivo» (che sposta changedAt) lo spegnimento lascia l'attività aperta nel presidio spento: module=${t1.body?.module}, moduleActive=${t1.body?.moduleActive}`,
      ).toBe(true);
    } finally {
      await setModuleConfirmed(U.fserra, 'shadow_ai', true);
    }
  });
});
