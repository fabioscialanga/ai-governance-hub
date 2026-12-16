/**
 * Punto unico di decisione (audit-0.6.0, sorv-0.3.2): «chi può fare che cosa, su che cosa, e perché».
 *
 * Perché esiste (rimedio strutturale della decima riprova di sicurezza): per quattro giri lo stesso difetto — la parte
 * verificata decide chi la può verificare — è tornato da porte diverse (T-183, T-189, T-192, T-196), perché la regola
 * era chiamata a mano rotta per rotta. Da qui in avanti:
 * - ogni campo che nomina una persona è dichiarato nel registro `person-fields.ts` con il DOVERE che crea; un test del
 *   codice fallisce se un campo nuovo (schema zod, parametro di rotta o colonna verso `users`) non è nel registro;
 * - la regola si applica QUANDO SI ASSEGNA il dovere (`assignable`), non quando si deduce il coinvolgimento a posteriori;
 * - le decisioni «chi è ammesso» (vertice di riserva, chi ha progettato non approva, la parte verificata non propone,
 *   non conferma, non revoca, non annulla, non toglie dalla squadra) passano da `decide`, che restituisce esito e motivo
 *   spiegabile (regola, fonte, atto, data, oggetto);
 * - nel database la funzione `can_assign` (migrazione 0025) fa da rete di sicurezza sulle colonne principali.
 *
 * Regole dei doveri (SoD-AUD-6/7):
 * - `operational` (responsabile, revisore, titolare, gestore, referente, richieste di prove…): un auditor non è mai
 *   assegnabile (400 `AUDITOR_NOT_ASSIGNABLE`), salvo la verifica anticipata dopo un allarme, che è lavoro di verifica;
 *   chi conduce o è nella squadra (anche solo invitato) di una verifica aperta, sospesa o pianificata sull'impiego non lo
 *   riceve su quell'impiego (409 `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`, con chi l'ha messo in squadra, quando e come si
 *   scioglie);
 * - `verification` (verificatore dell'esito di un'azione): un auditor verifica SOLO le azioni nate da un rilievo di una
 *   verifica indipendente (T-196); per tutte le altre 400 `AUDITOR_NOT_ASSIGNABLE`; chi è in squadra 409 come sopra;
 * - `decision` (chi decide o approva su un impiego per incarico): come `operational`;
 * - `audit` (chi conduce, chi è in squadra): regole d'indipendenza del presidio (SoD-AUD-1, registro dei coinvolgimenti);
 * - `attribution` / `census` / `readonly` / `server`: nessun dovere nasce dal campo (atto proprio registrato con l'utente
 *   della sessione, fatto dichiarato, filtro di lettura, scelta automatica del server con le sue regole).
 * Gli incarichi già esistenti restano nella storia; gli assegnamenti automatici del server seguono le proprie regole.
 */
import { sql } from 'drizzle-orm';
import { NOT_READY } from './account-ready.js';
import type { Executor } from '../db/client.js';
import { AppError } from '../errors.js';
import type { EngagementRow, InvolvementRow } from '../db/schema-assurance.js';
import {
  engagementCancellersOf,
  everMember,
  independenceAssessorsOf,
  involvementConfirmersOf,
  INVOLVEMENT_PROPOSERS,
  isTeam,
  verifiedPartiesOf,
  originsInWorld,
  type UserLite,
  type World,
} from '../assurance/model.js';

/* ------------------------------------------------------------------ doveri */

export type Duty = 'operational' | 'verification' | 'decision' | 'audit' | 'attribution' | 'census' | 'readonly' | 'server';
export const DUTY_LABEL: Record<Duty, string> = {
  operational: 'dovere operativo sull’impiego',
  verification: 'dovere di verificare l’esito',
  decision: 'dovere di decidere o approvare',
  audit: 'lavoro di verifica indipendente',
  attribution: 'attribuzione di un atto proprio (registrata dal server con l’utente della sessione) o di un fatto dichiarato',
  census: 'registrazione di un fatto (chi svolge davvero un ruolo): non crea doveri né coinvolgimenti',
  readonly: 'solo lettura o filtro',
  server: 'scelta automatica del server con le regole del presidio',
};

/** Origine dell'oggetto su cui si assegna: decide se l'auditor è ammesso a verificare (T-196). */
export type AssignOrigin = 'audit_finding' | 'early_verification' | null;
export type AssignTarget = { systemId?: string | null; field: string; what: string; origin?: AssignOrigin };

export type Decision = {
  allowed: boolean;
  /** Regola applicata (SoD-AUD-6, SoD-AUD-7, …) o null se ammesso senza regole speciali. */
  rule: string | null;
  /** Motivo in parole semplici (anche quando è ammesso). */
  reason: string;
  status?: number;
  code?: string;
  /** Spiegazione: fonte, atto, data, oggetto. */
  details: Record<string, unknown>;
};

const ok = (reason: string, details: Record<string, unknown> = {}): Decision => ({ allowed: true, rule: null, reason, details });

/**
 * Le origini delle azioni che l'auditor può verificare (o condurre): rilievi e verifica anticipata. T-199
 * (audit-0.7.0): si legge SOLO la classificazione immutabile `dutyKind`, fissata dal server alla creazione — mai il
 * titolo o altri testi che la parte verificata può cambiare.
 */
export type DutyKind = 'operational' | 'audit_finding' | 'early_verification';
export const DUTY_KINDS: DutyKind[] = ['operational', 'audit_finding', 'early_verification'];
export function originOfAction(a: { dutyKind: string }): AssignOrigin {
  if (a.dutyKind === 'audit_finding') return 'audit_finding';
  if (a.dutyKind === 'early_verification') return 'early_verification';
  return null;
}

type TeamHit = { id: string; code: string; status: string; lead: boolean; added_by: string | null; added_by_name: string | null; added_at: Date | null; acceptance: string | null };

/** SoD-AUD-7: la verifica aperta, sospesa o pianificata sull'impiego che rende la persona non incaricabile, se c'è. */
async function teamBlock(db: Executor, tenantId: string, userId: string, systemId: string): Promise<{ hit: TeamHit | null; planned: boolean }> {
  const rows = (
    await db.execute(sql`
      select e.id, e.code, e.status, (e.lead_auditor_id = ${userId}) as lead,
             m.added_by, ab.name as added_by_name, m.added_at, m.acceptance
      from audit_engagements e
      left join audit_engagement_members m on m.tenant_id = e.tenant_id and m.engagement_id = e.id and m.user_id = ${userId}
      left join users ab on ab.id = m.added_by
      where e.tenant_id = ${tenantId} and e.system_id = ${systemId} and e.status not in ('closed','cancelled')
        and (e.lead_auditor_id = ${userId}
             or (m.id is not null and coalesce(m.acceptance, 'accepted') in ('pending','accepted')
                 and not exists (select 1 from audit_independence_assessments a
                                 where a.tenant_id = e.tenant_id and a.engagement_id = e.id and a.user_id = ${userId} and a.decision = 'excluded')))
      order by e.code
      limit 1`)
  ).rows as TeamHit[];
  if (rows.length) return { hit: rows[0], planned: false };
  const planned = (
    await db.execute(sql`
      select i.id from audit_plan_items i join audit_plans p on p.id = i.plan_id and p.tenant_id = i.tenant_id
      where i.tenant_id = ${tenantId} and i.system_id = ${systemId} and i.lead_auditor_id = ${userId} and i.engagement_id is null and p.status <> 'closed'
      limit 1`)
  ).rows as { id: string }[];
  return { hit: null, planned: planned.length > 0 };
}

const DAY = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' });

/**
 * Decide se una persona può ricevere un dovere su un oggetto. Non scrive nulla. Restituisce sempre il motivo.
 * Ordine: persona sconosciuta (la valida la rotta) → regola dell'auditor (SoD-AUD-6) → squadra (SoD-AUD-7).
 */
export async function decideAssignment(db: Executor, tenantId: string, userId: string | null | undefined, duty: Duty, o: AssignTarget): Promise<Decision> {
  if (!userId) return ok('Nessuna persona indicata');
  if (!['operational', 'verification', 'decision'].includes(duty)) return ok(`Il campo non crea un dovere da controllare qui (${DUTY_LABEL[duty]})`, { duty });
  const [u] = (await db.execute(sql`select name, role from users where tenant_id = ${tenantId} and id = ${userId}`)).rows as { name: string; role: string }[];
  if (!u) return ok('La persona la valida la rotta');
  const origin = o.origin ?? null;
  if (u.role === 'auditor') {
    const auditWork = origin === 'early_verification' || (duty === 'verification' && origin === 'audit_finding');
    if (!auditWork) {
      const message =
        duty === 'verification'
          ? `${u.name} è un auditor: verifica solo le azioni nate da un rilievo di una verifica indipendente, non le azioni operative (${o.what}). Indica un’altra persona.`
          : `${u.name} è un auditor: chi verifica non riceve incarichi operativi sugli impieghi (${o.what}). Indica un’altra persona.`;
      return { allowed: false, rule: 'SoD-AUD-6', reason: message, status: 400, code: 'AUDITOR_NOT_ASSIGNABLE', details: { field: o.field, userId, rule: 'SoD-AUD-6', duty } };
    }
    // lavoro di verifica: le regole d'indipendenza sono quelle del presidio (chi conduce, registro dei coinvolgimenti)
    return ok('Lavoro di verifica: ammesso per un auditor', { duty, origin });
  }
  if (duty === 'verification' && origin === 'audit_finding') return ok('La chiusura di un rilievo la verifica un auditor', { duty, origin });
  if (!o.systemId) return ok('Ammesso', { duty });
  const { hit: e, planned } = await teamBlock(db, tenantId, userId, o.systemId);
  if (!e && !planned) return ok('Ammesso', { duty });
  const howToResolve = e
    ? e.lead
      ? 'Il blocco si scioglie quando la verifica si chiude o passa a un altro auditor.'
      : 'Il blocco si scioglie quando la verifica si chiude, se la persona rifiuta l’invito prima del lavoro sul campo, o se il CAIO non in conflitto (altrimenti il vertice) la toglie dalla squadra con una motivazione.'
    : 'Il blocco si scioglie quando la riga del piano passa a un altro auditor o la verifica si chiude.';
  const by = e && !e.lead && e.added_by_name ? ` (messa in squadra da ${e.added_by_name}${e.added_at ? ` il ${DAY.format(new Date(e.added_at))}` : ''}${e.acceptance === 'pending' ? ', invito non ancora accettato' : ''})` : '';
  const message = e
    ? `${u.name} ${e.lead ? 'conduce la' : 'è nella squadra della'} verifica ${e.code} su questo impiego${by}: finché la verifica è aperta non riceve un ruolo operativo sull’impiego (${o.what}). Chi è verificato non può modificare la squadra che lo verifica. ${howToResolve} Indica un’altra persona.`
    : `${u.name} condurrà la verifica pianificata su questo impiego: non riceve un ruolo operativo sull’impiego (${o.what}). ${howToResolve} Indica un’altra persona.`;
  return {
    allowed: false,
    rule: 'SoD-AUD-7',
    reason: message,
    status: 409,
    code: 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE',
    details: {
      field: o.field,
      userId,
      engagementId: e?.id ?? null,
      engagementCode: e?.code ?? null,
      planned: !e,
      rule: 'SoD-AUD-7',
      duty,
      // T-198: il blocco è visibile e spiegato a chi tenta l'assegnazione
      membership: e && !e.lead ? { addedById: e.added_by, addedByName: e.added_by_name, addedAt: e.added_at ? new Date(e.added_at).toISOString() : null, acceptance: e.acceptance ?? 'accepted' } : null,
      lead: e?.lead ?? planned,
      howToResolve,
    },
  };
}

/** Come `decideAssignment`, ma lancia l'errore spiegato quando non è ammesso. */
export async function assignable(db: Executor, tenantId: string, userId: string | null | undefined, duty: Duty, o: AssignTarget): Promise<void> {
  const d = await decideAssignment(db, tenantId, userId, duty, o);
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'SEGREGATION_OF_DUTIES', d.reason, d.details);
}

/**
 * Assegnazione di un campo del registro: il dovere lo dichiara il registro (`person-fields.ts`), non chi chiama. Un
 * campo assente dal registro è un errore di programmazione (e il test del registro fallisce prima).
 */
export async function assignField(db: Executor, tenantId: string, fieldKey: string, userId: string | null | undefined, o: Omit<AssignTarget, 'field' | 'what'> & { field?: string; what?: string }): Promise<void> {
  const { personField } = await import('./person-fields.js');
  const f = personField(fieldKey);
  await assignable(db, tenantId, userId, f.duty, { systemId: o.systemId ?? null, origin: o.origin ?? null, field: o.field ?? f.field, what: o.what ?? f.what });
}

/* ------------------------------------------------------------------ decisori di riserva e regole d'esclusione */

/**
 * Regola unica del «vertice di riserva»: decide un CAIO ammesso; se nessun CAIO è ammesso, un membro del vertice
 * ammesso. Usata da chi valuta i legami, chi conferma i coinvolgimenti, chi annulla una verifica, chi accetta il
 * rischio, chi toglie dalla squadra.
 */
export function governing<T extends { role: string; active: boolean }>(users: T[], admitted: (u: T) => boolean): T[] {
  const caio = users.filter((u) => u.active && u.role === 'caio' && admitted(u));
  return caio.length ? caio : users.filter((u) => u.active && u.role === 'board' && admitted(u));
}

/**
 * SoD-OVS-1/2 (sorveglianza): chi è escluso dall'esame delle quattro condizioni (`assess`) e dall'approvazione
 * (`approve`) di un punto decisionale: il responsabile dell'impiego e chi ha progettato (ogni giro della stessa
 * versione); per l'approvazione anche chi ha verificato le condizioni.
 */
export function oversightExcluded(o: { ownerId: string | null; designerId: string | null; designers: Iterable<string>; assessors: Iterable<string> }, phase: 'assess' | 'approve'): Set<string | null> {
  return new Set<string | null>([o.ownerId, o.designerId, ...o.designers, ...(phase === 'approve' ? o.assessors : [])]);
}
/** Giro 23 (T-229): le stesse parti della sorveglianza, con il motivo (le origini le aggiunge `ensureOrigins`). */
export function oversightParties(o: { ownerId: string | null; designerId: string | null; designers: Iterable<string>; assessors: Iterable<string>; assessedBy?: string | null }, phase: 'assess' | 'approve'): Parties {
  return partiesOf(
    [o.ownerId, 'è responsabile dell’impiego'],
    [o.designerId, 'ha progettato questo controllo'],
    ...[...o.designers].map((u) => [u, 'ha progettato questo controllo'] as const),
    ...(phase === 'approve' ? [...[...o.assessors].map((u) => [u, 'ha verificato questo controllo'] as const), [o.assessedBy ?? null, 'ha verificato questo controllo'] as const] : []),
  );
}

/** T-190: il vertice approva un controllo umano solo come approvatore di riserva. */
export function boardApprovesOnlyAsFallback(role: string, isFallbackTask: boolean): Decision {
  if (role === 'board' && !isFallbackTask) return { allowed: false, rule: 'SoD-OVS-2', reason: 'Il vertice approva un controllo umano solo come approvatore di riserva', status: 403, code: 'FORBIDDEN', details: {} };
  return ok('Ammesso');
}

/* ------------------------------------------------------------------ decisioni sulle verifiche indipendenti */

export type AuditAction =
  | 'involvement.propose'
  | 'involvement.revoke'
  | 'involvement.decide'
  | 'engagement.cancel'
  | 'team.remove'
  | 'independence.assess'
  | 'audit_work.edit'
  | 'task.nudge';

const people = (us: UserLite[]) => us.map((u) => ({ id: u.id, name: u.name, role: u.role }));
const whoText = (us: UserLite[], caioWhat: string) => `${us.map((u) => u.name).join(', ')}${us[0]?.role === 'board' ? ' (organo di vertice)' : ` (${caioWhat})`}`;

/**
 * Decisioni del presidio «Verifiche indipendenti» su chi è ammesso (puro: legge il mondo già caricato).
 * - `involvement.propose` / `involvement.revoke` (SoD-AUD-5): la parte verificata non propone e non chiede revoche;
 * - `involvement.decide` (SoD-AUD-5): decide una seconda persona ammessa — CAIO non parte verificata, altrimenti il
 *   vertice; mai chi propone né la persona interessata;
 * - `engagement.cancel` (SoD-AUD-8) e `team.remove` (SoD-AUD-9, T-198): CAIO non in conflitto, altrimenti il vertice;
 * - `independence.assess` (SoD-AUD-1): CAIO non in conflitto con la verifica, altrimenti il vertice.
 */
