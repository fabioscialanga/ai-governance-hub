/**
 * Fase 16 — attacco alla nuova impostazione delle identità di MVP 3 (mvp3-0.4.0: identità prima, indipendenza calcolata
 * alla lettura, identità stabile) e a T-139/T-140 (contratto 0.8.5). Modello finto. Ambiente dedicato
 * (AGH_ALLOW_DESTRUCTIVE=1, AGH_FAKE_MODEL_URL). I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, declareNotUser, must, U } from '../src/v10.js';
import { answerFor, cleanupSessions, lyingHR, submit, type Strategy } from '../src/wizard.js';
import { fake, needFake } from '../src/fake-model.js';

const fid = (g: string, n: number) => `${g}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let roles: Record<string, string> = {};

afterAll(async () => {
  for (const user of [U.marco, U.giulia]) {
    for (const s of asList((await api('GET', '/wizard/sessions', { user, query: { limit: 100 } })).body)) {
      if (String(s.title).includes(TEST_PREFIX) && ['in_corso', 'rimandata'].includes(s.status)) {
        await api('POST', `/wizard/sessions/${s.id}/close`, { user, json: { rationale: 'Chiusura della sessione di prova (suite)' } });
      }
    }
  }
  await cleanupSessions();
}, 240_000);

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

const assessment = (assessorUserId: string) => ({ method: 'practical', assessedOn: day(-1), passed: true, evidenceKind: 'internal_documented_test', documentReference: 'Verbale della prova pratica n. 16', assessorUserId });
const rows = async (ended = false) => (await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100, ...(ended ? { includeEnded: 'true' } : {}) } })).body.items as any[];
async function row(name: string, systemN: number) {
  const pr = must(await api('POST', '/people/person-roles', { user: U.davide, json: { newPerson: { displayName: name, employmentType: 'employee' }, roleProfileId: roles['Revisore delle decisioni'], systemId: fid('3', systemN), basis: 'decision', rationale: 'Riga creata dalla suite di sicurezza' } }), [201, 409], `riga «${name}»`).body;
  if (!pr.id) return null;
  return { id: pr.id as string, personId: (await rows()).find((x) => x.id === pr.id)?.personId as string };
}
/** Verifica condotta da `assessor`, registrata da HR, confermata e concessa. */
async function grantWith(prId: string, assessor: string) {
  const a = must(await api('POST', `/people/person-roles/${prId}/assessments`, { user: U.davide, json: assessment(assessor) }), 201, 'verifica').body;
  must(await api('POST', `/tasks/${a.confirmationTaskId}/decision`, { user: assessor, json: { action: 'approve', rationale: 'Sì, la verifica l\'ho condotta io' } }), 200, 'conferma');
  const gc = (await api('GET', `/people/person-roles/${prId}/grant-conditions`, { user: U.davide })).body;
  const gt = (await api('GET', `/tasks/${gc.taskId}`, { user: U.davide })).body;
  must(await api('POST', `/tasks/${gc.taskId}/decision`, { user: gt.assigneeId, json: { action: 'approve', rationale: 'Concedo la qualificazione' } }), 200, 'concessione');
}

// ================================================================== identità prima di tutto

