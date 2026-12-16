/**
 * Firma post-quantistica (facoltativa) dell'impronta di testa del registro — ML-DSA (FIPS 204) di `node:crypto`.
 *
 * Verificato sulla versione installata (Node 24.15.0, OpenSSL 3.5.5): `crypto.generateKeyPairSync('ml-dsa-65')`,
 * `crypto.sign(null, …)` e `crypto.verify(null, …)` funzionano. Nessuna libreria esterna. Se il runtime non lo
 * supporta, i comandi lo dicono e non firmano (`pqSignSupport`).
 *
 * Regole:
 * - la chiave privata sta FUORI dal database e FUORI dal deposito: percorso in `AUDIT_HEAD_SIGNING_KEY`, file creato da
 *   `npm run audit:keygen` (mai sovrascritto, permessi del solo utente); i comandi rifiutano un file dentro il progetto;
 * - la chiave pubblica (`AUDIT_HEAD_PUBLIC_KEY`) serve a chi verifica e si può distribuire;
 * - senza chiave la firma è spenta: `audit:head` senza `--sign` funziona come prima.
 *
 * Il documento firmato porta il testo esatto dell'impronta di testa (`payload`, una riga JSON) e la firma di quei byte:
 * nessuna ricanonicalizzazione al momento della verifica.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PQ_SIGN_ALGS } from './hash-alg.js';

export { PQ_SIGN_ALGS };
export type PqSignAlg = (typeof PQ_SIGN_ALGS)[number];
export const DEFAULT_PQ_SIGN_ALG: PqSignAlg = 'ml-dsa-65';
export const SIGNED_HEAD_FORMAT = 'agh-chain-head-signed/1';

export type SignedHead = {
  format: typeof SIGNED_HEAD_FORMAT;
  /** testo esatto firmato: l'impronta di testa (`agh-chain-head/1`) in una riga JSON */
  payload: string;
  signature: { alg: PqSignAlg; keyId: string; value: string };
};

const here = path.dirname(fileURLToPath(import.meta.url));
/** Cartella del progetto (deposito): le chiavi non ci devono stare. */
export const PROJECT_ROOT = path.resolve(here, '../../..');

const support = new Map<string, { ok: boolean; reason: string | null }>();
/** Il runtime sa firmare con ML-DSA? (prova vera, una volta per processo e per algoritmo) */
export function pqSignSupport(alg: PqSignAlg = DEFAULT_PQ_SIGN_ALG): { ok: boolean; reason: string | null } {
  let s = support.get(alg);
  if (!s) {
    try {
      const k = crypto.generateKeyPairSync(alg as any);
      const sig = crypto.sign(null, Buffer.from('agh'), k.privateKey);
      s = crypto.verify(null, Buffer.from('agh'), k.publicKey, sig) ? { ok: true, reason: null } : { ok: false, reason: 'verifica di prova non riuscita' };
    } catch (e) {
      s = { ok: false, reason: `${alg} non disponibile in questo Node.js (${process.version}, OpenSSL ${process.versions.openssl}): ${(e as Error).message}` };
    }
    support.set(alg, s);
  }
  return s;
}

export const isPqSignAlg = (v: unknown): v is PqSignAlg => typeof v === 'string' && (PQ_SIGN_ALGS as readonly string[]).includes(v);

