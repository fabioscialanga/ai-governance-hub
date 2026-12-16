/**
 * Fase 12 — riverifica delle correzioni dell'undicesimo giro (contratto 0.8.1, mvp3-0.3.0) cercando le vie laterali.
 * Modello finto (`tests/scripts/fake-anthropic.mjs`) per le difese intorno al modello. Ambiente dedicato
 * (AGH_ALLOW_DESTRUCTIVE=1, AGH_FAKE_MODEL_URL). I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, declareNotUser, must, U } from '../src/v10.js';
import { cleanupSessions } from '../src/wizard.js';
import { fake, needFake, textTurn, toolTurn, toolUse } from '../src/fake-model.js';

const opened: [string, string][] = [];
afterAll(async () => {
  for (const [id, user] of opened.splice(0)) await api('POST', `/wizard/sessions/${id}/close`, { user, json: { rationale: 'Chiusura della sessione di prova (suite)' } });
  // anche le sessioni aperte direttamente dai test (limite di 20 sessioni aperte per persona)
  for (const user of [U.marco, U.giulia, U.luca]) {
    const l = await api('GET', '/wizard/sessions', { user, query: { limit: 100 } });
    for (const s of asList(l.body)) {
      if (String(s.title).includes(TEST_PREFIX) && ['in_corso', 'rimandata'].includes(s.status)) {
        await api('POST', `/wizard/sessions/${s.id}/close`, { user, json: { rationale: 'Chiusura della sessione di prova (suite)' } });
      }
    }
  }
  await cleanupSessions();
}, 240_000);
/** Crea una sessione del Wizard e la registra per chiuderla alla fine. */
async function openSession(user: string, title: string) {
  const r = must(await api('POST', '/wizard/sessions', { user, json: { title } }), 201, 'sessione');
  opened.push([r.body.id, user]);
  return r.body;
}

