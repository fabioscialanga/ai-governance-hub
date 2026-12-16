/**
 * Giro 21 (T-222) — avvisi di SICUREZZA alla persona interessata quando qualcuno mette le mani sulle sue credenziali.
 * Difesa della persona contro chi ne prende l'account: l'avviso in piattaforma nasce SEMPRE; l'e-mail parte quando
 * l'invio è acceso, qualunque sia la preferenza (anche «niente»), perché gli eventi `auth.*` sono avvisi di sicurezza
 * (`email/templates.ts`, `isSecurityEvent`). Testi fissi: nessun testo scritto da altri, nessun collegamento d'accesso.
 */
import type { Executor } from '../db/client.js';
import { enqueueNotification } from './index.js';

export type CredentialNotice = 'mfa_reset' | 'password_changed' | 'password_reset';

const TEXT: Record<CredentialNotice, { event: string; title: string; body: string }> = {
  mfa_reset: {
    event: 'auth.mfa_reset',
    title: 'Il secondo fattore del tuo accesso è stato azzerato',
    body: 'Al prossimo accesso lo configuri di nuovo. Se non l’hai chiesto tu, avvisa subito chi amministra gli accessi o il vertice: l’operazione è nel registro.',
  },
  password_changed: {
    event: 'auth.password_changed',
    title: 'La password del tuo accesso è stata cambiata',
    body: 'Le altre sessioni sono state chiuse. Se non sei stato tu, avvisa subito chi amministra gli accessi: l’operazione è nel registro.',
  },
  password_reset: {
    event: 'auth.password_reset',
    title: 'La password del tuo accesso è stata reimpostata con un collegamento',
    body: 'Le sessioni aperte sono state chiuse. Se non sei stato tu, avvisa subito chi amministra gli accessi: l’operazione è nel registro.',
  },
};

/** Avviso urgente alla sola persona interessata (dentro la stessa transazione dell'operazione). */
export async function notifyCredentialChange(db: Executor, tenantId: string, userId: string, kind: CredentialNotice): Promise<void> {
  const t = TEXT[kind];
  await enqueueNotification(db, tenantId, { userIds: [userId], event: t.event, title: t.title, body: t.body, urgent: true, link: null });
}