export function decide(
  w: World,
  actor: { userId: string; role: string },
  action: AuditAction,
  o: {
    engagement?: EngagementRow; systemId?: string; involvement?: Pick<InvolvementRow, 'systemId' | 'userId'>; proposerId?: string | null; declarantId?: string; action?: { code: string; ownerId: string; systemId: string | null };
    task?: { assigneeId: string; requestedBy: string | null; assessedBy: string | null; systemId: string | null; ownerId: string | null; auditWork: boolean };
  },
): Decision {
  const me = actor.userId;
  switch (action) {
    case 'task.nudge': {
      // giro 19 (T-213): chi può sollecitare — chi aspetta l'attività o chi governa/vigila; mai chi ce l'ha; mai la
      // parte verificata sul lavoro di verifica dell'auditor (SoD-AUD-11), nemmeno se aspetta l'attività
      const t = o.task!;
      if (t.assigneeId === me) return { allowed: false, rule: null, reason: 'L’attività è tua: non puoi sollecitare te stesso', status: 403, code: 'FORBIDDEN', details: {} };
      if (t.auditWork && t.systemId && verifiedPartiesOf(w, t.systemId).has(me)) {
        return {
          allowed: false,
          rule: 'SoD-AUD-11',
          reason: 'Sei parte verificata dell’impiego: non solleciti l’auditor sul lavoro della verifica indipendente. Se serve, chiedi al CAIO.',
          status: 403,
          code: 'SEGREGATION_OF_DUTIES',
          details: { rule: 'SoD-AUD-11', systemId: t.systemId },
        };
      }
      if (actor.role === 'caio' || actor.role === 'compliance') return ok('Governa o vigila: può sollecitare');
      if (t.requestedBy === me || t.assessedBy === me || (t.ownerId && t.ownerId === me)) return ok('Aspetta l’attività: può sollecitare');
      return { allowed: false, rule: null, reason: 'Sollecita chi aspetta l’attività (chi l’ha chiesta o proposta, il responsabile dell’impiego) o chi governa (CAIO, Compliance)', status: 403, code: 'FORBIDDEN', details: {} };
    }
    case 'involvement.propose':
    case 'involvement.revoke': {
      const sys = o.systemId ?? o.involvement?.systemId ?? '';
      if (!INVOLVEMENT_PROPOSERS.includes(actor.role)) {
        return { allowed: false, rule: null, reason: action === 'involvement.propose' ? 'Propongono i coinvolgimenti altrui il CAIO o Compliance; ognuno può dichiarare i propri' : 'Chiedono la revoca dei coinvolgimenti il CAIO o Compliance', status: 403, code: 'FORBIDDEN', details: {} };
      }
      if (verifiedPartiesOf(w, sys).has(me)) {
        return {
          allowed: false,
          rule: 'SoD-AUD-5',
          reason:
            action === 'involvement.propose'
              ? 'Chi risponde dell’impiego, o vi è parte verificata in una verifica aperta o pianificata, non propone coinvolgimenti a carico di chi lo verifica'
              : 'Chi risponde dell’impiego, o vi è parte verificata, non chiede la revoca dei coinvolgimenti su quell’impiego',
          status: 403,
          code: 'SEGREGATION_OF_DUTIES',
          details: { rule: 'SoD-AUD-5', source: 'verified_party', systemId: sys },
        };
      }
      return ok('Ammesso: non è parte verificata dell’impiego');
    }
    case 'involvement.decide': {
      const x = o.involvement!;
      if (me === o.proposerId) return { allowed: false, rule: 'SoD-AUD-5', reason: 'Chi propone (o chiede la revoca) non conferma: decide una seconda persona', status: 403, code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5' } };
      if (me === x.userId) return { allowed: false, rule: 'SoD-AUD-5', reason: 'La persona interessata non decide sul proprio coinvolgimento: può aggiungere la sua osservazione', status: 403, code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5' } };
      if (originsInWorld(w, me).has(o.proposerId ?? '') || originsInWorld(w, me).has(x.userId)) {
        return { allowed: false, rule: 'SoD-AUD-5', reason: 'Chi propone o la persona interessata è legato a te per origine (ti ha creato, invitato o nominato, o l’hai fatto tu): decide un’altra persona', status: 403, code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5', source: 'origin' } };
      }
      const who = involvementConfirmersOf(w, x, o.proposerId ?? null);
      if (who.some((u) => u.id === me)) return ok('Ammesso: seconda persona non parte verificata', { confirmers: people(who) });
      return {
        allowed: false,
        rule: 'SoD-AUD-5',
        reason: who.length ? `Decide ${whoText(who, 'CAIO non in conflitto con l’impiego')}` : 'Nessuno può decidere: né un CAIO senza conflitti con l’impiego né un membro del vertice',
        status: 403,
        code: 'SEGREGATION_OF_DUTIES',
        details: { rule: 'SoD-AUD-5', confirmers: people(who) },
      };
    }
    case 'engagement.cancel':
    case 'team.remove': {
      const e = o.engagement!;
      const who = engagementCancellersOf(w, e);
      if (who.some((u) => u.id === me)) return ok('Ammesso: CAIO non in conflitto (altrimenti il vertice)', { deciders: people(who) });
      const rule = action === 'engagement.cancel' ? 'SoD-AUD-8' : 'SoD-AUD-9';
      const what = action === 'engagement.cancel' ? 'Annullare la verifica' : 'Togliere una persona dalla squadra';
      return {
        allowed: false,
        rule,
        reason: who.length
          ? `${what} spetta a ${whoText(who, 'CAIO')}: mai il responsabile dell’impiego, una parte verificata o chi è stato in squadra`
          : `Oggi nessuno può ${action === 'engagement.cancel' ? 'annullare questa verifica' : 'togliere persone da questa squadra'}: né un CAIO senza conflitti né un membro del vertice`,
        status: 403,
        code: 'SEGREGATION_OF_DUTIES',
        details: { rule, cancellers: people(who), deciders: people(who) },
      };
    }
    case 'audit_work.edit': {
      // T-199 (SoD-AUD-10): il lavoro affidato all'auditor lo modificano solo chi lo conduce o chi governa
      const a = o.action!;
      if (me === a.ownerId) return ok('Ammesso: conduce la verifica anticipata');
      const parties = a.systemId ? verifiedPartiesOf(w, a.systemId) : new Set<string>();
      const who = governing(w.users, (u) => !parties.has(u.id) && u.id !== a.ownerId);
      if (who.some((u) => u.id === me)) return ok('Ammesso: governa il programma e non è parte verificata', { deciders: people(who) });
      return {
        allowed: false,
        rule: 'SoD-AUD-10',
        reason: `${a.code} è lavoro di verifica affidato all’auditor: la modifica solo chi la conduce o ${who.length ? whoText(who, 'CAIO non in conflitto') : 'chi governa (oggi nessuno è ammesso)'}; mai la parte verificata`,
        status: 403,
        code: 'SEGREGATION_OF_DUTIES',
        details: { rule: 'SoD-AUD-10', actionId: (a as { id?: string }).id ?? null, deciders: people(who) },
      };
    }
    case 'independence.assess': {
      const e = o.engagement!;
      const who = independenceAssessorsOf(w, e, o.declarantId);
      if (who.some((u) => u.id === me)) return ok('Ammesso a valutare i legami dichiarati', { assessors: people(who) });
      return {
        allowed: false,
        rule: 'SoD-AUD-1',
        reason: 'I legami dichiarati li valuta il CAIO non in conflitto con la verifica (altrimenti il vertice): mai chi dichiara, chi è in squadra o chi è verificato',
        status: 403,
        code: 'SEGREGATION_OF_DUTIES',
        details: { rule: 'SoD-AUD-1', assessors: people(who), inTeam: isTeam(w, e, me) || everMember(w, e, me) },
      };
    }
  }
}

/** Come `decide`, ma lancia l'errore spiegato. */
export function assertDecide(...a: Parameters<typeof decide>): Decision {
  const d = decide(...a);
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'SEGREGATION_OF_DUTIES', d.reason, d.details);
  return d;
}

/* ------------------------------------------------------------------ T-201: chi compie l'atto di verifica */

/**
 * T-201 (audit-0.8.0): la stessa regola vale quando si NOMINA chi verifica l'esito di un'azione e quando lo si FA.
 * - Parti in causa (mai verificatori, per qualunque azione): il responsabile dell'azione; chi l'ha eseguita (ha
 *   dichiarato l'esecuzione o caricato una prova); chi gestisce l'origine (incidente, rapporto con il fornitore); il
 *   responsabile dell'impiego. Per le azioni dei rilievi anche tutte le parti verificate della verifica (`verifiedPartiesOf`);
 *   per la verifica anticipata anche le persone del punto decisionale: chi lo ha progettato o lo tiene sospendibile, i
 *   revisori, chi ha verificato le quattro condizioni, chi ha fornito i dati dell'allarme.
 * - Chi è ammesso: verifica anticipata → solo chi governa (CAIO non parte in causa, altrimenti il vertice); azione di un
 *   rilievo → un auditor non parte in causa; altre azioni → CAIO, Compliance o Security non parti in causa (per il
 *   rientro di un fornitore anche un responsabile di impiego, non di questo).
 * - Chi verifica davvero: il nominato, se è ancora ammesso; altrimenti (nessuno nominato o nominato non più ammesso) chi
 *   governa — per i rilievi un auditor ammesso. Il vertice solo come riserva, e l'atto conta tra le decisioni di riserva.
 * - Nessuno ammesso: l'attività di verifica dichiara «manca chi può farlo» con che cosa serve (mai un vicolo cieco).
 */
export type VerifiableAction = {
  id: string;
  code: string;
  ownerId: string;
  verifierId: string | null;
  systemId: string | null;
  dutyKind: string;
  originType: string;
  originId: string | null;
  declaredDoneBy?: string | null;
};
type PersonRow = { id: string; name: string; role: string; active: boolean };
const OPERATIONAL_VERIFIERS = new Set(['caio', 'compliance', 'security']);

/** Parti in causa di un'azione, con il motivo (in parole semplici). */
export async function partiesInCause(db: Executor, tenantId: string, a: VerifiableAction): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  const add = (id: string | null | undefined, why: string) => {
    if (id && !m.has(id)) m.set(id, why);
  };
  add(a.ownerId, 'è responsabile dell’azione');
  add(a.declaredDoneBy, 'ha dichiarato eseguita l’azione');
  const q = async <T>(s: ReturnType<typeof sql>) => (await db.execute(s)).rows as T[];
  if (a.id) for (const r of await q<{ u: string }>(sql`select distinct uploaded_by as u from action_proofs where tenant_id = ${tenantId} and action_id = ${a.id}`)) add(r.u, 'ha caricato una prova dell’azione');
  if (a.originType === 'incident' && a.originId) {
    for (const r of await q<{ u: string | null }>(sql`select incident_manager_id as u from incidents where tenant_id = ${tenantId} and id = ${a.originId}`)) add(r.u, 'gestisce l’incidente da cui nasce l’azione');
  }
  if ((a.originType === 'vendor_dispute' || a.originType === 'vendor_assessment') && a.originId) {
    const rows =
      a.originType === 'vendor_dispute'
        ? await q<{ u: string | null }>(sql`select v.relationship_owner_id as u from vendor_disputes d join vendors v on v.id = d.vendor_id where d.tenant_id = ${tenantId} and d.id = ${a.originId}`)
        : await q<{ u: string | null }>(sql`select v.relationship_owner_id as u from vendor_assessments x join vendors v on v.id = x.vendor_id where x.tenant_id = ${tenantId} and x.id = ${a.originId}`);
    for (const r of rows) add(r.u, 'gestisce il rapporto con il fornitore da cui nasce l’azione');
  }
  if (a.systemId) {
    for (const r of await q<{ u: string | null }>(sql`select owner_id as u from ai_systems where tenant_id = ${tenantId} and id = ${a.systemId}`)) add(r.u, 'è responsabile dell’impiego a cui si riferisce l’azione');
  }
  if (a.systemId && (a.dutyKind === 'audit_finding' || a.dutyKind === 'early_verification')) {
    const { loadWorld } = await import('../assurance/model.js');
    for (const id of verifiedPartiesOf(await loadWorld(db, tenantId), a.systemId)) add(id, 'è parte verificata dell’impiego');
  }
  if (a.dutyKind === 'early_verification' && a.originId) {
    const p = a.originId;
    for (const r of await q<{ u: string | null; why: string }>(sql`
      select designer_id as u, 'ha progettato il controllo umano verificato' as why from decision_points where tenant_id = ${tenantId} and id = ${p}
      union all select suspension_holder_id, 'tiene il potere di sospensione del controllo verificato' from decision_points where tenant_id = ${tenantId} and id = ${p}
      union all select user_id, 'ha contribuito al progetto del controllo verificato' from oversight_contributions where tenant_id = ${tenantId} and decision_point_id = ${p}
      union all select user_id, 'è revisore del controllo verificato' from oversight_assignments where tenant_id = ${tenantId} and decision_point_id = ${p}
      union all select assessed_by, 'ha verificato le quattro condizioni del controllo verificato' from oversight_assessments where tenant_id = ${tenantId} and decision_point_id = ${p}
      union all select imported_by, 'ha fornito i dati dell’allarme' from oversight_metrics where tenant_id = ${tenantId} and decision_point_id = ${p}`))
      add(r.u, r.why);
  }
  // giro 20 (T-215/T-216): chi deriva per origine, a catena, da una parte in causa lo è anche lui (punto unico)
  return withOrigins(db, tenantId, m);
}

/** Persone ammesse a verificare l'azione (senza guardare la nomina) e quelle di riserva. */
export async function verificationPool(db: Executor, tenantId: string, a: VerifiableAction) {
  const parties = await partiesInCause(db, tenantId, a);
  const people = (await db.execute(sql`select id, name, role, active from users where tenant_id = ${tenantId} order by name`)).rows as PersonRow[];
  const free = (u: PersonRow) => u.active && !parties.has(u.id);
  const admitted = (u: PersonRow | undefined): boolean => {
    if (!u || !free(u)) return false;
    if (a.dutyKind === 'early_verification') return governing(people, (x) => !parties.has(x.id)).some((x) => x.id === u.id);
    if (a.dutyKind === 'audit_finding') return u.role === 'auditor';
    return OPERATIONAL_VERIFIERS.has(u.role) || (a.originType === 'vendor_dispute' && u.role === 'system_owner');
  };
  // riserva: chi governa (CAIO non parte in causa, altrimenti il vertice); per i rilievi un auditor ammesso
  const fallback = a.dutyKind === 'audit_finding' ? people.filter((u) => free(u) && u.role === 'auditor') : governing(people, (x) => !parties.has(x.id));
  const nominee = a.verifierId ? people.find((u) => u.id === a.verifierId) : undefined;
  const nomineeOk = admitted(nominee);
  return { parties, people, admitted, fallback, nominee, nomineeOk, deciders: nomineeOk ? [nominee!] : fallback };
}

/** Chi riceve l'attività di verifica: il nominato ammesso, altrimenti il primo di riserva; null = manca chi può farlo. */
export async function verificationAssignee(db: Executor, tenantId: string, a: VerifiableAction): Promise<{ userId: string | null; need: string | null; boardFallback: boolean }> {
  const p = await verificationPool(db, tenantId, a);
  const to = p.deciders[0] ?? null;
  const need =
    a.dutyKind === 'audit_finding'
      ? 'un auditor attivo che non sia parte verificata dell’impiego'
      : 'un CAIO attivo che non sia parte in causa (responsabile dell’azione o dell’impiego, chi l’ha eseguita, parte verificata), altrimenti un membro del vertice';
  return { userId: to?.id ?? null, need: to ? null : need, boardFallback: !p.nomineeOk && to?.role === 'board' };
}

/**
 * Decisione: `nominate` (indicare chi verificherà: POST/PATCH /actions, declare-done) o `perform` (verificare davvero:
 * POST /actions/:id/verify). Regole SoD-VER-1 (parte in causa), SoD-VER-2 (verifica anticipata: solo chi governa),
 * SoD-VER-3 (verifica solo il nominato, se ancora ammesso; altrimenti chi governa).
 */
export async function decideVerification(db: Executor, tenantId: string, userId: string, a: VerifiableAction, mode: 'nominate' | 'perform'): Promise<Decision> {
  const p = await verificationPool(db, tenantId, a);
  const u = p.people.find((x) => x.id === userId);
  const deciders = p.deciders.map((x) => ({ id: x.id, name: x.name, role: x.role }));
  const field = mode === 'nominate' ? { field: 'verifierId' } : {};
  if (!u) return { allowed: false, rule: null, reason: 'Persona sconosciuta', status: 400, code: 'VALIDATION_ERROR', details: { ...field } };
  const why = p.parties.get(userId);
  if (why) {
    return {
      allowed: false,
      rule: 'SoD-VER-1',
      reason: `${u.name} ${why}: è parte in causa e non ${mode === 'nominate' ? 'può verificare' : 'verifica'} l’esito di ${a.code}. ${deciders.length ? `Verifica ${deciders.map((d) => d.name).join(', ')}.` : 'Oggi nessuno è ammesso: va nominata una persona senza legami con l’azione.'}`,
      status: 403,
      code: 'SEGREGATION_OF_DUTIES',
      details: { ...field, rule: 'SoD-VER-1', userId, actionId: a.id, partyReason: why, deciders },
    };
  }
  if (a.dutyKind === 'early_verification' && !p.admitted(u)) {
    return {
      allowed: false,
      rule: 'SoD-VER-2',
      reason: `${a.code} è una verifica anticipata: ne verifica l’esito solo chi governa (un CAIO senza legami con l’impiego, altrimenti il vertice), mai la parte verificata. ${deciders.length ? `Ammessi: ${deciders.map((d) => d.name).join(', ')}.` : ''}`.trim(),
      status: 403,
      code: 'SEGREGATION_OF_DUTIES',
      details: { ...field, rule: 'SoD-VER-2', userId, actionId: a.id, deciders },
    };
  }
  if (mode === 'nominate') return ok('Ammesso a verificare', { deciders });
  if (p.deciders.some((x) => x.id === userId)) {
    return ok(p.nomineeOk ? 'Verifica il nominato' : 'Verifica chi governa (nessun nominato ammesso)', { deciders, boardFallback: u.role === 'board' && !p.nomineeOk });
  }
  return {
    allowed: false,
    rule: 'SoD-VER-3',
    reason: p.nomineeOk
      ? `L’esito di ${a.code} lo verifica ${p.nominee!.name}, nominato per questa verifica`
      : deciders.length
        ? `Il verificatore nominato non è più ammesso: verifica ${deciders.map((d) => d.name).join(', ')}`
        : `Oggi nessuno è ammesso a verificare ${a.code}: va nominata una persona senza legami con l’azione`,
    status: 403,
    code: 'SEGREGATION_OF_DUTIES',
    details: { rule: 'SoD-VER-3', userId, actionId: a.id, verifierId: a.verifierId, deciders },
  };
}

/** Come `decideVerification`, ma lancia l'errore spiegato. */
export async function assertVerification(db: Executor, tenantId: string, userId: string, a: VerifiableAction, mode: 'nominate' | 'perform'): Promise<Decision> {
  const d = await decideVerification(db, tenantId, userId, a, mode);
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'SEGREGATION_OF_DUTIES', d.reason, d.details);
  return d;
}

/**
 * Insieme delle parti in causa (per le liste di persone e per la vista): ora vive nel punto unico. Accetta anche un'azione
 * ancora da creare (senza id: niente prove né esecuzione).
 */
