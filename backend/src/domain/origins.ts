/**
 * Giro 20 (T-215, T-216, T-218) — ORIGINI DI UN ACCOUNT, punto unico.
 *
 * Principio: chi ha messo le mani sulle credenziali o sul ruolo di un account è una sua «origine». La regola è
 * SIMMETRICA (giro 21, T-221): un account non conferma, non verifica e non decide mai su ciò in cui una sua origine
 * (diretta o a catena) è parte in causa o proponente, e l'origine non decide su ciò in cui la sua «creatura» (diretta o
 * a catena) è parte in causa o proponente.
 * - Contano come origine (tabella `account_origins`, sola aggiunta, scritta solo dalla funzione del database
 *   `agh_record_origin`): creazione, invito, collegamento di reimpostazione, azzeramento del secondo fattore, nomina a
 *   un ruolo (chi la propone), concessione del flag di amministratore (chi la propone), collegamento consegnato a chi
 *   conferma, recupero dopo l'attesa senza seconda persona. NON conta la sola conferma di una nomina.
 * - Ogni anello vale `ROLE_INHERIT_MONTHS` mesi (12) dalla sua data, e sempre per le decisioni aperte prima di lui.
 * - Chiusura transitiva senza limite di profondità, con guardia dei cicli (un account non torna mai nel cammino).
 * - Le nomine registrate prima del giro 20 (`role_appointments`, migrazione 0038) contano con chi le ha proposte
 *   (`appointed_by[1]`): è un dato registrato, non ricostruito. Le origini delle persone esistenti prima di 0039 NON
 *   sono ricostruite (nessun dato inventato).
 * Le funzioni qui sono pure (salvo `loadOriginEdges`): le usano i costruttori delle parti in causa di `policy.ts`
 * (`withInheritedParties`) e il mondo delle verifiche (`verifiedPartiesOf`), così ogni scelta e ogni controllo passano
 * dalla stessa chiusura (test `origins.test.ts`, scansione degli atti).
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { isStrictAccess } from './strict-access.js';

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
/** Mesi di validità di ogni anello (anche `ROLE_INHERIT_MONTHS` in role-governance: stessa variabile). */
export const ORIGIN_MONTHS = num(process.env.ROLE_INHERIT_MONTHS, 12);

export type OriginKind = 'create' | 'invite' | 'credential_reset' | 'mfa_reset' | 'appointment' | 'admin_grant' | 'link_delivered' | 'recovery_after_wait' | 'console_same_hand';
export const ORIGIN_KINDS: readonly OriginKind[] = ['create', 'invite', 'credential_reset', 'mfa_reset', 'appointment', 'admin_grant', 'link_delivered', 'recovery_after_wait', 'console_same_hand'];
export type OriginEdge = { userId: string; originId: string; at: Date; kind: OriginKind | string };

const KIND_TEXT: Record<string, string> = {
  create: 'è stato creato da',
  invite: 'ha ricevuto l’invito da',
  credential_reset: 'ha avuto le credenziali reimpostate da',
  mfa_reset: 'ha avuto il secondo fattore azzerato da',
  appointment: 'è stato nominato su proposta di',
  admin_grant: 'ha ricevuto l’amministrazione degli accessi su proposta di',
  link_delivered: 'ha ricevuto il collegamento di accesso tramite',
  recovery_after_wait: 'ha recuperato l’accesso, dopo l’attesa, tramite',
  // giro 30 (R28-5): vertice creato dalla console insieme al primo amministratore: stessa mano di chi ha installato
  console_same_hand: 'è stato creato dalla console insieme a',
};
export const originKindText = (k: string) => KIND_TEXT[k] ?? 'deriva da';

/** Tutti gli anelli dell'organizzazione (account_origins + nomine registrate in role_appointments). */
export async function loadOriginEdges(db: Executor, tenantId: string, o: { forConfirm?: boolean } = {}): Promise<OriginEdge[]> {
  // giro 26 (T-234 b): per chi può CONFERMARE le nomine non conta il collegamento di consegna dato a chi conferma
  // dopo un azzeramento (`link_delivered`, rif. `handover:`); per le decisioni conta sempre
  const skipHandover = !!o.forConfirm;
  // giro 29: con il governo rigoroso degli accessi SPENTO le origini restano scritte (storia) ma non limitano nessuno
  if (!(await isStrictAccess(db, tenantId))) return [];
  const r = await db.execute(sql`
    select user_id as "userId", origin_user_id as "originId", created_at as "at", kind from account_origins where tenant_id = ${tenantId}
      and not (${skipHandover} and kind = 'link_delivered' and coalesce(ref, '') like 'handover:%')
    union all
    select user_id, appointed_by[1], appointed_at, 'appointment' from role_appointments
     where tenant_id = ${tenantId} and via in ('two_person', 'waiting_period') and cardinality(appointed_by) > 0 and appointed_by[1] <> user_id`);
  return countingEdges((r.rows as { userId: string; originId: string; at: Date | string; kind: string }[]).map((x) => ({ ...x, at: new Date(x.at) })));
}

