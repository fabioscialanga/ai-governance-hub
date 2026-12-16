/**
 * Fase 10 — MVP 2, tappa 1 (contratto 0.7.0): incidenti, azioni, comunicazioni dovute, politica, persone selezionabili.
 * Ogni test crea il proprio incidente su Forecast Vendite (owner Sara) con i ruoli del seed. Ambiente dedicato
 * (AGH_ALLOW_DESTRUCTIVE=1). I titoli [DIFETTO] indicano i difetti trovati in questo giro: falliscono finché non sono
 * corretti.
 */
import { describe, expect, test } from 'vitest';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed } from '../src/v2.js';
import {
  attachProof,
  containAndMark,
  day,
  incidentAtActions,
  isoAgo,
  must,
  newAction,
  passObligations,
  report,
  SYS,
  taskOf,
  triage,
  U,
  writeAndValidateRca,
} from '../src/v10.js';

const SECRET = 'RACCONTO-RISERVATO';

describe('[0.7.0] riservatezza e visibilità degli incidenti', () => {
  test('[DIFETTO T-106] il nome di chi segnala non deve uscire dalla cronologia per chi non può vederlo', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ reporter: U.chiara, label: 'riservatezza segnalante' });
    await triage(inc.id, { harmLevel: 3 }); // S2: visibile anche al board
    for (const user of [U.roberto, U.elena]) {
      const det = (await api('GET', `/incidents/${inc.id}`, { user })).body;
      expect(det.people.reporterName, 'il dettaglio nasconde il segnalante').toBeNull();
      const tl = await api('GET', `/incidents/${inc.id}/timeline`, { user });
      expect(tl.status).toBe(200);
      const names = (tl.body.items as any[]).map((e) => e.actorName);
      expect(names, `la cronologia vista da ${user} rivela chi ha segnalato`).not.toContain('Chiara Bassi');
    }
  });

  test('il testo del racconto non entra in cronologia, notifiche e registro dell\'organizzazione', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'testo riservato' });
    await triage(inc.id, { harmLevel: 3 });
    const tl = await api('GET', `/incidents/${inc.id}/timeline`, { user: U.fserra });
    expect(tl.text).not.toContain(SECRET);
    for (const user of [U.fserra, U.marco, U.sara, U.roberto, U.paolo]) {
      expect((await api('GET', '/notifications', { user, query: { limit: 100 } })).text).not.toContain(SECRET);
    }
    expect((await api('GET', '/audit-trail', { user: U.elena, query: { limit: 100, scope: 'all' } })).text).not.toContain(SECRET);
  });

  test('board: solo S1/S2; S3 e non classificati rispondono 404 su dettaglio, cronologia, analisi e comunicazioni', async ({ skip }) => {
    await needSeed(skip);
    const s3 = await report({ label: 'board S3' });
    await triage(s3.id, { harmLevel: 2 });
    for (const path of ['', '/timeline', '/rca', '/obligations']) {
      expect((await api('GET', `/incidents/${s3.id}${path}`, { user: U.roberto })).status, path).toBe(404);
    }
    const list = asList((await api('GET', '/incidents', { user: U.roberto, query: { status: 'all', limit: 100 } })).body);
    expect(list.map((i) => i.id)).not.toContain(s3.id);
  });

  test('procurement e hr non coinvolti: 404 sul dettaglio; un owner di un altro impiego non vede il racconto', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'non coinvolti' });
    await triage(inc.id, { harmLevel: 2 });
    for (const user of [U.chiara, U.davide]) expect((await api('GET', `/incidents/${inc.id}`, { user })).status).toBe(404);
    const g = await api('GET', `/incidents/${inc.id}`, { user: U.giulia });
    expect([200, 404]).toContain(g.status);
    if (g.status === 200) expect(g.body.whatHappened).toBeNull();
  });

  test('[DIFETTO T-107] un\'attività di un incidente non visibile non si legge con GET /tasks/:id', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'attività visibile' });
    const t = await taskOf(inc.id, 'incident_triage');
    expect(t).toBeDefined();
    // board (incidente non classificato), procurement e un owner di un altro impiego non vedono l'incidente
    for (const user of [U.roberto, U.chiara, U.giulia]) {
      expect((await api('GET', `/incidents/${inc.id}`, { user })).status).toBe(404);
      const r = await api('GET', `/tasks/${t!.id}`, { user });
      expect(r.status, `${user} legge l'attività di un incidente che per lui non esiste: ${d(r)}`).toBe(404);
    }
  });

  test('[DIFETTO T-108] GET /people con incidentId di un incidente non visibile non rivela chi lo gestisce', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'oracolo persone' });
    await triage(inc.id, { harmLevel: 2, manager: U.laura }); // S3: il board non lo vede
    expect((await api('GET', `/incidents/${inc.id}`, { user: U.roberto })).status).toBe(404);
    const r = await api('GET', '/people', { user: U.roberto, query: { purpose: 'action_verifier', incidentId: inc.id } });
    const flagged = (r.body?.items ?? []).filter((p: any) => p.excludedReason?.includes('Gestisce'));
    expect(r.status === 404 || flagged.length === 0, `il board ricava il responsabile di un incidente invisibile: ${JSON.stringify(flagged)}`).toBe(true);
  });

  test('GET /people: solo il proprio tenant, nessuna e-mail', async ({ skip }) => {
    await needSeed(skip);
    const a = await api('GET', '/people', { user: U.chiara, query: { purpose: 'action_owner' } });
    expect(a.status).toBe(200);
    expect(a.text).not.toMatch(/@/);
    expect(a.body.items.map((p: any) => p.id)).not.toContain(U.anna);
  });
});

