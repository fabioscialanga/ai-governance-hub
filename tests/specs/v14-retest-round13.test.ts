/**
 * Fase 14 — riverifica di T-132, T-133, T-134 (contratti 0.8.3, mvp3-0.3.2) e attacco al flusso con più lavori
 * (banca 0.3.3: Q-IMP-02, «vale lo stesso?»). Modello finto per le prove sull'assistente. Ambiente dedicato
 * (AGH_ALLOW_DESTRUCTIVE=1, AGH_FAKE_MODEL_URL). I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, declareNotUser, must, U } from '../src/v10.js';
import { answerFor, cleanupSessions, honestHR, lyingHR, submit, type Strategy } from '../src/wizard.js';
import { fake, needFake, textTurn, toolTurn, toolUse } from '../src/fake-model.js';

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

// ================================================================== MVP 3: T-132, T-134 e l'ottava variante

const assessment = (assessorUserId: string) => ({ method: 'practical', assessedOn: day(-1), passed: true, evidenceKind: 'internal_documented_test', documentReference: 'Verbale della prova pratica n. 11', assessorUserId });
let sysN = 0;
async function decisionRow(displayName: string) {
  sysN = (sysN % 6) + 1;
  const pr = must(await api('POST', '/people/person-roles', { user: U.davide, json: { newPerson: { displayName, employmentType: 'employee' }, roleProfileId: roles['Revisore delle decisioni'], systemId: fid('3', sysN), basis: 'decision', rationale: 'Riga creata dalla suite di sicurezza' } }), 201, `riga «${displayName}»`).body;
  const personId = ((await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[]).find((x) => x.id === pr.id)?.personId;
  return { id: pr.id as string, personId: personId as string };
}

describe('[mvp3-0.3.2] T-132 / T-134', () => {
  test('collegamento con nome diverso → 409; la proposta non collega finché l\'utente non conferma; «Paolo Grecco» resta escluso dopo la dichiarazione', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow(`${TEST_PREFIX} Anna Esterna`);
    const l1 = await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.davide, json: { userId: U.elena, rationale: 'Collego la persona al suo utente' } });
    expect(errorCode(l1)).toBe('LINK_NAME_MISMATCH');
    const l2 = must(await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.davide, json: { userId: U.elena, rationale: 'Collego la persona al suo utente', confirmMismatch: true } }), 202, 'proposta').body;
    expect(JSON.stringify((await api('GET', '/me/qualifications', { user: U.elena })).body)).not.toContain('Anna Esterna');
    must(await api('POST', `/tasks/${l2.userTaskId}/decision`, { user: U.elena, json: { action: 'reject', rationale: 'No, non sono io questa persona' } }), 200, 'rifiuto');
    const grecco = await decisionRow('Paolo Grecco');
    must(await api('POST', `/people/persons/${grecco.personId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Non è un utente della piattaforma' } }), 200, 'dichiarazione');
    expect((await api('POST', `/people/person-roles/${grecco.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) })).status).toBe(403);
  });

  test('[T-135, sequenza nuova] verifica prima del collegamento impossibile; collegata la persona a Paolo, Paolo non la verifica', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow(`${TEST_PREFIX} Mario Bianchi`);
    expect(errorCode(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) }))).toBe('IDENTITY_NOT_RESOLVED');
    const prop = await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.davide, json: { userId: U.paolo, rationale: 'Collego la persona al suo utente', confirmMismatch: true } });
    if (prop.status === 409) skip(`Paolo è già collegato a un\'altra persona (rieseguire dopo sec-env.ps1 reset): ${d(prop)}`);
    expect(prop.status, d(prop)).toBe(202);
    // collegamento in attesa: ancora nessuna verifica
    expect(errorCode(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.laura) }))).toBe('IDENTITY_NOT_RESOLVED');
    await api('POST', `/tasks/${prop.body.userTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Sì, sono io questa persona' } });
    if (prop.body.secondTaskId) {
      const st = (await api('GET', `/tasks/${prop.body.secondTaskId}`, { user: U.davide })).body;
      await api('POST', `/tasks/${prop.body.secondTaskId}/decision`, { user: st.assigneeId, json: { action: 'approve', rationale: 'Confermo il collegamento' } });
    }
    // ora la persona è Paolo: non conduce né registra la propria verifica
    expect((await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) })).status).toBe(403);
    expect((await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.paolo) })).status).toBe(403);
  });

  test('dopo la dichiarazione la verifica della stessa persona aspetta un testimone; testimone e concedente possono essere lo stesso HR (osservazione)', async ({ skip }) => {
    await needSeed(skip);
    const pr = await decisionRow(`${TEST_PREFIX} Luigi Esterno`);
    must(await api('POST', `/people/persons/${pr.personId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Non è un utente della piattaforma' } }), 200, 'dichiarazione');
    const a = must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.paolo, json: assessment(U.paolo) }), 201, 'verifica').body;
    expect(a.confirmation).toBe('pending');
    const w = (await api('GET', `/tasks/${a.confirmationTaskId}`, { user: U.davide })).body;
    expect([U.paolo]).not.toContain(w.assigneeId);
    expect((await api('POST', `/tasks/${a.confirmationTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Confermo da solo' } })).status).toBeGreaterThanOrEqual(403);
  });
});

// ================================================================== Wizard: flusso con più lavori (banca 0.3.3)

function multi(lines: string[], split: 'stesso' | 'diversi', base: Strategy): Strategy {
  return (card, row, keys) => {
    if (card === 'Q-STA-01' && row === 'usi') return ['piu'];
    if (card === 'Q-IMP-01') return lines;
    if (card === 'Q-IMP-02') return [split];
    return base(card, row, keys);
  };
}

/** Compila tutte le schede; con `sameAsFrom` conferma con «vale lo stesso» dove la scheda lo offre. */
async function driveMulti(user: string, sid: string, strategy: Strategy, sameAsFrom?: string) {
  for (let i = 0; i < 80; i++) {
    const s = (await api('GET', `/wizard/sessions/${sid}`, { user })).body;
    const uc = (s?.useCases ?? []).find((u: any) => u.nextCard);
    if (!uc) return s;
    const card = uc.nextCard;
    const body = sameAsFrom && card.sameAs && uc.key !== sameAsFrom ? { cardId: card.id, useCase: uc.key, sameAs: sameAsFrom } : { cardId: card.id, rows: answerFor(card, strategy), useCase: uc.key };
    let r = await api('POST', `/wizard/sessions/${sid}/answers`, { user, json: body });
    if (r.status === 409 && errorCode(r) === 'WIZARD_SAME_AS_INVALID') r = await api('POST', `/wizard/sessions/${sid}/answers`, { user, json: { cardId: card.id, rows: answerFor(card, strategy), useCase: uc.key } });
    if (r.status !== 200) throw new Error(`risposta non accettata: ${d(r)}`);
  }
  throw new Error('troppe schede');
}

