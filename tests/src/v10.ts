/**
 * Supporto ai test della fase 10 (contratto 0.7.0 incidenti e azioni, mvp3-0.1.0 base comune e competenze).
 * Ogni test crea il proprio incidente su un impiego del seed e lo porta fino al passo che gli serve, con le rotte
 * pubbliche e i ruoli previsti dal contratto. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { TEST_PREFIX } from './config.js';
import { api, describe as d, type ApiResponse } from './http.js';
import { SYS, U } from './v2.js';

export { SYS, U };

/**
 * «Adesso» del server: giorno della data di riferimento (REFERENCE_DATE, 2026-11-30 nell'ambiente dedicato) con
 * l'ora reale. Lo ricava dall'istante di segnalazione di un incidente appena creato (il server lo fissa).
 */
const REFERENCE_DATE = process.env.AGH_REFERENCE_DATE ?? '2026-11-30';
let serverNowSkew: number | undefined;
export function serverNow(): Date {
  if (serverNowSkew === undefined) {
    const real = new Date();
    return new Date(`${REFERENCE_DATE}T${real.toISOString().slice(11)}`);
  }
  return new Date(Date.now() + serverNowSkew);
}
export function learnServerNow(reportedAt: string): void {
  if (serverNowSkew === undefined) serverNowSkew = new Date(reportedAt).getTime() - Date.now();
}
export const isoAgo = (minutes: number) => new Date(serverNow().getTime() - minutes * 60_000).toISOString();
export const day = (offsetDays: number) => new Date(serverNow().getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);

export function must(res: ApiResponse, status: number | number[], what: string): ApiResponse {
  const ok = Array.isArray(status) ? status.includes(res.status) : res.status === status;
  if (!ok) throw new Error(`${what}: ${d(res)}`);
  return res;
}

const LONG_CAUSE =
  'La regola di instradamento è stata modificata senza una prova sui casi reali: il controllo di rilascio non prevedeva un campione di conversazioni.';
const LONG_DETECTION =
  'Il monitoraggio guardava solo la disponibilità del servizio e non la qualità delle risposte: nessun indicatore segnalava le risposte errate.';

export interface IncidentOpts {
  systemId?: string;
  reporter?: string;
  classifier?: string;
  manager?: string;
  harmLevel?: number;
  extent?: number;
  reversibility?: number;
  personalDataBreach?: 'yes' | 'no' | 'to_assess';
  breachHighRisk?: 'yes' | 'no';
  seriousIncidentCandidate?: 'yes' | 'no' | 'to_assess';
  label?: string;
}

export async function report(o: IncidentOpts = {}) {
  const res = must(
    await api('POST', '/incidents', {
      user: o.reporter ?? U.sara,
      json: {
        systemId: o.systemId ?? SYS.forecastVendite,
        title: `${TEST_PREFIX} ${o.label ?? 'incidente'}`,
        whatHappened: 'RACCONTO-RISERVATO: il cliente Mario Rossi ha ricevuto le previsioni di un altro cliente.',
        detectedAt: isoAgo(120),
        detectedBy: 'monitoring',
        urgencyHint: 'no',
      },
    }),
    201,
    'segnalazione',
  );
  learnServerNow(res.body.incident.times.reportedAt);
  return res.body.incident as any;
}

export async function triage(id: string, o: IncidentOpts = {}) {
  const inc = (await api('GET', `/incidents/${id}`, { user: U.fserra })).body;
  const body: Record<string, unknown> = {
    family: 'degradation',
    harmLevel: o.harmLevel ?? 2,
    extent: o.extent ?? 1,
    reversibility: o.reversibility ?? 1,
    seriousIncidentCandidate: o.seriousIncidentCandidate ?? 'no',
    personalDataBreach: o.personalDataBreach ?? 'no',
    incidentManagerId: o.manager ?? U.marco,
    rationale: 'Classificazione eseguita dalla suite di sicurezza',
  };
  if ((o.personalDataBreach ?? 'no') === 'yes') body.breachHighRisk = o.breachHighRisk ?? 'no';
  if (inc?.legal?.art26_5?.relevant && inc?.legal?.art26_5?.inForce) body.art26_5Risk = 'no';
  return must(await api('POST', `/incidents/${id}/triage`, { user: o.classifier ?? U.paolo, json: body }), 200, 'classificazione').body;
}

/** Attività aperte (da fare) di un utente collegate a un incidente o a un'azione. */
export async function openTasks(user: string, filter: (t: any) => boolean): Promise<any[]> {
  const res = await api('GET', '/tasks', { user, query: { filter: 'todo', limit: 100 } });
  return (Array.isArray(res.body) ? res.body : []).filter(filter);
}

/** Trova l'attività aperta di una categoria per l'incidente, fra tutti gli utenti di Alfa. */
export async function taskOf(incidentId: string, category: string): Promise<{ id: string; assigneeId: string } | undefined> {
  for (const user of Object.values(U)) {
    const t = (await openTasks(user, (x) => x.incidentId === incidentId && x.category === category))[0];
    if (t) return { id: t.id, assigneeId: user };
  }
  return undefined;
}