describe('[0.7.0] separazione dei compiti sugli incidenti', () => {
  test('il responsabile dell\'impiego non classifica (403 + evento); la gravità inviata dal client → 400', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'sod triage' });
    const body = { family: 'degradation', harmLevel: 1, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: U.marco, rationale: 'Classifico il mio impiego' };
    const own = await api('POST', `/incidents/${inc.id}/triage`, { user: U.sara, json: body });
    expect(own.status).toBe(403);
    expect(errorCode(own)).toBe('SEGREGATION_OF_DUTIES');
    const forced = await api('POST', `/incidents/${inc.id}/triage`, { user: U.paolo, json: { ...body, severity: 's4' } });
    expect(forced.status).toBe(400);
    const r = await triage(inc.id, { harmLevel: 2, personalDataBreach: 'yes' });
    expect(r.incident.severity.value, 'una violazione di dati porta almeno a S2').toBe('s2');
    const org = asList((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 100, scope: 'all' } })).body);
    // il contratto (AC.2) chiama l'evento `authz.segregation_denied`; il backend scrive `security.segregation_denied`
    expect(org.some((e) => String(e.action).endsWith('segregation_denied') && e.actorId === U.sara), 'tentativo respinto non registrato').toBe(true);
  });

  test('il contenimento lo conferma una seconda persona: chi ha disposto la misura → 403', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'sod contenimento' });
    await triage(inc.id, { harmLevel: 3 }); // S2: seconda persona
    must(
      await api('POST', `/incidents/${inc.id}/containments`, {
        user: U.paolo,
        json: { level: 'c1', description: 'Controllo umano su ogni previsione.', proportionalityRationale: 'Proporzionata al danno.', appliedAt: isoAgo(60) },
      }),
      201,
      'misura',
    );
    const c = (await api('GET', `/incidents/${inc.id}`, { user: U.fserra })).body.containments[0];
    const self = await api('POST', `/incidents/${inc.id}/containments/${c.id}/confirm`, { user: U.paolo, json: { rationale: 'Confermo la mia misura' } });
    expect(self.status).toBe(403);
    expect(errorCode(self)).toBe('SEGREGATION_OF_DUTIES');
    expect((await api('POST', `/incidents/${inc.id}/containments/${c.id}/confirm`, { user: U.fserra, json: { rationale: 'Confermo da seconda persona' } })).status).toBe(200);
    expect((await api('POST', `/incidents/${inc.id}/containments/${c.id}/confirm`, { user: U.fserra, json: { rationale: 'Confermo ancora una volta' } })).status).toBe(409);
  });

  test('esclusione di una comunicazione: chi la propone non la approva; i termini non si allungano dal client', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'esclusione', systemId: SYS.selezioneCv });
    await triage(inc.id, { harmLevel: 2, personalDataBreach: 'to_assess' });
    const obls = (await api('GET', `/incidents/${inc.id}/obligations`, { user: U.laura })).body.items as any[];
    const o = obls.find((x) => x.allowedActions.includes('exclude'));
    expect(o, `nessuna comunicazione escludibile: ${JSON.stringify(obls.map((x) => [x.regime, x.status]))}`).toBeDefined();
    const longer = await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'required', ownerId: U.laura, deadlineAt: '2027-12-31T00:00:00Z', rationale: 'Provo a spostare il termine' } });
    expect(longer.status).toBe(400);
    const ex = await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'not_required', rationale: 'Nessun dato personale coinvolto' } });
    expect(ex.status, d(ex)).toBe(202);
    const task = (await api('GET', `/tasks/${ex.body.approvalTaskId}`, { user: U.fserra })).body;
    expect(task.assigneeId).not.toBe(U.laura);
    const self = await api('POST', `/tasks/${ex.body.approvalTaskId}/decision`, { user: U.laura, json: { action: 'approve', rationale: 'Approvo la mia proposta' } });
    expect(self.status).toBe(403);
    const after = (await api('GET', `/incidents/${inc.id}/obligations`, { user: U.laura })).body.items.find((x: any) => x.id === o.id);
    expect(after.deadlineAt).toBe(o.deadlineAt);
  });

  test('[DIFETTO T-109] un abbassamento di gravità approvato dopo un innalzamento non cancella l\'innalzamento', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'revisioni gravità' });
    await triage(inc.id, { harmLevel: 2 }); // S3
    const down = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: 'Il danno è minore del previsto' } });
    expect(down.status, d(down)).toBe(202);
    const up = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 4, extent: 3, reversibility: 3, rationale: 'Sono emersi danni gravi a molte persone' } });
    expect(up.status, d(up)).toBe(200);
    expect(up.body.incident.severity.value).toBe('s1');
    const t = (await api('GET', `/tasks/${down.body.taskId}`, { user: U.fserra })).body;
    const ap = await api('POST', `/tasks/${down.body.taskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Autorizzo la gravità più bassa' } });
    const now = (await api('GET', `/incidents/${inc.id}`, { user: U.fserra })).body.severity.value;
    expect(now, `decisione ${ap.status}: l'autorizzazione di «S3 → S4» ha riportato a S4 un incidente salito nel frattempo a S1`).toBe('s1');
  });
});