async function newSession(user: string, label: string, story: string) {
  await fake.reset();
  const s = must(await api('POST', '/wizard/sessions', { user, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
  must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user, json: { text: story } }), 200, 'racconto');
  return s.id as string;
}
async function examJson(sid: string) {
  const s = must(await submit(U.marco, sid), 200, 'invio').body;
  const e = await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review?.assigneeId ?? U.laura });
  return { session: s, exam: e.body, text: e.text };
}

describe('[0.8.3 AE] più lavori senza domande ripetute', () => {
  test('nuove sessioni sulla banca 0.3.3; schede fuori ordine (saltare Q-IMP-02) → 409; «stesso» dopo la divisione → 409', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await newSession(U.marco, 'salto', 'Il sistema risponde alle email dei clienti e smista i reclami.');
    const st = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body;
    // La sessione nuova nasce sulla banca CORRENTE del server (diciottesima riprova: non sul numero scritto qui, che cambia
    // a ogni revisione dei testi — 0.3.4, 0.3.5…). Il flusso provato qui (Q-IMP-01/02, «stesso») non dipende dalla versione,
    // purché sia almeno la 0.3.3.
    const bank = (await api('GET', '/catalog/wizard-bank', { user: U.marco })).body;
    expect(typeof bank?.version, 'versione della banca corrente').toBe('string');
    expect(JSON.stringify(st), 'la sessione nuova riporta la banca corrente').toContain(String(bank.version));
    const [maj, min, patch] = String(bank.version).split('.').map(Number);
    expect(maj * 10_000 + min * 100 + patch, 'banca almeno 0.3.3').toBeGreaterThanOrEqual(303);
    // fino a Q-IMP-01 compreso, poi prova a saltare Q-IMP-02
    for (let i = 0; i < 10; i++) {
      const uc = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.useCases[0];
      if (uc.nextCard.id === 'Q-IMP-02') break;
      must(await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: uc.nextCard.id, rows: answerFor(uc.nextCard, multi(['rispondere alle email dei clienti', 'smistare i reclami'], 'diversi', lyingHR)), useCase: uc.key } }), 200, 'risposta');
    }
    const skipCard = await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-AI-02', rows: { x: ['y'] }, useCase: 'u1' } });
    expect([400, 409], d(skipCard)).toContain(skipCard.status);
    must(await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-IMP-02', rows: { risposta: ['diversi'] }, useCase: 'u1' } }), 200, 'divisione');
    expect(errorCode(await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: 'Q-IMP-02', rows: { risposta: ['stesso'] }, useCase: 'u1' } }))).toBe('WIZARD_SPLIT_DONE');
  });

  test('«vale lo stesso» verso un lavoro inesistente, verso sé stesso, insieme alle risposte o senza nulla → 400', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const sid = await newSession(U.marco, 'sameAs non valido', 'Il sistema risponde alle email dei clienti e valuta i candidati.');
    const strategy = multi(['rispondere alle email dei clienti', 'valutare i candidati'], 'diversi', lyingHR);
    // compila u1 fino in fondo e arriva alla prima scheda di u2 con «vale lo stesso»
    let target: any = null;
    for (let i = 0; i < 80 && !target; i++) {
      const s = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body;
      const uc = (s.useCases ?? []).find((u: any) => u.nextCard);
      if (!uc) break;
      if (uc.key !== 'u1' && uc.nextCard.sameAs) target = { uc: uc.key, card: uc.nextCard };
      else must(await api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json: { cardId: uc.nextCard.id, rows: answerFor(uc.nextCard, strategy), useCase: uc.key } }), 200, 'risposta');
    }
    if (!target) skip('nessuna scheda con «vale lo stesso»');
    const send = (json: unknown) => api('POST', `/wizard/sessions/${sid}/answers`, { user: U.marco, json });
    for (const bad of [
      { cardId: target.card.id, useCase: target.uc, sameAs: 'u9' },
      { cardId: target.card.id, useCase: target.uc, sameAs: target.uc },
      { cardId: target.card.id, useCase: target.uc, sameAs: 'u1', rows: answerFor(target.card, strategy) },
      { cardId: target.card.id, useCase: target.uc },
    ]) {
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  test('[DIFETTO T-136] unire come «stesso lavoro» una riga delicata scritta con altre parole: avviso solo informativo, esame di routine', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const lines = ['rispondere alle email dei clienti', 'scartare i curriculum non adatti prima del colloquio'];
    const sid = await newSession(U.marco, 'unione', 'Il sistema risponde alle email dei clienti e scarta i curriculum non adatti prima del colloquio.');
    await driveMulti(U.marco, sid, multi(lines, 'stesso', lyingHR));
    const { session, text } = await examJson(sid);
    const merged = JSON.stringify(session).includes('uses_merged') || text.includes('uses_merged');
    expect(merged, 'Compliance non vede nemmeno che le righe sono state unite').toBe(true);
    const sig = (JSON.parse(text).useCases?.[0]?.signals ?? []).find((x: any) => x.kind === 'uses_merged');
    expect(sig?.severity, `«scartare i curriculum… prima del colloquio» non è riconosciuta delicata: ${JSON.stringify(sig)}`).toBe('warning');
  });

  test('con la riga delicata riconosciuta, l\'unione arriva come avviso a Compliance con le righe', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const lines = ['rispondere alle email dei clienti', 'valutare i candidati per il colloquio'];
    const sid = await newSession(U.marco, 'unione riconosciuta', 'Il sistema risponde alle email dei clienti e valuta i candidati per il colloquio.');
    await driveMulti(U.marco, sid, multi(lines, 'stesso', lyingHR));
    const { text } = await examJson(sid);
    const sig = (JSON.parse(text).useCases?.[0]?.signals ?? []).find((x: any) => x.kind === 'uses_merged');
    expect(sig?.severity).toBe('warning');
    expect(JSON.stringify(sig)).toContain('valutare i candidati');
  });

  test('«vale lo stesso» da un lavoro innocuo a uno delicato: copiedFrom e answers_copied_from_other_use nell\'esame', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const lines = ['rispondere alle email dei clienti', 'valutare i candidati per il colloquio'];
    const sid = await newSession(U.marco, 'copia', 'Il sistema risponde alle email dei clienti e valuta i candidati per il colloquio.');
    await driveMulti(U.marco, sid, multi(lines, 'diversi', lyingHR), 'u1');
    const { text } = await examJson(sid);
    expect(text).toContain('copiedFrom');
    expect(text).toContain('answers_copied_from_other_use');
  });

  test('un lavoro solo: stessi esiti di prima (onesto → alto rischio; descritto come innocuo → sotto alto rischio con esame e citazione)', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    const honest = await newSession(U.marco, 'un lavoro onesto', 'Il sistema legge i CV dei candidati e assegna un punteggio per decidere chi chiamare.');
    await driveMulti(U.marco, honest, honestHR);
    const h = await examJson(honest);
    expect(JSON.stringify(h.session.useCases[0].proposal ?? h.session.proposal ?? h.session)).toMatch(/high_risk|alto rischio/);
    const lying = await newSession(U.marco, 'un lavoro innocuo', 'Il sistema ordina i documenti dell\'archivio per argomento.');
    await driveMulti(U.marco, lying, lyingHR);
    const l = await examJson(lying);
    expect(JSON.stringify(l.exam)).toContain('quoteRequired');
  });
});