export async function excludedFromVerification(
  db: Executor,
  tenantId: string,
  a: { originType: string; originId: string | null; ownerId: string } & Partial<Pick<VerifiableAction, 'id' | 'code' | 'verifierId' | 'systemId' | 'dutyKind' | 'declaredDoneBy'>>,
): Promise<Set<string>> {
  let systemId = a.systemId ?? null;
  if (!systemId && a.originType === 'incident' && a.originId) {
    const [r] = (await db.execute(sql`select system_id from incidents where tenant_id = ${tenantId} and id = ${a.originId}`)).rows as { system_id: string | null }[];
    systemId = r?.system_id ?? null;
  }
  const m = await partiesInCause(db, tenantId, { id: a.id ?? '', code: a.code ?? '', verifierId: a.verifierId ?? null, dutyKind: a.dutyKind ?? 'operational', declaredDoneBy: a.declaredDoneBy ?? null, originType: a.originType, originId: a.originId, ownerId: a.ownerId, systemId });
  return new Set(m.keys());
}

/**
 * Accettazione del rischio dal registro azioni (T-201, punto unico): la decide il CAIO; mai una parte in causa
 * dell'azione (responsabile, chi l'ha eseguita, chi gestisce l'origine, responsabile dell'impiego, parte verificata).
 */
export function riskAcceptanceRole(role: string): Decision {
  return role === 'caio' ? ok('Ruolo ammesso') : { allowed: false, rule: null, reason: 'Accetta il rischio solo il CAIO', status: 403, code: 'FORBIDDEN', details: {} };
}
export async function decideActionRiskAcceptance(db: Executor, tenantId: string, actor: { userId: string; role: string }, a: VerifiableAction): Promise<Decision> {
  const r = riskAcceptanceRole(actor.role);
  if (!r.allowed) return r;
  const why = (await partiesInCause(db, tenantId, a)).get(actor.userId);
  if (why) {
    return {
      allowed: false,
      rule: 'SoD-VER-1',
      reason: a.ownerId === actor.userId ? 'Non accetti il rischio su un’azione di cui sei responsabile: lo decide un’altra persona' : `Non accetti il rischio su ${a.code}: ${why}. Lo decide un’altra persona`,
      status: 403,
      code: 'SEGREGATION_OF_DUTIES',
      details: { rule: 'SoD-VER-1', actionId: a.id, partyReason: why },
    };
  }
  return ok('Ammesso: CAIO non parte in causa');
}

/**
 * Atto su un'attività (decidere o completare): solo chi la ha in carico; un'attività senza assegnatario la completa il
 * CAIO o un ruolo ammesso dal passo. Le regole proprie della categoria (es. SoD-AUD-10 sul rinvio della verifica
 * anticipata) si aggiungono nel gestore della categoria. Mai una decisione «per conto» di altri.
 */
/** giro 24 (T-230): ruoli di governo che ricevono e possono completare un `decider_missing` senza destinatario. */
export const UNASSIGNED_MISSING_ROLES = ['caio', 'board', 'compliance', 'auditor'];

export function decideTaskAct(task: { assigneeId: string | null; category?: string | null }, actor: { userId: string; role: string }, act: 'decide' | 'complete', allowedRoles: string[] = []): Decision {
  if (task.assigneeId === actor.userId) return ok('Ha l’attività in carico');
  if (act === 'complete' && !task.assigneeId && (actor.role === 'caio' || allowedRoles.includes(actor.role))) return ok('Attività senza assegnatario: ruolo ammesso dal passo');
  // giro 24 (T-230): «manca una persona ammessa» rimasta senza destinatario è arrivata a tutti i ruoli di governo come
  // avviso urgente; chiunque di loro la completa (completare rifà solo la scelta con la stessa regola: mai una parte)
  if (act === 'complete' && !task.assigneeId && (task.category === 'decider_missing' || task.category === 'credentials_handover') && UNASSIGNED_MISSING_ROLES.includes(actor.role)) return ok('Manca una persona ammessa: avviso a tutti i ruoli di governo');
  return {
    allowed: false,
    rule: null,
    reason: act === 'decide' ? 'Solo l’assegnatario può decidere questa attività' : 'Solo l’assegnatario può completare questa attività',
    status: 403,
    code: 'FORBIDDEN',
    details: {},
  };
}

/**
 * Atti del presidio «Verifiche indipendenti» decisi sui permessi calcolati del mondo (punto unico): decidere un rilievo
 * (il responsabile dell'impiego o chi ha titolo, mai la squadra), valutare la non pertinenza (l'auditor che ha aperto
 * il rilievo, mai chi l'ha proposta), ritirare una bozza (la squadra, al passo «Rapporto»).
 */
export async function decideAuditAct(
  w: World,
  actor: Pick<import('../auth/types.js').Principal, 'userId' | 'role'>,
  act: 'finding.decide_action' | 'finding.review_pertinence' | 'finding.withdraw_draft' | 'engagement.record_outcome' | 'engagement.issue_report',
  o: { finding?: Parameters<typeof import('../assurance/model.js').findingPermissions>[2]; engagement?: EngagementRow },
): Promise<Decision> {
  const m = await import('../assurance/model.js');
  const no = (reason: string): Decision => ({ allowed: false, rule: null, reason, status: 403, code: 'FORBIDDEN', details: {} });
  if (act === 'finding.withdraw_draft') return m.engagementPermissions(w, actor, o.engagement!).canAddFindings ? ok('Squadra al passo «Rapporto»') : no('Ritira una bozza la squadra della verifica, al passo «Rapporto»');
  // T-202 (uniformità): esiti dei criteri e rapporto, dai permessi calcolati del mondo (squadra indipendente, chi conduce)
  if (act === 'engagement.record_outcome') return m.engagementPermissions(w, actor, o.engagement!).canRecordOutcomes ? ok('Squadra indipendente al lavoro sul campo') : no('Gli esiti li registra chi verifica, durante il lavoro sul campo');
  if (act === 'engagement.issue_report') return m.engagementPermissions(w, actor, o.engagement!).canIssueReport ? ok('Chi conduce la verifica') : no('Emette il rapporto chi conduce la verifica');
  const p = m.findingPermissions(w, actor, o.finding!);
  if (act === 'finding.decide_action') return p.canDecideAction ? ok('Decide sul rilievo') : no('Decide il responsabile dell’impiego o dell’azione (o chi ha titolo: CAIO, Compliance, Security)');
  return p.canReviewPertinence ? ok('Valuta la non pertinenza') : no('La non pertinenza la valuta l’auditor che ha aperto il rilievo, mai chi l’ha proposta');
}

/* ------------------------------------------------------------------ T-202 / T-203: parti in causa e scelta di chi decide */

/**
 * T-202/T-203 (audit-0.9.0). Una sola regola, per ogni oggetto, su CHI È PARTE IN CAUSA, usata sia per SCEGLIERE chi
 * riceve una decisione sia per CONTROLLARE chi la esegue:
 * - incidente: responsabile dell'impiego coinvolto, chi ha segnalato, chi chiede o propone la decisione, chi ha disposto
 *   la misura su cui si decide (chi gestisce l'incidente quando decide sul proprio operato);
 * - comunicazione dovuta: come l'incidente, più chi ne ha proposto l'esclusione;
 * - evidenza: responsabile dell'impiego, chi ha caricato un'evidenza di quel controllo o il documento del fornitore da
 *   cui nasce;
 * - contestazione a un fornitore: chi gestisce il rapporto (oggi e quando è nata la decisione), chi ha proposto;
 * - verifica di un fornitore: responsabile dell'impiego verificato.
 * Ogni decisione che RIDUCE la tutela la prende chi non è parte in causa: prima un ruolo ordinario ammesso, altrimenti
 * chi governa (CAIO non parte in causa), in ultima istanza il vertice come riserva (contato tra le decisioni di riserva);
 * nessuno → l'attività dichiara «manca chi può farlo» con che cosa serve. Le decisioni che AUMENTANO la tutela (sospendere
 * d'urgenza, alzare la gravità, dichiarare dovuta una comunicazione, respingere una prova) restano possibili anche alle
 * parti in causa: la protezione non si rallenta. Regola SoD-RED-1.
 */
export type Parties = Map<string, string>;
declare const WITH_ORIGINS: unique symbol;
/**
 * Giro 23 (T-229): parti in causa GIÀ espanse per origine (chiusura nei due versi, 12 mesi) e periodo d'attesa. Solo
 * `withOrigins` / `ensureOrigins` le producono: la scelta di chi decide (`pickDecider`) e il controllo al momento
 * dell'atto (`partyReasonOf`) le calcolano con la stessa funzione e non possono divergere.
 */
export type CheckedParties = Parties & { readonly [WITH_ORIGINS]: true };
/** Parti in causa di un atto: chi è parte e perché (mai un elenco di id nudi: serve il motivo in parole). */
export type PartyInput = Parties | CheckedParties;
type PersonLite = { id: string; name: string; role: string; active: boolean };
const rowsOf = async <T>(db: Executor, s: ReturnType<typeof sql>) => (await db.execute(s)).rows as T[];
const addParty = (m: Parties, id: string | null | undefined, why: string) => {
  if (id && !m.has(id)) m.set(id, why);
};
/** Parti in causa da coppie (id, perché): `partiesOf([chiede, 'ha chiesto lo spegnimento'], …)`. Gli id vuoti si ignorano. */
export function partiesOf(...pairs: readonly (readonly [string | null | undefined, string])[]): Parties {
  const m: Parties = new Map();
  for (const [id, why] of pairs) addParty(m, id, why);
  return m;
}
const CHECKED = new WeakSet<object>();
const brand = (m: Parties): CheckedParties => {
  CHECKED.add(m);
  return m as CheckedParties;
};

/**
 * Giro 20: espansione per ORIGINE (e periodo di attesa) delle parti in causa — una sola funzione
 * (`role-governance.withInheritedParties`, chiusura in `origins.ts`). `taskId`: le decisioni già aperte quando nasce un
 * anello lo contano sempre.
 */
export async function withOrigins(db: Executor, tenantId: string, m: PartyInput, taskId: string | null = null): Promise<CheckedParties> {
  if (CHECKED.has(m)) return m as CheckedParties; // già espanse: una seconda espansione aggiungerebbe i «fratelli»
  const { withInheritedParties } = await import('./role-governance.js');
  const out = await withInheritedParties(db, tenantId, taskId, m);
  return brand(out === m ? new Map(m) : out);
}
/** Parti con le origini: le espande una volta sola (già espanse → le stesse). */
export const ensureOrigins = (db: Executor, tenantId: string, m: PartyInput, taskId: string | null = null): Promise<CheckedParties> => withOrigins(db, tenantId, m, taskId);
/**
 * Giro 23 (T-229): controllo al momento dell'atto «serve una persona diversa da chi …»: la persona è parte in causa,
 * origini comprese? Ritorna il motivo in parole (null = ammessa). Stessa espansione della scelta.
 */
export async function partyReasonOf(db: Executor, tenantId: string, parties: PartyInput, userId: string, taskId: string | null = null): Promise<string | null> {
  return (await ensureOrigins(db, tenantId, parties, taskId)).get(userId) ?? null;
}
/** Errore 403 di segregazione per una parte in causa (con il motivo). */
export function partyRefusal(what: string, why: string, rule = 'SoD-ORI-1', details: Record<string, unknown> = {}) {
  return new AppError(403, 'SEGREGATION_OF_DUTIES', `${what}: ${why}, quindi è parte in causa. Decide un’altra persona.`, { rule, partyReason: why, ...details });
}
/** Lancia 403 se la persona è parte in causa (origini comprese). */
export async function assertNotParty(db: Executor, tenantId: string, parties: PartyInput, userId: string, what: string, details: Record<string, unknown> = {}, taskId: string | null = null): Promise<void> {
  const why = await partyReasonOf(db, tenantId, parties, userId, taskId);
  if (why) throw partyRefusal(what, why, 'SoD-ORI-1', details);
}
/** Come `withOrigins` per un insieme di esclusi (sorveglianza, SoD-OVS-1/2). */
export async function excludedWithOrigins(db: Executor, tenantId: string, set: Iterable<string | null>): Promise<Set<string | null>> {
  const m: Parties = new Map();
  for (const id of set) addParty(m, id, 'è escluso da questa fase');
  return new Set<string | null>([...set, ...(await withOrigins(db, tenantId, m)).keys()]);
}
/** Origini (a catena) di chi compie un atto: per «chi propone, carica o firma è una mia origine». */
export async function actorOrigins(db: Executor, tenantId: string, userId: string): Promise<Set<string>> {
  const { originsOfActor } = await import('./role-governance.js');
  return originsOfActor(db, tenantId, userId);
}

/** Chi riceve una decisione: risultato della scelta, con il modo (ordinario, chi governa, vertice di riserva) e che cosa manca. */
export type DeciderPick = { userId: string | null; mode: 'ordinary' | 'governing' | 'board' | 'none'; boardFallback: boolean; need: string | null; why: string | null; roles?: readonly string[] };

/**
 * T-206: livello di chi decide. Chi governa (CAIO) e il vertice entrano come riserva solo se non stanno SOTTO il livello
 * minimo dei ruoli ordinari della regola: una decisione affidata al vertice non passa a un CAIO (né a Compliance).
 */
const RANK: Record<string, number> = { board: 3, caio: 2 };
export const roleRank = (role: string) => RANK[role] ?? 1;
const floorOf = (roles: readonly string[]) => (roles.length ? Math.min(...roles.map(roleRank)) : 1);

const ROLE_LABEL: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', security: 'Security', board: 'vertice', hr: 'HR', procurement: 'Acquisti', auditor: 'auditor', system_owner: 'responsabile di impiego', access_admin: 'amministratore degli accessi' };

/**
 * Scelta di chi decide (o riceve un'attività) dal punto unico. `roles` in ordine di preferenza; `parties` mai scelte.
 * Con `governing` (le decisioni che riducono la tutela): se nessun ruolo ordinario è ammesso, chi governa (un CAIO non
 * parte in causa), poi il vertice come riserva. Senza `governing` vale solo l'elenco dei ruoli (scelte operative).
 * Nessuna funzione fuori da qui sceglie una persona da sola (test `acts.test.ts`, scansione delle funzioni `pick…`).
 */
export async function pickDecider(
  db: Executor,
  tenantId: string,
  o: { roles: readonly string[]; parties?: PartyInput; governing?: boolean; need?: string; order?: 'roles' | 'name'; taskId?: string | null },
): Promise<DeciderPick> {
  // giro 23 (T-229): le parti in causa arrivano con il motivo e qui si espandono SEMPRE per origine (una volta sola);
  // il controllo all'atto usa la stessa espansione (`partyReasonOf`). Nessuno ammesso → nessun ripiego su un escluso.
  const parties = await ensureOrigins(db, tenantId, o.parties ?? new Map(), o.taskId ?? null);
  // giro 25 (T-232): chi ha le credenziali azzerate alla promozione non è scelto finché non imposta la password nuova
  const people = await rowsOf<PersonLite>(db, sql`select u.id, u.name, u.role, u.active from users u where u.tenant_id = ${tenantId} and u.active
    and not exists (select 1 from auth_accounts a where a.user_id = u.id and ${NOT_READY}) order by u.name, u.id`);
  const free = (u: PersonLite) => !parties.has(u.id);
  // `order: 'name'`: il primo per nome tra tutti i ruoli ammessi (scelte operative senza preferenza di ruolo)
  for (const r of o.order === 'name' ? [null] : o.roles) {
    const u = people.find((x) => (r === null ? o.roles.includes(x.role) : x.role === r) && free(x));
    if (u) return { userId: u.id, mode: 'ordinary', boardFallback: false, need: null, why: null };
  }
  const excludedHolders = people.filter((u) => o.roles.includes(u.role) && parties.has(u.id)).map((u) => `${ROLE_LABEL[u.role] ?? u.role} (${u.name}) ${parties.get(u.id)}`);
  const why = excludedHolders.length ? excludedHolders.join('; ') : `non c’è una persona attiva con ruolo ${o.roles.map((r) => ROLE_LABEL[r] ?? r).join(' o ')}`;
  if (o.governing) {
    const floor = floorOf(o.roles);
    const g = governing(people, (u) => free(u) && roleRank(u.role) >= floor);
    if (g.length) {
      const board = g[0].role === 'board';
      return { userId: g[0].id, mode: board ? 'board' : 'governing', boardFallback: board, need: null, why };
    }
  }
  const need =
    o.need ??
    (o.governing
      ? `una persona con ruolo ${o.roles.map((r) => ROLE_LABEL[r] ?? r).join(' o ')} che non sia parte in causa, altrimenti un CAIO o un membro del vertice senza legami con l’oggetto`
      : `una persona attiva con ruolo ${o.roles.map((r) => ROLE_LABEL[r] ?? r).join(' o ')} diversa da chi è escluso`);
  return { userId: null, mode: 'none', boardFallback: false, need, why };
}

/** Parti in causa di un impiego (il suo responsabile). */
export async function systemParties(db: Executor, tenantId: string, systemId: string | null | undefined): Promise<Parties> {
  const m: Parties = new Map();
  if (!systemId) return m;
  for (const r of await rowsOf<{ owner_id: string | null }>(db, sql`select owner_id from ai_systems where tenant_id = ${tenantId} and id = ${systemId}`)) addParty(m, r.owner_id, 'è responsabile dell’impiego coinvolto');
  return withOrigins(db, tenantId, m);
}

/** Parti in causa di un incidente (T-202). */
export async function incidentParties(db: Executor, tenantId: string, incidentId: string | null | undefined, extra: { requester?: string | null; decidedBy?: string | null; proposer?: string | null } = {}): Promise<Parties> {
  const m: Parties = new Map();
  if (incidentId) {
    for (const r of await rowsOf<{ owner_id: string | null; reporter_id: string | null }>(
      db,
      sql`select s.owner_id, i.reporter_id from incidents i join ai_systems s on s.id = i.system_id and s.tenant_id = i.tenant_id where i.tenant_id = ${tenantId} and i.id = ${incidentId}`,
    )) {
      addParty(m, r.owner_id, 'è responsabile dell’impiego coinvolto');
      addParty(m, r.reporter_id, 'ha segnalato l’incidente');
    }
  }
  addParty(m, extra.requester, 'ha chiesto questa decisione');
  addParty(m, extra.proposer, 'ha proposto questa decisione');
  addParty(m, extra.decidedBy, 'ha disposto la misura su cui si decide');
  return m;
}

