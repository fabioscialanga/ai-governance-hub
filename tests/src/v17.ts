/**
 * Supporto ai test del diciassettesimo giro (MVP 2, tappa 2: presidio Fornitori, contratto 0.9.0 sezione AF).
 * Ogni test crea i propri fornitori (nome con il prefisso della suite): nessun dato condiviso del seed viene consumato.
 */
import { TEST_PREFIX } from './config.js';
import { api, asList, describe as d, type ApiResponse } from './http.js';
import { minimalPdf } from './files.js';
import { U, SYS, setModuleConfirmed, moduleStates } from './v2.js';
import { must } from './v10.js';

export { U, SYS };

let seq = 0;
export const uniq = (label: string) => `${TEST_PREFIX} ${label} ${++seq}-${Math.random().toString(16).slice(2, 6)}`;

/** Ora del server (con REFERENCE_DATE il giorno è quello di riferimento). */
export async function serverDay(): Promise<string> {
  const r = await api('GET', '/dashboard', { user: U.fserra });
  return r.body?.governance?.referenceDate ?? new Date().toISOString().slice(0, 10);
}
/** «Adesso» secondo il server: giorno di riferimento con l'ora reale (come `referenceNow` del backend), più `offsetSec`. */
export async function serverNowIso(offsetSec = 0): Promise<string> {
  const real = new Date(Date.now() + offsetSec * 1000).toISOString();
  return `${await serverDay()}T${real.slice(11)}`;
}
export const addDays = (day: string, n: number) => {
  const t = new Date(`${day}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
/** Istante nel passato rispetto all'orologio del server (giorno di riferimento − `daysBack`, all'ora indicata UTC). */
export async function isoPast(daysBack = 1, hour = 10): Promise<string> {
  return `${addDays(await serverDay(), -daysBack)}T${String(hour).padStart(2, '0')}:00:00Z`;
}

export async function ensureVendorsActive(user = U.fserra): Promise<void> {
  const s = await moduleStates(user);
  if (!s.vendors) await setModuleConfirmed(user, 'vendors', true);
}

export async function newVendor(opts: { owner?: string; by?: string; criticality?: string; rationale?: string } = {}) {
  const body: Record<string, unknown> = { name: uniq('Fornitore'), kind: 'saas_vendor', country: 'IT', relationshipOwnerId: opts.owner ?? U.chiara };
  if (opts.criticality) Object.assign(body, { criticality: opts.criticality, criticalityRationale: opts.rationale ?? 'Criticità scelta dalla suite di sicurezza' });
  return must(await api('POST', '/vendors', { user: opts.by ?? U.chiara, json: body }), 201, 'creazione fornitore').body as any;
}

export async function link(vendorId: string, systemId: string, by = U.chiara) {
  return must(
    await api('POST', `/vendors/${vendorId}/systems`, { user: by, json: { systemId, role: 'solution_provider', solutionName: 'Soluzione di prova', solutionVersion: '1.0', rationale: 'Collegamento creato dalla suite di sicurezza' } }),
    201,
    'collegamento',
  ).body as any;
}

export async function uploadDoc(vendorId: string, user: string, o: { provenance?: string; kind?: string; filename?: string; content?: Uint8Array; type?: string; path?: string } = {}) {
  const form = new FormData();
  form.append('title', uniq('Documento'));
  if (o.kind) form.append('kind', o.kind);
  if (o.provenance) form.append('provenance', o.provenance);
  form.append('file', new Blob([(o.content ?? minimalPdf()) as BlobPart], { type: o.type ?? 'application/pdf' }), o.filename ?? 'documento.pdf');
  return api('POST', o.path ?? `/vendors/${vendorId}/documents`, { user, form });
}
export async function doc(vendorId: string, user = U.chiara, provenance = 'own', kind = 'own_measurement'): Promise<string> {
  return must(await uploadDoc(vendorId, user, { provenance, kind }), 201, 'documento del fornitore').body.documentId;
}

export async function contract(vendorId: string, o: { start?: string; end?: string; notice?: string | null; by?: string } = {}) {
  return must(
    await api('POST', '/contracts', { user: o.by ?? U.chiara, json: { vendorId, title: uniq('Contratto'), startDate: o.start ?? '2026-01-01', endDate: o.end ?? '2028-12-31', noticeDeadline: o.notice ?? null, autoRenew: false } }),
    201,
    'contratto',
  ).body as any;
}

export async function sla(contractId: string, o: { systemId?: string; contestDeadlineDays?: number; family?: string } = {}) {
  return must(
    await api('POST', `/contracts/${contractId}/slas`, {
      user: U.chiara,
      json: {
        systemId: o.systemId ?? null,
        family: o.family ?? 'technical',
        metric: 'Disponibilità mensile',
        definition: 'Minuti di servizio disponibile sul totale del mese',
        threshold: { value: 99.5, unit: '%', direction: 'min' },
        method: 'Sonda propria ogni minuto',
        sourceType: 'own',
        window: 'month',
        exclusions: [],
        consequence: 'Penale del 5% del canone mensile',
        contestDeadlineDays: o.contestDeadlineDays ?? 15,
      },
    }),
    201,
    'livello di servizio',
  ).body.sla as any;
}

export async function measure(slaId: string, period: string, ownValue: number | null, vendorValue: number | null, measuredAt?: string, user = U.chiara): Promise<ApiResponse> {
  measuredAt ??= await isoPast(1, 9);
  return api('POST', `/slas/${slaId}/measurements`, { user, json: { period, ownValue, vendorValue, measuredAt, sourceNote: 'Misura della suite di sicurezza' } });
}

/** Fornitore + contratto + livello + misura sotto soglia: restituisce la bozza di contestazione creata dal server. */
export async function breachScenario(o: { systemId?: string; measuredAt?: string; contestDeadlineDays?: number; owner?: string } = {}) {
  const v = await newVendor({ owner: o.owner });
  const sys = o.systemId ?? SYS.forecastVendite;
  await link(v.id, sys);
  const c = await contract(v.id);
  const s = await sla(c.id, { systemId: sys, contestDeadlineDays: o.contestDeadlineDays });
  const m = must(await measure(s.id, '2026-10', 99.0, 99.7, o.measuredAt), 201, 'misura sotto soglia').body;
  if (!m.disputeDraftId) throw new Error(`nessuna bozza di contestazione: ${JSON.stringify(m)}`);
  return { vendor: v, contract: c, sla: s, measurement: m, disputeId: m.disputeDraftId as string, systemId: sys };
}

export async function fillDispute(disputeId: string, vendorId: string, o: { requests?: string[]; penaltyAmount?: number | null; evidence?: string[]; requestDueDate?: string } = {}) {
  const ev = o.evidence ?? [await doc(vendorId)];
  return api('PUT', `/vendor-disputes/${disputeId}`, {
    user: U.chiara,
    json: {
      fact: 'Disponibilità di ottobre sotto soglia secondo la nostra sonda (suite di sicurezza).',
      evidenceDocumentIds: ev,
      clauseRef: 'Livelli di servizio · art. 7 · disponibilità ≥ 99,5%',
      effect: 'Servizio non disponibile per circa sette ore nel mese.',
      requests: o.requests ?? ['penalty', 'remediation_plan'],
      requestDueDate: o.requestDueDate ?? addDays(await serverDay(), 10),
      penaltyAmount: o.penaltyAmount === undefined ? 5000 : o.penaltyAmount,
    },
  });
}

/** Contestazione compilata, inviata e con risposta del fornitore: il percorso è al passo «Rimedio». */
export async function disputeAtRemedy(o: { requests?: string[]; penaltyAmount?: number | null; owner?: string } = {}) {
  const sc = await breachScenario({ owner: o.owner });
  must(await fillDispute(sc.disputeId, sc.vendor.id, o), 200, 'cinque elementi');
  must(await api('POST', `/vendor-disputes/${sc.disputeId}/send`, { user: U.chiara, json: { sentAt: await serverNowIso(0), sentChannel: 'PEC' } }), 200, 'invio');
  must(await api('POST', `/vendor-disputes/${sc.disputeId}/reply`, { user: U.chiara, json: { receivedAt: await serverNowIso(20), summary: 'Il fornitore riconosce il disservizio.' } }), 200, 'risposta');
  return sc;
}

export async function openPlan(disputeId: string, o: { maxExtensions?: number; finalDueDate?: string; escalationOnExhaust?: string; internalReferentId?: string } = {}) {
  const today = await serverDay();
  const final = o.finalDueDate ?? addDays(today, 30);
  return api('POST', `/vendor-disputes/${disputeId}/remediation-plan`, {
    user: U.chiara,
    json: {
      finalDueDate: final,
      maxExtensions: o.maxExtensions ?? 1,
      escalationOnExhaust: o.escalationOnExhaust ?? 'caio',
      vendorContact: 'Referente del fornitore (suite)',
      internalReferentId: o.internalReferentId ?? U.marco,
      actions: [{ title: 'Ripristino della disponibilità', closureCriterion: 'Disponibilità ≥ 99,5% per due mesi di nostre misure', expectedEvidence: 'Misure della sonda', dueDate: addDays(today, 20) }],
    },
  });
}

/** Attività aperte di `user` filtrate. */
export async function todo(user: string, pred: (t: any) => boolean): Promise<any[]> {
  const r = await api('GET', '/tasks', { user, query: { filter: 'todo', limit: 100 } });
  return asList(r.body).filter(pred);
}

export async function relevantQuestionKeys(assessmentId: string, user = U.chiara): Promise<string[]> {
  const r = must(await api('GET', `/vendor-assessments/${assessmentId}`, { user }), 200, 'dettaglio della verifica');
  return (r.body.questions as any[]).map((q) => q.key);
}

export { d, must, api, asList };