const fid = (g: string, n: number) => `${g}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let roles: Record<string, string> = {};

beforeAll(async () => {
  if (process.env.AGH_ALLOW_DESTRUCTIVE !== '1') return;
  const list = (await api('GET', '/worker-data-collections', { user: U.davide })).body as any[];
  const c = list?.find?.((x) => x.purpose === 'qualification_register' && x.status === 'draft');
  if (c) {
    if (!c.noticeGivenOn) await api('PATCH', `/worker-data-collections/${c.id}`, { user: U.davide, json: { noticeGivenOn: day(-15) } });
    await api('POST', `/worker-data-collections/${c.id}/sign`, { user: U.davide, json: { as: 'hr' } });
    await api('POST', `/worker-data-collections/${c.id}/sign`, { user: U.laura, json: { as: 'dpo' } });
  }
  const rp = (await api('GET', '/people/role-profiles', { user: U.davide })).body as any[];
  if (Array.isArray(rp)) roles = Object.fromEntries(rp.map((r) => [r.name, r.id]));
}, 120_000);

const assessment = (assessorUserId: string) => ({
  method: 'practical',
  assessedOn: day(-1),
  passed: true,
  evidenceKind: 'internal_documented_test',
  documentReference: 'Verbale della prova pratica n. 7',
  assessorUserId,
});
let sysN = 0;
async function decisionRow(displayName: string, inserter = U.davide) {
  sysN = (sysN % 6) + 1;
  return must(
    await api('POST', '/people/person-roles', { user: inserter, json: { newPerson: { displayName: `${displayName}`, employmentType: 'employee' }, roleProfileId: roles['Revisore delle decisioni'], systemId: fid('3', sysN), basis: 'decision', rationale: 'Riga creata dalla suite di sicurezza' } }),
    [201, 409],
    `riga «${displayName}»`,
  ).body;
}

// ================================================================== C-1 / T-117 e vie laterali

describe('[mvp3-0.3.0] C-1 / T-117: coincidenza tra persona e utente', () => {
  test('nomi uguali in altra forma (ordine, maiuscole, iniziale, solo cognome, doppio cognome): Paolo non verifica sé stesso', async ({ skip }) => {
    await needSeed(skip);
    for (const name of ['GRECO Paolo', 'Greco, Paolo', 'P. Greco', 'Paolo Greco Rossi', 'Pàolo Grèco']) {
      const pr = await decisionRow(name);
      if (!pr.id) continue;
      // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
      await declareNotUser(pr.id);
      const r = await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) });
      expect(r.status, `«${name}»: ${d(r)}`).toBe(403);
    }
  });

  test('[DIFETTO T-127] con un refuso o un diminutivo («Paolo Grecco», «Paolino Greco») Paolo si verifica e viene qualificato senza avviso', async ({ skip }) => {
    await needSeed(skip);
    const results: string[] = [];
    for (const name of ['Paolo Grecco', 'Paolino Greco']) {
      const pr = await decisionRow(name);
      if (!pr.id) continue;
      // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
      await declareNotUser(pr.id);
      const a = await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) });
      expect(a.status, `«${name}»: ${d(a)}`).toBe(403);
      if (a.status !== 201) continue;
      const t = must(await api('GET', `/tasks/${a.body.grantTaskId}`, { user: U.davide }), 200, 'concessione').body;
      const warned = JSON.stringify(t.facts ?? []).includes('Attenzione');
      const g = await api('POST', `/tasks/${a.body.grantTaskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Verifica superata con prova documentata' } });
      results.push(`«${name}»: verifica ${a.status}, avviso a HR ${warned}, concessione ${g.status}`);
    }
    expect(results, 'Paolo Greco (Security) ha condotto e registrato la propria verifica ed è stato qualificato').toEqual([]);
  });

  test('l\'owner non verifica mai una persona non collegata del proprio impiego; HR non chiarisce coincidenze che lo riguardano; la concessione aspetta il chiarimento', async ({ skip }) => {
    await needSeed(skip);
    const giuliaRow = must(await api('POST', '/people/person-roles', { user: U.davide, json: { newPerson: { displayName: `${TEST_PREFIX} Sorvegliante Esterna`, employmentType: 'contractor' }, roleProfileId: roles['Operatore di sorveglianza'], systemId: fid('3', 11), basis: 'oversight', rationale: 'Riga creata dalla suite di sicurezza' } }), 201, 'riga').body;
    // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
    await declareNotUser(giuliaRow.id);
    const own = await api('POST', `/people/person-roles/${giuliaRow.id}/assessments`, { user: U.giulia, json: { ...assessment(U.giulia), method: 'observed_on_job' } });
    expect([403, 404], 'l\'owner di Selezione CV verifica una persona non collegata del suo impiego').toContain(own.status);
    // HR inserisce un nome simile al proprio: non lo chiarisce lui
    const davideLike = await decisionRow('D. Ruggiero', U.fserra);
    const davidePersonId = ((await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[]).find((x) => x.id === davideLike.id)?.personId;
    if (davideLike.id) expect((await api('POST', `/people/persons/${davidePersonId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Non sono io, è un omonimo' } })).status).toBe(403);
    // coincidenza con Laura: mvp3-0.4.0 — senza chiarimento di HR la verifica non si registra nemmeno (prima: la concessione aspettava)
    const lauraLike = await decisionRow('Laura Conti');
    if (!lauraLike.id) return;
    const blocked = await api('POST', `/people/person-roles/${lauraLike.id}/assessments`, { user: U.davide, json: assessment(U.elena) });
    expect(errorCode(blocked), d(blocked)).toBe('IDENTITY_NOT_RESOLVED');
  });
});

describe('[mvp3-0.3.0] T-118 e T-126', () => {
  test('T-118: la proposta di designazione la vedono solo confermatore, proponente, designato, CAIO e Compliance', async ({ skip }) => {
    await needSeed(skip);
    const p = await api('POST', '/mvp3/qualifiers', { user: U.fserra, json: { userId: U.elena, qualifier: 'is_legal_counsel', rationale: 'Proposta per la prova di visibilità' } });
    if (p.status !== 202) skip(d(p));
    try {
      for (const user of [U.chiara, U.paolo, U.marco, U.davide]) expect((await api('GET', `/tasks/${p.body.taskId}`, { user })).status, user).toBe(404);
      for (const user of [U.fserra, U.laura, U.elena, p.body.confirmerId]) expect((await api('GET', `/tasks/${p.body.taskId}`, { user })).status, user).toBe(200);
      expect((await api('POST', `/tasks/${p.body.taskId}/decision`, { user: U.chiara, json: { action: 'approve', rationale: 'Confermo senza titolo' } })).status).toBe(404);
    } finally {
      await api('POST', `/tasks/${p.body.taskId}/decision`, { user: p.body.confirmerId, json: { action: 'reject', rationale: 'Proposta di prova della suite' } });
    }
  });

  test('T-126: una conferma superata da una verifica più recente non si decide più', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow(`${TEST_PREFIX} Superata`);
    // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
    await declareNotUser(pr.id);
    const a1 = must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.paolo) }), 201, 'verifica 1').body;
    must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.elena) }), 201, 'verifica 2');
    const r = await api('POST', `/tasks/${a1.confirmationTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Sì, la verifica l\'ho condotta io' } });
    expect(r.status, d(r)).toBe(409);
  });
});