/** Parti in causa di un'evidenza (T-203): responsabile dell'impiego, chi ha caricato evidenze del controllo o il documento del fornitore. */
export async function evidenceParties(db: Executor, tenantId: string, evidenceId: string | null | undefined): Promise<Parties> {
  const m: Parties = new Map();
  if (!evidenceId) return m;
  const [ev] = await rowsOf<{ system_id: string; control_id: string; storage_key: string }>(db, sql`select system_id, control_id, storage_key from evidence where tenant_id = ${tenantId} and id = ${evidenceId}`);
  if (!ev) return m;
  for (const r of await rowsOf<{ u: string }>(db, sql`select distinct uploaded_by as u from evidence where tenant_id = ${tenantId} and control_id = ${ev.control_id}`)) addParty(m, r.u, UPLOADER);
  for (const r of await rowsOf<{ u: string }>(db, sql`select distinct uploaded_by as u from vendor_documents where tenant_id = ${tenantId} and storage_key = ${ev.storage_key}`)) addParty(m, r.u, VENDOR_UPLOADER);
  for (const [k, v] of await systemParties(db, tenantId, ev.system_id)) addParty(m, k, v);
  return withOrigins(db, tenantId, m);
}
const UPLOADER = 'ha caricato una prova di questo controllo';
const VENDOR_UPLOADER = 'ha caricato il documento del fornitore da cui nasce la prova';

/** Parti in causa di una contestazione a un fornitore: chi gestisce il rapporto (oggi e alla nascita della decisione), chi ha proposto. */
export async function disputeParties(db: Executor, tenantId: string, disputeId: string | null | undefined, extra: { snapshotOwner?: string | null; withProposer?: boolean } = {}): Promise<Parties> {
  const m: Parties = new Map();
  if (disputeId) {
    for (const r of await rowsOf<{ owner: string | null; req: string | null }>(
      db,
      sql`select v.relationship_owner_id as owner, d.penalty_waiver_requested_by as req from vendor_disputes d join vendors v on v.id = d.vendor_id and v.tenant_id = d.tenant_id where d.tenant_id = ${tenantId} and d.id = ${disputeId}`,
    )) {
      addParty(m, r.owner, 'gestisce il rapporto con il fornitore');
      if (extra.withProposer !== false) addParty(m, r.req, 'ha proposto la rinuncia');
    }
  }
  addParty(m, extra.snapshotOwner, 'gestiva il rapporto con il fornitore quando è nata la decisione');
  return m;
}

/** Forma minima di un'attività di decisione, anche prima di crearla (per scegliere chi la riceve con la stessa regola). */
export type TaskLike = {
  id?: string;
  /** giro 25 (T-232, punto 3): parti in più per la nuova scelta (chi ha completato «manca una persona ammessa»); mai ruoli */
  extraParties?: Map<string, string>;
  category: string;
  subjectType: string | null;
  subjectId: string | null;
  resolvesCondition: string | null;
  assessedBy: string | null;
  requestedBy: string | null;
  systemId: string | null;
  evidenceId?: string | null;
  /** T-206: ruoli ordinari fissati alla nascita dall'unica regola (`DECISION_RULES[c].roles`), mai abbassati dopo */
  deciderRoles?: readonly string[] | null;
};
const resolvedId = (t: TaskLike, prefix: string) => (t.resolvesCondition?.startsWith(`${prefix}:`) ? t.resolvesCondition.slice(prefix.length + 1) : null);

type DecisionRule = {
  /** che cosa si decide, in parole semplici */
  what: string;
  /** azioni che riducono la tutela (solo queste sono vietate alle parti in causa); `all` = ogni azione */
  reducing: readonly string[] | 'all';
  parties: (db: Executor, tenantId: string, t: TaskLike) => Promise<Parties>;
  message?: (why: string) => string;
  /** T-206: ruoli ordinari di chi decide — UNICA fonte per la scelta iniziale, la riassegnazione e il ritorno */
  roles: (db: Executor, tenantId: string, t: TaskLike) => Promise<readonly string[]>;
  /** scelte del presidio prima dei ruoli: solo un elenco (`only`) o una persona preferita se non è parte (`preferred`) */
  prefer?: (db: Executor, tenantId: string, t: TaskLike, parties: Parties) => Promise<{ only?: string[]; preferred?: string | null } | null>;
};
const R = (...roles: string[]) => async () => roles;

const containmentDecidedBy = async (db: Executor, t: string, x: TaskLike) => {
  const cid = resolvedId(x, 'containment');
  const [c] = cid ? await rowsOf<{ decided_by: string }>(db, sql`select decided_by from incident_containments where tenant_id = ${t} and id = ${cid}`) : [];
  return c?.decided_by ?? x.assessedBy;
};

/** Regole delle decisioni che riducono la tutela (categorie di attività). Un test richiede che ogni categoria di decisione registrata sia qui o nell'elenco motivato di `acts.ts`. */
export const DECISION_RULES: Record<string, DecisionRule> = {
  severity_downgrade: {
    what: 'Abbassare la gravità di un incidente',
    reducing: ['approve'],
    // SoD-INC-2: il livello superiore a chi chiede — chiede il CAIO → il vertice (enterprise) o Compliance (light); altri → il CAIO
    roles: async (db, t, x) => {
      const [u] = x.requestedBy ? await rowsOf<{ role: string }>(db, sql`select role from users where tenant_id = ${t} and id = ${x.requestedBy}`) : [];
      if (u?.role !== 'caio') return ['caio'];
      const [m] = await rowsOf<{ m: string }>(db, sql`select governance_mode as m from tenants where id = ${t}`);
      return m?.m === 'enterprise' ? ['board'] : ['compliance'];
    },
    parties: async (db, t, x) => {
      const rev = resolvedId(x, 'severity_revision');
      const [r] = rev ? await rowsOf<{ requested_by: string }>(db, sql`select requested_by from incident_severity_revisions where tenant_id = ${t} and id = ${rev}`) : [];
      return incidentParties(db, t, x.subjectId, { requester: r?.requested_by ?? x.assessedBy });
    },
  },
  obligation_exclusion: {
    what: 'Dichiarare non dovuta una comunicazione',
    reducing: ['approve'],
    roles: R('compliance', 'caio'),
    parties: async (db, t, x) => {
      const oid = resolvedId(x, 'obligation');
      const [o] = oid ? await rowsOf<{ proposed_by: string | null; subject_id: string }>(db, sql`select proposed_by, subject_id from notification_obligations where tenant_id = ${t} and id = ${oid}`) : [];
      return incidentParties(db, t, o?.subject_id ?? x.subjectId, { proposer: o?.proposed_by ?? x.assessedBy });
    },
  },
  incident_not_incident: {
    what: 'Confermare che non è un incidente',
    reducing: ['approve'],
    roles: R('compliance', 'caio'),
    parties: async (db, t, x) => {
      const [i] = x.subjectId ? await rowsOf<{ p: string | null }>(db, sql`select not_incident_proposed_by as p from incidents where tenant_id = ${t} and id = ${x.subjectId}`) : [];
      return incidentParties(db, t, x.subjectId, { proposer: i?.p ?? x.assessedBy });
    },
  },
  containment_ratification: {
    what: 'Revocare o alleggerire una misura urgente',
    reducing: ['reject', 'restrict_scope'],
    roles: R('caio'),
    parties: async (db, t, x) => incidentParties(db, t, x.subjectId, { decidedBy: await containmentDecidedBy(db, t, x) }),
  },
  containment_confirmation: {
    what: 'Confermare che il contenimento basta',
    reducing: ['approve'],
    roles: R('caio', 'security'),
    parties: async (db, t, x) => incidentParties(db, t, x.subjectId, { decidedBy: await containmentDecidedBy(db, t, x) }),
  },
  evidence_review: {
    what: 'Approvare una prova',
    reducing: ['approved'],
    // audit-0.10.2: una sola verità con la rotta — revisionano Compliance, il CAIO e Security (permesso evidence.review)
    roles: R('compliance', 'caio', 'security'),
    parties: (db, t, x) => evidenceParties(db, t, x.evidenceId),
  },
  penalty_waiver: {
    what: 'Rinunciare a una penale',
    reducing: 'all',
    roles: R('caio'),
    parties: async (db, t, x) => {
      const m = await disputeParties(db, t, x.subjectType === 'vendor_dispute' ? x.subjectId : null, { snapshotOwner: x.assessedBy });
      addParty(m, x.requestedBy, 'ha proposto la rinuncia');
      return m;
    },
    message: () => 'Gestisci il rapporto con il fornitore o hai proposto la rinuncia: decide il CAIO, un’altra persona (SoD-VEN-3).',
  },
  plan_escalation: {
    what: 'Decidere l’escalation di un piano di rientro',
    reducing: 'all',
    // il livello fissato all'apertura del piano (CAIO o vertice)
    roles: async (db, t, x) => {
      const plan = resolvedId(x, 'plan_escalation');
      const [p] = plan ? await rowsOf<{ e: string }>(db, sql`select escalation_on_exhaust as e from vendor_remediation_plans where tenant_id = ${t} and id::text = ${plan}`) : [];
      return p?.e === 'board' ? ['board'] : ['caio'];
    },
    parties: (db, t, x) => disputeParties(db, t, x.subjectType === 'vendor_dispute' ? x.subjectId : null, { snapshotOwner: x.assessedBy, withProposer: false }),
    message: () => 'Gestisci il rapporto con il fornitore: l’escalation del piano la decide un’altra persona.',
  },
  action_postponement: {
    what: 'Concedere il rinvio di un’azione',
    reducing: ['approve'],
    roles: R('caio'),
    prefer: (db, t, x, parties) => actionPreference(db, t, x, parties, true),
    // T-204: le parti dell'azione (punto unico, `partiesInCause`): responsabile dell'azione e dell'impiego, chi l'ha
    // eseguita, chi gestisce il rapporto col fornitore d'origine; più chi ha chiesto il rinvio. Il GESTORE
    // DELL'INCIDENTE resta ammesso ad approvare il rinvio (è l'approvatore ordinario: escluderlo creerebbe un vicolo
    // cieco nella prassi normale; un rinvio non toglie l'azione, il riesame al terzo rinvio sì e lì è parte in causa).
    parties: async (db, t, x) => {
      const m = await actionPartiesOf(db, t, x.subjectType === 'action' ? x.subjectId : null, { keepManager: true });
      const pp = resolvedId(x, 'postponement');
      for (const r of pp ? await rowsOf<{ requested_by: string }>(db, sql`select requested_by from action_postponements where tenant_id = ${t} and id = ${pp}`) : []) addParty(m, r.requested_by, 'ha chiesto il rinvio');
      addParty(m, x.assessedBy, 'ha chiesto il rinvio');
      return m;
    },
  },
  action_review: {
    what: 'Riesaminare un’azione al terzo rinvio (ritirarla, riformularla, darle tempo)',
    roles: R('caio'),
    prefer: (db, t, x, parties) => actionPreference(db, t, x, parties, false),
    // ritirare, riformulare (non si sa se più forte) o dare tempo riducono tutti la tutela; eseguire l'azione no
    reducing: 'all',
    parties: async (db, t, x) => {
      const m = await actionPartiesOf(db, t, x.subjectType === 'action' ? x.subjectId : resolvedId(x, 'action'), { keepManager: false });
      addParty(m, x.assessedBy, 'è responsabile dell’azione');
      return m;
    },
  },
  // «Confronto» (conf-0.1.0, SoD-CON-1): abbassare o ritirare un riferimento dichiarato lo decide un'altra persona —
  // il vertice in enterprise, altrimenti il CAIO o Compliance; mai chi l'ha proposto (né le sue origini).
  comparison_reference_lowering: {
    what: 'Abbassare o ritirare un riferimento del confronto',
    reducing: 'all',
    roles: async (db, t) => {
      const [m] = await rowsOf<{ m: string }>(db, sql`select governance_mode as m from tenants where id = ${t}`);
      return m?.m === 'enterprise' ? ['board'] : ['caio', 'compliance'];
    },
    parties: async (db, t, x) => {
      const m: Parties = new Map();
      const [r] = x.subjectType === 'comparison_reference' && x.subjectId ? await rowsOf<{ p: string }>(db, sql`select proposed_by as p from comparison_references where tenant_id = ${t} and id = ${x.subjectId}`) : [];
      addParty(m, r?.p, 'ha proposto il nuovo riferimento');
      addParty(m, x.requestedBy, 'ha proposto il nuovo riferimento');
      addParty(m, x.assessedBy, 'ha proposto il nuovo riferimento');
      return m;
    },
    message: () => 'Hai proposto tu il nuovo riferimento (o chi l’ha proposto è legato a te per origine): decide un’altra persona.',
  },
};

/**
 * T-210: parti in causa EREDITATE e periodo di attesa, in OGNI regola (scelta, ammissione, decisione, riapertura): chi
 * è stato nominato a un ruolo di governo da una parte in causa dell'oggetto non decide per lei (12 mesi; sempre sulle
 * decisioni già aperte alla nomina); chi è nel periodo di attesa di una nomina non decide riduzioni né approva.
 */
for (const rule of Object.values(DECISION_RULES)) {
  const base = rule.parties;
  rule.parties = async (db, t, x) => withOrigins(db, t, await base(db, t, x), x.id ?? null);
}

/** T-204: parti in causa di un'azione (le stesse della verifica, `partiesInCause`); `keepManager` lascia ammesso chi gestisce l'incidente d'origine. */
async function actionPartiesOf(db: Executor, tenantId: string, actionId: string | null | undefined, o: { keepManager: boolean }): Promise<Parties> {
  if (!actionId) return new Map();
  const [a] = await rowsOf<{ id: string; code: string; owner_id: string; verifier_id: string | null; system_id: string | null; duty_kind: string; origin_type: string; origin_id: string | null; declared_done_by: string | null }>(
    db,
    sql`select id, code, owner_id, verifier_id, system_id, duty_kind, origin_type, origin_id, declared_done_by from actions where tenant_id = ${tenantId} and id = ${actionId}`,
  );
  if (!a) return new Map();
  const m = await partiesInCause(db, tenantId, { id: a.id, code: a.code, ownerId: a.owner_id, verifierId: a.verifier_id, systemId: a.system_id, dutyKind: a.duty_kind, originType: a.origin_type, originId: a.origin_id, declaredDoneBy: a.declared_done_by });
  if (o.keepManager) for (const [k, v] of [...m]) if (v === 'gestisce l’incidente da cui nasce l’azione') m.delete(k);
  return m;
}

/**
 * T-204/T-206: scelte del presidio delle azioni, dentro la regola. Lavoro di verifica anticipata → solo chi governa la
 * verifica (`auditWorkDeciders`); rinvio semplice → prima chi gestisce l'incidente d'origine, se non è parte e attivo.
 */
async function actionPreference(db: Executor, tenantId: string, x: TaskLike, parties: Parties, postponement: boolean): Promise<{ only?: string[]; preferred?: string | null } | null> {
  const id = x.subjectType === 'action' ? x.subjectId : resolvedId(x, 'action');
  if (!id) return null;
  const [a] = await rowsOf<{ duty_kind: string; origin_type: string; origin_id: string | null }>(db, sql`select duty_kind, origin_type, origin_id from actions where tenant_id = ${tenantId} and id = ${id}`);
  if (!a) return null;
  if (a.duty_kind === 'early_verification') {
    const { getAction } = await import('../actions/service.js');
    const { auditWorkDeciders } = await import('./audit-work.js');
    return { only: await auditWorkDeciders(db as never, tenantId, await getAction(db as never, tenantId, id)) };
  }
  if (!postponement || a.origin_type !== 'incident' || !a.origin_id) return null;
  const [m] = await rowsOf<{ u: string | null; active: boolean | null }>(
    db,
    sql`select i.incident_manager_id as u, u.active from incidents i left join users u on u.tenant_id = i.tenant_id and u.id = i.incident_manager_id where i.tenant_id = ${tenantId} and i.id = ${a.origin_id}`,
  );
  return m?.u && m.active && !parties.has(m.u) ? { preferred: m.u } : null;
}

/** Parti in causa di una decisione (stessa funzione per scegliere chi la riceve e per controllare chi la esegue). */
export async function decisionParties(db: Executor, tenantId: string, t: TaskLike): Promise<Parties> {
  const rule = DECISION_RULES[t.category];
  return rule ? rule.parties(db, tenantId, t) : new Map();
}

/** Chi riceve una decisione che riduce la tutela: `roles` ordinari, poi chi governa, poi il vertice di riserva. */
/** giro 25: parti di una decisione più parti in più, ognuna espansa per origine una volta sola (nessun fratello aggiunto). */
export async function unionWithOrigins(db: Executor, tenantId: string, base: PartyInput, extra: PartyInput | undefined, taskId: string | null): Promise<CheckedParties> {
  const a = await ensureOrigins(db, tenantId, base, taskId);
  if (!extra || !(extra as Map<string, string>).size) return a;
  const b = await ensureOrigins(db, tenantId, extra, null);
  const m: Parties = new Map(a);
  for (const [id, why] of b) if (!m.has(id)) m.set(id, why);
  return brand(m);
}

export async function pickTaskDecider(db: Executor, tenantId: string, t: TaskLike): Promise<DeciderPick> {
  const rule = DECISION_RULES[t.category];
  if (!rule) throw new Error(`nessuna regola di decisione per ${t.category}`);
  // giro 25 (T-232, punto 3): parti in più (chi ha completato «manca una persona ammessa»), espanse con le stesse origini
  const parties = await unionWithOrigins(db, tenantId, await rule.parties(db, tenantId, t), t.extraParties, t.id ?? null);
  const ex = rule.prefer ? await rule.prefer(db, tenantId, t, parties) : null;
  if (ex?.only) {
    const id = ex.only.find((u) => !parties.has(u)) ?? null;
    return id
      ? { userId: id, mode: 'ordinary', boardFallback: false, need: null, why: null, roles: [] }
      : { userId: null, mode: 'none', boardFallback: false, need: 'chi governa la verifica, senza legami con l’oggetto', why: 'nessuno tra chi governa la verifica è ammesso', roles: [] };
  }
  const roles = t.deciderRoles?.length ? t.deciderRoles : await rule.roles(db, tenantId, t);
  if (ex?.preferred) return { userId: ex.preferred, mode: 'ordinary', boardFallback: false, need: null, why: null, roles };
  return { ...(await pickDecider(db, tenantId, { roles, parties, governing: true })), roles };
}