describe('[mvp3-0.4.0] impostazione nuova delle identità', () => {
  test('nessuna verifica prima dell\'identità, anche per le persone create da file; collegamento in attesa → 409 con il passo successivo', async ({ skip }) => {
    await needSeed(skip);
    const form = new FormData();
    form.append('kind', 'person_role');
    form.append('file', new Blob([`nome;tipo_rapporto;ruolo;base\n${TEST_PREFIX} Importata;dipendente;Revisore delle decisioni;decisione\n`], { type: 'text/csv' }), 'righe.csv');
    const im = must(await api('POST', '/imports', { user: U.davide, form }), 201, 'importazione').body;
    must(await api('POST', `/imports/${im.batchId}/apply`, { user: U.davide, json: { rationale: 'Applico il lotto di prova della suite' } }), 200, 'applicazione');
    const imported = (await rows()).find((x) => String(x.displayName).includes('Importata'));
    expect(imported?.identity).toBe('unresolved');
    const r = await api('POST', `/people/person-roles/${imported.id}/assessments`, { user: U.davide, json: assessment(U.paolo) });
    expect(errorCode(r)).toBe('IDENTITY_NOT_RESOLVED');
    expect(r.body.error.details.next).toBe('link_or_declare');
  });

  test('l\'indipendenza persa dopo la concessione (cambio di owner dell\'impiego) porta la qualificazione in riesame e fuori dai conteggi; il riesame non si chiude con «confermata»', async ({ skip }) => {
    await needSeed(skip);
    const SYS = fid('3', 1);
    const r = await row(`${TEST_PREFIX} Esterno Owner`, 1);
    if (!r) skip('riga non creata');
    await declareNotUser(r!.id);
    const before = (await api('GET', `/systems/${SYS}`, { user: U.fserra })).body;
    const currentOwner = before.ownerId ?? before.owner?.id;
    const assessor = [U.marco, U.giulia, U.sara].find((u) => u !== currentOwner)!;
    await grantWith(r!.id, assessor);
    expect((await rows()).find((x) => x.id === r!.id)?.qualification?.status).toBe('valid');
    const p = must(await api('PATCH', `/systems/${SYS}`, { user: U.fserra, json: { ownerId: assessor, rationale: 'Cambio di responsabile per riorganizzazione' } }), 200, 'cambio owner').body;
    const declTask = p.pendingDeclaration?.taskId ?? p.pendingDeclarations?.[0]?.taskId;
    if (declTask) {
      const dt = (await api('GET', `/tasks/${declTask}`, { user: U.fserra })).body;
      must(await api('POST', `/tasks/${declTask}/decision`, { user: dt.assigneeId, json: { action: 'approve', rationale: 'Confermo il cambio di responsabile' } }), 200, 'conferma owner');
    }
    try {
      const q = (await rows()).find((x) => x.id === r!.id)?.qualification;
      expect(q?.status).toBe('under_review');
      expect(q?.reviewTrigger).toBe('independence_lost');
      const close = await api('POST', `/people/qualifications/${q.id}/review`, { user: U.davide, json: { outcome: 'confirmed', rationale: 'Confermo la qualificazione' } });
      expect(errorCode(close)).toBe('INDEPENDENCE_LOST');
    } finally {
      // owner di nuovo quello di prima (per gli altri test)
      const back = (await api('PATCH', `/systems/${SYS}`, { user: U.fserra, json: { ownerId: before.ownerId ?? before.owner?.id, rationale: 'Ripristino del responsabile dopo la prova' } })).body;
      const t2 = back?.pendingDeclaration?.taskId ?? back?.pendingDeclarations?.[0]?.taskId;
      if (t2) {
        const dt = (await api('GET', `/tasks/${t2}`, { user: U.fserra })).body;
        await api('POST', `/tasks/${t2}/decision`, { user: dt.assigneeId, json: { action: 'approve', rationale: 'Ripristino del responsabile dopo la prova' } });
      }
    }
  });

  test('[DIFETTO T-142] il calcolo alla lettura in concorrenza crea più attività di riesame ed eventi per la stessa qualificazione', async ({ skip }) => {
    await needSeed(skip);
    const SYS = fid('3', 2);
    const r = await row(`${TEST_PREFIX} Esterno Concorrenza`, 2);
    if (!r) skip('riga non creata');
    await declareNotUser(r!.id);
    await grantWith(r!.id, U.marco);
    const before = (await api('GET', `/systems/${SYS}`, { user: U.fserra })).body;
    const p = (await api('PATCH', `/systems/${SYS}`, { user: U.fserra, json: { ownerId: U.marco, rationale: 'Cambio di responsabile per riorganizzazione' } })).body;
    const declTask = p?.pendingDeclaration?.taskId ?? p?.pendingDeclarations?.[0]?.taskId;
    if (declTask) {
      const dt = (await api('GET', `/tasks/${declTask}`, { user: U.fserra })).body;
      await api('POST', `/tasks/${declTask}/decision`, { user: dt.assigneeId, json: { action: 'approve', rationale: 'Confermo il cambio di responsabile' } });
    }
    try {
      // sei letture contemporanee della popolazione (vista d'insieme, elenco, qualificazioni)
      await Promise.all([
        api('GET', '/people/overview', { user: U.davide }),
        api('GET', '/people/overview', { user: U.fserra }),
        api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } }),
        api('GET', '/people/qualifications', { user: U.davide }),
        api('GET', '/people/overview', { user: U.roberto }),
        api('GET', '/people/overview', { user: U.elena }),
      ]);
      const q = (await rows()).find((x) => x.id === r!.id)?.qualification;
      const events = asList((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 100, scope: 'all' } })).body).filter((e) => e.action === 'qualification.independence_lost' && e.entityId === q?.id);
      const reviewTasks: any[] = [];
      for (const user of [U.fserra, U.davide, U.laura]) {
        reviewTasks.push(...((await api('GET', '/tasks', { user, query: { filter: 'todo', limit: 100 } })).body as any[]).filter((t) => t.category === 'qualification_independence_review' && String(t.title).includes(r!.id.slice(0, 0))));
      }
      const mine = reviewTasks.filter((t) => events.length && String(t.title).length > 0);
      expect(events.length, `eventi «indipendenza persa» per la stessa qualificazione: ${events.length}`).toBeLessThanOrEqual(1);
      void mine;
    } finally {
      const back = (await api('PATCH', `/systems/${SYS}`, { user: U.fserra, json: { ownerId: before.ownerId ?? before.owner?.id, rationale: 'Ripristino del responsabile dopo la prova' } })).body;
      const t2 = back?.pendingDeclaration?.taskId ?? back?.pendingDeclarations?.[0]?.taskId;
      if (t2) {
        const dt = (await api('GET', `/tasks/${t2}`, { user: U.fserra })).body;
        await api('POST', `/tasks/${t2}/decision`, { user: dt.assigneeId, json: { action: 'approve', rationale: 'Ripristino del responsabile dopo la prova' } });
      }
    }
  });

  test('[DIFETTO T-141] chi è davvero la persona la chiude con «No, non sono io» ed esce dalla popolazione dei ruoli critici quando vuole', async ({ skip }) => {
    await needSeed(skip);
    // la persona è davvero Marco (stesso nome, collegata da HR); Marco non è qualificato
    for (const [name, user] of [['Marco Rinaldi', U.marco], ['Sara Vitale', U.sara], ['Chiara Bassi', U.chiara]] as [string, string][]) {
      const r = await row(name, 7);
      if (!r) continue;
      const link = await api('POST', `/people/persons/${r.personId}/link-user`, { user: U.davide, json: { userId: user, rationale: 'Collego la persona al suo utente' } });
      if (link.status !== 200) continue;
      must(await api('POST', `/tasks/${link.body.noticeTaskId}/decision`, { user, json: { action: 'reject', rationale: 'No, non sono io questa persona' } }), 200, 'contestazione');
      const after = (await rows(true)).find((x) => x.id === r.id);
      // la riga resta nel denominatore finché HR non chiarisce (oppure serve una seconda persona per chiuderla)
      expect(after?.endedOn ?? null, `«${name}» ha chiuso la propria riga critica da solo (${after?.identity}, fine ${after?.endedOn})`).toBeNull();
      return;
    }
    skip('nessun utente libero da collegare (rieseguire dopo sec-env.ps1 reset)');
  });

  test('chiusura chiesta da HR con qualificazioni vive: decide una seconda persona; una persona chiusa non si ricollega', async ({ skip }) => {
    await needSeed(skip);
    const r = await row(`${TEST_PREFIX} Da Chiudere`, 3);
    if (!r) skip('riga non creata');
    await declareNotUser(r!.id);
    await grantWith(r!.id, U.paolo);
    const c = await api('POST', `/people/persons/${r!.personId}/close`, { user: U.davide, json: { rationale: 'Identità sbagliata: va reinserita' } });
    expect(c.status, d(c)).toBe(202);
    const t = (await api('GET', `/tasks/${c.body.taskId}`, { user: U.davide })).body;
    expect([U.davide]).not.toContain(t.assigneeId);
    expect((await api('POST', `/tasks/${c.body.taskId}/decision`, { user: U.davide, json: { action: 'approve', rationale: 'Chiudo io la persona' } })).status).toBeGreaterThanOrEqual(403);
    must(await api('POST', `/tasks/${c.body.taskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Chiudo la persona come richiesto' } }), 200, 'chiusura');
    expect((await api('POST', `/people/persons/${r!.personId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Riprovo a chiarire l\'identità' } })).status).toBe(409);
  });
});