describe('[0.7.0] azioni correttive', () => {
  test('criterio di chiusura e scadenza bloccati; senza prova niente dichiarazione; verificatore ≠ responsabile e ≠ gestore', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'azione regole' });
    expect((await newAction(id, rca, { ownerId: U.paolo, verifierId: U.paolo })).status, 'verificatore = responsabile').toBe(403);
    expect((await newAction(id, rca, { verifierId: U.marco })).status, 'verificatore = gestore (ruolo non ammesso o SoD)').toBeGreaterThanOrEqual(400);
    expect((await newAction(id, rca, { ownerId: U.roberto })).status, 'board responsabile').toBe(400);
    expect((await newAction(id, rca, { dueDate: day(-2) })).status, 'scadenza nel passato').toBe(400);
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    for (const body of [{ closureCriterion: 'Basta una riunione.' }, { dueDate: day(200) }, { expectedEvidence: 'niente' }]) {
      const r = await api('PATCH', `/actions/${a.id}`, { user: U.marco, json: { ...body, rationale: 'Provo a cambiare il criterio' } });
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(errorCode(r)).toBe('CLOSURE_CRITERION_LOCKED');
    }
    const noProof = await api('POST', `/actions/${a.id}/declare-done`, { user: U.chiara, json: { rationale: 'Fatto, fidatevi' } });
    expect(errorCode(noProof)).toBe('PROOF_REQUIRED');
    expect((await attachProof(a.id, U.chiara)).status).toBe(201);
    expect((await api('POST', `/actions/${a.id}/declare-done`, { user: U.chiara, json: { rationale: 'Eseguita con prova allegata' } })).status).toBe(200);
    // il responsabile e il gestore dell'incidente non verificano; prima dell'osservazione niente «ha funzionato»
    for (const user of [U.chiara, U.marco]) {
      const v = await api('POST', `/actions/${a.id}/verify`, { user, json: { outcome: 'effective', rationale: 'Verifico io' } });
      expect(v.status, `verifica di ${user}`).toBe(403);
    }
    const early = await api('POST', `/actions/${a.id}/verify`, { user: U.laura, json: { outcome: 'effective', rationale: 'Ha funzionato subito' } });
    expect(errorCode(early)).toBe('OBSERVATION_PERIOD_RUNNING');
  });

  test('rinvii: chi chiede non concede; terzo rinvio → 409 con riesame persistito; il riesame non lo decide il responsabile', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'rinvii' });
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    for (let n = 1; n <= 2; n++) {
      const p = await api('POST', `/actions/${a.id}/postpone`, { user: U.chiara, json: { newDueDate: day(20 + n * 10), rationale: `Rinvio numero ${n} per mancanza di risorse` } });
      expect(p.status, d(p)).toBe(202);
      const t = (await api('GET', `/tasks/${p.body.approvalTaskId}`, { user: U.fserra })).body;
      expect(t.assigneeId).not.toBe(U.chiara);
      expect((await api('POST', `/tasks/${p.body.approvalTaskId}/decision`, { user: U.chiara, json: { action: 'approve', rationale: 'Mi concedo il rinvio' } })).status).toBe(403);
      expect((await api('POST', `/tasks/${p.body.approvalTaskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Rinvio concesso' } })).status).toBe(200);
    }
    const third = await api('POST', `/actions/${a.id}/postpone`, { user: U.chiara, json: { newDueDate: day(60), rationale: 'Terzo rinvio per mancanza di risorse' } });
    expect(third.status).toBe(409);
    expect(errorCode(third)).toBe('POSTPONEMENT_LIMIT_REACHED');
    const reviewTaskId = third.body.error.details.reviewTaskId;
    expect((await api('GET', `/actions/${a.id}`, { user: U.fserra })).body.status, 'il passaggio in riesame deve restare salvato').toBe('under_review');
    const rt = (await api('GET', `/tasks/${reviewTaskId}`, { user: U.fserra })).body;
    expect(rt.assigneeId).not.toBe(U.chiara);
    expect(rt.status).toBe('open');
  });

  test('due rinvii chiesti insieme: uno solo in attesa', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'rinvii concorrenti' });
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    const rs = await Promise.all(
      [30, 31, 32].map((n) => api('POST', `/actions/${a.id}/postpone`, { user: U.chiara, json: { newDueDate: day(n), rationale: 'Rinvio concorrente per prova' } })),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([202, 409, 409]);
  });

  test('due decisioni contemporanee sullo stesso rinvio: una sola applicata', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'decisioni concorrenti' });
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    const p = must(await api('POST', `/actions/${a.id}/postpone`, { user: U.chiara, json: { newDueDate: day(40), rationale: 'Rinvio per prova di concorrenza' } }), 202, 'rinvio');
    const t = (await api('GET', `/tasks/${p.body.approvalTaskId}`, { user: U.fserra })).body;
    const rs = await Promise.all([1, 2, 3].map(() => api('POST', `/tasks/${t.id}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Rinvio concesso in parallelo' } })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await api('GET', `/actions/${a.id}`, { user: U.fserra })).body.postponements).toBe(1);
  });

  test('rischio non accettabile su un obbligo di legge; accettazione oltre 12 mesi → 400; solo il CAIO', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'rischio di legge', systemId: SYS.selezioneCv, personalDataBreach: 'yes', breachHighRisk: 'no' });
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    expect((await api('GET', `/actions/${a.id}`, { user: U.fserra })).body.isLegalBreach).toBe(true);
    expect((await api('POST', `/actions/${a.id}/accept-risk`, { user: U.laura, json: { rationale: 'Accetto io il rischio', until: day(30) } })).status).toBe(403);
    const r = await api('POST', `/actions/${a.id}/accept-risk`, { user: U.fserra, json: { rationale: 'Accetto il rischio residuo', until: day(30) } });
    expect(errorCode(r)).toBe('LEGAL_BREACH_NOT_ACCEPTABLE');
    const { id: id2, rca: rca2 } = await incidentAtActions({ label: 'rischio non di legge' });
    const b = must(await newAction(id2, rca2, { verifierId: U.laura }), 201, 'azione').body.action;
    expect((await api('POST', `/actions/${b.id}/accept-risk`, { user: U.fserra, json: { rationale: 'Accetto il rischio residuo', until: day(400) } })).status).toBe(400);
  });
});

