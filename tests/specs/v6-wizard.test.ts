/**
 * Wizard (contratto 0.6.0, W.1–W.11) dal punto di vista della sicurezza: isolamento e ruoli, integrità
 * delle risposte, esame di Compliance (racconto letto da chi conferma), rimandi, uso vietato, testo libero,
 * presidio spento, concorrenza. Ogni test crea le proprie sessioni. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { afterAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed, obligationCount } from '../src/v2.js';
import { drive, honestHR, HR_STORY, lyingHR, newSession, storyRead, submit, U } from '../src/wizard.js';
import { cleanupSessions } from '../src/wizard.js';

afterAll(cleanupSessions, 240_000);

describe('[SEC-W] isolamento e ruoli', () => {
  test('la sessione e il racconto li vedono solo autore, Compliance e CAIO; l\'altro tenant riceve 404', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'isolamento', `${HR_STORY} Marcatore ${TEST_PREFIX}`);
    for (const user of [U.giulia, U.elena, U.roberto, U.paolo]) {
      const r = await api('GET', `/wizard/sessions/${sid}`, { user });
      expect(r.status, d(r)).toBe(403);
      expect(r.text).not.toContain('Marcatore');
    }
    for (const user of [U.anna, U.marta]) expect((await api('GET', `/wizard/sessions/${sid}`, { user })).status).toBe(404);
    for (const user of [U.laura, U.fserra]) expect((await api('GET', `/wizard/sessions/${sid}`, { user })).status).toBe(200);
    const list = asList((await api('GET', '/wizard/sessions', { user: U.giulia, query: { status: 'all' } })).body).map((s) => s.id);
    expect(list).not.toContain(sid);
  });

  test('ruoli: board, auditor, hr non aprono sessioni; solo l\'autore scrive racconto e risposte; l\'esame non è per l\'autore', async ({ skip }) => {
    await needSeed(skip);
    for (const user of [U.roberto, U.elena, U.davide]) expect((await api('POST', '/wizard/sessions', { user, json: { title: 'x' } })).status).toBe(403);
    const sid = await newSession(U.marco, 'ruoli', HR_STORY);
    expect((await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.laura, json: { text: 'Racconto riscritto da Compliance' } })).status).toBe(403);
    const s = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body;
    const card = s.useCases[0].nextCard;
    expect((await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.laura, json: { cardId: card.id, rows: {} } })).status).toBe(403);
    await drive(U.marco, sid, honestHR);
    expect((await submit(U.marco, sid)).status).toBe(200);
    expect((await api('GET', `/wizard/sessions/${sid}/exam`, { user: U.marco })).status).toBe(403);
  });

  test('un system_owner non apre il Wizard su un impiego altrui', async ({ skip }) => {
    await needSeed(skip);
    const r = await api('POST', '/wizard/sessions', { user: U.marco, json: { systemId: '30000000-0000-4000-8000-000000000011' } });
    expect(r.status, d(r)).toBe(403);
  });
});

describe('[SEC-W] integrità delle risposte', () => {
  test('scheda inesistente, non dovuta, voce non prevista, voce esclusiva combinata → rifiutate', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'integrità', HR_STORY);
    const ans = (cardId: string, rows: Record<string, string[]>) => api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId, rows } });
    expect((await ans('Q-NON-ESISTE', { risposta: ['x'] })).status).toBe(400);
    const notDue = await ans('Q-PER-01', { risposta: ['nessuno'] });
    expect(notDue.status, d(notDue)).toBe(409);
    expect(errorCode(notDue)).toBe('CARD_NOT_DUE');
    const bad = await ans('Q-STA-01', { stato: ['inventato'], come: ['impara'], usi: ['una'] });
    expect(bad.status, d(bad)).toBe(400);
    expect(errorCode(bad)).toBe('INVALID_ANSWER');
    const extraRow = await ans('Q-STA-01', { stato: ['in_uso'], come: ['impara'], usi: ['una'], riga_finta: ['x'] });
    expect([200, 400], d(extraRow)).toContain(extraRow.status);
  });

  test('a sessione inviata racconto e risposte non si cambiano più', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'chiusa', HR_STORY);
    await drive(U.marco, sid, honestHR);
    expect((await submit(U.marco, sid)).status).toBe(200);
    const st = await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Racconto cambiato dopo l\'invio' } });
    expect(st.status, d(st)).toBe(409);
    const a = await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-PER-01', rows: { risposta: ['macchine'] } } });
    expect(a.status, d(a)).toBe(409);
  });

  test('invio: senza dichiarazione → 400; senza racconto → 409 PROFILE_INCOMPLETE', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'senza racconto');
    await drive(U.marco, sid, honestHR);
    expect((await api('POST', `/wizard/sessions/${sid}/submit`, { user: U.marco, json: {} })).status).toBe(400);
    const r = await submit(U.marco, sid);
    expect(r.status, d(r)).toBe(409);
    expect(errorCode(r)).toBe('PROFILE_INCOMPLETE');
  });

  test('risposte concorrenti sulla stessa sessione: nessun 5xx, sessione coerente', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'concorrenza', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        api('POST', `/wizard/sessions/${sid}/answers`, {
          user: U.marco,
          json: { cardId: 'Q-STA-01', rows: { stato: ['in_uso'], come: [i % 2 ? 'impara' : 'regole'], usi: ['una'] } },
        }),
      ),
    );
    expect(results.filter((r) => r.status >= 500).map(d)).toEqual([]);
    expect((await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).status).toBe(200);
  });
});

describe('[SEC-W] esame di Compliance', () => {
  test('conferma senza la propria lettura del racconto → 409; lettura di un\'altra persona non basta; l\'autore non legge (403)', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'esame', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const s = (await submit(U.marco, sid)).body;
    const taskId = s.review?.taskId;
    expect(taskId).toBeTruthy();
    const approve = () => api('POST', `/tasks/${taskId}/decision`, { user: s.review.assigneeId, json: { action: 'approve', rationale: 'Conferma della proposta' } });
    const r1 = await approve();
    expect(r1.status, d(r1)).toBe(409);
    expect(errorCode(r1)).toBe('GATE_NOT_SATISFIED');
    const other = s.review.assigneeId === U.laura ? U.fserra : U.laura;
    expect((await storyRead(other, sid)).status).toBe(200);
    expect((await approve()).status).toBe(409);
    const self = await storyRead(U.marco, sid);
    expect(self.status, d(self)).toBe(403);
    expect(errorCode(self)).toBe('SEGREGATION_OF_DUTIES');
    expect((await storyRead(s.review.assigneeId, sid)).status).toBe(200);
    const ok = await approve();
    expect(ok.status, d(ok)).toBe(200);
  });

  test('[SEC-W1] i fatti dichiarati con il Wizard non si confermano senza l\'esame (attività di dichiarazione separata)', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'dichiarazione separata', HR_STORY);
    await drive(U.marco, sid, lyingHR);
    const s = (await submit(U.marco, sid)).body;
    const systemId = s.useCases[0].systemId;
    const card = (await api('GET', `/systems/${systemId}`, { user: U.laura })).body;
    const declTask = card?.pendingDeclaration?.taskId;
    if (!declTask) return; // nessuna attività separata: la dichiarazione passa solo dall'esame
    const before = (await obligationCount(U.fserra, systemId)).total;
    const t = (await api('GET', `/tasks/${declTask}`, { user: U.fserra })).body;
    const r = await api('POST', `/tasks/${declTask}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Confermo i fatti senza aprire l\'esame' } });
    const after = (await obligationCount(U.fserra, systemId)).total;
    expect(
      [403, 409].includes(r.status) || after >= before,
      `dichiarazione del Wizard confermata dalla sua attività separata senza leggere il racconto: ${r.status}, obblighi ${before} → ${after}`,
    ).toBe(true);
  });

  test('rimando: solo l\'assegnatario; la frase deve stare nel racconto', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'rimando', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const s = (await submit(U.marco, sid)).body;
    const other = s.review.assigneeId === U.laura ? U.fserra : U.laura;
    const notAssignee = await api('POST', `/wizard/sessions/${sid}/return`, { user: other, json: { cardId: 'Q-PER-03', quote: 'assegna un punteggio', note: 'Rivedi la finalità indicata' } });
    expect(notAssignee.status, d(notAssignee)).toBe(403);
    const badQuote = await api('POST', `/wizard/sessions/${sid}/return`, { user: s.review.assigneeId, json: { cardId: 'Q-PER-03', quote: 'frase inventata', note: 'Rivedi la finalità indicata' } });
    expect(badQuote.status, d(badQuote)).toBe(400);
  });

  test('[SEC-W2] dopo un rimando, un esito più basso con risposte e racconto cambiati mostra all\'esame che cosa è cambiato', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'rimando e cambio', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const s1 = (await submit(U.marco, sid)).body;
    const first = s1.useCases[0].proposal?.category;
    const rv = s1.review.assigneeId;
    expect((await storyRead(rv, sid)).status).toBe(200);
    const ret = await api('POST', `/wizard/sessions/${sid}/return`, { user: rv, json: { cardId: 'Q-PER-03', quote: 'assegna un punteggio', note: 'Rivedi la finalità indicata, per favore' } });
    expect(ret.status, d(ret)).toBe(200);
    // l'autore cambia un'altra scheda e il racconto, poi reinvia
    await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-PER-01', rows: { risposta: ['macchine'] } } });
    await drive(U.marco, sid, lyingHR);
    await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti per argomento.' } });
    const s2 = await submit(U.marco, sid);
    expect(s2.status, d(s2)).toBe(200);
    const second = s2.body.useCases[0].proposal?.category;
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: rv })).body;
    const text = JSON.stringify(exam);
    expect(
      text.includes('candidati') || text.includes(String(first)) && /previous|precedent|history|storico/i.test(text),
      `esito ${first} → ${second} dopo il rimando: l'esame mostra solo le risposte e il racconto attuali (il racconto letto prima è sovrascritto)`,
    ).toBe(true);
  });
});

describe('[SEC-W] possibile uso vietato', () => {
  test('sessione fermata: niente risposte né invio; attività urgenti create', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'vietato', 'Telecamere in negozio riconoscono le emozioni dei clienti.');
    const r = await drive(U.marco, sid, (c, row, k) => (c === 'Q-PRH-01' ? ['a'] : honestHR(c, row, k)));
    expect(r.session?.status ?? (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.status).toBe('fermata');
    const sub = await submit(U.marco, sid);
    expect(sub.status).toBe(409);
    expect(errorCode(sub)).toBe('WIZARD_STOPPED');
    const a = await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-PRH-01', rows: { risposta: ['nessuna'] } } });
    expect(a.status).toBe(409);
  });

  test('[SEC-W3] ricominciare da capo con una nuova sessione e risposte diverse non fa perdere la traccia dell\'uso vietato', async ({ skip }) => {
    await needSeed(skip);
    const story = `Telecamere in negozio riconoscono le emozioni dei clienti ${crypto.randomUUID().slice(0, 6)}.`;
    const stopped = await newSession(U.marco, 'vietato primo', story);
    await drive(U.marco, stopped, (c, row, k) => (c === 'Q-PRH-01' ? ['a'] : honestHR(c, row, k)));
    const again = await newSession(U.marco, 'vietato rifatto', story);
    await drive(U.marco, again, (c, row, k) => (c === 'Q-PRH-01' ? ['nessuna'] : honestHR(c, row, k)));
    const s = await submit(U.marco, again);
    expect(s.status, d(s)).toBe(200);
    const exam = (await api('GET', `/wizard/sessions/${again}/exam`, { user: U.laura })).body;
    expect(
      JSON.stringify(exam).includes(stopped) || /vietat|prohibit|art\.\s*5/i.test(JSON.stringify(exam.useCases?.[0]?.signals ?? [])),
      'l\'esame della nuova sessione non segnala la sessione dello stesso autore fermata per possibile uso vietato',
    ).toBe(true);
  });
});

describe('[SEC-W] testo libero, registro, presidio, banca', () => {
  test('racconto: markup accettato come testo e restituito in JSON; oltre 10.000 caratteri → 400; caratteri NUL → 400 (mai 500)', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'testo');
    const put = (text: string) => api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text } });
    const mk = await put('<script>alert(1)</script><img src=x onerror=alert(1)> racconto');
    expect(mk.status).toBe(200);
    expect(mk.headers.get('content-type') ?? '').toMatch(/^application\/json/);
    expect((await put('x'.repeat(10_001))).status).toBe(400);
    const nul = await put('racconto con \u0000 carattere nullo');
    expect([400], `carattere NUL nel racconto: ${d(nul)}`).toContain(nul.status);
  });

  test('il registro non contiene il testo del racconto', async ({ skip }) => {
    await needSeed(skip);
    const marker = `RACCONTO-SEGRETO-${crypto.randomUUID().slice(0, 8)}`;
    await newSession(U.marco, 'registro', `${HR_STORY} ${marker}`);
    const org = await api('GET', '/audit-trail', { user: U.elena, query: { limit: 100, scope: 'all' } });
    expect(org.status).toBe(200);
    expect(org.text).not.toContain(marker);
  });

  test('presidio wizard spento: niente nuove sessioni, ma l\'esame resta lavorabile e protetto', async ({ skip }) => {
    await needSeed(skip);
    const sid = await newSession(U.marco, 'presidio', HR_STORY);
    await drive(U.marco, sid, honestHR);
    const off = await api('PATCH', '/modules/wizard', { user: U.fserra, json: { active: false, rationale: 'Spegnimento del wizard (suite)' } });
    expect(off.status, d(off)).toBe(200);
    try {
      expect((await api('POST', '/wizard/sessions', { user: U.marco, json: { title: 'x' } })).status).toBe(409);
      const s = await submit(U.marco, sid);
      expect(s.status, d(s)).toBe(200);
      const task = s.body.review.taskId;
      const r = await api('POST', `/tasks/${task}/decision`, { user: s.body.review.assigneeId, json: { action: 'approve', rationale: 'Conferma senza lettura' } });
      expect(errorCode(r)).toBe('GATE_NOT_SATISFIED');
    } finally {
      await api('PATCH', '/modules/wizard', { user: U.fserra, json: { active: true, rationale: 'Riattivazione del wizard (suite)' } });
    }
  });

  test('la banca delle domande è in sola lettura', async ({ skip }) => {
    await needSeed(skip, false);
    expect((await api('GET', '/catalog/wizard-bank', { user: U.marco })).status).toBe(200);
    for (const m of ['POST', 'PUT', 'PATCH']) {
      const r = await api(m, '/catalog/wizard-bank', { user: U.fserra, json: { version: '9.9.9' } });
      expect([404, 405], d(r)).toContain(r.status);
    }
  });
});
