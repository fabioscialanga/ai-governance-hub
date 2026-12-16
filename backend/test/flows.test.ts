import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MAX_UPLOAD, MIN_PDF, PROPOSAL, SYSTEM, TASK, upload, USER, WORKFLOW } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

async function controlFor(systemId: string, code: string, user = USER.fserra) {
  const chain = await call(app, 'GET', `/systems/${systemId}/compliance-chain`, user);
  return chain.body.rows.find((r: any) => r.requirement.code === code).control.id as string;
}

describe('evidenze: upload e revisione', () => {
  it('rifiuta tipi non ammessi, file troppo grandi e controlli di altri sistemi', async () => {
    const controlId = await controlFor(SYSTEM.smartHub, 'GDPR-35');
    const html = await upload(app, SYSTEM.smartHub, USER.fserra, { controlId, title: 'x' }, { name: 'dpia.pdf', content: Buffer.from('<html><script>1</script></html>'), type: 'application/pdf' });
    expect(html.status).toBe(415);
    const big = await upload(app, SYSTEM.smartHub, USER.fserra, { controlId, title: 'x' }, { name: 'big.pdf', content: Buffer.concat([MIN_PDF, Buffer.alloc(MAX_UPLOAD + 10)]) });
    expect(big.status).toBe(413);
    const otherControl = await controlFor(SYSTEM.analisiDocumenti, 'GDPR-35');
    const wrong = await upload(app, SYSTEM.smartHub, USER.fserra, { controlId: otherControl, title: 'x' }, { name: 'a.pdf', content: MIN_PDF });
    expect(wrong.status).toBe(400);
    const auditor = await upload(app, SYSTEM.smartHub, USER.elena, { controlId, title: 'x' }, { name: 'a.pdf', content: MIN_PDF });
    expect(auditor.status).toBe(403);
  });

  it('calcola hash e versione sul server, ignora il nome del client e completa l\'attività collegata', async () => {
    const controlId = await controlFor(SYSTEM.smartHub, 'GDPR-35');
    const r = await upload(app, SYSTEM.smartHub, USER.fserra, { controlId, title: 'DPIA SmartHub v1.0' }, { name: '../../segreti/dpia.pdf', content: MIN_PDF, type: 'text/html' });
    expect(r.status).toBe(201);
    expect(r.body.sha256).toBe(createHash('sha256').update(MIN_PDF).digest('hex'));
    expect(r.body).toMatchObject({ version: 1, status: 'submitted', mimeType: 'application/pdf', originalFilename: 'dpia.pdf' });
    // caricare una DPIA non decide se la DPIA è dovuta: l'obbligo resta da determinare finché manca il fatto
    const chain = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra);
    expect(chain.body.rows.find((x: any) => x.requirement.code === 'GDPR-35')).toMatchObject({ applicability: 'undetermined', status: 'broken' });
    const wf = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/workflow`, USER.fserra);
    expect(wf.body.currentStep).toBe(5);
    expect(wf.body.blockers).toHaveLength(2);
  });

  it('chiarito il fatto e caricate le evidenze, il passo 5 avanza da solo solo quando sono verificate da un altro', async () => {
    const p = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, {
      profile: { dpiaScreeningHighRisk: true },
      rationale: 'Screening DPIA eseguito: trattamento a rischio elevato, DPIA dovuta.',
    });
    expect(p.body.profile.openFacts).toEqual([]);
    expect(p.body.change.declaration).toBeNull(); // scioglie un dubbio senza ridurre nulla: vale subito
    // l'attività "Completare lo screening DPIA" si chiude da sola: il fatto che chiedeva è chiarito
    expect((await call(app, 'GET', `/tasks/${TASK.smartHubDpia}`, USER.fserra)).body).toMatchObject({ status: 'done', outcome: 'fact_resolved' });
    const controlId = await controlFor(SYSTEM.smartHub, 'POL-4');
    const r = await upload(app, SYSTEM.smartHub, USER.giulia, { controlId, title: 'Registro interventi novembre' }, { name: 'registro.csv', content: Buffer.from('data;esito\n2026-11-28;ok\n') });
    expect(r.status).toBe(201);
    expect(r.body.mimeType).toBe('text/csv');
    let wf = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/workflow`, USER.fserra);
    expect(wf.body.currentStep).toBe(5);
    const chain = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra);
    // BASE-2 e BASE-3 si chiudono con la decisione al passo 7: non bloccano il passo 5
    const pending = chain.body.rows
      .filter((x: any) => x.status === 'in_review' && !['BASE-2', 'BASE-3'].includes(x.requirement.code))
      .map((x: any) => x.evidence.id);
    expect(pending).toHaveLength(3); // AIA-4, GDPR-35 (DPIA), POL-4
    for (const id of pending) {
      const rv = await call(app, 'POST', `/evidence/${id}/review`, USER.laura, { outcome: 'approved', rationale: 'Evidenza verificata e completa.' });
      expect(rv.status).toBe(200);
    }
    wf = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/workflow`, USER.fserra);
    expect(wf.body.currentStep).toBe(6);
    expect(wf.body.stepLabel).toBe('Pareri');
    const trail = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/audit-trail?limit=10`, USER.fserra);
    expect(trail.body.items.some((e: any) => e.action === 'workflow.transition' && e.after.step === 'opinions')).toBe(true);
  });

  it('chi ha caricato non revisiona (403 SEGREGATION_OF_DUTIES); un altro revisore sì', async () => {
    const controlId = await controlFor(SYSTEM.supportoClienti, 'AIA-50-1');
    const up = await upload(app, SYSTEM.supportoClienti, USER.laura, { controlId, title: 'Nuovo avviso AI' }, { name: 'avviso.png', content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) });
    expect(up.status).toBe(201);
    expect(up.body.version).toBe(2);
    const self = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.laura, { outcome: 'approved', rationale: 'Approvo la mia stessa evidenza.' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const owner = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.marco, { outcome: 'approved', rationale: 'Non ho il ruolo per farlo.' });
    expect(owner.status).toBe(403);
    const ok = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.fserra, { outcome: 'approved', rationale: 'Avviso chiaro e visibile all’avvio della chat.' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('approved');
    const again = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.paolo, { outcome: 'rejected', rationale: 'Seconda revisione non ammessa.' });
    expect(again.status).toBe(409);
  });
});