/** Giro 22 (T-228): finestra in cui un azzeramento del secondo fattore, seguito da un atto che dà il controllo, conta. */
export const MFA_RESET_FOLLOW_HOURS = 72;
/** Anelli che da soli non fanno origine (restano nel database come storia): oggi il solo azzeramento del secondo fattore. */
export const NON_COUNTING_KINDS: readonly string[] = ['mfa_reset'];

/**
 * Giro 22 (T-228): è origine solo chi ha compiuto un atto che può dargli il controllo dell'account o del ruolo
 * (collegamento tornato a lui, creazione, nomina o cambio di ruolo, amministrazione). L'azzeramento del solo secondo
 * fattore non lo dà (la password resta della persona): l'anello `mfa_reset` conta solo se entro 72 ore lo STESSO attore
 * compie sulla stessa persona un atto che conta; allora vale dalla data dell'azzeramento. Le righe non si cancellano.
 */
export function countingEdges(edges: OriginEdge[]): OriginEdge[] {
  const win = MFA_RESET_FOLLOW_HOURS * 3_600_000;
  return edges.filter((e) => {
    if (!NON_COUNTING_KINDS.includes(String(e.kind))) return true;
    const t = e.at.getTime();
    return edges.some((o) => !NON_COUNTING_KINDS.includes(String(o.kind)) && o.userId === e.userId && o.originId === e.originId && o.at.getTime() >= t && o.at.getTime() - t <= win);
  });
}

/** L'anello vale ancora: entro `ORIGIN_MONTHS` mesi, o nato dopo l'apertura della decisione. */
export function edgeAlive(e: OriginEdge, at: Date, openedAt?: Date | null): boolean {
  const limit = new Date(e.at);
  limit.setMonth(limit.getMonth() + ORIGIN_MONTHS);
  return at.getTime() < limit.getTime() || (!!openedAt && openedAt.getTime() < e.at.getTime());
}

export type Descent = { userId: string; root: string; path: string[]; kinds: string[]; firstAt: Date; onlyForOpen: boolean };

/**
 * Discendenti (per origine, a catena) delle radici date: per ognuno il cammino più corto dalla radice. Visita in
 * ampiezza: un account già raggiunto non si rivisita (guardia dei cicli), profondità senza limite.
 * `direction: 'up'` percorre gli anelli al contrario: le ORIGINI (a catena) delle radici, con lo stesso cammino.
 */
export function descendants(edges: OriginEdge[], roots: Iterable<string>, at: Date, openedAt?: Date | null, direction: 'down' | 'up' = 'down'): Map<string, Descent> {
  const from = (e: OriginEdge) => (direction === 'down' ? e.originId : e.userId);
  const to = (e: OriginEdge) => (direction === 'down' ? e.userId : e.originId);
  const byFrom = new Map<string, OriginEdge[]>();
  for (const e of edges) {
    if (!e.originId || e.originId === e.userId || !edgeAlive(e, at, openedAt)) continue;
    const l = byFrom.get(from(e)) ?? [];
    l.push(e);
    byFrom.set(from(e), l);
  }
  const out = new Map<string, Descent>();
  const rootSet = new Set(roots);
  let frontier: Descent[] = [...rootSet].map((r) => ({ userId: r, root: r, path: [r], kinds: [], firstAt: at, onlyForOpen: false }));
  const seen = new Set(rootSet);
  while (frontier.length) {
    const next: Descent[] = [];
    for (const d of frontier) {
      for (const e of (byFrom.get(d.userId) ?? []).sort((a, b) => a.at.getTime() - b.at.getTime())) {
        const u = to(e);
        if (seen.has(u)) continue;
        seen.add(u);
        const x: Descent = {
          userId: u, root: d.root, path: [...d.path, u], kinds: [...d.kinds, e.kind], firstAt: d.path.length === 1 ? e.at : d.firstAt,
          onlyForOpen: d.onlyForOpen || !edgeAlive(e, at),
        };
        out.set(u, x);
        next.push(x);
      }
    }
    frontier = next;
  }
  return out;
}