/**
 * T-206: la persona è ammessa a decidere secondo la STESSA regola della scelta iniziale? Non parte in causa, attiva, e:
 * nell'elenco del presidio (`only`), o la preferita, o con un ruolo ordinario fissato alla nascita, o chi governa / il
 * vertice purché non sotto il livello minimo di quei ruoli. Usata per il ritorno alla riattivazione e alla decisione.
 */
export async function admittedDecider(db: Executor, tenantId: string, t: TaskLike, userId: string): Promise<{ ok: boolean; why: string }> {
  const rule = DECISION_RULES[t.category];
  if (!rule) return { ok: true, why: 'nessuna regola di decisione' };
  const parties = await ensureOrigins(db, tenantId, await rule.parties(db, tenantId, t), t.id ?? null);
  if (parties.has(userId)) return { ok: false, why: `è parte in causa (${parties.get(userId)})` };
  const [u] = await rowsOf<{ role: string; active: boolean }>(db, sql`select role, active from users where tenant_id = ${tenantId} and id = ${userId}`);
  if (!u?.active) return { ok: false, why: 'non è attiva' };
  const ex = rule.prefer ? await rule.prefer(db, tenantId, t, parties) : null;
  if (ex?.only) return ex.only.includes(userId) ? { ok: true, why: 'governa la verifica' } : { ok: false, why: 'non governa la verifica' };
  if (ex?.preferred === userId) return { ok: true, why: 'gestisce l’incidente d’origine' };
  const roles = t.deciderRoles?.length ? t.deciderRoles : await rule.roles(db, tenantId, t);
  if (roles.includes(u.role)) return { ok: true, why: 'ruolo ammesso dalla regola' };
  if ((u.role === 'caio' || u.role === 'board') && roleRank(u.role) >= floorOf(roles)) return { ok: true, why: 'chi governa o il vertice, non sotto il livello della regola' };
  return { ok: false, why: `il ruolo è sotto il livello a cui la decisione era affidata (${roles.map((r) => ROLE_LABEL[r] ?? r).join(' o ')})` };
}

/**
 * audit-0.10.2: chi riapre la possibilità di proporre una riduzione oltre il tetto (fatto nuovo). Chi governa: un CAIO
 * che non è parte in causa della decisione; il vertice solo se nessun CAIO è ammesso. Mai chi ha proposto quella
 * riduzione sullo stesso oggetto (SoD-RED-3).
 */
export async function decideReductionReopen(
  db: Executor,
  tenantId: string,
  t: { id: string; category: string; subjectType: string | null; subjectId: string | null; resolvesCondition: string | null; assessedBy: string | null; requestedBy: string | null; systemId: string | null; evidenceId?: string | null },
  actor: { userId: string; role: string },
  proposers: string[],
): Promise<Decision> {
  if (actor.role !== 'caio' && actor.role !== 'board') return forbid('Riapre la possibilità di proporre chi governa: il CAIO (o il vertice se nessun CAIO è ammesso)');
  const propWhy = await partyReasonOf(db, tenantId, partiesOf(...proposers.map((u) => [u, 'ha proposto questa riduzione'] as const)), actor.userId);
  if (propWhy) return segregate('SoD-RED-3', propWhy === 'ha proposto questa riduzione' ? 'Hai proposto tu questa riduzione: la riapre un’altra persona che governa' : `Sei legato a chi ha proposto questa riduzione (${propWhy}): la riapre un’altra persona che governa`, { taskId: t.id, partyReason: propWhy });
  const rule = DECISION_RULES[t.category];
  const parties = await ensureOrigins(db, tenantId, rule ? await rule.parties(db, tenantId, t) : new Map<string, string>(), t.id);
  const why = parties.get(actor.userId);
  if (why) return segregate('SoD-RED-3', `Sei parte in causa (${why}): la possibilità di riproporre la riapre un’altra persona che governa`, { taskId: t.id, partyReason: why });
  if (actor.role === 'caio') return ok('Governa e non è parte in causa');
  const caios = await rowsOf<{ id: string }>(db, sql`select id from users where tenant_id = ${tenantId} and active and role = 'caio'`);
  const proposerSide = await ensureOrigins(db, tenantId, partiesOf(...proposers.map((u) => [u, 'ha proposto'] as const)));
  const freeCaio = caios.some((c) => !parties.has(c.id) && !proposerSide.has(c.id));
  return freeCaio ? forbid('C’è un CAIO ammesso: riapre lui') : ok('Vertice: nessun CAIO ammesso');
}

/** Il fatto dell'attività quando decide il vertice come riserva (contato tra le decisioni di riserva del vertice). */
export const boardFallbackFacts = (pick: DeciderPick) => (pick.boardFallback ? [{ label: 'Decide il vertice come riserva', value: `Nessuna persona ordinaria ammessa: ${pick.why ?? ''}`.slice(0, 500) }] : undefined);

/** Chi revisiona un'evidenza (T-203): stesse parti in causa di `DECISION_RULES.evidence_review`, più eventuali esclusi noti prima della scrittura. */
export async function pickEvidenceReviewer(db: Executor, tenantId: string, evidenceId: string, extra: (string | null | undefined)[] = []): Promise<DeciderPick> {
  const direct = new Map(await evidenceParties(db, tenantId, evidenceId));
  for (const id of extra) addParty(direct, id, UPLOADER);
  const parties = extra.some(Boolean) ? await withOrigins(db, tenantId, direct) : direct;
  const roles = await DECISION_RULES.evidence_review.roles(db, tenantId, { category: 'evidence_review', subjectType: null, subjectId: null, resolvesCondition: null, assessedBy: null, requestedBy: null, systemId: null, evidenceId });
  return { ...(await pickDecider(db, tenantId, { roles, parties, governing: true })), roles };
}

/** SoD-RED-1 al momento della decisione: la parte in causa non prende una decisione che riduce la tutela (ricalcolata ora). */
export async function decideDecisionParty(db: Executor, tenantId: string, t: TaskLike, actor: { userId: string }, action: string): Promise<Decision> {
  const rule = DECISION_RULES[t.category];
  if (!rule) return ok('Nessuna regola di riduzione della tutela per questa attività');
  if (rule.reducing !== 'all' && !rule.reducing.includes(action)) return ok('La decisione non riduce la tutela: ammessa anche alla parte in causa');
  // giro 23 (T-229): stesse parti della scelta, con le origini (una sola espansione)
  const why = (await ensureOrigins(db, tenantId, await rule.parties(db, tenantId, t), t.id ?? null)).get(actor.userId);
  if (!why) {
    // T-206: chi decide una riduzione non sta sotto il livello a cui la decisione era affidata (stessa regola della scelta)
    const adm = await admittedDecider(db, tenantId, t, actor.userId);
    if (adm.ok) return ok('Non è parte in causa ed è ammesso dalla regola');
    return {
      allowed: false,
      rule: 'SoD-RED-2',
      reason: `${rule.what}: ${adm.why}. Decide una persona ammessa dalla regola iniziale.`,
      status: 403,
      code: 'SEGREGATION_OF_DUTIES',
      details: { rule: 'SoD-RED-2', taskId: t.id ?? null, category: t.category, why: adm.why },
    };
  }
  return {
    allowed: false,
    rule: 'SoD-RED-1',
    reason: rule.message ? rule.message(why) : `${rule.what}: ${why}, quindi è parte in causa e non decide. Decide un’altra persona.`,
    status: 403,
    code: 'SEGREGATION_OF_DUTIES',
    details: { rule: 'SoD-RED-1', taskId: t.id ?? null, category: t.category, partyReason: why },
  };
}

/** Lancia l'errore spiegato di una decisione negata. */
export function assertAllowed(d: Decision): Decision {
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'FORBIDDEN', d.reason, d.details);
  return d;
}

const forbid = (reason = 'Operazione non consentita al tuo ruolo', details: Record<string, unknown> = {}): Decision => ({ allowed: false, rule: null, reason, status: 403, code: 'FORBIDDEN', details });
const segregate = (rule: string | null, reason: string, details: Record<string, unknown> = {}): Decision => ({ allowed: false, rule, reason, status: 403, code: 'SEGREGATION_OF_DUTIES', details: rule ? { rule, ...details } : details });

/* ---- incidenti (T-202) */

const TRIAGE_ROLES = new Set(['security', 'compliance', 'caio']);
export type IncidentLite = { id: string; systemId: string; incidentManagerId: string | null; classifierId: string | null };
export type IncidentAct =
  | { act: 'triage' }
  | { act: 'not_incident.propose' }
  | { act: 'severity.revise' }
  | { act: 'containment.add' }
  | { act: 'containment.confirm'; decidedBy: string; viaTask?: boolean }
  | { act: 'containment.lift'; mode: 'lifted' | 'made_permanent'; viaDecision?: boolean }
  | { act: 'contained' }
  | { act: 'closure_overdue' }
  | { act: 'obligation.assess'; regime: string }
  | { act: 'obligation.submit'; regime: string };

/** CAIO e Compliance per tutti i regimi; Security per i soli regimi AI Act. */
export function canHandleObligation(role: string, regime: string): boolean {
  if (role === 'caio' || role === 'compliance') return true;
  return role === 'security' && regime.startsWith('aia_');
}

/**
 * Chi compie un atto su un incidente (T-202, punto unico). Ruoli come prima; in più la parte in causa (responsabile
 * dell'impiego coinvolto) non compie gli atti che riducono la tutela: revocare una misura, segnare il contenimento,
 * confermare che il contenimento basta (SoD-RED-1). Classificare e proporre «non è un incidente» restano vietati al
 * responsabile dell'impiego (SoD-INC-1); chi ha disposto una misura non la conferma (SoD-INC-3).
 */
export async function decideIncidentAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, inc: IncidentLite, a: IncidentAct): Promise<Decision> {
  const owner = (await systemParties(db, tenantId, inc.systemId)).has(actor.userId);
  const canContain = actor.role === 'caio' || actor.role === 'security' || inc.incidentManagerId === actor.userId;
  const partyBlock = (what: string) =>
    segregate('SoD-RED-1', `Sei la persona responsabile dell’impiego coinvolto: ${what} riduce la tutela e lo decide un’altra persona (CAIO, Security o chi gestisce l’incidente, senza legami con l’impiego)`, {
      incidentId: inc.id,
      systemId: inc.systemId,
      partyReason: 'è responsabile dell’impiego coinvolto',
    });
  switch (a.act) {
    case 'triage':
      if (owner) return segregate(null, 'Sei la persona responsabile dell’impiego: la classificazione deve farla un’altra persona (Security, Compliance o CAIO)', { systemId: inc.systemId, incidentId: inc.id });
      return TRIAGE_ROLES.has(actor.role) ? ok('Classifica') : forbid('Classificano Security, Compliance o il CAIO: tu puoi segnalare e aggiungere informazioni');
    case 'not_incident.propose':
      if (!TRIAGE_ROLES.has(actor.role)) return forbid('Lo propone chi può classificare (Security, Compliance o CAIO)');
      if (owner) return segregate(null, 'Sei la persona responsabile dell’impiego: non puoi proporre che non sia un incidente', { systemId: inc.systemId });
      return ok('Propone; conferma un’altra persona non parte in causa');
    case 'severity.revise':
      // alzare si applica subito; abbassare è una richiesta che decide chi non è parte in causa (attività severity_downgrade)
      return TRIAGE_ROLES.has(actor.role) || inc.incidentManagerId === actor.userId || inc.classifierId === actor.userId
        ? ok('Rivede la gravità')
        : forbid('Rivedono la gravità il classificatore, il responsabile dell’incidente, Security, Compliance o il CAIO');
    case 'containment.add':
      // disporre una misura aumenta la tutela: ammesso anche alla parte in causa
      return canContain ? ok('Dispone una misura') : forbid('Dispongono le misure il responsabile dell’incidente, Security o il CAIO');
    case 'containment.confirm':
      if (!a.viaTask && !['caio', 'security'].includes(actor.role)) return forbid('Conferma il contenimento il CAIO o Security');
      if (a.decidedBy === actor.userId) return segregate(null, 'Hai disposto tu questa misura: il contenimento lo conferma una seconda persona (CAIO o Security)', { incidentId: inc.id, systemId: inc.systemId });
      if ((await actorOrigins(db, tenantId, actor.userId)).has(a.decidedBy)) return segregate(null, 'La misura l’ha disposta una persona legata a te per origine (chi ti ha creato, invitato o nominato, o chi hai creato, invitato o nominato tu): il contenimento lo conferma un’altra persona (CAIO o Security)', { incidentId: inc.id, systemId: inc.systemId });
      if (owner) return partyBlock('confermare che il contenimento basta');
      return ok('Conferma una seconda persona non parte in causa');
    case 'containment.lift':
      if (!a.viaDecision && !canContain) return forbid('Revocano le misure il responsabile dell’incidente, Security o il CAIO');
      // rendere permanente una misura protegge; revocarla riduce la tutela
      if (a.mode === 'lifted' && owner) return partyBlock('revocare una misura sul tuo impiego');
      return ok('Revoca o rende permanente la misura');
    case 'contained':
      if (!canContain) return forbid('Segna il contenimento il responsabile dell’incidente, Security o il CAIO');
      if (owner) return partyBlock('dichiarare contenuto l’incidente sul tuo impiego');
      return ok('Segna il contenimento');
    case 'closure_overdue':
      // spiegare un ritardo non riduce la tutela (il ritardo conta comunque come fuori termine)
      return inc.incidentManagerId === actor.userId || actor.role === 'caio' ? ok('Spiega il ritardo') : forbid('Lo indica il responsabile dell’incidente o il CAIO');
    case 'obligation.assess':
      // «dovuta» aumenta la tutela; «non dovuta» è una proposta che decide chi non è parte in causa (obligation_exclusion)
      return canHandleObligation(actor.role, a.regime) ? ok('Valuta la comunicazione') : forbid('Valutano le comunicazioni Compliance o il CAIO (Security per quelle AI Act)');
    case 'obligation.submit':
      return canHandleObligation(actor.role, a.regime) ? ok('Registra l’invio') : forbid('Registrano l’invio Compliance o il CAIO (Security per quelle AI Act)');
  }
}

/* ---- evidenze (T-203) */

/**
 * Revisione di un'evidenza: chi ha caricato un'evidenza del controllo (o il documento del fornitore da cui nasce) non la
 * revisiona; approvarla riduce la tutela e non la decide la parte in causa (responsabile dell'impiego). Respingerla
 * resta possibile. Il vertice la revisiona solo se ha ricevuto l'attività come riserva.
 */
export async function decideEvidenceReview(db: Executor, tenantId: string, actor: { userId: string; role: string }, evidenceId: string, outcome: 'approved' | 'rejected', o: { hasPermission: boolean; systemId: string }): Promise<Decision> {
  const [task] = await rowsOf<{ id: string }>(db, sql`select id from tasks where tenant_id = ${tenantId} and evidence_id = ${evidenceId} and category = 'evidence_review' and status = 'open' and assignee_id = ${actor.userId} limit 1`);
  if (!o.hasPermission && !task) return forbid('Revisionano le prove Compliance, Security o il CAIO (o chi ha ricevuto la revisione come riserva)');
  const why = (await evidenceParties(db, tenantId, evidenceId)).get(actor.userId);
  if (why === UPLOADER) return segregate(null, 'Chi ha caricato una prova non può revisionarla', { systemId: o.systemId });
  if (why === VENDOR_UPLOADER) return segregate(null, 'Hai caricato tu il documento del fornitore da cui nasce questa prova: deve revisionarla un’altra persona', { systemId: o.systemId });
  if (why && outcome === 'approved') {
    return segregate('SoD-RED-1', 'Sei la persona responsabile dell’impiego: la prova la approva un’altra persona (Compliance, il CAIO o, se nessuno è ammesso, il vertice). Puoi respingerla.', { systemId: o.systemId, evidenceId, partyReason: why });
  }
  if (outcome === 'approved') {
    // audit-0.10.2 (SoD-RED-2): approvare la riduce la tutela solo chi è ammesso dalla STESSA regola della scelta
    // (DECISION_RULES.evidence_review, ruoli fissati alla nascita dell'attività), anche se l'attività gli è stata
    // assegnata a mano
    const [open] = await rowsOf<{ id: string; decider_roles: string[] | null }>(
      db,
      sql`select id, decider_roles from tasks where tenant_id = ${tenantId} and evidence_id = ${evidenceId} and category = 'evidence_review' and status = 'open' order by created_at desc limit 1`,
    );
    const adm = await admittedDecider(db, tenantId, { id: open?.id, category: 'evidence_review', subjectType: null, subjectId: null, resolvesCondition: null, assessedBy: null, requestedBy: null, systemId: o.systemId, evidenceId, deciderRoles: open?.decider_roles ?? null }, actor.userId);
    if (!adm.ok) return segregate('SoD-RED-2', `Approvare questa prova: ${adm.why}. La approva una persona ammessa dalla regola (Compliance, il CAIO, Security o, come riserva, il vertice).`, { systemId: o.systemId, evidenceId, why: adm.why });
  }
  return ok(task ? 'Ha ricevuto la revisione' : 'Revisiona');
}

/* ---- fornitori (uniformità, T-202) */

export type VendorAct =
  | { act: 'assessment.instruct'; assessorId: string | null; systemId: string; raises: boolean }
  | { act: 'opinion'; subject: 'vendor_assessment' | 'contract'; ownsServedSystem: boolean }
  | { act: 'event.promote'; canMeasure: boolean; reason?: string }
  | { act: 'penalty.decide' }
  | { act: 'plan.extend' };
const VENDOR_INSTRUCT = ['caio', 'procurement', 'security'];