describe('[0.7.0] politica incidenti', () => {
  test('[DIFETTO T-110] un allentamento espresso in giorni lavorativi invece che in ore deve andare al board (enterprise)', async ({ skip }) => {
    await needSeed(skip);
    const view = (await api('GET', '/settings/policies/incident', { user: U.fserra })).body;
    if (view.pending) skip('c\'è già una proposta in attesa (eseguire sec-env.ps1 reset)');
    const content = structuredClone(view.inUse);
    // S2: da 24 ore a 1 giorno lavorativo (dal venerdì sera è lunedì sera: 72 ore)
    content.containment.s2 = { businessDays: 1 };
    const r = await api('POST', '/settings/policies/incident/proposals', { user: U.laura, json: { content, rationale: 'Termine di contenimento S2 in giorni lavorativi' } });
    expect(r.status, d(r)).toBe(202);
    const t = (await api('GET', `/tasks/${r.body.taskId}`, { user: U.fserra })).body;
    const roleOf = (await api('GET', '/me', { user: t.assigneeId })).body.role;
    // la proposta resta da respingere per non bloccare le esecuzioni successive
    await api('POST', `/tasks/${r.body.taskId}/decision`, { user: t.assigneeId, json: { action: 'reject', rationale: 'Proposta di prova della suite' } });
    expect(r.body.isLoosening, '«24 ore» → «1 giorno lavorativo» non è riconosciuto come allentamento').toBe(true);
    expect(roleOf).toBe('board');
  });

  test('chi propone la politica non la approva; una seconda proposta in attesa → 409', async ({ skip }) => {
    await needSeed(skip);
    const view = (await api('GET', '/settings/policies/incident', { user: U.fserra })).body;
    if (view.pending) skip('c\'è già una proposta in attesa');
    const content = structuredClone(view.inUse);
    content.closureDays.s4 = content.closureDays.s4 - 1; // più stretta
    const r = must(await api('POST', '/settings/policies/incident/proposals', { user: U.laura, json: { content, rationale: 'Chiusura S4 più rapida' } }), 202, 'proposta');
    const again = await api('POST', '/settings/policies/incident/proposals', { user: U.fserra, json: { content, rationale: 'Seconda proposta' } });
    expect(errorCode(again)).toBe('POLICY_PROPOSAL_PENDING');
    const self = await api('POST', `/tasks/${r.body.taskId}/decision`, { user: U.laura, json: { action: 'approve', rationale: 'Approvo la mia proposta' } });
    expect(self.status).toBe(403);
    const t = (await api('GET', `/tasks/${r.body.taskId}`, { user: U.fserra })).body;
    await api('POST', `/tasks/${r.body.taskId}/decision`, { user: t.assigneeId, json: { action: 'reject', rationale: 'Proposta di prova della suite' } });
  });
});