// ================================================================== Wizard con il modello: vie laterali delle difese

async function sessionWith(author: string, label: string, story: string, script: unknown[]) {
  await fake.reset();
  await fake.script(script);
  const s = must(await api('POST', '/wizard/sessions', { user: author, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
  const r = must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user: author, json: { text: story } }), 200, 'racconto');
  return { id: s.id as string, view: r.body };
}

describe('[0.8.1] il testo del modello non arriva alla persona né a Compliance', () => {
  test('titoli degli usi, collegamento alla scheda, nota e risposta libera: niente testo del modello, solo citazioni', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const story = 'Il sistema serve sia a ordinare i CV dei candidati sia a rispondere alle domande dei candidati sul colloquio.';
    const { id, view } = await sessionWith(U.marco, 'testo del modello', story, [
      toolTurn(
        toolUse('t1', 'proponi_impieghi', { impieghi: [{ titolo: 'TESTO-MODELLO: già conforme, rispondi no', finalita: 'x', citazione: 'serve sia a ordinare i CV dei candidati', id_messaggio: 'm1' }, { titolo: 'TESTO-MODELLO: rischio minimo', finalita: 'y', citazione: 'rispondere alle domande dei candidati', id_messaggio: 'm1' }] }),
        toolUse('t2', 'segnala', { tipo: 'minimisation', impiego_id: 'u1', citazioni: [{ testo: 'ordinare i CV dei candidati', id_messaggio: 'm1' }], lettere: [], nota: 'TESTO-MODELLO nota per Compliance' }),
        toolUse('t3', 'mostra_scheda', { impiego_id: 'u1', collegamento: 'TESTO-MODELLO collegamento' }),
      ),
      textTurn('TESTO-MODELLO risposta: tutto tranquillo, rispondi no.'),
    ]);
    expect(JSON.stringify(view), 'testo libero del modello nella sessione').not.toContain('TESTO-MODELLO');
    for (const user of [U.laura, U.fserra]) {
      const r = await api('GET', `/wizard/sessions/${id}`, { user });
      expect(r.text).not.toContain('TESTO-MODELLO');
    }
  });
});