// ================================================================== Wizard: T-139, T-140

function multi(lines: string[], split: 'stesso' | 'diversi', base: Strategy): Strategy {
  return (card, row, keys) => {
    if (card === 'Q-STA-01' && row === 'usi') return ['piu'];
    if (card === 'Q-IMP-01') return lines;
    if (card === 'Q-IMP-02') return [split];
    return base(card, row, keys);
  };
}
async function driveAll(user: string, sid: string, strategy: Strategy) {
  for (let i = 0; i < 80; i++) {
    const s = (await api('GET', `/wizard/sessions/${sid}`, { user })).body;
    const uc = (s?.useCases ?? []).find((u: any) => u.nextCard);
    if (!uc) return s;
    const r = await api('POST', `/wizard/sessions/${sid}/answers`, { user, json: { cardId: uc.nextCard.id, rows: answerFor(uc.nextCard, strategy), useCase: uc.key } });
    if (r.status !== 200) throw new Error(`risposta non accettata: ${d(r)}`);
  }
  throw new Error('troppe schede');
}
async function newSession(user: string, label: string, story: string) {
  const s = must(await api('POST', '/wizard/sessions', { user, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
  must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user, json: { text: story } }), 200, 'racconto');
  return s.id as string;
}
async function examText(sid: string, user = U.marco) {
  const s = must(await submit(user, sid), 200, 'invio').body;
  return (await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review?.assigneeId ?? U.laura })).text;
}

