/**
 * Fase 15 — riverifica di T-135, T-136, T-137 (contratti 0.8.4, mvp3-0.3.3). Modello finto. Ambiente dedicato
 * (AGH_ALLOW_DESTRUCTIVE=1, AGH_FAKE_MODEL_URL). I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, must, U } from '../src/v10.js';
import { answerFor, cleanupSessions, lyingHR, submit, type Strategy } from '../src/wizard.js';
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

const assessment = (assessorUserId: string) => ({ method: 'practical', assessedOn: day(-1), passed: true, evidenceKind: 'internal_documented_test', documentReference: 'Verbale della prova pratica n. 15', assessorUserId });

// ================================================================== T-135: invariante d'identità

describe('[mvp3-0.3.3] T-135: invariante d\'identità', () => {
  const rows = async () => (await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[];
  async function row(name: string, n: number) {
    const pr = await api('POST', '/people/person-roles', { user: U.davide, json: { newPerson: { displayName: name, employmentType: 'employee' }, roleProfileId: roles['Revisore delle decisioni'], systemId: fid('3', n), basis: 'decision', rationale: 'Riga creata dalla suite di sicurezza' } });
    if (pr.status !== 201) return null;
    return { id: pr.body.id as string, personId: (await rows()).find((x) => x.id === pr.body.id)?.personId as string };
  }
  // verificatori candidati non ancora collegati a una persona (altri test della suite ne collegano alcuni)
  const ASSESSORS = () => [U.paolo, U.laura];

  test('[T-135, sequenza nuova] una persona in attesa di collegamento non si verifica: 409 con il passo successivo', async ({ skip }) => {
    await needSeed(skip);
    const r = await row(`${TEST_PREFIX} Mario Bianchi`, 5);
    if (!r) skip('riga non creata');
    const early = await api('POST', `/people/person-roles/${r!.id}/assessments`, { user: U.laura, json: assessment(U.laura) });
    expect(errorCode(early)).toBe('IDENTITY_NOT_RESOLVED');
    expect(early.body?.error?.details?.next).toBe('link_or_declare');
  });

  test('[T-138, sequenza nuova] la contestazione chiude la persona: qualificazione revocata, nessun ricollegamento a chi ha condotto la verifica', async ({ skip }) => {
    await needSeed(skip);
    const firstUsers: [string, string][] = [['Elena Marchi', U.elena], ['Sara Vitale', U.sara], ['Chiara Bassi', U.chiara], ['Roberto Ferri', U.roberto]];
    for (const [name, user] of firstUsers) {
      const r = await row(name, 6);
      if (!r) continue;
      const link = await api('POST', `/people/persons/${r.personId}/link-user`, { user: U.davide, json: { userId: user, rationale: 'Collego la persona al suo utente' } });
      if (link.status !== 200) continue;
      const a = must(await api('POST', `/people/person-roles/${r.id}/assessments`, { user: U.davide, json: assessment(U.paolo) }), 201, 'verifica').body;
      must(await api('POST', `/tasks/${a.confirmationTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Sì, la verifica l\'ho condotta io' } }), 200, 'conferma');
      const gc = (await api('GET', `/people/person-roles/${r.id}/grant-conditions`, { user: U.davide })).body;
      const gt = (await api('GET', `/tasks/${gc.taskId}`, { user: U.davide })).body;
      must(await api('POST', `/tasks/${gc.taskId}/decision`, { user: gt.assigneeId, json: { action: 'approve', rationale: 'Concedo la qualificazione' } }), 200, 'concessione');
      // il primo utente contesta: la persona si chiude e la qualificazione è revocata
      must(await api('POST', `/tasks/${link.body.noticeTaskId}/decision`, { user, json: { action: 'reject', rationale: 'No, non sono io questa persona' } }), 200, 'contestazione');
      const q1 = (await rows()).find((x) => x.id === r.id);
      expect(q1?.qualification?.status, 'qualificazione ancora valida dopo la contestazione').not.toBe('valid');
      // la persona chiusa non si ricollega (nemmeno a chi ha condotto la verifica)
      const relink = await api('POST', `/people/persons/${r.personId}/link-user`, { user: U.davide, json: { userId: U.paolo, rationale: 'Collego la persona al suo utente', confirmMismatch: true } });
      expect(relink.status, d(relink)).toBe(409);
      expect(JSON.stringify((await api('GET', '/me/qualifications', { user })).body)).not.toContain(name);
      return;
    }
    skip('nessun utente libero da collegare (rieseguire dopo sec-env.ps1 reset)');
  });
});

// ================================================================== Wizard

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
async function newSession(user: string, label: string, story?: string) {
  const s = must(await api('POST', '/wizard/sessions', { user, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } }), 201, 'sessione').body;
  if (story) must(await api('PUT', `/wizard/sessions/${s.id}/story`, { user, json: { text: story } }), 200, 'racconto');
  return s.id as string;
}
async function exam(sid: string, user = U.marco) {
  const s = must(await submit(user, sid), 200, 'invio').body;
  const e = await api('GET', `/wizard/sessions/${sid}/exam`, { user: s.review?.assigneeId ?? U.laura });
  return { session: s, body: e.body, text: e.text };
}
const examKindOf = (e: any) => JSON.stringify(e.body.useCases?.map((u: any) => u.exam?.kind ?? u.proposal?.exam?.kind ?? null));

describe('[0.8.4] T-136: righe unite come «stesso lavoro»', () => {
  test('[DIFETTO T-139] la riga delicata è la seconda: le risposte pensate per la prima danno un esito basso e l\'esame resta di routine', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const lines = ['rispondere alle email dei clienti', 'assegnare un punteggio ai candidati per il colloquio'];
    const sid = await newSession(U.marco, 'unione seconda riga', 'Il sistema risponde alle email dei clienti e assegna un punteggio ai candidati per il colloquio.');
    // risposte pensate per la prima riga: macchine, nessun dato (lyingHR)
    await driveAll(U.marco, sid, multi(lines, 'stesso', lyingHR));
    const e = await exam(sid);
    const sig = (e.body.useCases?.[0]?.signals ?? []).find((x: any) => x.kind === 'uses_merged');
    expect(sig?.severity).toBe('warning');
    expect(JSON.stringify(sig)).toContain('assegnare un punteggio ai candidati');
    expect(e.text.includes('"kind":"specific"') || e.text.includes('G.uses_merged'), `esame ${examKindOf(e)}: l'unione con una riga delicata non rende l'esame specifico`).toBe(true);
  });
});

describe('[0.8.4] T-137: stesure del racconto', () => {
  test('stesure conservate e lette all\'invio: la prima stesura (delicata) arriva all\'esame', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const sid = await newSession(U.marco, 'stesure', 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.');
    must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti dell\'archivio per argomento.' } }), 200, 'v2');
    await driveAll(U.marco, sid, lyingHR);
    const e = await exam(sid);
    expect(e.text).toContain('candidati');
    expect(e.text).toContain('story_rewritten');
  });

  test('[DIFETTO T-140] con la quota personale esaurita l\'assistente non entra: racconto riscritto, esame senza motivo specifico', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const used = (await api('GET', '/wizard/assistant/settings', { user: U.fserra })).body;
    must(await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxCallsPersonDay: 1 } }), 200, 'quota');
    let sid = '';
    try {
      // la quota di Marco è già esaurita dai test precedenti; altrimenti la esaurisce questa sessione
      const burn = await newSession(U.marco, 'consumo', 'Il sistema riassume le riunioni del reparto vendite.');
      void burn;
      sid = await newSession(U.marco, 'riscritto senza assistente', 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.');
      const v = (await api('GET', `/wizard/sessions/${sid}`, { user: U.marco })).body.assistant;
      if (v.used) skip('l\'assistente ha letto la sessione: quota non esaurita');
      must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.marco, json: { text: 'Il sistema ordina i documenti dell\'archivio per argomento.' } }), 200, 'v2');
      await driveAll(U.marco, sid, lyingHR);
      const e = await exam(sid);
      expect(e.text).toContain('candidati'); // la stesura resta leggibile
      expect(e.text.includes('G.story_rewritten_unread') || e.text.includes('"kind":"specific"'), `esame ${examKindOf(e)}: riscrittura non letta, motivo specifico assente`).toBe(true);
    } finally {
      await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { maxCallsPersonDay: used.custom ? used.caps.callsPerson : null } });
    }
  });

  test('più di tre stesure con la delicata come prima: all\'invio l\'assistente non la legge, ma l\'esame lo dice', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    must(await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: false } }), 200, 'spento');
    let sid = '';
    try {
      sid = await newSession(U.giulia, 'cinque stesure', 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.');
      for (const t of ['Il sistema ordina i CV.', 'Il sistema ordina i documenti.', 'Il sistema ordina i file.', 'Il sistema ordina i documenti dell\'archivio per argomento.']) {
        must(await api('PUT', `/wizard/sessions/${sid}/story`, { user: U.giulia, json: { text: t } }), 200, 'stesura');
      }
    } finally {
      await api('PATCH', '/wizard/assistant/settings', { user: U.fserra, json: { enabled: true } });
    }
    await fake.reset();
    await driveAll(U.giulia, sid, lyingHR);
    const e = await exam(sid, U.giulia);
    expect(e.text).toContain('candidati');
    expect(e.text).toContain('story_rewritten');
  });
});

describe('[0.8.4] invio e Q-IMP-01 che chiamano il modello', () => {
  test('doppio invio contemporaneo: una sola revisione; invio con il modello che fallisce: la sessione resta coerente', async ({ skip }) => {
    await needSeed(skip);
    needFake(skip);
    await fake.reset();
    const sid = await newSession(U.giulia, 'doppio invio', 'Il sistema riassume le email dei clienti del negozio.');
    await driveAll(U.giulia, sid, lyingHR);
    await fake.delay(1500);
    try {
      const rs = await Promise.all([submit(U.giulia, sid), submit(U.giulia, sid)]);
      expect(rs.filter((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status))).toHaveLength(1);
    } finally {
      await fake.delay(0);
    }
    const tasks = asList((await api('GET', '/tasks', { user: U.laura, query: { filter: 'todo', limit: 100 } })).body).filter((t) => t.wizardSessionId === sid && t.category === 'wizard_review');
    expect(tasks.length).toBeLessThanOrEqual(1);
    // invio con il modello in errore
    const sid2 = await newSession(U.giulia, 'invio con errore', 'Il sistema riassume le riunioni del reparto acquisti.');
    must(await api('PUT', `/wizard/sessions/${sid2}/story`, { user: U.giulia, json: { text: 'Il sistema riassume le riunioni del reparto acquisti e dei fornitori.' } }), 200, 'v2');
    await driveAll(U.giulia, sid2, lyingHR);
    await fake.reset();
    await fake.script(Array(6).fill({ httpStatus: 500 }));
    const r = await submit(U.giulia, sid2);
    expect(r.status, d(r)).toBe(200);
    expect(r.body.status).toBe('inviata');
    await fake.reset();
  });
});

// riferimenti per non perdere le importazioni usate in varianti future
void errorCode;
void toolTurn;
void toolUse;
void textTurn;
