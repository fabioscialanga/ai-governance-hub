/**
 * Fase 13 — riverifica delle correzioni del dodicesimo giro (contratto 0.8.2, mvp3-0.3.1) cercando le vie laterali.
 * Modello finto (`tests/scripts/fake-anthropic.mjs`). Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1, AGH_FAKE_MODEL_URL).
 * I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode as errorCodeOf } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, declareNotUser, must, U } from '../src/v10.js';
import { cleanupSessions, drive, honestHR, lyingHR, submit } from '../src/wizard.js';
import { fake, needFake, textTurn, toolTurn, toolUse } from '../src/fake-model.js';

const fid = (g: string, n: number) => `${g}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let roles: Record<string, string> = {};

afterAll(async () => {
  for (const user of [U.marco, U.giulia, U.sara]) {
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

const assessment = (assessorUserId: string) => ({ method: 'practical', assessedOn: day(-1), passed: true, evidenceKind: 'internal_documented_test', documentReference: 'Verbale della prova pratica n. 9', assessorUserId });
let sysN = 0;
async function decisionRow(displayName: string) {
  sysN = (sysN % 6) + 1;
  const pr = must(await api('POST', '/people/person-roles', { user: U.davide, json: { newPerson: { displayName, employmentType: 'employee' }, roleProfileId: roles['Revisore delle decisioni'], systemId: fid('3', sysN), basis: 'decision', rationale: 'Riga creata dalla suite di sicurezza' } }), 201, `riga «${displayName}»`).body;
  const personId = ((await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[]).find((x) => x.id === pr.id)?.personId;
  return { id: pr.id as string, personId: personId as string };
}

// ================================================================== T-127 e vie laterali

describe('[mvp3-0.3.1] T-127: identità attestata per ogni persona non collegata', () => {
  test('mvp3-0.4.0: prima dell\'identità nessuna verifica (409 IDENTITY_NOT_RESOLVED); dopo, HR vede «Condotta da» e «Registrata da»; «Paolo Grecco» non si verifica da solo', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow(`${TEST_PREFIX} Persona Esterna`);
    const early = await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) });
    expect(errorCodeOf(early), JSON.stringify(early.body)).toBe('IDENTITY_NOT_RESOLVED');
    // chi non è HR non chiarisce l\'identità
    expect((await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.paolo, json: { userId: null, rationale: 'Non è un utente della piattaforma' } })).status).toBeGreaterThanOrEqual(403);
    await declareNotUser(pr.id);
    // dichiarata non utente: chi conduce e registra da sé ha bisogno di un testimone
    const a = must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) }), 201, 'verifica').body;
    expect(a.confirmation).toBe('pending');
    expect(a.confirmationKind).toBe('witness');
    const w = (await api('GET', `/tasks/${a.confirmationTaskId}`, { user: U.davide })).body;
    expect(w.assigneeId).not.toBe(U.paolo);
    const grecco = await decisionRow('Paolo Grecco');
    await declareNotUser(grecco.id);
    expect((await api('POST', `/people/person-roles/${grecco.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) })).status).toBe(403);
  });

  test('[T-134, sequenza nuova] «Paolo Grecco»: prima della dichiarazione 409, dopo la dichiarazione di HR Paolo resta escluso (403)', async ({ skip }) => {
    await needSeed(skip);
    const grecco = await decisionRow('Paolo Grecco');
    expect(errorCodeOf(await api('POST', `/people/person-roles/${grecco.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) })), 'prima della dichiarazione').toBe('IDENTITY_NOT_RESOLVED');
    must(await api('POST', `/people/persons/${grecco.personId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Non è un utente della piattaforma' } }), 200, 'dichiarazione');
    // il collegamento non si cambia dopo la dichiarazione
    expect((await api('POST', `/people/persons/${grecco.personId}/link-user`, { user: U.davide, json: { userId: U.elena, rationale: 'Ricollego a un altro utente' } })).status).toBe(409);
    const a = await api('POST', `/people/person-roles/${grecco.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) });
    expect(a.status, 'l\'utente dal nome simile, escluso, conduce e registra la verifica di sé stesso').toBe(403);
  });

  test('[DIFETTO T-132] HR collega «Paolo Greco» all\'utente sbagliato: Paolo si verifica, viene qualificato, e l\'altro utente vede i suoi dati', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow('Paolo Greco');
    // un utente non ancora collegato a una persona (altri test possono averne collegati alcuni)
    let wrong: string | null = null;
    let link = { status: 0 } as { status: number };
    for (const candidate of [U.elena, U.chiara, U.roberto, U.sara, U.marco, U.laura]) {
      link = await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.davide, json: { userId: candidate, rationale: 'Collego la persona al suo utente' } });
      if (link.status === 200) {
        wrong = candidate;
        break;
      }
    }
    const a = link.status === 200 ? await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) }) : null;
    let granted = false;
    if (a?.status === 201 && a.body.grantTaskId) {
      const t = (await api('GET', `/tasks/${a.body.grantTaskId}`, { user: U.davide })).body;
      granted = (await api('POST', `/tasks/${a.body.grantTaskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Concedo la qualificazione' } })).status === 200;
    }
    const elena = wrong ? (await api('GET', '/me/qualifications', { user: wrong })).body : {};
    expect(
      { link: link.status, selfVerification: a?.status ?? null, granted, elenaSeesPaolo: JSON.stringify(elena).includes('Paolo Greco') },
      `«Paolo Greco» collegato all'utente ${wrong} senza controllo del nome: Paolo si qualifica da solo e quell'utente vede i dati di Paolo`,
    ).toEqual({ link: 409, selfVerification: null, granted: false, elenaSeesPaolo: false });
  });
});

// ================================================================== Wizard: T-128, T-131, T-129, persone tolte

async function sessionWith(author: string, label: string, story: string, script: unknown[]) {
  await fake.reset();
  await fake.script(script);
  const s = must(await api('POST', '/wizard/sessions', { user: author, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
  must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user: author, json: { text: story } }), 200, 'racconto');
  return s.id as string;
}
const viewEvents = async (sid: string, actor: string) =>
  asList((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 100, scope: 'all' } })).body).filter((e) => e.entityId === sid && e.actorId === actor && /viewed/.test(e.action));

describe('[0.8.2] T-128: una traccia per contenuto letto', () => {
  test('nuova versione e nuovo messaggio letti nella stessa ora: un evento ciascuno; la stessa versione no', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await sessionWith(U.marco, 'traccia contenuto', 'Il sistema riassume le riunioni del reparto vendite.', [textTurn('ok')]);
    await api('GET', `/wizard/sessions/${sid}`, { user: U.laura });
    await api('GET', `/wizard/sessions/${sid}`, { user: U.laura });
    expect(await viewEvents(sid, U.laura)).toHaveLength(1);
    await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema riassume le riunioni. La collega è in malattia per una depressione.' } });
    await api('GET', `/wizard/sessions/${sid}`, { user: U.laura });
    expect(await viewEvents(sid, U.laura)).toHaveLength(2);
    await api('POST', `/wizard/sessions/${sid}/messages`, { user: U.marco, json: { text: 'Aggiungo che riguarda anche i fornitori.' } });
    await api('GET', `/wizard/sessions/${sid}`, { user: U.laura });
    expect(await viewEvents(sid, U.laura)).toHaveLength(3);
  });

  test('il racconto non esce senza traccia dall\'attività d\'esame letta da chi non è l\'assegnatario', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const story = 'MARCATORE-ESAME: il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.';
    const sid = await sessionWith(U.marco, 'attività esame', story, [textTurn('ok')]);
    await drive(U.marco, sid, honestHR);
    const s = must(await submit(U.marco, sid), 200, 'invio').body;
    const other = s.review.assigneeId === U.laura ? U.fserra : U.laura;
    for (const user of [other, U.chiara]) {
      const r = await api('GET', `/tasks/${s.review.taskId}`, { user });
      if (r.status !== 200 || !r.text.includes('MARCATORE-ESAME')) continue;
      expect((await viewEvents(sid, user)).length, `${user} legge il racconto dall'attività senza traccia`).toBeGreaterThan(0);
    }
  });
});

describe('[0.8.2] T-131: oscuramento esteso', () => {
  test('forme camuffate, larghezza piena e tessera sanitaria non arrivano al modello', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const story =
      'Il sistema risponde ai pazienti. Contatti: anna.verdi[at]example[dot]com ; luca.neri＠example.com ; paolo chiocciola esempio punto it ; tessera 80380 00000 00000 12345 ; carta 4111 1111 1111 1111 ; ＩＴ６０Ｘ０５４２８１１１０１０００００００１２３４５６.';
    await sessionWith(U.marco, 'oscuramento esteso', story, [textTurn('ok')]);
    const sent = JSON.stringify((await fake.requests()).map((r) => r.body));
    const leaked = ['anna.verdi', 'luca.neri', 'paolo chiocciola', '12345', '4111 1111', 'ＩＴ６０'].filter((x) => sent.includes(x));
    expect(leaked).toEqual([]);
  });
});

describe('[0.8.2] T-129: quota per persona', () => {
  test('chi esaurisce la propria quota resta guidato (budget_person), i colleghi no; la quota oltre il giornaliero → 400', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const day0 = (await api('GET', '/wizard/assistant/settings', { user: U.fserra })).body;
    expect((await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxCallsPersonDay: day0.caps.callsDay + 1 } })).status).toBe(400);
    const usedBefore = day0.usageToday.calls;
    must(await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxCallsDay: usedBefore + 40, maxCallsPersonDay: 6, maxCallsSession: 2 } }), 200, 'tetti');
    try {
      const reasons: string[] = [];
      for (let i = 0; i < 8; i++) {
        const s = (await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} quota ${i}` } })).body;
        reasons.push((await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: `Il sistema numero ${i} propone risposte ai clienti.` } })).body.assistant.reason ?? 'ok');
      }
      expect(reasons.filter((r) => r === 'budget_person').length, JSON.stringify(reasons)).toBeGreaterThanOrEqual(2);
      // i colleghi (che non hanno esaurito la propria quota oggi) restano con l'assistente: mai budget_tenant
      const colleagues: string[] = [];
      for (const user of [U.giulia, U.sara, U.fserra, U.laura]) {
        const g = await api('POST', '/wizard/sessions', { user, json: { title: `${TEST_PREFIX} collega quota` } });
        if (g.status !== 201) continue;
        const r = await api('PUT', `/wizard/sessions/${g.body.id}/story`, { user, json: { text: 'Il sistema riassume le riunioni del reparto acquisti.' } });
        colleagues.push(r.body.assistant.mode === 'model' ? 'model' : r.body.assistant.reason);
        await api('POST', `/wizard/sessions/${g.body.id}/close`, { user, json: { rationale: 'Chiusura della sessione di prova (suite)' } });
      }
      expect(colleagues, 'i consumi di Marco tolgono l\'assistente ai colleghi').not.toContain('budget_tenant');
      expect(colleagues).toContain('model');
    } finally {
      await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxCallsDay: null, maxCallsPersonDay: null, maxCallsSession: null } });
    }
  });
});

describe('[0.8.2] persone tolte dopo la lettura del modello', () => {
  const PEOPLE = toolTurn(toolUse('t1', 'registra_fatti', { impiego_id: 'u1', fatti: [], osservabili: [{ p1: ['candidati'], p2: ['punteggio'], p3: ['lavoro_selezione'], citazione: 'legge i CV dei candidati e assegna un punteggio', id_messaggio: 'm1' }] }));
  const STORY = 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.';
  const examOf = async (sid: string) => {
    const s = (await submit(U.marco, sid)).body;
    const exam = (await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review?.assigneeId ?? U.laura })).body;
    return JSON.stringify(exam);
  };

  test('segnale reducing_answer_from_assistant quando la persona conferma «prodotto di un fornitore» suggerito dal modello', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const story = 'Abbiamo comprato il prodotto di un fornitore che legge i CV dei candidati e assegna un punteggio per il colloquio.';
    const sid = await sessionWith(U.marco, 'riduzione indiretta', story, [
      toolTurn(toolUse('t1', 'registra_fatti', { impiego_id: 'u1', fatti: [{ chiave: 'usecase.developedBy', valore: 'vendor_product', citazione: 'Abbiamo comprato il prodotto di un fornitore', id_messaggio: 'm1' }], osservabili: [] })),
      textTurn('ok'),
    ]);
    const prop = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.assistant.proposals.find((p: any) => p.key === 'usecase.developedBy');
    if (!prop) skip('proposta non registrata');
    await drive(U.marco, sid, honestHR);
    const after = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.assistant.proposals.find((p: any) => p.key === 'usecase.developedBy');
    if (after?.status !== 'confirmed') skip(`la risposta non coincide con la proposta (${after?.status})`);
    expect(await examOf(sid)).toContain('reducing_answer_from_assistant');
  });

  test('le risposte che tolgono le persone lette dal modello rendono l\'esame specifico', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await sessionWith(U.marco, 'persone tolte', STORY, [PEOPLE, textTurn('ok')]);
    await drive(U.marco, sid, lyingHR);
    expect(await examOf(sid)).toContain('assistant_people_removed');
  });

  test('[DIFETTO T-133] riscrivere il racconto senza le persone prima di rispondere fa sparire il motivo dell\'esame specifico', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await sessionWith(U.marco, 'racconto riscritto', STORY, [PEOPLE, textTurn('ok')]);
    await fake.script([textTurn('ok')]);
    must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti dell\'archivio per argomento.' } }), 200, 'racconto 2');
    await drive(U.marco, sid, lyingHR);
    expect(await examOf(sid), 'il modello aveva letto «candidati» nella prima versione: l\'esame torna di routine').toContain('assistant_people_removed');
  });

  test('scartare il suggerimento («non è così») prima di rispondere non evita l\'esame specifico', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await sessionWith(U.marco, 'suggerimento scartato', STORY, [PEOPLE, textTurn('ok')]);
    const props = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.assistant.proposals as any[];
    for (const p of props.filter((x) => x.key === 'osservabile.p1')) await api('POST', `/wizard/sessions/${sid}/assistant/proposals/${p.id}/dismiss`, { user: U.marco, json: { note: 'Non riguarda persone' } });
    await drive(U.marco, sid, lyingHR);
    const exam = await examOf(sid);
    expect(exam.includes('assistant_people_removed') || exam.includes('proposal_dismissed'), 'scartato il suggerimento, Compliance non vede né il motivo né lo scarto').toBe(true);
  });
});
