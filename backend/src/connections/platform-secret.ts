/**
 * Giro 33 — segreti per organizzazione salvati dall'area amministrativa (chiave dell'assistente del Wizard, password
 * della posta in uscita). Stesso meccanismo dei collegamenti (AES-256-GCM, connections/crypto.ts) e stessa chiave della
 * piattaforma (OUTBOUND_ENCRYPTION_KEY: `platformSealingKey`), da cui si deriva con HKDF una SOTTOCHIAVE per ogni uso:
 * un cifrato di un uso non si apre con la sottochiave di un altro. Dati aggiuntivi autenticati: uso, versione della
 * chiave e organizzazione (un cifrato copiato su un'altra organizzazione non si apre).
 * Senza chiave della piattaforma non si cifra: chi chiama risponde con un errore chiaro e NON salva in chiaro.
 */
import crypto from 'node:crypto';
import { platformSealingKey } from './config.js';
import { openDestination, sealDestination, type SealedSecret } from './crypto.js';

export type SecretPurpose = 'assistant-key' | 'mail-password';

const subkey = (base: Buffer, purpose: SecretPurpose) =>
  Buffer.from(crypto.hkdfSync('sha256', base, Buffer.alloc(0), Buffer.from(purpose === 'assistant-key' ? 'agh-wizard-assistant-key-v1' : 'agh-tenant-mail-password-v1'), 32));
const aad = (purpose: SecretPurpose, keyVersion: number, tenantId: string) => `agh-${purpose}:v${keyVersion}:${tenantId}`;

/** La piattaforma può cifrare? (false = in produzione manca OUTBOUND_ENCRYPTION_KEY) */
export const canSealPlatformSecrets = (): boolean => !!platformSealingKey();

/** Cifra; null se la chiave della piattaforma manca (chi chiama non deve salvare). */
export function sealPlatformSecret(purpose: SecretPurpose, tenantId: string, plaintext: string): (SealedSecret & { keyVersion: number }) | null {
  const k = platformSealingKey();
  if (!k) return null;
  return { ...sealDestination(subkey(k.key, purpose), plaintext, aad(purpose, k.keyVersion, tenantId)), keyVersion: k.keyVersion };
}

/** Decifra; null se la chiave manca, è di un'altra versione o il cifrato non torna (mai un errore con il contenuto). */
export function openPlatformSecret(purpose: SecretPurpose, tenantId: string, s: SealedSecret, keyVersion: number): string | null {
  const k = platformSealingKey();
  if (!k || k.keyVersion !== Number(keyVersion)) return null;
  try {
    return openDestination(subkey(k.key, purpose), s, aad(purpose, k.keyVersion, tenantId));
  } catch {
    return null;
  }
}
