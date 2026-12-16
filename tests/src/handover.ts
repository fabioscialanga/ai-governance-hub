/**
 * Giro 25 (T-232): alla promozione a un ruolo di governo o ad amministratore di una persona le cui credenziali sono
 * passate da altri, il server azzera password, secondo fattore e sessioni, e il collegamento nuovo va a chi conferma
 * (`credentialHandover.link` nella risposta della conferma), mai a chi propone.
 *
 * Giro 27 (T-235): consegna a CONOSCENZA DIVISA. Il collegamento da solo non apre più nulla: serve anche il codice di
 * attivazione, che legge UNA volta chi ha proposto (`POST /role-proposals/:id/activation-code`).
 *
 * I test che dopo una promozione entrano come la persona usano questo aiuto, che NON indebolisce la prova. Nell'ordine:
 * 1. la vecchia strada è chiusa (la password di prima non apre, la sessione di prima non vale);
 * 2. il solo collegamento NON basta (400 ACTIVATION_CODE_REQUIRED, e un codice inventato 400 ACTIVATION_CODE_INVALID);
 * 3. chi conferma (che ha il collegamento) non legge il codice (404);
 * 4. chi ha proposto legge il codice una volta; una seconda lettura → 409 ACTIVATION_CODE_ALREADY_SHOWN;
 * 5. collegamento + codice: la persona entra.
 */
import { expect } from 'vitest';
import { raw, type Raw, type Session } from './v19.js';

export const PW_HANDOVER = 'Consegnata-Di-Persona-2026!';

export async function takeHandover(
  cf: Raw,
  o: {
    email: string; oldPw: string; login: (email: string, pw: string) => Promise<Session | null>;
    /** chi ha proposto: legge il codice di attivazione */
    proposer: Session;
    /** chi ha confermato (ha il collegamento): non deve poter leggere il codice */
    confirmer?: Session;
    oldSession?: Session | null; newPw?: string;
  },
): Promise<Session> {
  expect(cf.status, `conferma: ${cf.status} ${JSON.stringify(cf.body?.error ?? {}).slice(0, 200)}`).toBe(200);
  const h = cf.body?.credentialHandover;
  expect({ reset: h?.reset, deliveredTo: h?.deliveredTo, link: !!h?.link, codeVia: h?.activationCode?.via ?? null },
    'credenziali azzerate, collegamento a chi conferma, codice a chi ha proposto').toEqual({ reset: true, deliveredTo: 'confirmer', link: true, codeVia: 'proposer' });
  const proposalId = String(cf.body?.proposal?.id ?? '');
  expect(proposalId, 'id della proposta nella risposta della conferma').toBeTruthy();
  // 1. la vecchia strada è chiusa: password di chi l'aveva creata e sessione già aperta
  expect(await o.login(o.email, o.oldPw), 'la password scelta da chi propone non deve aprire l’account dopo la promozione').toBeNull();
  if (o.oldSession) expect((await raw('GET', '/me', { cookie: o.oldSession.cookie })).status, 'la sessione aperta prima della promozione non vale più').toBe(401);
  const token = String(h.link).split('/').pop()!;
  const newPw = o.newPw ?? PW_HANDOVER;
  // 2. il collegamento da solo non basta
  const info = await raw('GET', `/auth/password/token/${token}`);
  expect(info.body?.activationCode?.required, 'il collegamento dichiara che serve il codice di attivazione').toBe(true);
  const alone = await raw('POST', '/auth/password/reset', { json: { token, newPassword: newPw } });
  expect(`${alone.status}:${alone.body?.error?.code}`, 'il solo collegamento non apre l’account').toBe('400:ACTIVATION_CODE_REQUIRED');
  // 3. chi conferma non legge il codice
  if (o.confirmer) {
    const peek = await raw('POST', `/role-proposals/${proposalId}/activation-code`, { cookie: o.confirmer.cookie, csrf: o.confirmer.csrf, json: {} });
    expect(peek.status, 'chi conferma (ha il collegamento) non deve leggere il codice').toBe(404);
  }
  // 4. chi ha proposto legge il codice, una volta sola
  const rc = await raw('POST', `/role-proposals/${proposalId}/activation-code`, { cookie: o.proposer.cookie, csrf: o.proposer.csrf, json: {} });
  expect(rc.status, `lettura del codice da chi ha proposto: ${JSON.stringify(rc.body?.error ?? {}).slice(0, 200)}`).toBe(200);
  const code = String(rc.body?.code ?? '');
  expect(code, 'codice di attivazione nel formato XXXX-XXXX-XXXX').toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const again = await raw('POST', `/role-proposals/${proposalId}/activation-code`, { cookie: o.proposer.cookie, csrf: o.proposer.csrf, json: {} });
  expect(`${again.status}:${again.body?.error?.code}`, 'il codice si legge una volta sola').toBe('409:ACTIVATION_CODE_ALREADY_SHOWN');
  // 5. collegamento + codice: la persona entra
  const r = await raw('POST', '/auth/password/reset', { json: { token, newPassword: newPw, activationCode: code } });
  expect(r.status, `collegamento + codice: ${r.status} ${JSON.stringify(r.body?.error ?? {}).slice(0, 200)}`).toBe(204);
  const s = await o.login(o.email, newPw);
  expect(s, 'con collegamento e codice la persona entra').toBeTruthy();
  return s!;
}
