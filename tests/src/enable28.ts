/**
 * Giro 28 (T-237): con il governo rigoroso degli accessi ACCESO (come nel seme di agh_sec) la riattivazione di chi
 * governa o amministra non vale più da sola. `POST /users/:id/enable` apre una proposta `enable` (202) che vale con la
 * conferma di una seconda persona libera; senza nessun'altra persona con titolo vale solo dopo 72 ore.
 *
 * I test che a fine prova riattivano una persona di governo (es. Elena, auditor) usano questo aiuto, che NON aggira la
 * regola. Nell'ordine:
 * 1. la persona di ruolo ordinario si riattiva subito (204), come prima;
 * 2. per chi governa: 202 con una proposta `enable` in attesa, e la persona resta disattivata;
 * 3. chi ha chiesto non conferma la propria proposta (403);
 * 4. conferma Roberto (vertice, seconda persona libera nel seme) con il secondo fattore: 200, la persona è di nuovo attiva.
 * Se Roberto non può confermare (è lui la persona da riattivare, oppure non è tra chi può confermare) l'aiuto lo dice nel
 * risultato: chi chiama decide se è un salto d'ambiente.
 *
 * Giro 30 (critica dei test, R28-6): l'aiuto NON lascia proposte aperte. Se la riattivazione resta in attesa o un passo
 * fallisce, la proposta si annulla (try/finally) e la persona resta disattivata, come prima della chiamata.
 */
import { expect } from 'vitest';
import { confirmAsRoberto } from './disable27.js';
import { ID, raw } from './v19.js';

type Sess = { cookie: string; csrf: string };
export type EnableOutcome =
  | { active: true; via: 'subito' | 'confermata' }
  | { active: false; via: 'in_attesa'; proposalId: string; why: string };

export async function enableConfirmed(s: Sess, userId: string, rationale = '[SEC-TEST] rientro a fine prova.'): Promise<EnableOutcome> {
  const en = await raw('POST', `/users/${userId}/enable`, { cookie: s.cookie, csrf: s.csrf, json: {} });
  if (en.status === 204) return { active: true, via: 'subito' };
  expect(en.status, `riattivazione: ${en.status} ${JSON.stringify(en.body?.error ?? {}).slice(0, 200)}`).toBe(202);
  const p = en.body?.proposal;
  let confirmed = false;
  try {
    expect({ kind: p?.kind, status: p?.status }, 'giro 28: proposta di riattivazione in attesa').toEqual({ kind: 'enable', status: 'pending' });
    const self = await raw('POST', `/role-proposals/${p.id}/confirm`, { cookie: s.cookie, csrf: s.csrf, json: { rationale } });
    expect(self.status, 'chi chiede la riattivazione non la conferma da solo').toBe(403);
    const confirmers: string[] = (p.confirmers ?? []).map((c: { id: string }) => c.id);
    if (userId === ID.roberto || !confirmers.includes(ID.roberto)) {
      return { active: false, via: 'in_attesa', proposalId: p.id, why: `nessuna seconda persona del seme può confermare (possono: ${confirmers.join(', ') || 'nessuno'}${p.releaseAt ? `; vale dal ${p.releaseAt}` : ''}); proposta annullata` };
    }
    const cf = await confirmAsRoberto(p.id, rationale);
    expect(cf.status, `conferma di Roberto: ${cf.status} ${JSON.stringify(cf.body?.error ?? {}).slice(0, 200)}`).toBe(200);
    confirmed = true;
    return { active: true, via: 'confermata' };
  } finally {
    // nessuna proposta resta aperta: se non è stata confermata, chi l'ha chiesta la annulla
    if (!confirmed && p?.id) await raw('POST', `/role-proposals/${p.id}/cancel`, { cookie: s.cookie, csrf: s.csrf, json: { rationale: '[SEC-TEST] annullata a fine prova: non confermata' } });
  }
}