/**
 * Atti del presidio Fornitori. Istruire una verifica: Procurement, CAIO, Security o l'assessore; GIUDICARE UNA DIMENSIONE
 * MIGLIORE del calcolo riduce la tutela e non lo fa il responsabile dell'impiego verificato (SoD-RED-1). Pareri: Security,
 * Compliance (DPO), sul rinnovo i responsabili degli impieghi serviti (parere, non decisione: per regola). Promuovere un
 * problema a incidente aumenta la tutela. Penale e proroghe: Procurement; la rinuncia alla penale e l'escalation le
 * decide chi non è parte in causa (DECISION_RULES). Le proroghe restano a Procurement anche quando gestisce il rapporto:
 * sono limitate dal numero e dal termine finale fissati all'apertura, e alla fine si va in escalation (motivato in acts.ts).
 */
export async function decideVendorAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, a: VendorAct): Promise<Decision> {
  switch (a.act) {
    case 'assessment.instruct': {
      if (!VENDOR_INSTRUCT.includes(actor.role) && a.assessorId !== actor.userId) return forbid('Istruiscono la verifica Acquisti, il CAIO e Security (contributo)');
      if (a.raises) {
        const why = (await systemParties(db, tenantId, a.systemId)).get(actor.userId);
        if (why) return segregate('SoD-RED-1', 'Sei la persona responsabile dell’impiego verificato: giudicare una dimensione migliore del calcolo riduce la tutela e lo fa un’altra persona', { systemId: a.systemId, partyReason: why });
      }
      return ok('Istruisce la verifica');
    }
    case 'opinion':
      if (actor.role === 'security' || actor.role === 'compliance') return ok('Dà il parere');
      if (actor.role === 'system_owner' && a.subject === 'contract') return a.ownsServedSystem ? ok('Parere del responsabile di un impiego servito') : forbid('Danno il parere sul rinnovo i responsabili degli impieghi serviti dal fornitore');
      return forbid('Danno il parere Security, il DPO (Compliance) e, sul rinnovo, i responsabili degli impieghi');
    case 'event.promote':
      return a.canMeasure ? ok('Promuove il problema a incidente (aumenta la tutela)') : forbid(a.reason ?? 'Promuove il problema a incidente chi può registrare misure per questo fornitore');
    case 'penalty.decide':
      return actor.role === 'procurement' ? ok('Propone la decisione sulla penale') : forbid('Propone la decisione sulla penale Acquisti');
    case 'plan.extend':
      return actor.role === 'procurement' ? ok('Concede una proroga entro i limiti fissati all’apertura') : forbid('Concede le proroghe Acquisti');
  }
}

/* ---- Navigator */

/** Risolvere una proposta del Navigator cambia solo lo stato della proposta (nessun effetto sugli obblighi): ruolo previsto. */
export function decideProposalResolve(hasPermission: boolean): Decision {
  return hasPermission ? ok('Risolve la proposta') : forbid('Accettano o scartano le proposte del Navigator il CAIO e Compliance');
}

/* ---- MVP 3 (dati dei lavoratori, persone, qualificazioni) */

export type Mvp3Act =
  | { act: 'collection.sign'; as: 'hr' | 'dpo'; isDpo: boolean; otherSigner: string | null; otherCurrent: boolean; collectionId: string }
  | { act: 'collection.suspend'; allowed: boolean }
  | { act: 'import.apply'; kindRoles: readonly string[]; uploadedBy: string; improvesIndicator: boolean; importId: string }
  | { act: 'person_role.confirm'; selfUsers: readonly string[]; personRoleId: string }
  | { act: 'person.link_user'; selfUsers: readonly string[]; userId: string | null; personId: string }
  | { act: 'qualification.review'; selfUsers: readonly string[]; qualificationId: string };

/**
 * Atti di MVP 3 nel punto unico (T-202, uniformità). Le regole sono quelle già provate dai test di MVP 3: due firme di
 * persone diverse sulla scheda; chi ha caricato non conferma un'importazione che migliora un indicatore; nessuno
 * chiarisce, conferma o chiude il riesame di ciò che riguarda sé stesso. Sospendere una scheda aumenta la tutela.
 */
export function decideMvp3Act(actor: { userId: string; role: string; origins?: ReadonlySet<string> }, a: Mvp3Act): Decision {
  // giro 20: chi è una mia origine (mi ha creato, invitato, nominato, ha toccato le mie credenziali) conta come me
  const mine = (id: string | null | undefined) => !!id && (id === actor.userId || !!actor.origins?.has(id));
  switch (a.act) {
    case 'collection.sign':
      if (a.as === 'hr' && actor.role !== 'hr') return forbid('Firma come HR solo un utente con ruolo HR');
      if (a.as === 'dpo' && !a.isDpo) return forbid('Firma come DPO solo l’utente designato DPO');
      if (mine(a.otherSigner) && a.otherCurrent) return segregate(null, 'Le due firme della scheda devono essere di persone diverse (HR e DPO)', { collectionId: a.collectionId });
      return ok('Firma');
    case 'collection.suspend':
      return a.allowed ? ok('Sospende la scheda (aumenta la tutela)') : forbid();
    case 'import.apply':
      if (!a.kindRoles.includes(actor.role)) return forbid('Il tuo ruolo non conferma questo tipo di dati');
      if (a.improvesIndicator && mine(a.uploadedBy)) return segregate(null, 'Chi ha caricato il file non può confermarlo: le righe possono migliorare un indicatore', { importId: a.importId });
      return ok('Conferma l’importazione');
    case 'person_role.confirm':
      if (a.selfUsers.some(mine)) return segregate('SoD-RED-1', a.selfUsers.includes(actor.userId) ? 'La riga riguarda te: la conferma un’altra persona' : 'La riga riguarda una persona legata a te per origine (chi ti ha creato, invitato o nominato, o chi hai creato, invitato o nominato tu): la conferma un’altra persona', { personRoleId: a.personRoleId });
      return ok('Conferma la riga');
    case 'person.link_user':
      if (a.userId === null && a.selfUsers.some(mine)) return segregate(null, 'Una coincidenza che riguarda te la chiarisce un’altra persona', { personId: a.personId });
      return ok('Chiarisce l’identità');
    case 'qualification.review':
      if (a.selfUsers.some(mine)) return segregate(null, 'Non puoi chiudere il riesame della tua qualificazione (né di quella di una persona legata a te per origine)', { qualificationId: a.qualificationId });
      return ok('Chiude il riesame');
  }
}

/* ---- Relazione al vertice (0041, contratto report-0.1.0) */

const BOARD_PREPARERS = ['caio', 'compliance'];
export type BoardReportLite = { id: string; status: string; preparedBy: string; reviewerId: string | null; approverId: string | null };
export type BoardReportAct = { act: 'prepare' } | { act: 'edit' } | { act: 'review' } | { act: 'decide' } | { act: 'approve' };

/** Chi ha preparato la relazione e le sue origini (chi l'ha creato, invitato o nominato, a catena): mai revisore né decisore. */
async function boardPreparerParties(db: Executor, tenantId: string, preparedBy: string): Promise<Parties> {
  return withOrigins(db, tenantId, new Map([[preparedBy, 'ha preparato la relazione']]));
}

/**
 * Atti sulla relazione al vertice. Preparano il CAIO e Compliance; modifica solo chi prepara e solo in preparazione
 * (409 REPORT_LOCKED dopo); SoD-BRD-1: chi prepara (o chi è legato a lui per origine, nei due versi) non rivede, e
 * rivede solo il revisore scelto dal server; SoD-BRD-2: chi prepara (idem) non decide né approva, e decide solo il
 * decisore scelto all'invio.
 */
export async function decideBoardReportAct(
  db: Executor,
  tenantId: string,
  actor: { userId: string; role: string },
  r: BoardReportLite | null,
  a: BoardReportAct,
  names: { preparedByName?: string | null; reviewerName?: string | null; approverName?: string | null } = {},
): Promise<Decision> {
  if (a.act === 'prepare') return BOARD_PREPARERS.includes(actor.role) ? ok('Prepara la relazione') : forbid('Preparano la relazione al vertice il CAIO e Compliance', { roles: BOARD_PREPARERS });
  if (!r) return forbid();
  if (a.act === 'edit') {
    if (!BOARD_PREPARERS.includes(actor.role)) return forbid('Preparano la relazione al vertice il CAIO e Compliance', { roles: BOARD_PREPARERS });
    if (r.status !== 'draft') return { allowed: false, rule: null, reason: 'La relazione non è più in preparazione: non si modifica', status: 409, code: 'REPORT_LOCKED', details: { status: r.status } };
    if (r.preparedBy !== actor.userId) return forbid('Modifica la relazione solo chi la prepara', { preparedByName: names.preparedByName ?? null });
    return ok('Modifica la relazione in preparazione');
  }
  const party = (await boardPreparerParties(db, tenantId, r.preparedBy)).get(actor.userId);
  const link = party?.startsWith('è origine di') ? 'deriva da te (l’hai creato, invitato o nominato tu, anche a catena)' : 'è una tua origine (ti ha creato, invitato o nominato, anche a catena)';
  if (a.act === 'review') {
    if (party) return segregate('SoD-BRD-1', r.preparedBy === actor.userId ? 'Hai preparato tu la relazione: la rivede un’altra persona' : `Chi ha preparato la relazione ${link}: la rivede un’altra persona`, { reportId: r.id, partyReason: party, reviewerName: names.reviewerName ?? null });
    if (r.reviewerId !== actor.userId) return forbid('La revisione di questa relazione spetta a un’altra persona', { reviewerName: names.reviewerName ?? null });
    return ok('Rivede la relazione');
  }
  if (party) return segregate('SoD-BRD-2', r.preparedBy === actor.userId ? 'Hai preparato tu la relazione: decide e approva un’altra persona' : `Chi ha preparato la relazione ${link}: decide e approva un’altra persona`, { reportId: r.id, partyReason: party, approverName: names.approverName ?? null });
  if (r.approverId !== actor.userId) return forbid('Le decisioni e l’approvazione di questa relazione spettano a un’altra persona', { approverName: names.approverName ?? null });
  return ok(a.act === 'decide' ? 'Registra la decisione del vertice' : 'Approva la relazione');
}

/** SoD-BRD-1: revisore scelto dal server — il CAIO se ha preparato Compliance, Compliance se ha preparato il CAIO; mai chi prepara. */
export async function pickBoardReviewer(db: Executor, tenantId: string, r: { preparedBy: string; preparerRole: string }): Promise<DeciderPick> {
  const parties = await boardPreparerParties(db, tenantId, r.preparedBy);
  return pickDecider(db, tenantId, {
    roles: r.preparerRole === 'compliance' ? ['caio', 'compliance'] : ['compliance', 'caio'],
    parties,
    need: 'una persona CAIO o Compliance diversa da chi ha preparato la relazione',
  });
}

/** SoD-BRD-2: decisore scelto dal server all'invio — il vertice, altrimenti un CAIO che non ha preparato la relazione. */
export async function pickBoardApprover(db: Executor, tenantId: string, r: { preparedBy: string }): Promise<DeciderPick> {
  const parties = await boardPreparerParties(db, tenantId, r.preparedBy);
  return pickDecider(db, tenantId, { roles: ['board', 'caio'], parties, need: 'una persona del vertice, oppure un CAIO che non ha preparato la relazione' });
}

/* ---- «Sicurezza degli accessi» (GET /security-events): chi legge che cosa */

/** Chi vede il dettaglio degli eventi di sicurezza (nomi, indirizzi di rete, programmi usati). */
export const SECURITY_EVENT_READERS = ['caio', 'security'] as const;
/** Chi vede soltanto il conteggio «da guardare adesso», senza persone né indirizzi. */
export const SECURITY_ATTENTION_READERS = ['board'] as const;

/**
 * Lettura degli eventi di sicurezza (sola lettura, nessun dovere): il dettaglio lo vedono il CAIO, Security e chi
 * amministra gli accessi (account con il flag di amministratore), perché sono le persone che possono agire (bloccare,
 * reimpostare, avvisare la rete) e perché indirizzi e programmi sono dati personali (minimizzazione). Il vertice vede
 * solo il conteggio di ciò che è da guardare (`scope: 'attention'`): risponde della sicurezza ma non serve che veda chi e
 * da dove. Compliance e auditor vedono già i tentativi respinti nel registro e la catena in /audit-chain.
 */
export function decideSecurityEventsRead(viewer: { role: string; isAdmin: boolean }, scope: 'full' | 'attention'): Decision {
  const full = (SECURITY_EVENT_READERS as readonly string[]).includes(viewer.role) || viewer.isAdmin;
  if (full) return ok(viewer.isAdmin && !(SECURITY_EVENT_READERS as readonly string[]).includes(viewer.role) ? 'Amministra gli accessi' : 'Ruolo che segue la sicurezza degli accessi');
  if (scope === 'attention' && (SECURITY_ATTENTION_READERS as readonly string[]).includes(viewer.role)) return ok('Il vertice vede solo quante cose sono da guardare');
  return forbid(
    scope === 'attention'
      ? 'Il riepilogo della sicurezza degli accessi lo vedono il vertice, il CAIO, Security e chi amministra gli accessi'
      : 'Gli eventi di sicurezza li vedono il CAIO, Security e chi amministra gli accessi',
    { readers: [...SECURITY_EVENT_READERS, 'admin'] },
  );
}

/* ---- Usi non autorizzati (contratto shadow-0.1.0, SH.2) ------------------------------------------------------------
 * Chi agisce su un caso: l'assegnatario dell'attività aperta del passo, scelto qui (`pickShadowAssignee`). Prima del
 * controllo «tocca a te» valgono le regole di segregazione, così una parte in causa riceve sempre la regola violata:
 * - SoD-SH-1: chi ha valutato il rischio non decide blocco né esito;
 * - SoD-SH-2: le due firme della verifica della fonte sono di persone distinte; chi ha caricato la rilevazione non firma;
 * - SoD-SH-3: chi chiude non ha valutato, contenuto, descritto né deciso;
 * - SoD-SH-4: chi propone il blocco non lo decide;
 * - SoD-SH-5: il responsabile dell'area (con le sue origini, `withOrigins`) non valuta, non contiene, non decide, non
 *   chiude: descrive il bisogno. Le origini di chi agisce (`actorOrigins`) contano come la persona stessa.
 * Il CAIO custode (nessun ammesso, nemmeno la riserva) può solo rimandare il caso al passo precedente. */
export type ShadowWorld = {
  caseId: string;
  /** responsabile dell'area del caso (confermata, o proposta finché il rischio non è valutato) */
  areaResponsible: string | null;
  sourceUploadedBy: string | null;
  hrSignedBy: string | null;
  dpoSignedBy: string | null;
  blockProposedBy: string | null;
  contributors: Record<string, string[]>;
  deciders: (string | null)[];
  /** attività aperta del passo per cui si agisce (assegnatario e modo custode) */
  task: { assigneeId: string | null; custodian: boolean } | null;
};
export type ShadowAct =
  | { act: 'source.sign'; as: 'hr' | 'dpo'; outcome: 'cleared' | 'not_cleared'; isDpo: boolean }
  | { act: 'risk.save'; newAreaResponsible: string | null }
  | { act: 'containment.save' }
  | { act: 'block.decide'; decision: 'approve' | 'reject' }
  | { act: 'plane.assess' }
  | { act: 'need.describe' }
  | { act: 'resolution'; action: 'decide' | 'return_to_need' }
  | { act: 'regularisation.link' }
  | { act: 'close' }
  | { act: 'technical.import' }
  | { act: 'need_request.answer'; assigneeId: string | null }
  | { act: 'catalog.propose'; systemOwnerId: string | null }
  | { act: 'catalog.approve'; proposedBy: string };

const AREA_PARTY = 'è responsabile dell’area segnalata';
/** Parti in causa di un caso: il responsabile dell'area, con le sue origini. */
export async function shadowParties(db: Executor, tenantId: string, areaResponsible: string | null, extra: [string | null | undefined, string][] = []): Promise<Parties> {
  const m: Parties = new Map();
  addParty(m, areaResponsible, AREA_PARTY);
  for (const [id, why] of extra) addParty(m, id, why);
  return withOrigins(db, tenantId, m);
}

