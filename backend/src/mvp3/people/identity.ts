/**
 * Identità delle persone (docs/analisi/10-mvp3/10-identita-delle-persone.md).
 *
 * La regola: nessuno qualifica sé stesso. «Chi è la persona» si chiarisce PRIMA di ogni verifica (collegata a un utente,
 * oppure dichiarata non utente) e poi non cambia: se è sbagliata o contestata, la persona si chiude e se ne crea una nuova.
 * Il confronto dei nomi (ordine, maiuscole, accenti, punteggiatura, omoglifi, refusi, diminutivi) è solo un aiuto: aggiunge
 * gli utenti dal nome simile agli esclusi, senza pretesa di completezza.
 */
import { and, eq } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { personLinkProposals, type persons } from '../schema.js';

/**
 * Caratteri confondibili (omoglifi) cirillici e greci → lettera latina che sembrano (T-135: «Grеco» con la «е» cirillica).
 * Elenco ridotto alle lettere che in minuscolo hanno un aspetto latino; senza pretesa di completezza.
 */
const CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', з: '3', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  ѕ: 's', ԁ: 'd', ӏ: 'l', ԛ: 'q', ԝ: 'w', ү: 'y', һ: 'h', ɡ: 'g', ı: 'i',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y', ϲ: 'c', ϳ: 'j',
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'g');

export function nameTokens(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(CONFUSABLE_RE, (ch) => CONFUSABLES[ch] ?? ch)
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .sort();
}

/** Stesso nome: stesse parole, in qualunque ordine e scrittura. */
export function sameName(a: string, b: string): boolean {
  const x = nameTokens(a).join(' ');
  return x.length > 0 && x === nameTokens(b).join(' ');
}

/**
 * Nome simile (da segnalare a HR): stesso nome; oppure almeno due parole in comune; oppure una parola in comune di
 * almeno 3 lettere e le altre compatibili come iniziali («G. Moretti», «Moretti G.») o assenti da una delle due parti.
 */
export function similarName(a: string, b: string): boolean {
  const A = nameTokens(a);
  const B = nameTokens(b);
  if (!A.length || !B.length) return false;
  if (A.join(' ') === B.join(' ')) return true;
  // abbinamento parola per parola con tolleranza (refusi, diminutivi), ogni parola usata una volta
  const usedB = new Set<number>();
  const restA: string[] = [];
  let matches = 0;
  let strong = false;
  for (const t of A) {
    const j = B.findIndex((u, i) => !usedB.has(i) && tokensMatch(t, u));
    if (j >= 0) {
      usedB.add(j);
      matches++;
      if (t.length >= 3 && B[j].length >= 3) strong = true;
    } else restA.push(t);
  }
  const restB = B.filter((_, i) => !usedB.has(i));
  if (matches >= 2) return true;
  if (matches === 0 || !strong) return false;
  if (!restA.length || !restB.length) return true;
  const [short, long] = restA.length <= restB.length ? [restA, restB] : [restB, restA];
  return short.every((t) => long.some((u) => (t.length === 1 || u.length === 1) && t[0] === u[0]));
}

/**
 * Due parole «corrispondono» (solo come aiuto all'avviso, T-127): uguali; oppure, da 4 lettere in su, con una sola
 * lettera di differenza (sostituita, aggiunta o tolta: «Grecco»/«Greco»); oppure con le prime 4 lettere uguali
 * (diminutivi e varianti: «Paolino»/«Paolo»). Non pretende completezza: la difesa è la regola strutturale.
 */
export function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  if (a.slice(0, 4) === b.slice(0, 4)) return true;
  return editDistanceAtMostOne(a, b);
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}


type PersonRow = typeof persons.$inferSelect;

/** Utenti attivi del tenant con nome uguale (`same`) o simile a quello indicato. */
export async function usersWithSimilarName(db: Executor, tenantId: string, displayName: string) {
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.active, true)));
  return rows
    .filter((u) => similarName(u.name, displayName))
    .map((u) => ({ ...u, same: sameName(u.name, displayName) }))
    .sort((a, b) => Number(b.same) - Number(a.same) || a.id.localeCompare(b.id));
}

export type IdentityState = 'linked' | 'declared' | 'pending_link' | 'unresolved' | 'contested' | 'closed';

/** Stato attuale dell'identità di una persona. */
export async function identityOf(db: Executor, tenantId: string, person: PersonRow): Promise<{ state: IdentityState; pendingUserId: string | null }> {
  if (person.closedReason) return { state: 'closed', pendingUserId: null };
  // contestata dall'utente collegato: in attesa della decisione di una seconda persona
  if (person.contestedAt) return { state: 'contested', pendingUserId: null };
  if (person.userId) return { state: 'linked', pendingUserId: null };
  if (person.identityClearedAt) return { state: 'declared', pendingUserId: null };
  const [pending] = await db
    .select({ userId: personLinkProposals.userId })
    .from(personLinkProposals)
    .where(and(eq(personLinkProposals.tenantId, tenantId), eq(personLinkProposals.personId, person.id), eq(personLinkProposals.status, 'pending'), eq(personLinkProposals.mode, 'proposal')));
  return pending ? { state: 'pending_link', pendingUserId: pending.userId } : { state: 'unresolved', pendingUserId: null };
}

/**
 * Chi è, o potrebbe essere, la persona ADESSO: utente collegato, coincidenza registrata, utente con una proposta di
 * collegamento aperta, utenti dal nome uguale o simile. Nessuno di questi conduce, registra, conferma o concede.
 */
export async function personIdentityUsers(db: Executor, tenantId: string, person: PersonRow): Promise<string[]> {
  const ids = new Set<string>();
  if (person.userId) ids.add(person.userId);
  if (person.possibleUserId) ids.add(person.possibleUserId);
  const pending = await db
    .select({ userId: personLinkProposals.userId })
    .from(personLinkProposals)
    .where(and(eq(personLinkProposals.tenantId, tenantId), eq(personLinkProposals.personId, person.id), eq(personLinkProposals.status, 'pending')));
  for (const p of pending) ids.add(p.userId);
  for (const u of await usersWithSimilarName(db, tenantId, person.displayName)) ids.add(u.id);
  return [...ids];
}