/** Origini (a catena) di un account: chi, risalendo, ha messo le mani sulle sue credenziali o sul suo ruolo. */
export function ancestors(edges: OriginEdge[], userId: string, at: Date): Set<string> {
  const byUser = new Map<string, OriginEdge[]>();
  for (const e of edges) {
    if (!e.originId || e.originId === e.userId || !edgeAlive(e, at)) continue;
    const l = byUser.get(e.userId) ?? [];
    l.push(e);
    byUser.set(e.userId, l);
  }
  const out = new Set<string>();
  let frontier = [userId];
  while (frontier.length) {
    const next: string[] = [];
    for (const u of frontier) for (const e of byUser.get(u) ?? []) if (e.originId !== userId && !out.has(e.originId)) { out.add(e.originId); next.push(e.originId); }
    frontier = next;
  }
  return out;
}

/**
 * Due account sono legati per origine (in un verso o nell'altro): l'uno è origine, a catena, dell'altro.
 * Usato per chi conferma una proposta: mai legato a chi propone o alla persona interessata.
 */
export function linkedByOrigin(edges: OriginEdge[], a: string, b: string, at: Date): boolean {
  return ancestors(edges, a, at).has(b) || ancestors(edges, b, at).has(a);
}

const fmtDay = (d: Date) => d.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric' });

/** Motivo leggibile: «è stato creato da Aaron Abate il 9 dicembre 2026, a sua volta derivato da Franco …, che è …». */
export function descentReason(d: Descent, name: (id: string) => string, rootWhy: string): string {
  const parent = d.path[d.path.length - 2];
  const kind = d.kinds[d.kinds.length - 1];
  const chain = d.path.length > 2 ? `, a sua volta derivato (catena di ${d.path.length - 1} anelli: ${d.path.map(name).join(' → ')}) da ${name(d.root)}` : '';
  return `${originKindText(kind)} ${name(parent)}${chain}, che ${rootWhy}${d.onlyForOpen ? ' (decisione già aperta quando è nato il legame)' : ''}`;
}

/** Motivo leggibile per un'ORIGINE di una parte: «è origine di Ottavia (l’ha creata), che ha preparato la relazione». */
export function ancestryReason(d: Descent, name: (id: string) => string, rootWhy: string): string {
  const chain = d.path.length > 2 ? ` (catena di ${d.path.length - 1} anelli: ${[...d.path].reverse().map(name).join(' → ')})` : '';
  return `è origine di ${name(d.root)}${chain}: chi ha creato, invitato o nominato una parte in causa non decide sulle sue cose, che ${rootWhy}${d.onlyForOpen ? ' (decisione già aperta quando è nato il legame)' : ''}`;
}

/**
 * Espande le parti in causa per origine, nei DUE versi (regola simmetrica, giro 21 T-221): i discendenti delle parti
 * (chi una parte ha creato, invitato o nominato, a catena) e le loro origini (chi ha creato, invitato o nominato una
 * parte, a catena). Ogni anello vale `ORIGIN_MONTHS` mesi. La mappa data non cambia.
 */
export function expandWithEdges(edges: OriginEdge[], base: Map<string, string>, at: Date, openedAt: Date | null | undefined, name: (id: string) => string): Map<string, string> {
  if (!base.size || !edges.length) return base;
  const out = new Map(base);
  for (const d of descendants(edges, base.keys(), at, openedAt).values()) {
    if (!out.has(d.userId)) out.set(d.userId, descentReason(d, name, base.get(d.root)!));
  }
  for (const d of descendants(edges, base.keys(), at, openedAt, 'up').values()) {
    if (!out.has(d.userId)) out.set(d.userId, ancestryReason(d, name, base.get(d.root)!));
  }
  return out;
}

/** Come `expandWithEdges` per un insieme (mondo delle verifiche, nessun motivo): discendenti e origini. */
export function expandSetWithEdges(edges: OriginEdge[] | undefined, base: Set<string>, at: Date): Set<string> {
  if (!base.size || !edges?.length) return base;
  const out = new Set(base);
  for (const id of descendants(edges, base, at).keys()) out.add(id);
  for (const id of descendants(edges, base, at, null, 'up').keys()) out.add(id);
  return out;
}