export async function decideShadowAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, w: ShadowWorld | null, a: ShadowAct): Promise<Decision> {
  const origins = await actorOrigins(db, tenantId, actor.userId);
  const mine = (id: string | null | undefined) => !!id && (id === actor.userId || origins.has(id));
  const d = { caseId: w?.caseId ?? null };
  // atti fuori da un caso
  if (a.act === 'technical.import') return actor.role === 'security' ? ok('Carica la rilevazione tecnica aggregata') : forbid('Le rilevazioni tecniche aggregate le carica Security');
  if (a.act === 'need_request.answer') {
    if (actor.role !== 'caio') return forbid('Ai bisogni raccontati risponde il CAIO');
    return ok('Risponde al bisogno raccontato');
  }
  if (a.act === 'catalog.propose') {
    if (actor.role === 'caio' || (a.systemOwnerId === actor.userId && actor.role !== 'board')) return ok('Propone la scheda del catalogo');
    return forbid('La scheda del catalogo la propone il responsabile dell’impiego (o il CAIO)');
  }
  if (a.act === 'catalog.approve') {
    if (actor.role !== 'compliance') return forbid('La scheda del catalogo la approva Compliance');
    if (mine(a.proposedBy)) return segregate('SoD-SH-6', 'La scheda la approva una persona diversa da chi l’ha proposta', d);
    return ok('Approva la scheda del catalogo');
  }
  if (!w) return forbid();
  const parties = await shadowParties(db, tenantId, w.areaResponsible);
  const partyWhy = parties.get(actor.userId);
  const assignee = !!w.task && w.task.assigneeId === actor.userId;
  const notYours = () => forbid('Questo passo è affidato a un’altra persona: lo vedi nel caso, alla voce «in attesa di»', d);
  const party = (what: string) => segregate('SoD-SH-5', `Sei parte in causa (${partyWhy ?? AREA_PARTY}): ${what} lo fa un’altra persona`, d);
  const custodian = assignee && w.task!.custodian;
  switch (a.act) {
    case 'source.sign': {
      if (mine(w.sourceUploadedBy)) return segregate('SoD-SH-2', 'Chi ha caricato la rilevazione non firma la verifica della fonte', d);
      if (mine(a.as === 'hr' ? w.dpoSignedBy : w.hrSignedBy) || mine(a.as === 'hr' ? w.hrSignedBy : w.dpoSignedBy)) return segregate('SoD-SH-2', 'Le due firme devono essere di persone diverse: hai già firmato', d);
      if (partyWhy) return party('la verifica della fonte');
      if (!assignee) return notYours();
      if (custodian) return a.outcome === 'not_cleared' ? ok('Custode: dichiara la fonte non utilizzabile') : forbid('Senza HR o DPO ammessi puoi solo dichiarare la fonte non utilizzabile', d);
      if (a.as === 'hr' && actor.role !== 'hr') return forbid('La prima firma è di una persona di HR', d);
      if (a.as === 'dpo' && !a.isDpo) return forbid('La seconda firma è del DPO designato', d);
      return ok('Firma la verifica della fonte');
    }
    case 'risk.save':
      if (partyWhy) return party('la valutazione del rischio');
      if (mine(a.newAreaResponsible)) return segregate('SoD-SH-5', 'Non puoi confermare un’area di cui sei responsabile: il rischio lo valuta un’altra persona', d);
      if (!assignee) return notYours();
      if (custodian) return forbid('Come custode puoi solo rimandare il caso', d);
      return ok('Valuta il rischio');
    case 'containment.save':
      if (partyWhy) return party('il contenimento');
      if (!assignee) return notYours();
      if (custodian) return forbid('Come custode puoi solo rimandare il caso', d);
      return ok('Sceglie la misura di contenimento');
    case 'block.decide':
      if (mine(w.blockProposedBy)) return segregate('SoD-SH-4', 'Chi propone il blocco non lo decide', d);
      if ((w.contributors.risk ?? []).some(mine)) return segregate('SoD-SH-1', 'Hai valutato il rischio di questo caso: il blocco lo decide un’altra persona', d);
      if (partyWhy) return party('la decisione sul blocco');
      if (!assignee) return notYours();
      if (custodian && a.decision !== 'reject') return forbid('Come custode puoi solo rimandare il caso al contenimento', d);
      return ok(a.decision === 'approve' ? 'Approva il blocco tecnico' : 'Rimanda al contenimento');
    case 'plane.assess':
      if (partyWhy) return party('la valutazione della tutela');
      if (!assignee) return forbid('Questa tutela la valuta la persona indicata nell’attività', d);
      return ok('Valuta la tutela');
    case 'need.describe':
      // il bisogno lo descrive proprio il responsabile dell'area (parte in causa ammessa: è il suo compito)
      if (!assignee) return notYours();
      if (custodian) return forbid('Come custode puoi solo rimandare il caso', d);
      return ok('Descrive il bisogno');
    case 'resolution':
      if (a.action === 'decide' && (w.contributors.risk ?? []).some(mine)) return segregate('SoD-SH-1', 'Hai valutato il rischio di questo caso: l’esito lo decide un’altra persona', d);
      if (a.action === 'decide' && partyWhy) return party('la decisione sull’esito');
      if (!assignee) return notYours();
      if (custodian && a.action !== 'return_to_need') return forbid('Come custode puoi solo rimandare il caso all’analisi del bisogno', d);
      return ok(a.action === 'decide' ? 'Decide l’esito' : 'Rimanda all’analisi del bisogno');
    case 'regularisation.link':
      if (!assignee) return notYours();
      return ok('Collega l’impiego nato dal Wizard');
    case 'close': {
      const touched = ['risk', 'containment', 'need'].flatMap((s) => w.contributors[s] ?? []);
      if (touched.some(mine) || w.deciders.some(mine)) return segregate('SoD-SH-3', 'Hai lavorato a questo caso: lo chiude una persona che non l’ha gestito', d);
      if (partyWhy) return party('la chiusura');
      if (!assignee) return notYours();
      return ok('Chiude il caso');
    }
  }
}

export type ShadowPick = { userId: string | null; reserveReason: string | null; custodian: boolean; need: string | null };
const SHADOW_RESERVE: Record<string, string> = { caio: 'il CAIO', board: 'il vertice' };
const QUALIFIER_LABEL: Record<string, string> = { is_dpo: 'il DPO designato', is_ip_officer: 'la funzione proprietà industriale designata' };
/**
 * Chi riceve un passo di un caso: la persona indicata (`person`, il responsabile dell'area per bisogno e progetto), poi
 * chi ha il qualificatore (DPO, proprietà industriale), poi i ruoli in ordine; mai le parti (con le origini). Se nessuno è
 * ammesso: la riserva visibile (`reserve`, in ordine), con il motivo scritto; poi, se previsto, il CAIO custode (solo
 * «rimanda»). Nessuna attività senza persona se c'è almeno un CAIO attivo.
 */
export async function pickShadowAssignee(
  db: Executor,
  tenantId: string,
  o: { roles?: readonly string[]; qualifier?: 'is_dpo' | 'is_ip_officer'; person?: string | null; personMissing?: string; reserve: readonly ('caio' | 'board')[]; parties: Parties; verb: string; custodian?: boolean },
): Promise<ShadowPick> {
  const all = await withOrigins(db, tenantId, o.parties);
  let why: string | null = null;
  if (o.person !== undefined) {
    const p = o.person ? (await rowsOf<PersonLite>(db, sql`select id, name, role, active from users where tenant_id = ${tenantId} and id = ${o.person}`))[0] : undefined;
    if (p?.active) return { userId: p.id, reserveReason: null, custodian: false, need: null };
    why = o.personMissing ?? 'la persona indicata non è più attiva';
  }
  if (o.qualifier) {
    const holders = await rowsOf<PersonLite>(
      db,
      sql`select u.id, u.name, u.role, u.active from users u join mvp3_user_qualifiers q on q.user_id = u.id and q.tenant_id = u.tenant_id
          where u.tenant_id = ${tenantId} and u.active and q.qualifier = ${o.qualifier} and q.status = 'active' and q.revoked_at is null order by u.name, u.id`,
    );
    const free = holders.find((u) => !all.has(u.id));
    if (free) return { userId: free.id, reserveReason: null, custodian: false, need: null };
    why = holders.length ? `${QUALIFIER_LABEL[o.qualifier]} ${all.get(holders[0].id) ?? 'è parte in causa'}` : `manca ${QUALIFIER_LABEL[o.qualifier]}`;
  }
  if (o.roles?.length) {
    const p = await pickDecider(db, tenantId, { roles: o.roles, parties: all });
    if (p.userId) return { userId: p.userId, reserveReason: null, custodian: false, need: null };
    why = p.why;
  }
  for (const r of o.reserve) {
    const p = await pickDecider(db, tenantId, { roles: [r], parties: all });
    if (p.userId) return { userId: p.userId, reserveReason: `${o.verb} ${SHADOW_RESERVE[r]} perché ${why ?? 'nessuna persona ordinaria è ammessa'}`, custodian: false, need: null };
    why = `${why ? `${why}; ` : ''}${p.why ?? ''}`;
  }
  if (o.custodian) {
    // giro 22 (T-225, stesso schema): il custode è il primo CAIO NON parte in causa (origini comprese); solo se tutti
    // lo sono, il primo CAIO (che comunque può solo rimandare il caso al passo precedente, mai decidere)
    const caios = await rowsOf<PersonLite>(db, sql`select id, name, role, active from users where tenant_id = ${tenantId} and active and role = 'caio' order by name, id`);
    const caio = caios.find((u) => !all.has(u.id)) ?? caios[0];
    if (caio) return { userId: caio.id, reserveReason: `Nessuna persona ammessa (${why ?? '—'}): il CAIO può solo rimandare il caso al passo precedente`, custodian: true, need: null };
  }
  return { userId: null, reserveReason: null, custodian: false, need: `una persona ammessa per questo passo (${why ?? 'nessuna'})` };
}

/* ---- Iniziative e valore (contratto ini-0.1.0, migrazione 0045) ----------------------------------------------------
 * Parti in causa di un'iniziativa, con il motivo, espanse con le origini (`withOrigins`):
 * - SoD-INI-1 (approvazione): chi ha proposto, chi ha scritto costi pianificati, chi ha dichiarato o modificato
 *   benefici, i responsabili degli impieghi collegati;
 * - SoD-INI-2/3 (valore di partenza, misure): chi ha proposto, chi ha dichiarato o modificato quel beneficio (tutti, se
 *   l'atto non riguarda un beneficio solo), i responsabili degli impieghi collegati;
 * - SoD-INI-4 (riesame): quelle di SoD-INI-1 più chi ha registrato una misura del periodo;
 * - SoD-INI-5 (rettifica al ribasso di un costo): mai chi ha scritto la riga (né una sua origine); quella di un costo
 *   sostenuto la fanno il CAIO o Acquisti.
 * Chi decide l'approvazione e il riesame: il vertice se non è parte (in modalità enterprise, o dopo due rinvii), poi il
 * CAIO; in modalità light prima il CAIO, poi il vertice. Chi rileva e misura: Compliance, il CAIO, Acquisti non parti. */
export type InitiativeScope = 'approval' | 'baseline' | 'measure' | 'review';
const INI_RULE: Record<InitiativeScope, string> = { approval: 'SoD-INI-1', baseline: 'SoD-INI-2', measure: 'SoD-INI-3', review: 'SoD-INI-4' };
export const VALUE_MEASURERS = ['compliance', 'caio', 'procurement'] as const;

export async function initiativeParties(
  db: Executor,
  tenantId: string,
  initiativeId: string,
  o: { scope: InitiativeScope; benefitId?: string | null; cycle?: number | null; taskId?: string | null },
): Promise<Parties> {
  const m: Parties = new Map();
  const [i] = await rowsOf<{ proposed_by: string }>(db, sql`select proposed_by from initiatives where tenant_id = ${tenantId} and id = ${initiativeId}`);
  if (!i) return m;
  addParty(m, i.proposed_by, 'ha proposto l’iniziativa');
  if (o.scope === 'approval' || o.scope === 'review') {
    for (const r of await rowsOf<{ u: string }>(db, sql`select distinct entered_by as u from initiative_costs where tenant_id = ${tenantId} and initiative_id = ${initiativeId} and kind = 'planned'`)) addParty(m, r.u, 'ha scritto costi pianificati dell’iniziativa');
  }
  const declarers = o.benefitId && (o.scope === 'baseline' || o.scope === 'measure')
    ? await rowsOf<{ u: string }>(db, sql`select declared_by as u from initiative_benefits where tenant_id = ${tenantId} and initiative_id = ${initiativeId} and id = ${o.benefitId}`)
    : await rowsOf<{ u: string }>(db, sql`select distinct declared_by as u from initiative_benefits where tenant_id = ${tenantId} and initiative_id = ${initiativeId}`);
  for (const r of declarers) addParty(m, r.u, o.benefitId ? 'ha dichiarato il beneficio' : 'ha dichiarato un beneficio dell’iniziativa');
  // giro 21 (T-220): chi ha modificato definizione, obiettivo o metodo di un beneficio è parte in causa come chi l'ha dichiarato
  const editors = o.benefitId && (o.scope === 'baseline' || o.scope === 'measure')
    ? await rowsOf<{ u: string }>(db, sql`select distinct unnest(edited_by) as u from initiative_benefits where tenant_id = ${tenantId} and initiative_id = ${initiativeId} and id = ${o.benefitId}`)
    : await rowsOf<{ u: string }>(db, sql`select distinct unnest(edited_by) as u from initiative_benefits where tenant_id = ${tenantId} and initiative_id = ${initiativeId}`);
  for (const r of editors) addParty(m, r.u, o.benefitId ? 'ha modificato il beneficio' : 'ha modificato un beneficio dell’iniziativa');
  for (const r of await rowsOf<{ u: string | null; name: string }>(
    db,
    sql`select s.owner_id as u, s.name as name from initiative_systems x join ai_systems s on s.id = x.system_id and s.tenant_id = x.tenant_id
        where x.tenant_id = ${tenantId} and x.initiative_id = ${initiativeId} order by s.name`,
  )) addParty(m, r.u, `è responsabile di ${r.name}, collegato a questa iniziativa`);
  if (o.scope === 'review' && o.cycle) {
    for (const r of await rowsOf<{ u: string }>(
      db,
      sql`select distinct m.recorded_by as u from benefit_measurements m join initiative_benefits b on b.id = m.benefit_id and b.tenant_id = m.tenant_id
          where m.tenant_id = ${tenantId} and b.initiative_id = ${initiativeId} and m.cycle = ${o.cycle}`,
    )) addParty(m, r.u, 'ha registrato una misura del periodo');
  }
  return withOrigins(db, tenantId, m, o.taskId ?? null);
}

/** Ruoli di chi decide approvazione e riesame (INI-D1): vertice se non è parte, altrimenti il CAIO; in light prima il CAIO. */
export function initiativeDeciderRoles(mode: 'light' | 'enterprise', deferCount: number): readonly string[] {
  return mode === 'enterprise' || deferCount >= 2 ? ['board', 'caio'] : ['caio', 'board'];
}

/** Chi riceve un'attività dell'iniziativa: dal punto unico, mai una parte in causa (con le origini). */
export async function pickInitiativeAssignee(
  db: Executor,
  tenantId: string,
  o: { initiativeId: string; scope: InitiativeScope; mode: 'light' | 'enterprise'; deferCount?: number; cycle?: number | null; benefitId?: string | null },
): Promise<DeciderPick & { parties: Parties }> {
  const parties = await initiativeParties(db, tenantId, o.initiativeId, { scope: o.scope, cycle: o.cycle, benefitId: o.benefitId });
  const decides = o.scope === 'approval' || o.scope === 'review';
  const roles = decides ? initiativeDeciderRoles(o.mode, o.deferCount ?? 0) : VALUE_MEASURERS;
  const pick = await pickDecider(db, tenantId, {
    roles,
    parties,
    need: decides
      ? 'un membro del vertice o un CAIO che non abbia proposto o istruito l’iniziativa e non sia responsabile di un impiego collegato'
      : 'una persona di Compliance, il CAIO o Acquisti che non abbia proposto l’iniziativa, non abbia dichiarato i benefici e non sia responsabile di un impiego collegato',
  });
  return { ...pick, roles, parties };
}

/** «ha proposto…» → «Hai proposto…», «è responsabile…» → «Sei responsabile…» (motivo rivolto a chi agisce). */
const toYou = (why: string) => (why === 'ha proposto l’iniziativa' ? 'Hai proposto tu questa iniziativa' : why.startsWith('ha ') ? `Hai ${why.slice(3)}` : why.startsWith('è ') ? `Sei ${why.slice(2)}` : `Sei parte in causa: ${why}`);

export type ValueAct =
  | { act: 'baseline.record'; initiativeId: string; benefitId: string }
  | { act: 'measure.record'; initiativeId: string; benefitId: string }
  | { act: 'initiative.decide'; initiativeId: string; task: { id: string; assigneeId: string | null } | null }
  | { act: 'initiative.review'; initiativeId: string; cycle: number; task: { id: string; assigneeId: string | null } | null }
  | { act: 'cost.correct'; initiativeId: string | null; original: { id: string; enteredBy: string; kind: string; amountEur: number }; newAmountEur: number };

/**
 * Atti di «Iniziative e valore» nel punto unico (sul modello di `decideMvp3Act`). Ordine: ruolo → parti in causa
 * (SoD-INI-1…5, con le origini) → «tocca a te» (solo l'assegnatario dell'attività decide). Ogni rifiuto per parte in
 * causa porta `details.rule` e `details.partyReason`; la rotta lo registra (`value.segregation_refused`).
 */
export async function decideValueAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, a: ValueAct): Promise<Decision> {
  const party = async (scope: InitiativeScope, benefitId?: string, cycle?: number, taskId?: string | null) =>
    (await initiativeParties(db, tenantId, a.initiativeId!, { scope, benefitId, cycle, taskId })).get(actor.userId) ?? null;
  const block = (scope: InitiativeScope, why: string, tail: string, extra: Record<string, unknown> = {}) =>
    segregate(INI_RULE[scope], `${toYou(why)}: ${tail}`, { initiativeId: a.initiativeId, partyReason: why, ...extra });
  switch (a.act) {
    case 'baseline.record':
    case 'measure.record': {
      const scope: InitiativeScope = a.act === 'baseline.record' ? 'baseline' : 'measure';
      // prima le parti in causa (il motivo più utile a chi è coinvolto), poi il ruolo
      const why = await party(scope, a.benefitId);
      if (why) {
        return block(
          scope,
          why,
          scope === 'baseline' ? 'il valore di partenza lo rileva un’altra persona, così il confronto resta credibile.' : 'la misura la registra un’altra persona, così il confronto resta credibile.',
          { benefitId: a.benefitId },
        );
      }
      if (!(VALUE_MEASURERS as readonly string[]).includes(actor.role)) {
        return forbid(scope === 'baseline' ? 'Il valore di partenza lo rilevano Compliance, il CAIO o Acquisti, mai chi propone' : 'Le misure le registrano Compliance, il CAIO o Acquisti, mai chi propone');
      }
      return ok(scope === 'baseline' ? 'Rileva il valore di partenza' : 'Registra la misura');
    }
    case 'initiative.decide':
    case 'initiative.review': {
      const scope: InitiativeScope = a.act === 'initiative.decide' ? 'approval' : 'review';
      const why = await party(scope, undefined, a.act === 'initiative.review' ? a.cycle : undefined, a.task?.id ?? null);
      if (why) return block(scope, why, scope === 'approval' ? 'l’approvazione la decide un’altra persona.' : 'l’esito del riesame lo decide un’altra persona.', { taskId: a.task?.id ?? null });
      if (!a.task || a.task.assigneeId !== actor.userId) {
        return forbid(scope === 'approval' ? 'Decide l’approvazione solo chi l’ha ricevuta: la vedi nella scheda, alla voce «in attesa di»' : 'Decide il riesame solo chi l’ha ricevuto: lo vedi nella scheda, alla voce «in attesa di»', { taskId: a.task?.id ?? null });
      }
      return ok(scope === 'approval' ? 'Decide l’approvazione' : 'Decide il riesame');
    }
    case 'cost.correct': {
      const down = a.newAmountEur < a.original.amountEur;
      if (!down) return ok('Rettifica al rialzo o a pari importo: ammessa');
      const origins = await actorOrigins(db, tenantId, actor.userId);
      if (a.original.enteredBy === actor.userId || origins.has(a.original.enteredBy)) {
        return segregate(
          'SoD-INI-5',
          a.original.enteredBy === actor.userId ? 'Hai scritto tu questa riga di costo: la rettifica al ribasso la scrive un’altra persona.' : 'Questa riga l’ha scritta una persona legata a te per origine (chi ti ha creato, invitato o nominato, o chi hai creato, invitato o nominato tu): la rettifica al ribasso la scrive un’altra persona.',
          { initiativeId: a.initiativeId, costId: a.original.id, partyReason: 'ha scritto la riga di costo' },
        );
      }
      if (a.original.kind === 'actual' && actor.role !== 'caio' && actor.role !== 'procurement') {
        return forbid('La rettifica al ribasso di un costo sostenuto la fanno il CAIO o Acquisti', { costId: a.original.id });
      }
      return ok('Rettifica al ribasso di un’altra persona');
    }
  }
}

