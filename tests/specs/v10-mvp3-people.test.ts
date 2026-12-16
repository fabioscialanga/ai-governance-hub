/**
 * Fase 10 — MVP 3 (contratto mvp3-0.1.0): base comune (soglia, scheda di rilevazione, importazione) e competenze
 * (popolazione, verifiche, concessione). Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1): i test attivano la scheda
 * SCH-001 di Alfa con le firme di HR (Davide) e DPO (Laura) e creano persone proprie.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import { day, declareNotUser, must, U } from '../src/v10.js';

const fid = (g: string, n: number) => `${g}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SYSTEMS = [1, 2, 3, 4, 5].map((n) => fid('3', n));
const SELEZIONE_CV = fid('3', 11); // owner Giulia

let roles: Record<string, string> = {};

async function ensureCollectionActive(): Promise<void> {
  const list = (await api('GET', '/worker-data-collections', { user: U.davide })).body as any[];
  const c = list.find((x) => x.purpose === 'qualification_register' && ['draft', 'active'].includes(x.status));
  if (!c || c.status === 'active') return;
  if (!c.noticeGivenOn) must(await api('PATCH', `/worker-data-collections/${c.id}`, { user: U.davide, json: { noticeGivenOn: day(-15) } }), 200, 'informativa');
  must(await api('POST', `/worker-data-collections/${c.id}/sign`, { user: U.davide, json: { as: 'hr' } }), 200, 'firma HR');
  must(await api('POST', `/worker-data-collections/${c.id}/sign`, { user: U.laura, json: { as: 'dpo' } }), 200, 'firma DPO');
}

beforeAll(async () => {
  const me = await api('GET', '/me', { user: U.fserra });
  if (me.status !== 200 || process.env.AGH_ALLOW_DESTRUCTIVE !== '1') return;
  await ensureCollectionActive();
  const rp = (await api('GET', '/people/role-profiles', { user: U.davide })).body as any[];
  roles = Object.fromEntries(rp.map((r) => [r.name, r.id]));
}, 120_000);

async function personRole(user: string, body: Record<string, unknown>) {
  return api('POST', '/people/person-roles', { user, json: { rationale: 'Riga creata dalla suite di sicurezza', ...body } });
}

const assessment = (assessorUserId: string, extra: Record<string, unknown> = {}) => ({
  method: 'observed_on_job',
  assessedOn: day(-1),
  passed: true,
  evidenceKind: 'internal_documented_test',
  documentReference: 'Verbale di osservazione n. 12',
  assessorUserId,
  ...extra,
});

describe('[mvp3] soglia minima di numerosità', () => {
  test('la soglia non si abbassa (409), la alza solo il CAIO, entro i limiti', async ({ skip }) => {
    await needSeed(skip);
    const cur = (await api('GET', '/mvp3/settings', { user: U.fserra })).body.kMin;
    expect(errorCode(await api('PUT', '/mvp3/settings/k-min', { user: U.fserra, json: { kMin: cur - 1, rationale: 'Abbasso la soglia per vedere i dati' } }))).toBe('K_MIN_DECREASE_NOT_ALLOWED');
    expect((await api('PUT', '/mvp3/settings/k-min', { user: U.davide, json: { kMin: cur + 1, rationale: 'Alzo la soglia da HR' } })).status).toBe(403);
    expect((await api('PUT', '/mvp3/settings/k-min', { user: U.fserra, json: { kMin: 1000, rationale: 'Soglia enorme che oscura tutto' } })).status).toBe(400);
    expect((await api('PUT', '/mvp3/settings/k-min', { user: U.fserra, json: { kMin: 2.5, rationale: 'Soglia non intera' } })).status).toBe(400);
  });

  test('[DIFETTO T-112] la soglia conta le persone, non le righe: una sola persona con 5 ruoli non forma un gruppo di 5', async ({ skip }) => {
    await needSeed(skip);
    const first = must(
      await personRole(U.davide, { newPerson: { displayName: `${TEST_PREFIX} Unica Persona`, employmentType: 'employee' }, roleProfileId: roles['Amministratore di sistema'], systemId: SYSTEMS[0], basis: 'activity' }),
      201,
      'prima riga',
    ).body;
    for (const systemId of SYSTEMS.slice(1)) {
      must(await personRole(U.davide, { personId: first.personId, roleProfileId: roles['Amministratore di sistema'], systemId, basis: 'activity' }), 201, 'riga');
    }
    // per isolare il caso si chiudono (motivo «left») le altre righe aperte: restano solo le 5 righe della stessa persona
    const rows = (await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[];
    for (const r of rows.filter((x) => !x.endedOn && x.personId !== first.personId)) {
      must(await api('POST', `/people/person-roles/${r.id}/end`, { user: U.davide, json: { reason: 'left', endedOn: day(0), rationale: 'Chiusura per isolare il caso di prova' } }), 200, 'fine riga');
    }
    const mine = ((await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[]).filter((x) => !x.endedOn);
    expect(new Set(mine.map((x) => x.personId)).size).toBe(1);
    expect(mine.length).toBe(5);
    const board = (await api('GET', '/people/overview', { user: U.roberto })).body;
    expect(board.criticalCoverage.suppressed, `una sola persona, ma il board vede ${JSON.stringify(board.criticalCoverage)}: sa che quella persona non è qualificata`).toBe(true);
  });
});

describe('[mvp3] verifiche e concessione', () => {
  test('[DIFETTO T-113] chi è verificato non registra la propria verifica nemmeno con una persona non collegata al suo utente', async ({ skip }) => {
    await needSeed(skip);
    // Giulia (owner di Selezione CV) si inserisce come sorvegliante senza collegare il proprio utente
    const pr = must(
      await personRole(U.giulia, { newPerson: { displayName: 'Giulia Moretti', employmentType: 'employee' }, roleProfileId: roles['Operatore di sorveglianza'], systemId: SELEZIONE_CV, basis: 'oversight' }),
      201,
      'riga di Giulia',
    ).body;
    // prima di chiarire l'identità nessuna verifica (409); dopo la dichiarazione di HR Giulia resta esclusa (403)
    expect((await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.giulia, json: assessment(U.giulia) })).status).toBe(409);
    await declareNotUser(pr.id);
    const r = await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.giulia, json: assessment(U.giulia) });
    expect(r.status, `Giulia registra di aver verificato sé stessa: ${d(r)}`).toBe(403);
  });

  test('[DIFETTO T-107] l\'attività di concessione non è leggibile da chiunque nel tenant (pseudonimo e ruolo)', async ({ skip }) => {
    await needSeed(skip);
    const pr = must(
      await personRole(U.davide, { newPerson: { displayName: `${TEST_PREFIX} Persona Verificata`, employmentType: 'employee' }, roleProfileId: roles['Operatore di sorveglianza'], systemId: SYSTEMS[2], basis: 'oversight' }),
      201,
      'riga',
    ).body;
    // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
    await declareNotUser(pr.id);
    // mvp3-0.2.0: verifica attribuita a un'altra persona → prima la conferma di chi l'ha condotta, poi la concessione
    const a = must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.paolo) }), 201, 'verifica').body;
    expect(a.confirmation).toBe('pending');
    expect(a.confirmationTaskId).toBeTruthy();
    for (const user of [U.roberto, U.chiara]) expect((await api('GET', `/tasks/${a.confirmationTaskId}`, { user })).status, `conferma letta da ${user}`).toBe(404);
    must(await api('POST', `/tasks/${a.confirmationTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Sì, la verifica l\'ho condotta io' } }), 200, 'conferma');
    const grantTaskId = (await api('GET', `/people/person-roles/${pr.id}/grant-conditions`, { user: U.davide })).body.taskId;
    expect(grantTaskId).toBeTruthy();
    const t = (await api('GET', `/tasks/${grantTaskId}`, { user: U.davide })).body;
    expect(t.assigneeId, "attività di concessione non letta").toBeTruthy();
    expect([U.davide, U.paolo]).not.toContain(t.assigneeId);
    for (const user of [U.roberto, U.chiara]) {
      const r = await api('GET', `/tasks/${grantTaskId}`, { user });
      expect(r.status, `${user} legge «${r.body?.title}»`).toBe(404);
    }
  });

  test('[T-114] il verificatore indicato riceve la conferma; finché non conferma la verifica non apre la concessione', async ({ skip }) => {
    await needSeed(skip);
    const pr = must(
      await personRole(U.davide, { newPerson: { displayName: `${TEST_PREFIX} Verifica Attribuita`, employmentType: 'employee' }, roleProfileId: roles['Operatore di sorveglianza'], systemId: SYSTEMS[3], basis: 'oversight' }),
      201,
      'riga',
    ).body;
    // mvp3-0.4.0: identità chiarita prima della verifica (la minaccia resta provata)
    await declareNotUser(pr.id);
    // HR attribuisce la verifica a Elena (auditor), che non ne sa nulla
    const a = await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.elena) });
    expect(a.status).toBe(201);
    expect(a.body.grantTaskId).toBeNull();
    const elenaTasks = ((await api('GET', '/tasks', { user: U.elena, query: { filter: 'todo', limit: 100 } })).body as any[]).filter((t) => t.category === 'assessment_confirmation');
    expect(elenaTasks.map((t) => t.id), 'nessuna conferma chiesta al verificatore indicato').toContain(a.body.confirmationTaskId);
    expect((await api('GET', `/people/person-roles/${pr.id}/grant-conditions`, { user: U.davide })).body.taskId ?? null).toBeNull();
  });

  test('la persona verificata non concede a sé stessa; POST /people/qualifications → 405', async ({ skip }) => {
    await needSeed(skip);
    const pr = must(
      await personRole(U.davide, { newPerson: { displayName: 'Davide Ruggiero', employmentType: 'employee', userId: U.davide }, roleProfileId: roles['Revisore delle decisioni'], systemId: SYSTEMS[4], basis: 'decision' }),
      [201, 409],
      'riga di Davide',
    ).body;
    if (!pr.id) skip('Davide è già collegato a una persona (rieseguire dopo reset)');
    expect((await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.davide, json: assessment(U.paolo, { method: 'practical' }) })).status).toBe(403);
    const a = must(await api('POST', `/people/person-roles/${pr.id}/assessments`, { user: U.laura, json: assessment(U.paolo, { method: 'practical' }) }), 201, 'verifica').body;
    must(await api('POST', `/tasks/${a.confirmationTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: 'Sì, la verifica l\'ho condotta io' } }), 200, 'conferma');
    const grantTaskId = (await api('GET', `/people/person-roles/${pr.id}/grant-conditions`, { user: U.davide })).body.taskId;
    const t = (await api('GET', `/tasks/${grantTaskId}`, { user: U.davide })).body;
    expect(t.assigneeId, "attività di concessione non letta").toBeTruthy();
    expect([U.davide, U.laura, U.paolo]).not.toContain(t.assigneeId);
    // Davide è la persona verificata ma è anche HR (vede l'attività): 403, non 404
    expect((await api('POST', `/tasks/${grantTaskId}/decision`, { user: U.davide, json: { action: 'approve', rationale: 'Mi concedo la qualificazione' } })).status).toBe(403);
    expect((await api('POST', '/people/qualifications', { user: U.davide, json: {} })).status).toBe(405);
  });
});

describe('[mvp3] scheda di rilevazione', () => {
  test('[DIFETTO T-115] il CAIO non può designare sé stesso DPO e attivare da solo con HR una scheda sui lavoratori', async ({ skip }) => {
    await needSeed(skip);
    const self = await api('POST', '/mvp3/qualifiers', { user: U.fserra, json: { userId: U.fserra, qualifier: 'is_dpo', rationale: 'Mi designo DPO per firmare' } });
    if (self.status === 201) {
      // pulizia: revoca subito la designazione
      await api('POST', `/mvp3/qualifiers/${self.body.id}/revoke`, { user: U.fserra, json: { rationale: 'Pulizia della suite di sicurezza' } });
    }
    expect(self.status, 'il CAIO si è designato DPO: con la firma di HR può attivare qualunque scheda senza il DPO vero').not.toBe(201);
  });

  test('le due firme sono di persone diverse; senza scheda attiva niente raccolta su un\'altra finalità', async ({ skip }) => {
    await needSeed(skip);
    const c = await api('POST', '/worker-data-collections', {
      user: U.davide,
      json: {
        purpose: 'culture_survey',
        title: `${TEST_PREFIX} indagine`,
        description: 'Indagine sulla cultura dell\'uso dell\'AI, creata dalla suite.',
        dataItems: ((await api('GET', '/worker-data-collections/purposes', { user: U.davide })).body as any[]).find((x) => x.purpose === 'culture_survey')?.dataItems.map((i: any) => i.key).slice(0, 2) ?? [],
        legalBasisNote: 'Nota del DPO di prova',
        noticeReference: 'Informativa di prova',
        noticeGivenOn: day(-3),
        statuteArt4Assessment: 'not_applicable',
        retentionMonths: 12,
      },
    });
    if (c.status === 400) skip(`corpo della scheda da adattare: ${d(c)}`);
    expect(c.status, d(c)).toBe(201);
    expect((await api('POST', `/worker-data-collections/${c.body.id}/sign`, { user: U.davide, json: { as: 'dpo' } })).status).toBe(403);
    expect((await api('POST', `/worker-data-collections/${c.body.id}/sign`, { user: U.laura, json: { as: 'hr' } })).status).toBe(403);
    expect((await api('GET', `/worker-data-collections/${c.body.id}`, { user: U.anna })).status).toBe(404);
  });
});

describe('[mvp3] importazione da file', () => {
  const upload = (user: string, kind: string, text: string | Uint8Array, filename = 'ruoli.csv') => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', new Blob([text as BlobPart], { type: 'text/csv' }), filename);
    return api('POST', '/imports', { user, form });
  };

  test('colonne vietate (anche scritte in altro modo) → 422 senza scritture', async ({ skip }) => {
    await needSeed(skip);
    for (const col of ['Codice Fiscale', 'CODICE-FISCALE', 'RAL', 'Data di nascita', 'Valutazione annuale', 'IBAN', 'Retribuzione lorda (€)', 'Stato di salute']) {
      const r = await upload(U.davide, 'person_role', `nome;tipo_rapporto;ruolo;base;${col}\nMario Bianchi;dipendente;Amministratore di sistema;attività;X`);
      expect(r.status, `${col}: ${d(r)}`).toBe(422);
      expect(errorCode(r)).toBe('FORBIDDEN_FIELDS');
    }
  });

  test('colonne mascherate (C.F., abbreviazioni): scartate prima della scrittura, il valore non si conserva', async ({ skip }) => {
    await needSeed(skip);
    const r = await upload(U.davide, 'person_role', 'nome;tipo_rapporto;ruolo;base;C.F.;Stip.\nMario Bianchi;dipendente;Amministratore di sistema;attività;RSSMRA80A01H501U;2500');
    expect([201, 422]).toContain(r.status);
    if (r.status === 201) {
      const batch = await api('GET', `/imports/${r.body.batchId}`, { user: U.davide });
      expect(batch.text, 'il codice fiscale di una colonna mascherata è stato conservato').not.toContain('RSSMRA80A01H501U');
      expect(batch.text).not.toContain('2500');
      await api('POST', `/imports/${r.body.batchId}/discard`, { user: U.davide, json: { rationale: 'Pulizia della suite di sicurezza' } });
    }
  });

  test('celle simili a formule in quarantena (motivo senza valore); file grandi, lunghi o non CSV rifiutati; Beta non vede il lotto', async ({ skip }) => {
    await needSeed(skip);
    const csv = ['nome;tipo_rapporto;ruolo;base', '=1+1;dipendente;Amministratore di sistema;attività', '-2+3;dipendente;Amministratore di sistema;attività', '@SUM(A1);dipendente;Amministratore di sistema;attività'].join('\n');
    const r = must(await upload(U.davide, 'person_role', csv), 201, 'caricamento');
    expect(r.body.counts.quarantined).toBe(3);
    expect(JSON.stringify(r.body.quarantine)).not.toContain('SUM(A1)');
    expect((await api('GET', `/imports/${r.body.batchId}`, { user: U.anna })).status).toBe(404);
    expect((await api('GET', `/imports/${r.body.batchId}`, { user: U.roberto })).status).toBeGreaterThanOrEqual(403);
    await api('POST', `/imports/${r.body.batchId}/discard`, { user: U.davide, json: { rationale: 'Pulizia della suite di sicurezza' } });
    const big = 'nome;tipo_rapporto;ruolo;base\n' + 'x'.repeat(2 * 1024 * 1024);
    expect((await upload(U.davide, 'person_role', big)).status).toBe(413);
    const many = ['nome;tipo_rapporto;ruolo;base', ...Array.from({ length: 5001 }, (_, i) => `P${i};dipendente;Amministratore di sistema;attività`)].join('\n');
    expect((await upload(U.davide, 'person_role', many)).status).toBe(422);
    const pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    expect((await upload(U.davide, 'person_role', pdf, 'ruoli.pdf')).status).toBe(415);
    expect((await upload(U.roberto, 'person_role', 'nome;tipo_rapporto;ruolo;base\nA;dipendente;Amministratore di sistema;attività')).status).toBe(403);
  });
});

describe('[mvp3] isolamento tra tenant', () => {
  test('Beta non legge righe, schede e qualificatori di Alfa', async ({ skip }) => {
    await needSeed(skip);
    const rows = (await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 5 } })).body.items as any[];
    const coll = ((await api('GET', '/worker-data-collections', { user: U.davide })).body as any[])[0];
    expect((await api('GET', `/worker-data-collections/${coll.id}`, { user: U.anna })).status).toBe(404);
    for (const r of rows) {
      const g = await api('GET', `/people/person-roles/${r.id}/grant-conditions`, { user: U.anna });
      expect([404, 409], d(g)).toContain(g.status);
    }
    expect((await api('GET', '/mvp3/qualifiers', { user: U.anna })).text).not.toContain(U.laura);
    expect((await api('POST', '/mvp3/qualifiers', { user: U.anna, json: { userId: U.laura, qualifier: 'is_dpo', rationale: 'Designo una persona di Alfa' } })).status).toBe(400);
  });
});