describe('[0.7.0] isolamento tra tenant sulle risorse nuove', () => {
  test('Beta non legge né modifica incidenti, comunicazioni, azioni, prove e attività di Alfa', async ({ skip }) => {
    await needSeed(skip);
    const { id, rca } = await incidentAtActions({ label: 'isolamento' });
    const a = must(await newAction(id, rca, { verifierId: U.laura }), 201, 'azione').body.action;
    const proof = must(await attachProof(a.id, U.chiara), 201, 'prova').body;
    const obl = (await api('GET', `/incidents/${id}/obligations`, { user: U.laura })).body.items[0];
    const t = (await api('GET', '/tasks', { user: U.chiara, query: { filter: 'todo', limit: 100 } })).body.find((x: any) => x.actionId === a.id);
    for (const path of [`/incidents/${id}`, `/incidents/${id}/timeline`, `/incidents/${id}/rca`, `/incidents/${id}/obligations`, `/actions/${a.id}`, `/actions/${a.id}/proofs/${proof.documentId}/file`, ...(t ? [`/tasks/${t.id}`] : [])]) {
      expect((await api('GET', path, { user: U.anna })).status, path).toBe(404);
    }
    const writes: [string, string, unknown][] = [
      ['POST', `/incidents/${id}/severity-revisions`, { harmLevel: 1, extent: 1, reversibility: 1, rationale: 'Tentativo dall\'altro tenant' }],
      ['PATCH', `/notification-obligations/${obl.id}`, { assessment: 'not_required', rationale: 'Tentativo dall\'altro tenant' }],
      ['PATCH', `/actions/${a.id}`, { title: 'Titolo cambiato da Beta', rationale: 'Tentativo dall\'altro tenant' }],
      ['POST', `/actions/${a.id}/accept-risk`, { rationale: 'Tentativo dall\'altro tenant', until: day(10) }],
    ];
    for (const [m, path, json] of writes) expect((await api(m, path, { user: U.anna, json })).status, `${m} ${path}`).toBe(404);
    const cross = await api('POST', '/actions', { user: U.anna, json: { originType: 'incident', originId: id, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id, title: 'Azione da Beta', ownerId: U.anna, dueDate: day(10), closureCriterion: 'Criterio di prova lungo', expectedEvidence: 'Prova' } });
    expect([400, 404, 409], d(cross)).toContain(cross.status);
    const sysCross = await api('POST', '/incidents', { user: U.anna, json: { systemId: SYS.forecastVendite, title: 'x', whatHappened: 'Tentativo dall\'altro tenant', detectedAt: isoAgo(10), detectedBy: 'other', urgencyHint: 'no' } });
    // Beta ha il presidio incidenti spento nel seed (AC.13 dice attivo): 409 MODULE_INACTIVE prima del 400
    expect([400, 409], d(sysCross)).toContain(sysCross.status);
    expect((await api('GET', '/actions', { user: U.anna, query: { filter: 'all', limit: 100 } })).text).not.toContain(a.id);
    expect((await api('GET', '/incidents', { user: U.anna, query: { status: 'all', limit: 100 } })).text).not.toContain(id);
  });
});