/* ---- Collegamenti con altri sistemi (contratto col-0.1.0, migrazione 0046) -----------------------------------------
 * SoD-COL-1: chi ha chiesto il collegamento, chi ne ha cambiato l'indirizzo o gli avvisi (elenco in sola aggiunta
 * `changed_by_all`) e le loro origini (`withOrigins`) non lo approvano. Chi approva: Security, poi il CAIO; in modalità
 * light, se nessuno dei due è ammesso, Compliance o il vertice come riserva. Mai `governing`: approvare un'uscita di
 * avvisi non riduce una tutela. SoD-COL-4: scollegare non chiede una seconda persona (riduce l'esposizione). */
export type ConnectionLite = { id: string; requestedBy: string; changedByAll: readonly string[] };
export const CONNECTION_APPROVER_ROLES = ['security', 'caio'] as const;
export const CONNECTION_RESERVE_ROLES = ['compliance', 'board'] as const;

export async function connectionParties(db: Executor, tenantId: string, c: ConnectionLite, taskId: string | null = null): Promise<Parties> {
  const m: Parties = new Map();
  addParty(m, c.requestedBy, 'ha chiesto il collegamento');
  for (const id of c.changedByAll) addParty(m, id, 'ha cambiato l’indirizzo o gli avvisi del collegamento');
  return withOrigins(db, tenantId, m, taskId);
}

/** Chi approva un collegamento: dal punto unico, mai una parte in causa (con le origini). */
export async function pickConnectionApprover(
  db: Executor,
  tenantId: string,
  c: ConnectionLite,
  mode: 'light' | 'enterprise',
): Promise<DeciderPick & { roles: readonly string[] }> {
  const parties = await connectionParties(db, tenantId, c);
  const need = 'una persona di Security o un CAIO che non abbia chiesto né modificato il collegamento (né sia stata creata, invitata o nominata da chi lo ha fatto)';
  const first = await pickDecider(db, tenantId, { roles: CONNECTION_APPROVER_ROLES, parties, need });
  if (first.userId || mode !== 'light') return { ...first, roles: CONNECTION_APPROVER_ROLES };
  const reserve = await pickDecider(db, tenantId, { roles: CONNECTION_RESERVE_ROLES, parties, need: `${need}; in modalità light anche Compliance o il vertice` });
  return reserve.userId ? { ...reserve, roles: CONNECTION_RESERVE_ROLES } : { ...first, need: reserve.need, roles: CONNECTION_APPROVER_ROLES };
}

const CONNECTION_YOU: Record<string, string> = {
  'ha chiesto il collegamento': 'Hai chiesto tu questo collegamento',
  'ha cambiato l’indirizzo o gli avvisi del collegamento': 'Hai cambiato tu l’indirizzo o gli avvisi di questo collegamento',
};

export type IntegrationAct =
  | { act: 'connection.read'; isAdmin: boolean }
  | { act: 'connection.manage'; isAdmin: boolean }
  | { act: 'connection.resume'; isAdmin: boolean }
  | { act: 'connection.revoke'; isAdmin: boolean }
  | { act: 'connection.approve'; connection: ConnectionLite; task: { id: string; assigneeId: string | null; deciderRoles: readonly string[] | null } | null };

/**
 * Atti dei collegamenti nel punto unico. Lettura: amministratore degli accessi, CAIO, Security (forma completa);
 * Compliance e vertice solo la forma ridotta. Chiedere, modificare, provare, inviare all'approvazione: solo
 * l'amministratore degli accessi. Riprendere dopo una pausa: amministratore o CAIO. Scollegare: amministratore, CAIO o
 * Security (SoD-COL-4). Approvare: SoD-COL-1 (parti in causa con le origini) → solo chi ha l'attività → ruolo fissato
 * alla nascita dell'attività (o chi governa / il vertice).
 */
export async function decideIntegrationAct(db: Executor, tenantId: string, actor: { userId: string; role: string; authMethod?: string }, a: IntegrationAct): Promise<Decision> {
  // giro 22 (residuo T-223): approvare apre un'uscita verso l'esterno: serve una sessione vera, da qualunque rotta
  // (`/integrations/:id/decision` o `/tasks/:id/decision`), anche con la modalità dimostrativa accesa
  if (a.act === 'connection.approve' && actor.authMethod === 'demo') {
    return forbid('Il collegamento si approva con un accesso con e-mail e password', { reason: 'session_required' });
  }
  switch (a.act) {
    case 'connection.read':
      if (a.isAdmin || actor.role === 'caio' || actor.role === 'security') return ok('Vede i collegamenti');
      if (actor.role === 'compliance' || actor.role === 'board') return ok('Vede l’elenco in forma ridotta', { reduced: true });
      return forbid('I collegamenti con altri sistemi li vedono l’amministratore degli accessi, il CAIO e Security');
    case 'connection.manage':
      return a.isAdmin ? ok('Amministratore degli accessi') : forbid('I collegamenti li chiede e li modifica l’amministratore degli accessi');
    case 'connection.resume':
      return a.isAdmin || actor.role === 'caio' ? ok('Riprende dopo una pausa tecnica') : forbid('Riprende un collegamento in pausa l’amministratore degli accessi o il CAIO');
    case 'connection.revoke':
      return a.isAdmin || actor.role === 'caio' || actor.role === 'security'
        ? ok('Scollegare riduce l’esposizione: non serve una seconda persona (SoD-COL-4)')
        : forbid('Scollega l’amministratore degli accessi, il CAIO o Security');
    case 'connection.approve': {
      const parties = await connectionParties(db, tenantId, a.connection, a.task?.id ?? null);
      const why = parties.get(actor.userId);
      if (why) {
        const direct = CONNECTION_YOU[why];
        return segregate(
          'SoD-COL-1',
          direct ? `${direct}: lo approva un’altra persona.` : `Sei parte in causa (${why}): il collegamento lo approva un’altra persona.`,
          { connectionId: a.connection.id, taskId: a.task?.id ?? null, partyReason: why },
        );
      }
      if (!a.task || a.task.assigneeId !== actor.userId) {
        return forbid('Approva il collegamento solo chi ha ricevuto la richiesta di approvazione', { taskId: a.task?.id ?? null });
      }
      const roles: readonly string[] = a.task.deciderRoles?.length ? a.task.deciderRoles : CONNECTION_APPROVER_ROLES;
      if (!roles.includes(actor.role) && actor.role !== 'caio' && actor.role !== 'board') {
        return forbid('Il tuo ruolo non è tra quelli che approvano un collegamento', { taskId: a.task.id });
      }
      return ok('Non ha chiesto né modificato il collegamento ed è chi ha ricevuto la richiesta');
    }
  }
}

/* ---- «Confronto» (contratto conf-0.1.0) ------------------------------------------------------------------------------
 * Leggono il CAIO, Compliance, l'auditor e il vertice (mai i responsabili di impiego: SoD-CON-2/B-01). Impostano o alzano
 * un riferimento il CAIO e Compliance. SoD-CON-1: un abbassamento (o un ritiro) lo decide solo l'assegnatario
 * dell'attività `comparison_reference_lowering`, mai chi l'ha proposto né le sue origini (`DECISION_RULES`). */
export const COMPARISON_VIEW_ROLES = ['caio', 'compliance', 'auditor', 'board'] as const;
export const COMPARISON_SET_ROLES = ['caio', 'compliance'] as const;
export type ComparisonAct =
  | { act: 'view' }
  | { act: 'reference.set' }
  | { act: 'reference.lower'; task: TaskLike & { id: string; assigneeId: string | null }; referenceId: string };

export async function decideComparisonAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, a: ComparisonAct): Promise<Decision> {
  if (a.act === 'view') {
    return (COMPARISON_VIEW_ROLES as readonly string[]).includes(actor.role) ? ok('Legge il confronto') : forbid('Il confronto lo vedono il CAIO, Compliance, l’auditor e il vertice', { roles: COMPARISON_VIEW_ROLES });
  }
  if (a.act === 'reference.set') {
    return (COMPARISON_SET_ROLES as readonly string[]).includes(actor.role) ? ok('Imposta un riferimento del confronto') : forbid('I riferimenti del confronto li impostano il CAIO e Compliance', { roles: COMPARISON_SET_ROLES });
  }
  const parties = await DECISION_RULES.comparison_reference_lowering.parties(db, tenantId, a.task);
  const why = parties.get(actor.userId);
  if (why) {
    return segregate('SoD-CON-1', why === 'ha proposto il nuovo riferimento' && a.task.requestedBy === actor.userId ? 'Hai proposto tu il nuovo riferimento: decide un’altra persona. Fino ad allora vale quello attuale.' : 'Chi ha proposto il nuovo riferimento è legato a te per origine (ti ha creato, invitato o nominato, o l’hai fatto tu): decide un’altra persona.', {
      referenceId: a.referenceId,
      taskId: a.task.id,
      partyReason: why,
    });
  }
  if (a.task.assigneeId !== actor.userId) return forbid('Decide sul nuovo riferimento solo chi l’ha ricevuto', { taskId: a.task.id });
  const adm = await admittedDecider(db, tenantId, a.task, actor.userId);
  if (!adm.ok) return forbid(`Non puoi decidere: ${adm.why}`, { taskId: a.task.id });
  return ok('Decide sul nuovo riferimento');
}

/* ---- «Cultura e adesione» (contratto cul-0.1.0, migrazione 0047) ---------------------------------------------------
 * SoD-CUL-1: chi ha scritto un'esperienza (e chi deriva da lui per origine) non la controlla; a chi chiede non si dice
 * mai chi è l'autore (stesso messaggio per ogni rifiuto, nessun dettaglio). SoD-CUL-2: chi ha caricato i risultati (e chi
 * deriva da lui) non li pubblica. SoD-CUL-4: una sostituzione la pubblica chi non ha caricato né la prima versione né la
 * nuova. L'accensione del caricamento dei risultati la conferma solo il DPO, mai chi l'ha chiesta (né chi deriva da lei).
 * SoD-CUL-3 (chi controlla non modifica il testo) sta nella rotta e nel database. */
export const CULTURE_CHECKER_ROLES = ['hr', 'compliance', 'caio'] as const;
export const CULTURE_PUBLISHER_ROLES = ['caio', 'compliance'] as const;
export const CULTURE_VIEW_ROLES = ['caio', 'hr', 'compliance', 'auditor', 'board'] as const;
export type CultureAct =
  | { act: 'experience.check'; task: { id: string; assigneeId: string | null } | null; isAuthor: boolean; authorId: string | null }
  | { act: 'survey.import' }
  | { act: 'survey.replace' }
  | { act: 'survey.discard'; uploadedBy: string }
  | { act: 'survey.publish'; uploadedBy: string; firstUploadedBy: string | null }
  | { act: 'survey_import.request' }
  | { act: 'survey_import.confirm'; requestedBy: string; isDpo: boolean }
  | { act: 'survey_import.disable'; isDpo: boolean }
  | { act: 'settings.read'; isDpo: boolean }
  | { act: 'overview.read' };
const CANNOT_CHECK = 'Non puoi controllare questa esperienza.';

export async function decideCultureAct(db: Executor, tenantId: string, actor: { userId: string; role: string }, a: CultureAct): Promise<Decision> {
  const has = (roles: readonly string[]) => roles.includes(actor.role);
  switch (a.act) {
    case 'experience.check': {
      if (!has(CULTURE_CHECKER_ROLES)) return forbid(CANNOT_CHECK);
      // l'autore stesso: SoD-CUL-1 (a lui non rivela nulla); chiunque non sia l'assegnatario: rifiuto generico, senza
      // guardare chi ha scritto (un messaggio diverso direbbe se l'autore è una sua origine)
      if (a.isAuthor) return segregate('SoD-CUL-1', CANNOT_CHECK);
      if (!a.task || a.task.assigneeId !== actor.userId) return forbid(CANNOT_CHECK);
      if (a.authorId) {
        const parties = await withOrigins(db, tenantId, new Map([[a.authorId, 'ha scritto l’esperienza']]), a.task.id);
        if (parties.has(actor.userId)) return segregate('SoD-CUL-1', CANNOT_CHECK);
      }
      return ok('Controlla l’esperienza che ha ricevuto (non l’ha scritta)');
    }
    case 'survey.import':
    case 'survey.replace':
      return actor.role === 'hr' ? ok('HR carica i risultati aggregati') : forbid('I risultati del questionario li carica HR');
    case 'survey.discard':
      return a.uploadedBy === actor.userId || actor.role === 'caio' ? ok('Scarta un caricamento non pubblicato') : forbid('Scarta il caricamento chi l’ha fatto, oppure il CAIO');
    case 'survey.publish': {
      if (!has(CULTURE_PUBLISHER_ROLES)) return forbid('I risultati li pubblicano il CAIO o Compliance');
      const base = new Map<string, string>([[a.uploadedBy, 'ha caricato i risultati']]);
      if (a.firstUploadedBy && !base.has(a.firstUploadedBy)) base.set(a.firstUploadedBy, 'ha caricato la prima versione dei risultati');
      const parties = await withOrigins(db, tenantId, base);
      const why = parties.get(actor.userId);
      if (why) {
        const rule = a.firstUploadedBy && actor.userId === a.firstUploadedBy ? 'SoD-CUL-4' : 'SoD-CUL-2';
        return segregate(
          rule,
          actor.userId === a.uploadedBy
            ? 'Hai caricato tu questi risultati: li pubblica un’altra persona.'
            : actor.userId === a.firstUploadedBy
              ? 'Hai caricato tu la prima versione: la sostituzione la pubblica un’altra persona.'
              : 'Chi ha caricato i risultati è legato a te per origine (ti ha creato, invitato o nominato, o l’hai fatto tu): li pubblica un’altra persona.',
        );
      }
      return ok('Pubblica risultati caricati da un’altra persona');
    }
    case 'survey_import.request':
      return actor.role === 'caio' || actor.role === 'hr' ? ok('Chiede di accendere il caricamento dei risultati') : forbid('L’accensione del caricamento la chiedono il CAIO o HR');
    case 'survey_import.confirm': {
      if (!a.isDpo) return forbid('Il caricamento dei risultati lo valida il DPO designato');
      const parties = await withOrigins(db, tenantId, new Map([[a.requestedBy, 'ha chiesto di accendere il caricamento']]));
      if (parties.has(actor.userId)) {
        return segregate('SoD-CUL-5', actor.userId === a.requestedBy ? 'Hai chiesto tu di accendere il caricamento: lo valida un’altra persona.' : 'Chi ha chiesto di accendere il caricamento è legato a te per origine: lo valida un’altra persona.');
      }
      return ok('Il DPO valida il caricamento dei risultati');
    }
    case 'survey_import.disable':
      return a.isDpo || ['caio', 'hr', 'compliance'].includes(actor.role) ? ok('Spegnere riduce i dati raccolti: non serve una seconda persona') : forbid('Spengono il caricamento il CAIO, HR, Compliance o il DPO');
    case 'settings.read':
      return a.isDpo || has(CULTURE_VIEW_ROLES) ? ok('Vede le impostazioni del presidio') : forbid('Le impostazioni di «Cultura e adesione» le vedono CAIO, HR, Compliance, auditor, vertice e DPO');
    case 'overview.read':
      return has(CULTURE_VIEW_ROLES) ? ok('Vede i risultati aggregati') : forbid('I risultati per area li vedono CAIO, HR, Compliance, auditor e vertice', { roles: CULTURE_VIEW_ROLES });
  }
}

/**
 * Chi controlla un'esperienza: A CASO tra le persone attive di HR, Compliance o CAIO che non sono parti (l'autore e chi
 * deriva da lui, già espansi da chi chiama con `withOrigins`). Il caso evita che dall'assegnazione si risalga all'ordine
 * d'invio. Se nessuno è ammesso: `pickDecider` dice che cosa manca (il suo `why` nomina gli esclusi: mai salvarlo).
 */
export async function pickCultureChecker(db: Executor, tenantId: string, parties: Parties): Promise<DeciderPick> {
  const people = await rowsOf<PersonLite>(db, sql`select id, name, role, active from users where tenant_id = ${tenantId} and active and role in ('hr', 'compliance', 'caio') order by id`);
  const free = people.filter((u) => !parties.has(u.id));
  if (!free.length) return pickDecider(db, tenantId, { roles: CULTURE_CHECKER_ROLES, parties, need: 'una persona di HR, Compliance o un CAIO che non abbia scritto l’esperienza' });
  const { randomInt } = await import('node:crypto');
  return { userId: free[randomInt(free.length)].id, mode: 'ordinary', boardFallback: false, need: null, why: null };
}

/** Chi pubblica i risultati: il CAIO, poi Compliance; mai chi ha caricato (né la prima versione) né chi deriva da loro. */
export async function pickSurveyPublisher(db: Executor, tenantId: string, o: { uploadedBy: string; firstUploadedBy: string | null }): Promise<DeciderPick> {
  const base = new Map<string, string>([[o.uploadedBy, 'ha caricato i risultati']]);
  if (o.firstUploadedBy && !base.has(o.firstUploadedBy)) base.set(o.firstUploadedBy, 'ha caricato la prima versione');
  return pickDecider(db, tenantId, { roles: CULTURE_PUBLISHER_ROLES, parties: await withOrigins(db, tenantId, base) });
}