/** Il percorso cade dentro il progetto? (le chiavi non vanno mai nel deposito) */
export function insideProject(file: string, root = PROJECT_ROOT): boolean {
  const rel = path.relative(path.resolve(root).toLowerCase(), path.resolve(file).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Identificativo della chiave: sha256 della chiave pubblica (SPKI DER), in esadecimale. */
export function keyIdOf(publicKey: crypto.KeyObject): string {
  return crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

export function generateHeadKeys(alg: PqSignAlg = DEFAULT_PQ_SIGN_ALG): { privatePem: string; publicPem: string; keyId: string } {
  const s = pqSignSupport(alg);
  if (!s.ok) throw new Error(s.reason ?? `${alg} non disponibile`);
  const k = crypto.generateKeyPairSync(alg as any);
  return {
    privatePem: k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: k.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: keyIdOf(k.publicKey),
  };
}

/** Scrive un file di chiave: mai dentro il progetto, mai sopra un file esistente, permessi del solo utente. */
export async function writeKeyFile(file: string, content: string, root = PROJECT_ROOT): Promise<void> {
  if (insideProject(file, root)) throw new Error(`Il file della chiave non può stare dentro il progetto (${root}): scegli una cartella fuori dal deposito`);
  fs.writeFileSync(file, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const { restrictToCurrentUser } = await import('../auth/crypto.js');
  restrictToCurrentUser(file);
}

function readKeyFile(file: string, what: string, root = PROJECT_ROOT): string {
  if (insideProject(file, root)) throw new Error(`${what}: il file sta dentro il progetto (${root}); spostalo fuori dal deposito`);
  return fs.readFileSync(file, 'utf8');
}

function asPqKey(k: crypto.KeyObject, what: string): PqSignAlg {
  const t = k.asymmetricKeyType as string | undefined;
  if (!isPqSignAlg(t)) throw new Error(`${what}: serve una chiave ML-DSA (${PQ_SIGN_ALGS.join(', ')}), trovata «${t ?? 'sconosciuta'}»`);
  return t;
}

/** Firma il documento dell'impronta di testa con la chiave privata (PEM PKCS#8). */
export function signHead(doc: unknown, privatePem: string): SignedHead {
  const key = crypto.createPrivateKey(privatePem);
  const alg = asPqKey(key, 'Chiave privata');
  const payload = JSON.stringify(doc);
  const value = crypto.sign(null, Buffer.from(payload, 'utf8'), key).toString('base64');
  return { format: SIGNED_HEAD_FORMAT, payload, signature: { alg, keyId: keyIdOf(crypto.createPublicKey(key)), value } };
}

/** Controlla la firma con la chiave pubblica (PEM SPKI). Non lancia: dice perché non è valida. */
export function verifySignedHead(signed: unknown, publicPem: string): { ok: boolean; reason: string | null; document: any | null; alg: string | null; keyId: string | null } {
  const bad = (reason: string) => ({ ok: false, reason, document: null, alg: null, keyId: null });
  let pub: crypto.KeyObject;
  try {
    pub = crypto.createPublicKey(publicPem);
    asPqKey(pub, 'Chiave pubblica');
  } catch (e) {
    return bad((e as Error).message);
  }
  const s = signed as Partial<SignedHead> | null;
  if (!s || s.format !== SIGNED_HEAD_FORMAT || typeof s.payload !== 'string' || !s.signature || typeof s.signature.value !== 'string') return bad('documento firmato non riconosciuto');
  if (s.signature.alg !== pub.asymmetricKeyType) return bad(`algoritmo della firma (${String(s.signature.alg).slice(0, 20)}) diverso da quello della chiave pubblica (${pub.asymmetricKeyType})`);
  const keyId = keyIdOf(pub);
  if (s.signature.keyId !== keyId) return bad('la firma è stata fatta con un’altra chiave');
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.from(s.payload, 'utf8'), pub, Buffer.from(s.signature.value, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) return bad('firma non valida: il documento è stato cambiato o non è stato firmato con questa chiave');
  let document: any = null;
  try {
    document = JSON.parse(s.payload);
  } catch {
    return bad('contenuto firmato illeggibile');
  }
  return { ok: true, reason: null, document, alg: s.signature.alg, keyId };
}

/** Legge le chiavi dai percorsi delle variabili d'ambiente (null = firma spenta). */
export function signingKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const p = env.AUDIT_HEAD_SIGNING_KEY?.trim();
  return p ? readKeyFile(p, 'AUDIT_HEAD_SIGNING_KEY') : null;
}
export function publicKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const p = env.AUDIT_HEAD_PUBLIC_KEY?.trim();
  return p ? readKeyFile(p, 'AUDIT_HEAD_PUBLIC_KEY') : null;
}