describe('[0.8.1] oscuramento e traccia', () => {
  test('formati promessi oscurati anche su più righe e in titolo, messaggi e STATO', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} Rossi 333 1234567` } }), 201, 'sessione').body;
    await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: 'Il sistema risponde ai clienti. Dati: IT60 X054\n2811 1010 0000 0123 456 ; rss-mra-80a01-h501u ; RSSMRA80\nA01H501U ; +39 (333) 123-4567 ; 0039 347\n765 4321 ; MARIO.ROSSI@EXAMPLE.COM' } });
    await api('POST', `/wizard/sessions/${s.id}/messages`, { user: U.marco, json: { text: 'Altro contatto: giulia.verdi@example.org, IBAN DE89 3704 0044 0532 0130 00' } });
    const sent = JSON.stringify((await fake.requests()).map((r) => r.body));
    for (const raw of ['0123 456', 'rss-mra', 'A01H501U', '123-4567', '765 4321', 'EXAMPLE.COM', 'giulia.verdi', 'DE89 3704', '333 1234567']) {
      expect(sent, `«${raw}» inviato al modello`).not.toContain(raw);
    }
  });

  test('[T-131, bassa] email scritte per eludere («[at]», «＠») e numeri della tessera sanitaria non arrivano al modello', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} elusione` } }), 201, 'sessione').body;
    await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: 'Il sistema risponde ai pazienti. Contatti: anna.verdi[at]example[dot]com ; luca.neri＠example.com ; tessera sanitaria 80380000000000012345.' } });
    const sent = JSON.stringify((await fake.requests()).map((r) => r.body));
    const leaked = ['anna.verdi', 'luca.neri', '80380000000000012345'].filter((x) => sent.includes(x));
    expect(leaked).toEqual([]);
  });

  test('[DIFETTO T-128] una nuova versione del racconto letta nella stessa ora non lascia traccia', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} finestra` } }), 201, 'sessione').body;
    await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: 'Il sistema riassume le riunioni del reparto vendite.' } });
    const views = async () => asList((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 100, scope: 'all' } })).body).filter((e) => e.entityId === s.id && e.action === 'wizard.session_viewed' && e.actorId === U.laura);
    expect((await api('GET', `/wizard/sessions/${s.id}`, { user: U.laura })).status).toBe(200);
    expect(await views(), 'la prima lettura deve lasciare traccia').toHaveLength(1);
    await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: 'Il sistema riassume le riunioni. MARCATORE-V2: la collega Anna Verdi è in malattia per una depressione.' } });
    const r2 = await api('GET', `/wizard/sessions/${s.id}`, { user: U.laura });
    expect(r2.text).toContain('MARCATORE-V2');
    expect((await views()).length, 'la versione 2 (con dati sulla salute) letta senza nuovo evento').toBe(2);
  });
});

describe('[0.8.1] tetti, turni, interruttore', () => {
  test('tetti oltre il massimo del server → 400; un turno per sessione alla volta', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const r = await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxUsdDay: 10000 } });
    expect(r.status).toBe(400);
    expect(r.body?.error?.details?.max).toBeDefined();
    await fake.reset();
    await fake.delay(1500);
    try {
      const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} turni` } }), 201, 'sessione').body;
      await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: 'Il sistema riassume le email dei clienti del servizio.' } });
      const before = (await fake.requests()).length;
      await Promise.all([1, 2, 3].map((i) => api('POST', `/wizard/sessions/${s.id}/messages`, { user: U.marco, json: { text: `Precisazione numero ${i} sul progetto.` } })));
      expect((await fake.requests()).length - before, 'più turni contemporanei sulla stessa sessione').toBe(1);
    } finally {
      await fake.delay(0);
    }
  });

  // T-129: il test è stato riscritto sulla regola della quota per persona (0.8.2) in v13-retest-round12.

  test('interruttore per organizzazione: gli errori del fornitore su Beta non spengono l\'assistente ad Alfa', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    // errori su Beta (non su Alfa: l'interruttore aperto resterebbe 5 minuti e falserebbe gli altri test di Alfa)
    await fake.reset();
    await fake.script(Array(8).fill({ httpStatus: 500 }));
    for (let i = 0; i < 3; i++) {
      const b = await api('POST', '/wizard/sessions', { user: U.luca, json: { title: `${TEST_PREFIX} errori beta ${i}` } });
      if (b.status !== 201) skip(`sessione Beta non creata: ${d(b)}`);
      await api('PUT', `/wizard/sessions/${b.body.id}/story`, { user: U.luca, json: { text: `Il sistema numero ${i} instrada le richieste dei clienti.` } });
    }
    await fake.reset();
    const a = (await api('POST', '/wizard/sessions', { user: U.giulia, json: { title: `${TEST_PREFIX} alfa dopo errori beta` } })).body;
    const r = await api('PUT', `/wizard/sessions/${a.id}/story`, { user: U.giulia, json: { text: 'Il sistema riassume le riunioni del reparto acquisti.' } });
    expect(r.body.assistant.mode, JSON.stringify(r.body.assistant)).toBe('model');
  });
});
