/**
 * Stato in memoria delle impostazioni dell'amministratore (contratto 0.34.0): la chiave dell'assistente del Wizard e la
 * posta in uscita, una per organizzazione. Come il server vero, il mock NON conserva mai il segreto: ricorda solo che
 * c'è (`organizationKey`, `passwordSet`). I valori scritti nel modulo non si leggono da nessuna rotta.
 */
import { onReset } from './data';

export interface KeyState {
  organizationKey: boolean;
  unreadable: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}
export interface MailState {
  saved: boolean;
  host: string | null;
  port: number | null;
  security: 'starttls' | 'tls' | null;
  username: string | null;
  from: string | null;
  replyTo: string | null;
  passwordSet: boolean;
  passwordUnreadable: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
  lastTest: { at: string; ok: boolean; error: string | null } | null;
}

export const mockAdminSettings = {
  /** Il server ha la chiave di cifratura della piattaforma (`OUTBOUND_ENCRYPTION_KEY`)? Con `false` i salvataggi danno 409. */
  canStore: true,
  /** C'è una chiave dell'assistente nel `.env` del server (la demo mostra così «acceso, chiave del server»)? */
  serverKey: true,
  /** C'è una posta del server (`SMTP_*`)? Solo con questa inviti e reimpostazioni partono per e-mail. */
  serverMail: false,
  /** Prove della posta ammesse ogni 10 minuti, per organizzazione. */
  testLimit: 3,
  allowedPorts: [25, 465, 587, 2525],
};

const keys = new Map<string, KeyState>();
const mails = new Map<string, MailState>();
export const testTimes = new Map<string, number[]>();

const emptyKey = (): KeyState => ({ organizationKey: false, unreadable: false, updatedAt: null, updatedBy: null });
const emptyMail = (): MailState => ({
  saved: false, host: null, port: null, security: null, username: null, from: null, replyTo: null,
  passwordSet: false, passwordUnreadable: false, updatedAt: null, updatedBy: null, lastTest: null,
});
export const keyState = (tenantId: string): KeyState => {
  let s = keys.get(tenantId);
  if (!s) keys.set(tenantId, (s = emptyKey()));
  return s;
};
export const mailState = (tenantId: string): MailState => {
  let s = mails.get(tenantId);
  if (!s) mails.set(tenantId, (s = emptyMail()));
  return s;
};
export const resetKey = (tenantId: string) => keys.set(tenantId, emptyKey());
export const resetMail = (tenantId: string) => mails.set(tenantId, emptyMail());

type Source = 'organization' | 'server' | 'none';
export function keySource(tenantId: string): Source {
  const k = keyState(tenantId);
  if (k.organizationKey && !k.unreadable) return 'organization';
  return mockAdminSettings.serverKey ? 'server' : 'none';
}
export function mailSource(tenantId: string): Source {
  const m = mailState(tenantId);
  if (m.saved && !m.passwordUnreadable) return 'organization';
  return mockAdminSettings.serverMail ? 'server' : 'none';
}

function reset() {
  keys.clear();
  mails.clear();
  testTimes.clear();
  mockAdminSettings.canStore = true;
  mockAdminSettings.serverKey = true;
  mockAdminSettings.serverMail = false;
  mockAdminSettings.testLimit = 3;
}
onReset.push(reset);