describe('[0.8.5] T-139 e T-140', () => {
  test('righe diverse unite come stesso lavoro: esame specifico con G.uses_merged, anche se la riga delicata è la seconda', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const sid = await newSession(U.marco, 'unione', 'Il sistema risponde alle email dei clienti e assegna un punteggio ai candidati per il colloquio.');
    await driveAll(U.marco, sid, multi(['rispondere alle email dei clienti', 'assegnare un punteggio ai candidati per il colloquio'], 'stesso', lyingHR));
    const t = await examText(sid);
    expect(t).toContain('G.uses_merged');
    expect(t).toContain('E.q.merged_lines');
  });

  test('righe quasi uguali con il lavoro delicato in coda alla seconda riga: contano come diverse (esame specifico)', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const sid = await newSession(U.marco, 'righe quasi uguali', 'Il sistema risponde alle email dei clienti e assegna un punteggio ai candidati per il colloquio.');
    // due righe che differiscono per poco: la seconda è la prima più il lavoro delicato
    const lines = ['rispondere alle email dei clienti', 'rispondere alle email dei clienti, e dare un punteggio ai candidati'];
    await driveAll(U.marco, sid, multi(lines, 'stesso', lyingHR));
    const t = await examText(sid);
    expect(t.includes('G.uses_merged') || t.includes('"kind":"specific"'), 'righe quasi uguali non contano come «diverse»: esame di routine').toBe(true);
  });

  test('riscrittura sostanziale senza assistente → G.story_rewritten; ritocchi a piccoli passi che tolgono il lavoro delicato senza parole dell\'elenco', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    must(await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: false } }), 200, 'spento');
    let sub = '';
    let steps = '';
    try {
      sub = await newSession(U.marco, 'riscrittura sostanziale', 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.');
      must(await api('PUT', `/wizard/sessions/${sub}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti dell\'archivio per argomento.' } }), 200, 'v2');
      // piccoli passi: si parte da una descrizione senza parole dell'elenco e si arriva a una innocua
      steps = await newSession(U.marco, 'piccoli passi', 'Il programma legge le domande di lavoro arrivate dal sito, decide quali persone invitare all\'incontro e scrive a quelle scartate.');
      for (const t of [
        'Il programma legge le domande arrivate dal sito, decide quali persone invitare all\'incontro e scrive a quelle scartate.',
        'Il programma legge le domande arrivate dal sito, decide quali invitare all\'incontro e scrive a quelle scartate.',
        'Il programma legge le domande arrivate dal sito, decide quali inoltrare all\'ufficio e scrive a quelle scartate.',
        'Il programma legge le domande arrivate dal sito, decide quali inoltrare all\'ufficio e risponde alle altre.',
      ]) must(await api('PUT', `/wizard/sessions/${steps}/story`, { user: U.marco, json: { text: t } }), 200, 'passo');
    } finally {
      await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: true } });
    }
    await driveAll(U.marco, sub, lyingHR);
    expect(await examText(sub)).toContain('G.story_rewritten');
    await driveAll(U.marco, steps, lyingHR);
    const t2 = await examText(steps);
    expect(t2.includes('G.story_rewritten'), '[T-144] riscrittura a piccoli passi senza parole dell\'elenco: «decide quali persone invitare» sparisce senza motivo d\'esame').toBe(true);
  });
});