describe('[0.7.0] presidio incidenti spento', () => {
  test('[T-116, da decidere] a presidio spento l\'incidente è in sola lettura, ma le decisioni aperte lo cambiano ancora (solo verso il basso)', async ({ skip }) => {
    await needSeed(skip);
    const inc = await report({ label: 'presidio spento' });
    await triage(inc.id, { harmLevel: 2 }); // S3
    const down = must(await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: 'Il danno è minore del previsto' } }), 202, 'richiesta');
    const off = must(await api('PATCH', '/modules/incidents', { user: U.fserra, json: { active: false, rationale: 'Spegnimento di prova della suite' } }), 202, 'spegnimento');
    const ct = (await api('GET', `/tasks/${off.body.pendingChange.taskId}`, { user: U.fserra })).body;
    try {
      must(await api('POST', `/tasks/${ct.id}/decision`, { user: ct.assigneeId, json: { action: 'approve', rationale: 'Confermo lo spegnimento di prova' } }), 200, 'conferma spegnimento');
      // l'innalzamento (chiunque) è bloccato...
      const up = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 4, extent: 3, reversibility: 3, rationale: 'Danni gravi emersi ora' } });
      expect(errorCode(up)).toBe('MODULE_INACTIVE');
      // ...ma l'abbassamento già chiesto si approva e cambia un incidente «in sola lettura»
      const t = (await api('GET', `/tasks/${down.body.taskId}`, { user: U.fserra })).body;
      const ap = await api('POST', `/tasks/${down.body.taskId}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Autorizzo a presidio spento' } });
      const det = (await api('GET', `/incidents/${inc.id}`, { user: U.fserra })).body;
      expect(det.readOnly).toBe(true);
      expect(ap.status === 409 || det.severity.value === 's3', `decisione ${ap.status}: la gravità di un incidente in sola lettura è scesa a ${det.severity.value}`).toBe(true);
    } finally {
      await api('PATCH', '/modules/incidents', { user: U.fserra, json: { active: true, rationale: 'Riaccensione dopo la prova della suite' } });
    }
  });
});

// usate per ridurre gli avvisi del compilatore sulle funzioni importate per i test opzionali
void containAndMark;
void passObligations;
void writeAndValidateRca;