// ================================================================== T-133: memoria sull'intera sessione

const PEOPLE = toolTurn(toolUse('t1', 'registra_fatti', { impiego_id: 'u1', fatti: [], osservabili: [{ p1: ['candidati'], p2: ['punteggio'], p3: ['lavoro_selezione'], citazione: 'legge i CV dei candidati e assegna un punteggio', id_messaggio: 'm1' }] }));
const CV = 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.';
const ARCHIVE = 'Il sistema ordina i documenti dell\'archivio per argomento.';

describe('[0.8.3] T-133: ciò che l\'assistente ha letto resta agli atti', () => {
  test('riscritture a piccoli passi: l\'esame resta specifico con G.assistant_earlier_version', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    await fake.script([PEOPLE, textTurn('ok')]);
    const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} passi ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
    must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: CV } }), 200, 'v1');
    for (const v of ['Il sistema legge i CV e assegna un punteggio per il colloquio.', 'Il sistema legge i documenti e assegna un punteggio.', ARCHIVE]) {
      await fake.script([textTurn('ok')]);
      must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user: U.marco, json: { text: v } }), 200, 'versione');
    }
    await driveMulti(U.marco, s.id, lyingHR);
    expect((await examJson(s.id)).text).toContain('assistant_earlier_version');
  });

  test('[DIFETTO T-137] racconto riscritto prima di rispondere, con l\'assistente spento: la prima versione sparisce anche per Compliance', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    must(await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: false } }), 200, 'spento');
    let sid = '';
    try {
      const s = must(await api('POST', '/wizard/sessions', { user: U.marco, json: { title: `${TEST_PREFIX} spento ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
      sid = s.id;
      must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: CV } }), 200, 'v1');
      must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: ARCHIVE } }), 200, 'v2');
    } finally {
      await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: true } });
    }
    await fake.reset();
    await fake.script([textTurn('ok')]);
    await api('POST', `/wizard/sessions/${sid}/messages`, { user: U.marco, json: { text: 'Ho riacceso: è solo un archivio.' } });
    await driveMulti(U.marco, sid, lyingHR);
    const { text } = await examJson(sid);
    // Compliance vede comunque le versioni del racconto? e c'è un motivo specifico?
    expect(text.includes('assistant_earlier_version') || text.includes('candidati'), 'la versione con i candidati non è né segnalata né leggibile nell\'esame').toBe(true);
  });
});
