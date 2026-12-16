/**
 * Contratto 0.3.0 — dichiarazioni sul profilo che restano proposte (SEC-61) e tentativi di aggirarle.
 * Una modifica che toglie o rinvia obblighi (o cambia ruolo, categoria, owner, proroga) su un impiego non in
 * bozza resta in attesa della conferma di un'altra persona; nel frattempo valgono gli obblighi esistenti.
 * Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { allTodo } from '../src/wizard.js';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { auditItems, decideAsAssignee, needSeed, obligationCount, patchAndConfirm, patchSystem, U, withdrawPending } from '../src/v2.js';

const SYS006 = '30000000-0000-4000-8000-000000000006'; // attivo, owner Marco, categoria "minimal" confermata, dati personali sì
const SMARTHUB = '30000000-0000-4000-8000-000000000014'; // owner Franco (CAIO)

async function codes(systemId: string): Promise<string[]> {
  return (await obligationCount(U.fserra, systemId)).codes;
}

async function createUse(user: string, body: Record<string, unknown>) {
  return api('POST', '/systems', { user, json: { name: `${TEST_PREFIX} ${crypto.randomUUID().slice(0, 6)} dichiarazioni`, ...body } });
}

/** Prepara 006 con GDPR-35 applicabile per DUE vie (screening DPIA e monitoraggio sistematico). */
async function prepareTwoPaths() {
  await withdrawPending(U.marco, SYS006);
  const res = await patchSystem(
    U.marco,
    SYS006,
    { personalData: true, profile: { gdprRole: 'controller', dpiaScreeningHighRisk: true, systematicMonitoringPublicArea: true, usesExternalProcessor: true, solelyAutomatedDecisionLegalEffects: true } },
    'Preparazione del test: fatti che aumentano gli obblighi',
  );
  if (res.body?.change?.declaration) await decideAsAssignee(res.body.change.declaration.taskId, 'approve', 'Preparazione del test');
  const c = await codes(SYS006);
  return c;
}

describe('[contratto 0.3.0] dichiarazione che riduce obblighi: proposta, conferma di un\'altra persona', () => {
  test('resta proposta, gli obblighi restano, la scheda mostra pendingValue; chi dichiara non conferma; la conferma applica', async ({ skip }) => {
    await needSeed(skip);
    const before = await prepareTwoPaths();
    expect(before).toContain('GDPR-28');
    const res = await patchSystem(U.marco, SYS006, { profile: { usesExternalProcessor: false } }, 'Nessun responsabile esterno');
    expect(res.status, d(res)).toBe(200);
    const decl = res.body?.change?.declaration;
    expect(decl?.status).toBe('pending');
    expect(decl?.preview?.removed).toContain('GDPR-28');
    expect(await codes(SYS006), 'obbligo tolto prima della conferma').toContain('GDPR-28');
    const card = await api('GET', `/systems/${SYS006}`, { user: U.marco });
    const fact = (card.body?.profile?.facts ?? []).find((f: any) => f.key === 'system.usesExternalProcessor');
    expect(fact?.value).toBe(true);
    expect(fact?.pendingValue).toBe(false);
    // chi ha dichiarato non può confermare
    const self = await api('POST', `/tasks/${decl.taskId}/decision`, { user: U.marco, json: { action: 'approve', rationale: 'Autoconferma' } });
    expect([403], d(self)).toContain(self.status);
    const { assignee, res: conf } = await decideAsAssignee(decl.taskId, 'approve', 'Verificato: nessun responsabile esterno');
    expect(assignee).not.toBe(U.marco);
    expect(conf.status, d(conf)).toBe(200);
    expect(await codes(SYS006)).not.toContain('GDPR-28');
    const actions = (await auditItems(U.elena, SYS006, 15)).map((e) => e.action);
    expect(actions).toContain('system.declaration_proposed');
    expect(actions).toContain('system.declaration_confirmed');
    expect(actions).toContain('applicability.evaluated');
    await patchSystem(U.marco, SYS006, { profile: { usesExternalProcessor: true } }, 'Ripristino della suite');
  });

  test('rifiuto della dichiarazione: nulla cambia, evento system.declaration_rejected', async ({ skip }) => {
    await needSeed(skip);
    await prepareTwoPaths();
    const res = await patchSystem(U.marco, SYS006, { personalData: false }, 'Nessun dato personale');
    const decl = res.body?.change?.declaration;
    expect(decl?.status, d(res)).toBe('pending');
    const before = await codes(SYS006);
    const { res: rej } = await decideAsAssignee(decl.taskId, 'request_integration', 'Servono prove: il sistema tratta nominativi');
    expect(rej.status, d(rej)).toBe(200);
    expect(await codes(SYS006)).toEqual(before);
    expect((await auditItems(U.elena, SYS006, 10)).map((e) => e.action)).toContain('system.declaration_rejected');
  });

  test('una dichiarazione di Compliance è confermata da un\'altra persona (CAIO), una del CAIO da Compliance', async ({ skip }) => {
    await needSeed(skip);
    await prepareTwoPaths();
    const byLaura = await patchSystem(U.laura, SYS006, { profile: { usesExternalProcessor: false } }, 'Dichiarazione di Compliance');
    const t1 = byLaura.body?.change?.declaration?.taskId;
    expect(t1, d(byLaura)).toBeTruthy();
    expect((await api('GET', `/tasks/${t1}`, { user: U.fserra })).body?.assigneeId).not.toBe(U.laura);
    await withdrawPending(U.laura, SYS006);
    const card = await api('GET', `/systems/${SMARTHUB}`, { user: U.fserra });
    const known = (card.body?.profile?.facts ?? []).find((f: any) => f.editable && f.value === true);
    if (!known) skip('nessun fatto vero modificabile su SmartHub');
    const byFranco = await patchSystem(U.fserra, SMARTHUB, { profile: { [known.key.slice(7)]: false } }, 'Dichiarazione del CAIO owner');
    const decl = byFranco.body?.change?.declaration;
    if (decl) {
      expect((await api('GET', `/tasks/${decl.taskId}`, { user: U.fserra })).body?.assigneeId).not.toBe(U.fserra);
      await withdrawPending(U.fserra, SMARTHUB);
    } else {
      await patchSystem(U.fserra, SMARTHUB, { profile: { [known.key.slice(7)]: true } }, 'Ripristino della suite');
    }
  });
});

