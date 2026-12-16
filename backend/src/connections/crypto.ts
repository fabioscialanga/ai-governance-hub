/**
 * Collegamenti con altri sistemi — cifratura dell'indirizzo del canale (AES-256-GCM, cifratura autenticata).
 * La chiave sta fuori dal database (OUTBOUND_ENCRYPTION_KEY, connections/config.ts). Dati aggiuntivi autenticati:
 * versione della chiave, organizzazione e collegamento — un cifrato copiato su un altro collegamento o tenant non si
 * decifra. Il testo in chiaro vive solo in memoria, per la durata di un invio.
 */
import crypto from 'node:crypto';

export const connectionAad = (keyVersion: number, tenantId: string, connectionId: string) => `agh-connection:v${keyVersion}:${tenantId}:${connectionId}`;

export type SealedSecret = { ciphertext: Buffer; nonce: Buffer };

/** Cifra: `ciphertext` = testo cifrato seguito dall'etichetta di 16 byte; `nonce` casuale di 12 byte. */
export function sealDestination(key: Buffer, plaintext: string, aad: string): SealedSecret {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final(), c.getAuthTag()]);
  return { ciphertext: ct, nonce };
}

/** Decifra; lancia un errore generico (mai il contenuto) se la chiave, i dati aggiuntivi o il cifrato non tornano. */
export function openDestination(key: Buffer, s: SealedSecret, aad: string): string {
  if (!s.ciphertext || s.ciphertext.length < 17 || !s.nonce || s.nonce.length !== 12) throw new Error('indirizzo cifrato illeggibile');
  const tag = s.ciphertext.subarray(s.ciphertext.length - 16);
  const body = s.ciphertext.subarray(0, s.ciphertext.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, s.nonce);
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch {
    throw new Error('indirizzo cifrato illeggibile');
  }
}