export async function containAndMark(id: string, manager = U.marco, level = 'c1') {
  must(
    await api('POST', `/incidents/${id}/containments`, {
      user: manager,
      json: { level, description: 'Le previsioni passano a un controllo manuale.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: isoAgo(60) },
    }),
    201,
    'contenimento',
  );
  const inc = (await api('GET', `/incidents/${id}`, { user: U.fserra })).body;
  // seconda persona per S1/S2
  for (const c of inc.containments ?? []) {
    if (!c.confirmedByName && ['s1', 's2'].includes(inc.severity.value)) {
      const by = c.decidedById === U.paolo ? U.fserra : U.paolo;
      must(await api('POST', `/incidents/${id}/containments/${c.id}/confirm`, { user: by, json: { rationale: 'Confermo il contenimento (suite)' } }), 200, 'conferma');
    }
  }
  must(await api('POST', `/incidents/${id}/contained`, { user: manager, json: { containedAt: isoAgo(30), rationale: 'Danno sotto controllo (suite)' } }), 200, 'contenuto');
}

/** Rende risolte le comunicazioni ancora da valutare (dovute con responsabile) e completa il passo. */
export async function passObligations(id: string) {
  const obls = (await api('GET', `/incidents/${id}/obligations`, { user: U.laura })).body.items as any[];
  for (const o of obls.filter((x) => x.allowedActions?.includes('assess') && (x.status === 'to_assess' || (x.status === 'due' && !x.ownerId)))) {
    must(await api('PATCH', `/notification-obligations/${o.id}`, { user: U.laura, json: { assessment: 'required', ownerId: U.laura, rationale: 'Comunicazione dovuta (suite)' } }), 200, 'valutazione');
  }
  const t = await taskOf(id, 'incident_obligations');
  if (!t) throw new Error('attività incident_obligations non trovata');
  must(await api('POST', `/tasks/${t.id}/complete`, { user: t.assigneeId, json: { rationale: 'Comunicazioni verificate (suite)' } }), 200, 'passo comunicazioni');
}

export async function writeAndValidateRca(id: string, author = U.marco) {
  must(
    await api('PUT', `/incidents/${id}/rca`, {
      user: author,
      json: { causeText: LONG_CAUSE, rootCauses: [{ text: 'Rilascio senza prova sui casi reali', canAct: true }], detectionText: LONG_DETECTION, detectionGaps: [{ text: 'Nessun indicatore di qualità' }] },
    }),
    200,
    'analisi',
  );
  must(await api('POST', `/incidents/${id}/rca/submit`, { user: author, json: {} }), 200, 'invio analisi');
  const t = await taskOf(id, 'rca');
  if (!t) throw new Error('attività di validazione non trovata');
  must(await api('POST', `/tasks/${t.id}/decision`, { user: t.assigneeId, json: { action: 'approve', rationale: 'Analisi completa (suite)' } }), 200, 'validazione');
  return (await api('GET', `/incidents/${id}/rca`, { user: U.fserra })).body;
}

/** Incidente portato fino alle azioni correttive. */
export async function incidentAtActions(o: IncidentOpts = {}) {
  const inc = await report(o);
  await triage(inc.id, o);
  await containAndMark(inc.id, o.manager ?? U.marco);
  await passObligations(inc.id);
  const rca = await writeAndValidateRca(inc.id, o.manager ?? U.marco);
  return { id: inc.id as string, rca };
}

export async function newAction(incidentId: string, rca: any, extra: Record<string, unknown> = {}, by = U.marco) {
  return api('POST', '/actions', {
    user: by,
    json: {
      originType: 'incident',
      originId: incidentId,
      kind: 'corrective',
      addresses: 'cause',
      addressesRef: rca.rootCauses[0].id,
      title: `${TEST_PREFIX} azione`,
      ownerId: U.chiara,
      dueDate: day(20),
      closureCriterion: 'Nessuna previsione inviata al cliente sbagliato in 30 giorni di campione.',
      expectedEvidence: 'Rapporto del campione',
      ...extra,
    },
  });
}

/** Allega una prova (PDF minimo) a un'azione. */
export async function attachProof(actionId: string, user: string) {
  const pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const form = new FormData();
  form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'prova.pdf');
  return api('POST', `/actions/${actionId}/proofs`, { user, form });
}

/**
 * mvp3-0.4.0: l'identità si chiarisce prima di ogni verifica. HR dichiara «non è un utente della piattaforma» per la
 * persona della riga (i test che provano le minacce sull'identità restano validi: gli utenti dal nome simile restano
 * esclusi per sempre). Restituisce l'id della persona.
 */
export async function declareNotUser(personRoleId: string): Promise<string> {
  const rows = (await api('GET', '/people/person-roles', { user: U.davide, query: { limit: 100 } })).body.items as any[];
  const personId = rows.find((x) => x.id === personRoleId)?.personId as string;
  const r = await api('POST', `/people/persons/${personId}/link-user`, { user: U.davide, json: { userId: null, rationale: 'Non è un utente della piattaforma (identità chiarita prima della verifica)' } });
  if (![200, 409].includes(r.status)) throw new Error(`dichiarazione d'identità non riuscita: ${d(r)}`);
  return personId;
}