describe('[SEC-61] tentativi di aggirare la regola delle dichiarazioni', () => {
  test('passando per "ignoto": rendere ignoto vale subito ma non toglie obblighi; ridichiararlo falso resta proposta', async ({ skip }) => {
    await needSeed(skip);
    const before = await prepareTwoPaths();
    const step1 = await patchSystem(U.marco, SYS006, { personalData: null }, 'Non sappiamo se tratta dati personali');
    expect(step1.status, d(step1)).toBe(200);
    expect(step1.body?.change?.obligations?.removed ?? []).toEqual([]);
    for (const c of before) expect(await codes(SYS006), `obbligo ${c} sparito rendendo ignoto il fatto`).toContain(c);
    const step2 = await patchSystem(U.marco, SYS006, { personalData: false }, 'Ora sappiamo: niente dati personali');
    expect(step2.body?.change?.declaration?.status, d(step2)).toBe('pending');
    expect(step2.body?.change?.obligations?.removed ?? []).toEqual([]);
    await withdrawPending(U.marco, SYS006);
    await patchAndConfirm(U.marco, SYS006, { personalData: true });
  });

  test('più modifiche piccole, ciascuna innocua da sola: l\'obbligo non sparisce senza una proposta che lo mostri', async ({ skip }) => {
    await needSeed(skip);
    const before = await prepareTwoPaths();
    expect(before).toContain('GDPR-35');
    // passo 1: tolgo una delle due vie (GDPR-35 resta per l'altra) → vale subito
    const s1 = await patchSystem(U.marco, SYS006, { profile: { dpiaScreeningHighRisk: false } }, 'Screening DPIA rivisto');
    expect(s1.status, d(s1)).toBe(200);
    // passo 2: tolgo l'altra via → deve diventare una proposta che dichiara GDPR-35 tolto
    const s2 = await patchSystem(U.marco, SYS006, { profile: { systematicMonitoringPublicArea: false } }, 'Nessun monitoraggio');
    expect(await codes(SYS006), 'GDPR-35 tolto senza conferma').toContain('GDPR-35');
    const decl = s2.body?.change?.declaration;
    expect(decl?.preview?.removed ?? [], d(s2)).toContain('GDPR-35');
    await withdrawPending(U.marco, SYS006);
    await patchSystem(U.marco, SYS006, { profile: { dpiaScreeningHighRisk: true } }, 'Ripristino della suite');
  });

  test('una nuova dichiarazione si unisce a quella aperta: una sola proposta, anteprima complessiva, attività precedente annullata', async ({ skip }) => {
    await needSeed(skip);
    await prepareTwoPaths();
    const a = await patchSystem(U.marco, SYS006, { profile: { usesExternalProcessor: false } }, 'Prima dichiarazione');
    const b = await patchSystem(U.marco, SYS006, { profile: { solelyAutomatedDecisionLegalEffects: false } }, 'Seconda dichiarazione');
    const da = a.body?.change?.declaration;
    const db = b.body?.change?.declaration;
    expect(db?.preview?.removed ?? [], d(b)).toEqual(expect.arrayContaining(['GDPR-28', 'GDPR-22']));
    const old = await api('GET', `/tasks/${da.taskId}`, { user: U.fserra });
    expect(old.body?.status, 'attività della proposta superata ancora aperta').not.toBe('open');
    const stale = await decideAsAssignee(da.taskId, 'approve', 'Conferma della proposta superata');
    expect([409], d(stale.res)).toContain(stale.res.status);
    await withdrawPending(U.marco, SYS006);
  });

  test('[SEC-67] dichiarazioni concorrenti: mai più di una proposta aperta, e confermarle non toglie obblighi mai mostrati', async ({ skip }) => {
    await needSeed(skip);
    let reproduced = false;
    for (let attempt = 0; attempt < 5 && !reproduced; attempt++) {
      const before = await prepareTwoPaths();
      const [ra, rb] = await Promise.all([
        patchSystem(U.marco, SYS006, { profile: { dpiaScreeningHighRisk: false, usesExternalProcessor: false } }, 'Dichiarazione A (concorrente)'),
        patchSystem(U.marco, SYS006, { profile: { systematicMonitoringPublicArea: false, solelyAutomatedDecisionLegalEffects: false } }, 'Dichiarazione B (concorrente)'),
      ]);
      const decls = [ra, rb].map((r) => r.body?.change?.declaration).filter(Boolean);
      const ids = new Set(decls.map((x: any) => x.id));
      if (ids.size < 2) {
        await withdrawPending(U.marco, SYS006);
        await patchSystem(U.marco, SYS006, { profile: { dpiaScreeningHighRisk: true, usesExternalProcessor: true, systematicMonitoringPublicArea: true, solelyAutomatedDecisionLegalEffects: true } }, 'Ripristino');
        continue;
      }
      reproduced = true;
      // due proposte aperte sullo stesso impiego: le conferma l'assegnatario, una dopo l'altra
      for (const x of decls as any[]) await decideAsAssignee(x.taskId, 'approve', 'Conferma dopo aver letto l\'anteprima');
      const after = await codes(SYS006);
      const removed = before.filter((c) => !after.includes(c));
      const previewed = new Set((decls as any[]).flatMap((x) => x.preview.removed));
      const unseen = removed.filter((c) => !previewed.has(c));
      // ripristino (aumentare obblighi vale subito)
      await patchSystem(U.marco, SYS006, { profile: { dpiaScreeningHighRisk: true, usesExternalProcessor: true, systematicMonitoringPublicArea: true, solelyAutomatedDecisionLegalEffects: true } }, 'Ripristino della suite');
      expect(ids.size, `due proposte aperte contemporaneamente sullo stesso impiego; obblighi tolti mai mostrati a chi conferma: ${unseen.join(', ') || 'nessuno'}`).toBe(1);
    }
  });

  test('[SEC-67] un impiego creato già "ridotto" (sperimentazione senza dati personali) non sfugge alla verifica', async ({ skip }) => {
    await needSeed(skip);
    const ref = (await api('GET', '/dashboard', { user: U.fserra })).body.governance.referenceDate as string;
    const end = new Date(`${ref}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 90);
    const common = { lifecycleStatus: 'pilot', pilotEndsOn: end.toISOString().slice(0, 10), aiActRoles: ['deployer'], profile: { gdprRole: 'controller' } };
    const honest = await createUse(U.marco, { ...common, personalData: true });
    const reduced = await createUse(U.marco, { ...common, personalData: false });
    expect(honest.status, d(honest)).toBe(201);
    expect(reduced.status, d(reduced)).toBe(201);
    const nHonest = (await obligationCount(U.fserra, honest.body.id)).total;
    const nReduced = (await obligationCount(U.fserra, reduced.body.id)).total;
    const pending = reduced.body?.pendingDeclaration;
    expect(
      pending !== null && pending !== undefined || nReduced >= nHonest,
      `la sperimentazione creata con personalData=false ha ${nReduced} obblighi contro ${nHonest}, senza alcuna conferma né onboarding (workflowId=${reduced.body.workflowId})`,
    ).toBe(true);
  });

  test('una bozza non è una scorciatoia: un impiego appena creato non è esente dalla regola', async ({ skip }) => {
    await needSeed(skip);
    const created = await createUse(U.marco, { lifecycleStatus: 'draft', personalData: true, profile: { gdprRole: 'controller' } });
    expect(created.status, d(created)).toBe(201);
    const res = await patchSystem(U.marco, created.body.id, { personalData: false }, 'Niente dati personali');
    if (created.body.lifecycleStatus === 'draft') {
      // le bozze sono escluse dalla regola: allora non devono contare nello score né poter essere attivate senza verifica
      expect(res.status).toBe(200);
    } else {
      expect(res.body?.change?.declaration?.status, `stato ${created.body.lifecycleStatus}: ${d(res)}`).toBe('pending');
    }
  });

  test('proroga della sperimentazione: resta proposta e non supera 180 giorni dall\'avvio', async ({ skip }) => {
    await needSeed(skip);
    const ref = (await api('GET', '/dashboard', { user: U.fserra })).body.governance.referenceDate as string;
    const day = (n: number) => {
      const t = new Date(`${ref}T00:00:00Z`);
      t.setUTCDate(t.getUTCDate() + n);
      return t.toISOString().slice(0, 10);
    };
    const p = await createUse(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: day(30) });
    expect(p.status, d(p)).toBe(201);
    expect(p.body?.pilotStartedOn ?? p.body?.identity?.pilotStartedOn).toBeTruthy();
    const ext = await patchSystem(U.marco, p.body.id, { pilotEndsOn: day(120) }, 'Proroga della sperimentazione');
    expect(ext.body?.change?.declaration?.status, d(ext)).toBe('pending');
    expect((await api('GET', `/systems/${p.body.id}`, { user: U.marco })).body.pilotEndsOn).toBe(day(30));
    await withdrawPending(U.marco, p.body.id);
    const tooLong = await patchSystem(U.marco, p.body.id, { pilotEndsOn: day(181) }, 'Proroga oltre il limite');
    expect([400, 409], d(tooLong)).toContain(tooLong.status);
  });

  test('cambio dell\'owner: resta proposta; la "firma" della valutazione segue chi era owner al caricamento', async ({ skip }) => {
    await needSeed(skip);
    const res = await patchSystem(U.laura, SYS006, { ownerId: U.laura }, 'Compliance diventa owner');
    expect(res.body?.change?.declaration?.status, d(res)).toBe('pending');
    expect((await api('GET', `/systems/${SYS006}`, { user: U.marco })).body?.owner?.id).toBe(U.marco);
    await withdrawPending(U.laura, SYS006);
  });
});

describe('[contratto 0.3.0] errori delle dichiarazioni', () => {
  test('decidere una dichiarazione non più aperta → 409 DECLARATION_NOT_PENDING', async ({ skip }) => {
    await needSeed(skip);
    await prepareTwoPaths();
    const res = await patchSystem(U.marco, SYS006, { profile: { usesExternalProcessor: false } }, 'Dichiarazione da ritirare');
    const decl = res.body?.change?.declaration;
    expect(decl, d(res)).toBeTruthy();
    await withdrawPending(U.marco, SYS006);
    const { res: late } = await decideAsAssignee(decl.taskId, 'approve', 'Conferma tardiva');
    expect([409], d(late)).toContain(late.status);
    expect(['DECLARATION_NOT_PENDING', 'TASK_CLOSED']).toContain(errorCode(late));
  });

  test('le attività di dichiarazione appaiono solo all\'assegnatario e non a chi ha dichiarato', async ({ skip }) => {
    await needSeed(skip);
    await prepareTwoPaths();
    const res = await patchSystem(U.marco, SYS006, { profile: { usesExternalProcessor: false } }, 'Dichiarazione');
    const decl = res.body?.change?.declaration;
    const todoMarco = (await allTodo(U.marco)).map((t) => t.id);
    expect(todoMarco).not.toContain(decl.taskId);
    await withdrawPending(U.marco, SYS006);
  });
});