describe('modifica rilevante: dal gate bloccato all\'approvazione', () => {
  it('caricata la DPIA aggiornata, il CAIO approva e il rischio passa a medio', async () => {
    const controlId = await controlFor(SYSTEM.analisiDocumenti, 'GDPR-35');
    const up = await upload(app, SYSTEM.analisiDocumenti, USER.marco, { controlId, title: 'DPIA v2.0 (nuovo modello)' }, { name: 'dpia-v2.pdf', content: MIN_PDF });
    expect(up.status).toBe(201);
    expect(up.body.version).toBe(2);
    expect((await call(app, 'GET', `/tasks/${TASK.analisiDpiaUpdate}`, USER.fserra)).body.status).toBe('done');

    // caricata ma non verificata: il gate resta chiuso
    let detail = await call(app, 'GET', `/tasks/${TASK.analisiApproval}`, USER.fserra);
    expect(detail.body.gateSatisfied).toBe(false);
    expect(detail.body.conditions.find((c: any) => c.key === 'dpia_updated').detail).toContain('non ancora verificata');
    expect((await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.laura, { outcome: 'approved', rationale: 'DPIA aggiornata sul nuovo modello.' })).status).toBe(200);
    detail = await call(app, 'GET', `/tasks/${TASK.analisiApproval}`, USER.fserra);
    expect(detail.body.gateSatisfied).toBe(true);
    const riskId = detail.body.conditions.find((c: any) => c.key === 'risk_assessment_updated').evidenceId;

    const r = await call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.fserra, {
      action: 'approve',
      rationale: 'Test su 200 documenti e DPIA aggiornata: rischio residuo accettabile.',
    });
    expect(r.status).toBe(200);
    expect(r.body.workflow.status).toBe('completed');
    const sys = await call(app, 'GET', `/systems/${SYSTEM.analisiDocumenti}`, USER.fserra);
    expect(sys.body.riskLevel).toBe('medium');
    const trail = await call(app, 'GET', `/systems/${SYSTEM.analisiDocumenti}/audit-trail?limit=10`, USER.fserra);
    const actions = trail.body.items.map((e: any) => e.action);
    expect(actions).toContain('decision.recorded');
    expect(actions).toContain('workflow.completed');
    const eff = trail.body.items.find((e: any) => e.action === 'system.updated_by_workflow');
    expect(eff.before.riskLevel).toBe('high');
    expect(eff.after.riskLevel).toBe('medium');
    expect(eff.rationale).toContain('rischio residuo');
    // l'approvazione accetta anche la valutazione firmata dall'owner (04-workflow §2.2): approvata da Franco, non da Marco
    const risk = await call(app, 'GET', `/evidence/${riskId}`, USER.fserra);
    expect(risk.body).toMatchObject({ status: 'approved', reviewedBy: USER.fserra, uploadedBy: USER.marco });
    // decidere di nuovo → 409
    const again = await call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.fserra, { action: 'approve', rationale: 'Seconda decisione sullo stesso task.' });
    expect(again.status).toBe(409);
  });

  it('due approvazioni concorrenti: una sola riesce', async () => {
    const body = { action: 'approve', rationale: 'Classificazione ad alto rischio confermata.' };
    const [a, b] = await Promise.all([
      call(app, 'POST', `/tasks/${TASK.selezioneCvClassification}/decision`, USER.fserra, body),
      call(app, 'POST', `/tasks/${TASK.selezioneCvClassification}/decision`, USER.fserra, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const sys = await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}`, USER.fserra);
    // la decisione conferma la categoria AI Act; il rischio organizzativo resta un dato distinto
    expect(sys.body.classification).toMatchObject({ aiActCategory: 'high_risk', annexIIIPoint: '4a', aiActClassStatus: 'confirmed', riskLevel: 'medium' });
    expect(sys.body.applicability.provisional).toBe(false);
  });

  it('PATCH di un campo rilevante su un sistema attivo apre il workflow "modifica rilevante"', async () => {
    const r = await call(app, 'PATCH', `/systems/${'30000000-0000-4000-8000-000000000003'}`, USER.marco, {
      modelName: 'Nuovo modello interno',
      rationale: 'Sostituito il modello predittivo con la versione riaddestrata.',
    });
    expect(r.status).toBe(200);
    expect(r.body.change.relevant).toBe(true);
    const wf = await call(app, 'GET', `/systems/30000000-0000-4000-8000-000000000003/workflow`, USER.marco);
    expect(wf.body).toMatchObject({ type: 'relevant_change', currentStep: 2 });
    const trail = await call(app, 'GET', `/systems/30000000-0000-4000-8000-000000000003/audit-trail?limit=10`, USER.marco);
    const ev = trail.body.items.find((e: any) => e.action === 'system.relevant_change');
    expect(ev.before).toEqual({ modelName: null });
    expect(ev.after).toEqual({ modelName: 'Nuovo modello interno' });
    expect(ev.rationale).toContain('riaddestrata');
  });

  it('una richiesta di integrazione riporta il workflow al passo indicato dalla definizione', async () => {
    const r = await call(app, 'POST', `/tasks/${TASK.betaSodApproval}/decision`, USER.anna, {
      action: 'request_integration',
      rationale: 'Serve il parere di un secondo valutatore.',
    });
    expect(r.status).toBe(200);
    expect(r.body.workflow).toMatchObject({ currentStep: 5, stepLabel: 'Aggiornamento documenti' });
  });
});

describe('onboarding completo di un nuovo impiego', () => {
  it('8 passi con fatti del profilo, obblighi dal catalogo, gate, segregazione e attivazione', async () => {
    // creazione: bozza → censimento. Profilo incompleto: gli obblighi restano da determinare
    const created = await call(app, 'POST', '/systems', USER.fserra, {
      name: '[TEST] Classificatore ticket',
      applicationName: '[TEST] Service desk',
      systemType: 'Modello predittivo',
      personalData: false,
      aiActRoles: ['deployer'],
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(created.body.lifecycleStatus).toBe('onboarding');
    expect(created.body.application.name).toBe('[TEST] Service desk');
    expect(created.body.role.roleVerifiedAt).toBe('2026-11-30');
    const task = async (user: string) =>
      (await call(app, 'GET', '/tasks?filter=todo', user)).body.find((t: any) => t.systemId === id && t.kind !== 'review');

    // censimento: il gate blocca finché mancano i campi minimi e i fatti del profilo
    let t = await task(USER.fserra);
    expect(t.stepLabel).toBe('Censimento');
    const c1 = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {});
    expect(c1.status).toBe(409);
    expect(c1.body.error.details.unmet.map((u: any) => u.key)).toEqual(['minimum_census', 'profile_facts_known']);
    await call(app, 'PATCH', `/systems/${id}`, USER.fserra, {
      purpose: 'Instradamento dei ticket',
      providerName: 'Interno',
      dataCategories: ['Testo dei ticket'],
      profile: {
        gdprRole: 'none', interactsWithNaturalPersons: false, generatesSyntheticContent: false, generatesDeepfake: false,
        publishesTextPublicInterest: false, emotionRecognitionOrBiometricCategorisation: false, affectsNaturalPersons: false,
        solelyAutomatedDecisionLegalEffects: false, profiling: false, usedInWorkplace: false, deployerControlsInputData: false,
        logsUnderTenantControl: true, isGpaiModelProvider: false,
      },
      rationale: 'Censimento minimo e profilo di applicabilità completati.',
    }).then((r) => {
      // sciogliere i dubbi qui toglie obblighi "da determinare": è una proposta da confermare
      expect(r.body.change.declaration).toMatchObject({ status: 'pending', confirmerName: 'Laura Conti' });
      return r;
    });
    const blockedCensus = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {});
    expect(blockedCensus.status).toBe(409); // finché la dichiarazione non è confermata il profilo resta incompleto
    await confirmDeclaration(id, USER.laura);
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {})).status).toBe(200);

    // classificazione (compliance): categoria AI Act e rischio organizzativo, distinti
    t = await task(USER.laura);
    expect(t.stepLabel).toBe('Classificazione');
    const cl = await call(app, 'PATCH', `/systems/${id}`, USER.laura, { riskLevel: 'low', aiActCategory: 'minimal', rationale: 'Nessun impatto su persone: rischio minimo.' });
    // la categoria è una dichiarazione da confermare da un'altra persona (il CAIO, perché Compliance l'ha proposta)
    expect(cl.body.change.declaration).toMatchObject({ status: 'pending', confirmerName: 'Franco Serra' });
    expect(cl.body.classification.riskLevel).toBe('low'); // il rischio organizzativo vale subito
    await confirmDeclaration(id, USER.fserra);
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, {})).status).toBe(200);

    // valutazione del rischio (owner = Franco)
    t = await task(USER.fserra);
    expect(t.stepLabel).toBe('Valutazione rischio');
    const chain0 = await call(app, 'GET', `/systems/${id}/compliance-chain`, USER.fserra);
    expect(chain0.body.summary.undetermined).toBe(0);
    expect(chain0.body.rows.map((r: any) => r.requirement.code)).toEqual(['BASE-1', 'BASE-2', 'BASE-3', 'AIA-4', 'AIA-5', 'AIA-25', 'POL-4', 'POL-6']);
    const evidenceIds: string[] = [];
    for (const row of chain0.body.rows) {
      if (!row.inForce || ['BASE-2', 'BASE-3'].includes(row.requirement.code)) continue;
      const up = await upload(app, id, USER.fserra, { controlId: row.control.id, title: `Evidenza ${row.requirement.code}` }, { name: 'e.pdf', content: MIN_PDF });
      expect(up.status).toBe(201);
      evidenceIds.push(up.body.id);
    }
    expect(evidenceIds).toHaveLength(5);
    const riskControl = await riskControlId(id);
    // una valutazione caricata da chi non è l'owner non vale come "firmata dall'owner"
    const notOwner = await upload(app, id, USER.laura, { controlId: riskControl, title: 'Valutazione del rischio (bozza Compliance)' }, { name: 'r.pdf', content: MIN_PDF });
    expect(notOwner.status).toBe(201);
    const blocked = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toEqual(['risk_assessment_signed']);
    const risk = await upload(app, id, USER.fserra, { controlId: riskControl, title: 'Valutazione del rischio v1.0' }, { name: 'rischio.pdf', content: MIN_PDF });
    expect(risk.body.version).toBe(2);
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {})).status).toBe(200);

    // controlli ed evidenze: caricate ma non verificate → il passo non si chiude
    t = await task(USER.fserra);
    expect(t.stepLabel).toBe('Controlli e prove');
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {})).status).toBe(409);
    for (const e of evidenceIds) {
      expect((await call(app, 'POST', `/evidence/${e}/review`, USER.laura, { outcome: 'approved', rationale: 'Evidenza verificata e completa.' })).status).toBe(200);
    }
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {})).status).toBe(200);

    // pareri (catene in vigore complete)
    t = await task(USER.laura);
    expect(t.stepLabel).toBe('Pareri');
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, { rationale: 'Parere favorevole.' })).status).toBe(200);

    // approvazione: il CAIO ha valutato il rischio → la decisione va al board
    const fserraTodo = await call(app, 'GET', '/tasks?filter=todo', USER.fserra);
    expect(fserraTodo.body.find((x: any) => x.systemId === id && x.kind === 'decision')).toBeUndefined();
    t = await task(USER.roberto);
    expect(t).toMatchObject({ kind: 'decision', stepLabel: 'Approvazione' });
    const approve = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.roberto, { action: 'approve', rationale: 'Catene complete e rischio approvato.' });
    expect(approve.status).toBe(200);
    expect(approve.body.workflow.stepLabel).toBe('Attivazione');
    // l'approvazione accetta la valutazione del rischio firmata dall'owner (revisore ≠ autore): BASE-3 completo
    expect((await call(app, 'GET', `/evidence/${risk.body.id}`, USER.fserra)).body).toMatchObject({ status: 'approved', reviewedBy: USER.roberto });
    const chain1 = await call(app, 'GET', `/systems/${id}/compliance-chain`, USER.fserra);
    expect(chain1.body.rows.find((r: any) => r.requirement.code === 'BASE-3').status).toBe('complete');

    // attivazione
    t = await task(USER.fserra);
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.fserra, {})).status).toBe(200);
    const sys = await call(app, 'GET', `/systems/${id}`, USER.fserra);
    expect(sys.body.lifecycleStatus).toBe('active');
    expect(sys.body.classification.aiActClassStatus).toBe('confirmed');
    expect(await call(app, 'GET', `/systems/${id}/workflow`, USER.fserra)).toMatchObject({ status: 200, body: null });
  });
});

/** Conferma la dichiarazione in attesa sull'impiego con la decisione dell'assegnatario. */
async function confirmDeclaration(systemId: string, confirmer: string) {
  const card = await call(app, 'GET', `/systems/${systemId}`, confirmer);
  const taskId = card.body.pendingDeclaration.taskId;
  const r = await call(app, 'POST', `/tasks/${taskId}/decision`, confirmer, { action: 'approve', rationale: 'Dichiarazione verificata sui documenti.' });
  expect(r.status).toBe(200);
  return r;
}

async function riskControlId(systemId: string): Promise<string> {
  const r = await call(app, 'GET', `/systems/${systemId}/controls`, USER.fserra);
  return r.body.find((c: any) => c.evidenceKind === 'EVT-RISK-ASSESSMENT').id;
}

describe('proposte del Navigator', () => {
  it('accettare richiede motivazione e non modifica dati di governance', async () => {
    const before = await call(app, 'GET', '/dashboard', USER.fserra);
    expect((await call(app, 'POST', `/proposals/${PROPOSAL.sharedReviewer}/resolve`, USER.fserra, { outcome: 'accepted' })).status).toBe(400);
    const r = await call(app, 'POST', `/proposals/${PROPOSAL.sharedReviewer}/resolve`, USER.fserra, { outcome: 'accepted', rationale: 'Verificato: stessa persona su due controlli.' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('accepted');
    const after = await call(app, 'GET', '/dashboard', USER.fserra);
    expect(after.body.governance.components).toEqual(before.body.governance.components);
    expect((await call(app, 'POST', `/proposals/${PROPOSAL.sharedReviewer}/resolve`, USER.fserra, { outcome: 'dismissed', rationale: 'Ripensamento successivo.' })).status).toBe(409);
  });
});

describe('workflow generico', () => {
  // MVP 2 (AC.12): difetto corretto. Prima la condizione era una casella sì/no (`detectionGapExplained`) che chiunque
  // poteva spuntare; ora la validazione è una decisione che legge i due testi salvati dell'analisi.
  it('il passo principale di un incidente non avanza senza il gate (analisi in due testi)', async () => {
    const c = await call(app, 'POST', `/tasks/${TASK.incidentRca}/complete`, USER.fserra, { rationale: 'Causa trovata.' });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('DECISION_REQUIRED');
    const r = await call(app, 'POST', `/tasks/${TASK.incidentRca}/decision`, USER.fserra, { action: 'approve', rationale: 'Causa trovata e lacuna spiegata.' });
    expect(r.status).toBe(409);
    expect(r.body.error.details.unmet.map((u: any) => u.key)).toEqual(['rca_detection', 'rca_submitted']);
    expect(WORKFLOW.supportoIncident).toBeTruthy();
  });
});
