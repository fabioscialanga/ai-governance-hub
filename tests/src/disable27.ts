/**
 * Giro 27: chi governa o amministra non si disattiva più da soli. `POST /users/:id/disable` chiude subito sessioni e
 * dispositivi della persona e apre una proposta `disable` (202) che vale con la conferma di una seconda persona libera,
 * oppure, senza nessun'altra persona con titolo, dopo 72 ore di attesa.
 *
 * Nel seme l'unico amministratore è Franco e l'unico membro del vertice è Roberto: una disattivazione di Roberto chiesta
 * da Franco non ha chi la confermi e vale solo dopo 72 ore. La suite non viaggia nel tempo, quindi i test il cui scenario
 * è «vertice disattivato» non raggiungono più la condizione di partenza.
 *
 * Questo aiuto prova la regola nuova (202, `kind: 'disable'`, sessioni chiuse, NON disattivato) e poi ANNULLA la
 * proposta, così il test successivo non trova una proposta in attesa (nella suite nera del giro 27 la proposta restava e i
 * file seguenti fallivano con 409 ROLE_PROPOSAL_PENDING). Restituisce il motivo del salto, d'ambiente.
 */
import { expect } from 'vitest';
import { DEMO_PASSWORD, EMAIL, freshCode, isSession, passwordLogin, raw, sessionCookieOf, sessionOf, type Raw } from './v19.js';

export const SKIP_72H = 'richiede AGH_TIME_TRAVEL: dal giro 27 la disattivazione del vertice vale con una seconda persona libera (nel seme non c’è) o dopo 72 ore di attesa';

type Sess = { cookie: string; csrf: string };

/** Disattiva una persona di governo se la regola lo consente subito; altrimenti verifica la proposta, la annulla e torna il motivo del salto. */
export async function disableGovernanceOrSkip(s: Sess, userId: string): Promise<{ disabled: true } | { disabled: false; skip: string }> {
  const dis = await raw('POST', `/users/${userId}/disable`, { cookie: s.cookie, csrf: s.csrf, json: { acknowledgeUncovered: true } });
  if (dis.status === 204) return { disabled: true };
  expect(dis.status, `disattivazione: ${dis.status} ${JSON.stringify(dis.body?.error ?? {}).slice(0, 200)}`).toBe(202);
  const p = dis.body?.proposal;
  expect({ kind: p?.kind, status: p?.status }, 'giro 27: proposta di disattivazione in attesa').toEqual({ kind: 'disable', status: 'pending' });
  const can = await raw('POST', `/role-proposals/${p.id}/cancel`, { cookie: s.cookie, csrf: s.csrf, json: { rationale: '[SEC-TEST] annullo: la suite non aspetta 72 ore.' } });
  expect(can.status, `annullamento della proposta: ${can.status}`).toBe(200);
  return { disabled: false, skip: SKIP_72H };
}

/**
 * Roberto (vertice) conferma una proposta: per confermare serve il secondo fattore (giro 20), che si accende qui e si
 * spegne alla fine (altri file accedono come Roberto con la sola password).
 */
export async function confirmAsRoberto(proposalId: string, rationale = '[SEC-TEST] confermo.'): Promise<Raw> {
  const s0 = await passwordLogin(EMAIL.roberto, DEMO_PASSWORD);
  if (!isSession(s0)) throw new Error(`accesso di Roberto non riuscito: ${s0.failed.status}`);
  const su = await raw('POST', '/auth/mfa/setup', { cookie: s0.cookie, csrf: s0.csrf, json: {} });
  const secret = su.body?.secret as string;
  const en = await raw('POST', '/auth/mfa/enable', { cookie: s0.cookie, csrf: s0.csrf, json: { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD } });
  const c = sessionCookieOf(en);
  const rob = c ? await sessionOf(c) : s0;
  try {
    return await raw('POST', `/role-proposals/${proposalId}/confirm`, { cookie: rob.cookie, csrf: rob.csrf, json: { rationale } });
  } finally {
    await raw('POST', '/auth/mfa/disable', { cookie: rob.cookie, csrf: rob.csrf, json: { password: DEMO_PASSWORD, code: (await freshCode(secret)).code } });
  }
}

/**
 * Pulizia dei test (giro 27): le persone di governo create da un test non si disattivano più da soli. Si chiede la
 * disattivazione e, se resta in attesa, la conferma chi è indicato (di solito Roberto con il secondo fattore acceso).
 * Senza pulizia restano CAIO o Compliance attivi che ricevono le attività dei file seguenti (es. il triage di v10).
 */
export async function disableForCleanup(by: Sess, userId: string, confirmer?: Sess | null): Promise<string> {
  const d = await raw('POST', `/users/${userId}/disable`, { cookie: by.cookie, csrf: by.csrf, json: { rationale: '[SEC-TEST] fine della prova.', acknowledgeUncovered: true } });
  if (d.status !== 202 || !d.body?.proposal?.id) return String(d.status);
  if (!confirmer) return '202:senza chi conferma';
  const c = await raw('POST', `/role-proposals/${d.body.proposal.id}/confirm`, { cookie: confirmer.cookie, csrf: confirmer.csrf, json: { rationale: '[SEC-TEST] fine della prova.' } });
  if (c.status !== 200) await raw('POST', `/role-proposals/${d.body.proposal.id}/cancel`, { cookie: by.cookie, csrf: by.csrf, json: { rationale: '[SEC-TEST] fine della prova.' } });
  return `202→${c.status}`;
}
