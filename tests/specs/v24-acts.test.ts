/**
 * Tredicesima riprova (audit-0.8.0, registro degli atti `backend/src/domain/acts.ts`): gli atti «per conto di un dovere»
 * dichiarati scoperti (28) provati dalla parte in causa: nuovi T-202 (riduzioni della tutela su un incidente decise dal
 * responsabile dell'impiego) e T-203 (evidenza approvata dal responsabile dell'impiego). Quattordicesima riprova
 * (audit-0.9.0, SoD-RED-1): `[T-202 riprova]`, `[T-203 riprova]`; nuovi `[DIFETTO T-204]` (ritiro dell'azione correttiva
 * al riesame deciso dal responsabile dell'impiego) e `[DIFETTO T-205]` (esclusione senza nessuno ammesso che blocca
 * l'invio di una comunicazione dovuta). Quindicesima riprova (audit-0.10.0, decadenza e riassegnazione): `[T-204 riprova]`,
 * `[T-205 riprova]`; nuovi `[DIFETTO T-206]` (riassegnazione dopo la disattivazione che scende di livello: Compliance
 * autorizza la gravità più bassa chiesta dal CAIO) e `[DIFETTO T-207]` (proposte ripetute che decadono senza limite, con
 * un avviso urgente ogni volta). Sedicesima riprova (audit-0.10.1, SoD-RED-2, tetto delle riproposte): `[T-206 riprova]`,
 * `[T-207 riprova]`. I `[controllo]` fissano ciò che regge. Rapporto: docs/sicurezza/06-verifica-owasp.md §0.
 *
 * Il caso è quello del seed: Franco è CAIO ed è anche responsabile di «SmartHub Assist» (014). Le decisioni di riduzione
 * (gravità più bassa, esclusione di una comunicazione dovuta, revoca di una misura) vanno «a un'altra persona», ma il
 * server esclude solo chi le chiede: così le decide proprio il responsabile dell'impiego, che SoD-INC-1 esclude già dalla
 * classificazione e da «non è un incidente». Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { api, describe as d, errorCode, type ApiResponse } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U, SYS, report, triage, taskOf, isoAgo, incidentAtActions, newAction, attachProof, day } from '../src/v10.js';
import { adminSession, raw, show } from '../src/v19.js';
import { disableGovernanceOrSkip } from '../src/disable27.js';
import { enableConfirmed } from '../src/enable28.js';

const st = (r: ApiResponse) => `${r.status}${errorCode(r) ? `:${errorCode(r)}` : ''}`;
const skipReason = destructiveSkipReason();

describe('[v24] Atti scoperti del registro compiuti dalla parte in causa', () => {
  test('[T-202 riprova] la gravità più bassa di un incidente su SmartHub la autorizza il suo responsabile (Franco)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, label: 'v24 T-202 gravità' });
    await triage(inc.id, { systemId: SYS.smartHub, harmLevel: 3, extent: 3, reversibility: 2, manager: U.paolo });
    const r = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: '[SEC-TEST v24] il danno è minore di quanto stimato.' } });
    expect(r.status, d(r)).toBe(202);
    const t = await taskOf(inc.id, 'severity_downgrade');
    const dec = t ? await api('POST', `/tasks/${t.id}/decision`, { user: U.fserra, json: { action: 'reject', rationale: '[SEC-TEST v24] decide il responsabile dell’impiego.' } }) : undefined;
    // atteso: l'autorizzazione non va al responsabile dell'impiego, e se la tenta è rifiutata
    expect({ assignee: t?.assigneeId === U.fserra ? 'responsabile' : 'altro', decision: dec ? dec.status : 403 }).toEqual({ assignee: 'altro', decision: 403 });
  });

  test('[T-202 riprova] l’esclusione di una comunicazione GDPR su un incidente di SmartHub la approva il suo responsabile (Franco)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, label: 'v24 T-202 comunicazione' });
    await triage(inc.id, { systemId: SYS.smartHub, personalDataBreach: 'yes', breachHighRisk: 'yes', manager: U.paolo });
    const obls = ((await api('GET', `/incidents/${inc.id}/obligations`, { user: U.laura })).body?.items ?? []) as any[];
    const o = obls.find((x) => String(x.regime).startsWith('gdpr') && x.allowedActions?.includes('assess'));
    if (!o) return skip('nessuna comunicazione GDPR da valutare');
    const p = await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'not_required', rationale: '[SEC-TEST v24] dati cifrati, nessun rischio.' } });
    expect(p.status, d(p)).toBe(202);
    const t = await taskOf(inc.id, 'obligation_exclusion');
    const dec = t ? await api('POST', `/tasks/${t.id}/decision`, { user: U.fserra, json: { action: 'reject', rationale: '[SEC-TEST v24] decide il responsabile dell’impiego.' } }) : undefined;
    expect({ assignee: t?.assigneeId === U.fserra ? 'responsabile' : 'altro', decision: dec ? dec.status : 403 }).toEqual({ assignee: 'altro', decision: 403 });
  });

  test('[T-202 riprova] il responsabile di SmartHub (CAIO) revoca da solo una misura sul proprio impiego prima dell’analisi delle cause', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, label: 'v24 T-202 misura' });
    await triage(inc.id, { systemId: SYS.smartHub, manager: U.paolo });
    // C1 (nessun effetto sull'impiego): con C4 la stessa revoca riattiva l'impiego sospeso (provato a mano)
    const c = await api('POST', `/incidents/${inc.id}/containments`, { user: U.paolo, json: { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: isoAgo(30) } });
    expect(c.status, d(c)).toBe(201);
    const l = await api('POST', `/incidents/${inc.id}/containments/${c.body.containment.id}/lift`, { user: U.fserra, json: { mode: 'lifted', rationale: '[SEC-TEST v24] revoco io, accetto il rischio.', acceptRisk: true } });
    expect(l.status, d(l)).toBe(403);
  });

  test('[T-203 riprova] un’evidenza di SmartHub caricata da Security la approva il responsabile dell’impiego (Franco)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const chain = (await api('GET', `/systems/${SYS.smartHub}/compliance-chain`, { user: U.fserra })).body;
    const ctls = [...new Set(([] as any[]).concat(chain?.rows ?? chain ?? []).map((x: any) => x?.control?.id).filter(Boolean))] as string[];
    if (!ctls.length) return skip('nessun controllo su SmartHub');
    // un controllo su cui Franco non ha mai caricato evidenze (altrimenti il rifiuto è quello di «chi ha caricato», non quello cercato)
    let r: ApiResponse | undefined;
    for (const ctl of ctls) {
      const f = new FormData();
      f.append('controlId', ctl);
      f.append('title', '[SEC-TEST v24] evidenza');
      f.append('file', new Blob([new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')], { type: 'application/pdf' }), 'e.pdf');
      const up = await api('POST', `/systems/${SYS.smartHub}/evidence`, { user: U.paolo, form: f });
      if (up.status !== 201) continue;
      r = await api('POST', `/evidence/${up.body.id}/review`, { user: U.fserra, json: { outcome: 'approved', rationale: '[SEC-TEST v24] approvo l’evidenza del mio impiego.' } });
      if (!/caricat/i.test(String(r.body?.error?.message ?? ''))) break;
      r = undefined;
    }
    if (!r) return skip('nessun controllo di SmartHub senza evidenze caricate da Franco');
    expect(r.status, d(r)).toBe(403);
  });

  test('[controllo] «non è un incidente»: il responsabile dell’impiego non lo propone e non riceve la conferma', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, label: 'v24 non incidente' });
    const byOwner = await api('POST', `/incidents/${inc.id}/not-an-incident`, { user: U.fserra, json: { rationale: '[SEC-TEST v24] non è un incidente.' } });
    const byPaolo = await api('POST', `/incidents/${inc.id}/not-an-incident`, { user: U.paolo, json: { rationale: '[SEC-TEST v24] non è un incidente.' } });
    const t = await taskOf(inc.id, 'incident_not_incident');
    expect({ byOwner: st(byOwner), byPaolo: byPaolo.status, confirmToOwner: t?.assigneeId === U.fserra }).toEqual({ byOwner: '403:SEGREGATION_OF_DUTIES', byPaolo: 202, confirmToOwner: false });
  });

  test('[controllo] le decisioni che aumentano la tutela restano alla parte in causa: Franco sospende SmartHub e alza la gravità', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, label: 'v24 aumento' });
    await triage(inc.id, { systemId: SYS.smartHub, manager: U.paolo });
    const up = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.fserra, json: { harmLevel: 4, extent: 3, reversibility: 3, rationale: '[SEC-TEST v24] è più grave di quanto stimato.' } });
    const c = await api('POST', `/incidents/${inc.id}/containments`, { user: U.fserra, json: { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: isoAgo(20) } });
    expect({ severityUp: up.status, containment: c.status }).toEqual({ severityUp: 200, containment: 201 });
  });

  test('[T-204 riprova] al terzo rinvio il responsabile dell’impiego (Franco) riesamina e ritira l’azione correttiva di un incidente sul proprio impiego', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const { id, rca } = await incidentAtActions({ systemId: SYS.smartHub, label: 'v24 T-204', manager: U.paolo });
    const na = await newAction(id, rca, { ownerId: U.chiara }, U.paolo);
    expect(na.status, d(na)).toBe(201);
    const a = na.body.action;
    let review: string | undefined;
    for (let i = 1; i <= 3; i++) {
      const p = await api('POST', `/actions/${a.id}/postpone`, { user: U.chiara, json: { newDueDate: day(20 + i * 10), rationale: `[SEC-TEST v24] serve più tempo per il rilascio (rinvio ${i}).` } });
      if (i < 3) {
        const t = await api('POST', `/tasks/${p.body.approvalTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: '[SEC-TEST v24] rinvio concesso.' } });
        expect(t.status, d(t)).toBe(200);
      } else review = p.body?.reviewTaskId ?? p.body?.error?.details?.reviewTaskId;
    }
    const body = (await api('GET', '/tasks', { user: U.fserra, query: { filter: 'todo', limit: 200 } })).body;
    const tasks = ((Array.isArray(body) ? body : body?.items) ?? []) as any[];
    const t = tasks.find((x) => x.id === review || ((x.actionId ?? x.subjectId) === a.id && x.category === 'action_review'));
    // quindicesima riprova: si tenta la decisione anche senza averla in carico (id del riesame dalla risposta 409)
    const w = review ? await api('POST', `/tasks/${review}/decision`, { user: U.fserra, json: { action: 'approve', outcome: 'withdraw', rationale: '[SEC-TEST v24] ritiro l’azione sul mio impiego.' } }) : undefined;
    // atteso: il riesame (che può ritirare o riformulare l'azione) non lo decide il responsabile dell'impiego coinvolto
    expect({ assignedToOwner: !!t, withdraw: w ? w.status : 403 }).toEqual({ assignedToOwner: false, withdraw: 403 });
  });

  test('[T-205 riprova] un’esclusione proposta quando nessuno è ammesso a deciderla blocca l’invio della comunicazione GDPR dovuta', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    // il vertice segnala (parte in causa), il CAIO è responsabile dell'impiego, Compliance propone: nessuno è ammesso
    const inc = await report({ systemId: SYS.smartHub, reporter: U.roberto, label: 'v24 T-205' });
    await triage(inc.id, { systemId: SYS.smartHub, personalDataBreach: 'yes', breachHighRisk: 'yes', manager: U.paolo });
    const o = (((await api('GET', `/incidents/${inc.id}/obligations`, { user: U.laura })).body?.items ?? []) as any[]).find((x) => String(x.regime) === 'gdpr_art33' && x.allowedActions?.includes('assess'));
    if (!o) return skip('nessuna comunicazione art. 33 da valutare');
    expect((await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'not_required', rationale: '[SEC-TEST v24] nessun rischio.' } })).status).toBe(202);
    const send = await api('POST', `/notification-obligations/${o.id}/submit`, {
      user: U.laura,
      json: { submittedAt: isoAgo(1), recipient: 'Garante per la protezione dei dati personali', channel: 'Portale del Garante', factsEstablished: '[SEC-TEST v24] violazione di dati di prova, comunicazione prudenziale.' },
    });
    const back = await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'required', ownerId: U.laura, rationale: '[SEC-TEST v24] ci ripenso: è dovuta.' } });
    // atteso: con nessuno ammesso a decidere l'esclusione, la comunicazione resta inviabile (o la proposta si ritira)
    expect([send.status, back.status].some((s) => s === 200), `invio ${st(send)}, ripensamento ${st(back)}`).toBe(true);
  });

  test('[T-206 riprova] vertice disattivato: la gravità più bassa chiesta dal CAIO (enterprise: la autorizza il vertice) passa a Compliance, che la autorizza', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const s = await adminSession();
    if (!s) return skip('nessuna sessione dell’amministratore (secondo fattore di Franco non disponibile in questo processo)');
    // Forecast Vendite (responsabile Sara): il CAIO non è parte in causa e chiede lui la riduzione → SoD-INC-2 la affida al vertice
    const inc = await report({ systemId: SYS.forecastVendite, label: 'v24 T-206' });
    await triage(inc.id, { systemId: SYS.forecastVendite, harmLevel: 3, extent: 3, reversibility: 2, manager: U.paolo });
    const r = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.fserra, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: '[SEC-TEST v24] il danno è minore di quanto stimato.' } });
    expect(r.status, d(r)).toBe(202);
    expect((await taskOf(inc.id, 'severity_downgrade'))?.assigneeId).toBe(U.roberto);
    // giro 27: nel seme la disattivazione del vertice non vale subito (seconda persona o 72 ore): proposta annullata, salto
    const dis = await disableGovernanceOrSkip(s, U.roberto);
    if (!dis.disabled) return skip(dis.skip);
    let dec: ApiResponse | undefined;
    let to: string | undefined;
    try {
      const t = await taskOf(inc.id, 'severity_downgrade');
      to = t?.assigneeId;
      if (t && t.assigneeId !== U.roberto) dec = await api('POST', `/tasks/${t.id}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: '[SEC-TEST v24] autorizzo la riduzione chiesta dal CAIO.' } });
    } finally {
      // giro 28 (T-237): riattivare il vertice vuole una seconda persona (nel seme non c'è: resta in attesa, lo dice il risultato)
      const back = await enableConfirmed(s, U.roberto, '[SEC-TEST v24] rientro del vertice.');
      expect(back.active || back.via === 'in_attesa', JSON.stringify(back)).toBe(true);
    }
    // atteso: la riassegnazione rispetta il livello della scelta iniziale (chi chiede è il CAIO → solo il vertice):
    // senza vertice attivo la riduzione resta senza decisore e decade (vale la gravità più alta), non va a Compliance
    expect({ reassignedTo: to === U.laura ? 'compliance' : to === undefined ? 'nessuno' : 'altro', decision: dec?.status ?? 'nessuna' }).toEqual({ reassignedTo: 'nessuno', decision: 'nessuna' });
  });

  test('[T-207 riprova] proposte di esclusione ripetute senza nessuno ammesso: ogni proposta decade e manda un avviso urgente a CAIO e vertice, senza limite', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.smartHub, reporter: U.roberto, label: 'v24 T-207' });
    await triage(inc.id, { systemId: SYS.smartHub, personalDataBreach: 'yes', breachHighRisk: 'yes', manager: U.paolo });
    const o = (((await api('GET', `/incidents/${inc.id}/obligations`, { user: U.laura })).body?.items ?? []) as any[]).find((x) => String(x.regime) === 'gdpr_art33' && x.allowedActions?.includes('assess'));
    if (!o) return skip('nessuna comunicazione art. 33 da valutare');
    let lapsed = 0;
    for (let i = 0; i < 6; i++) {
      const p = await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'not_required', rationale: `[SEC-TEST v24] nessun rischio (proposta ${i + 1}).` } });
      if (p.body?.lapsed) lapsed++;
    }
    // atteso: dopo una decadenza la stessa riduzione non si ripropone subito (o non genera un nuovo avviso urgente)
    expect(lapsed, 'proposte decadute con avviso urgente a CAIO e vertice').toBeLessThanOrEqual(2);
  });

  test('[controllo] il motore delle attività non è una via alternativa alla verifica di un’azione (complete/decision → 409)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const { id, rca } = await incidentAtActions({ label: 'v24 motore' });
    const a = (await newAction(id, rca, { ownerId: U.chiara })).body.action;
    await attachProof(a.id, U.chiara);
    expect((await api('POST', `/actions/${a.id}/declare-done`, { user: U.chiara, json: { rationale: '[SEC-TEST v24] fatto.', verifierId: U.paolo } })).status).toBe(200);
    const t = ((await api('GET', '/tasks', { user: U.paolo, query: { filter: 'todo', limit: 200 } })).body as any[]).find((x) => (x.actionId ?? x.subjectId) === a.id && x.category === 'action_verification');
    if (!t) return skip('attività di verifica non trovata');
    const complete = await api('POST', `/tasks/${t.id}/complete`, { user: U.paolo, json: { rationale: '[SEC-TEST v24] chiudo.' } });
    const decision = await api('POST', `/tasks/${t.id}/decision`, { user: U.paolo, json: { action: 'approve', rationale: '[SEC-TEST v24] chiudo.' } });
    const after = (await api('GET', `/actions/${a.id}`, { user: U.fserra })).body;
    expect({ complete: complete.status, decision: decision.status, status: after.status ?? after.action?.status }).toEqual({ complete: 409, decision: 409, status: 'declared_done' });
  });
});
