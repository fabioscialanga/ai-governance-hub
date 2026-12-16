/**
 * Agilità crittografica della catena delle impronte (migrazione 0044).
 *
 * Ogni riga di `audit_events` e `security_events` dice con quale algoritmo è calcolata la sua impronta (`hash_alg`).
 * L'algoritmo delle righe NUOVE è un parametro (`AUDIT_CHAIN_HASH`); quello delle righe già scritte non cambia mai:
 * la verifica ricalcola ogni riga con il SUO algoritmo, quindi una catena può essere «mista» (prima sha256, poi sha512)
 * senza ricalcolare né invalidare niente.
 *
 * Come arriva al database: il server (e i comandi che usano `createDb`) apre le connessioni con
 * `-c app.chain_hash=<algoritmo>`; il trigger lo legge con `current_setting('app.chain_hash', true)`. Senza il
 * parametro vale sha256 (comportamento di prima). Un valore fuori elenco fa fallire l'inserimento (mai un ripiego
 * silenzioso su un algoritmo diverso da quello dichiarato).
 *
 * Nessun algoritmo qui è «a prova di computer quantistico» per definizione: sono funzioni di hash con margine ampio
 * (vedi docs/sicurezza/08-crittografia-e-post-quantum.md).
 */
export const CHAIN_HASH_ALGS = ['sha256', 'sha384', 'sha512', 'sha3-256', 'sha3-512'] as const;
export type ChainHashAlg = (typeof CHAIN_HASH_ALGS)[number];
export const DEFAULT_CHAIN_HASH: ChainHashAlg = 'sha256';

/** Cifre esadecimali dell'impronta per algoritmo. */
export const CHAIN_HASH_HEX: Record<ChainHashAlg, number> = { sha256: 64, sha384: 96, sha512: 128, 'sha3-256': 64, 'sha3-512': 128 };

export const isChainHashAlg = (v: unknown): v is ChainHashAlg => typeof v === 'string' && (CHAIN_HASH_ALGS as readonly string[]).includes(v);

/** Valore di `AUDIT_CHAIN_HASH` (vuoto = predefinito). Un valore non ammesso è un errore, non un ripiego. */
export function parseChainHash(raw: string | undefined | null): ChainHashAlg {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return DEFAULT_CHAIN_HASH;
  if (!isChainHashAlg(v)) throw new Error(`AUDIT_CHAIN_HASH non valido («${v.slice(0, 20)}»): valori ammessi ${CHAIN_HASH_ALGS.join(', ')}`);
  return v;
}

/** Algoritmo configurato per le righe nuove (variabile d'ambiente letta a ogni chiamata). */
export function configuredChainHash(env: NodeJS.ProcessEnv = process.env): ChainHashAlg {
  return parseChainHash(env.AUDIT_CHAIN_HASH);
}

/** Algoritmi ammessi per la firma (facoltativa) dell'impronta di testa: ML-DSA, FIPS 204 (vedi head-signature.ts). */
export const PQ_SIGN_ALGS = ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87'] as const;
