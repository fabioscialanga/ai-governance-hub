/**
 * Limitazione dei tentativi con blocco temporaneo progressivo (OWASP Authentication Cheat Sheet, «Account lockout»).
 * Chiavi: hash SHA-256 di «ambito:valore» (mai e-mail o IP in chiaro). Dopo `max` errori nella finestra il valore è
 * bloccato per base·2^(livello-1) secondi, fino a un tetto: nessun blocco permanente sfruttabile per negare il servizio.
 * Il livello torna a zero dopo 24 ore senza errori o dopo un successo. Orologio: quello del database.
 *
 * T-155: il tentativo si PRENOTA prima della verifica con un'unica istruzione atomica (`reserveAttempt`: upsert con
 * blocco della riga). Richieste in parallelo ricevono numeri d'ordine distinti: solo le prime `max` vengono valutate,
 * le altre ricevono 429 senza che la password o il codice siano nemmeno confrontati. L'esito chiude la prenotazione:
 * errore → resta contato (e al `max`-esimo scatta il blocco, `lockNow`); successo → azzeramento (`clearFailures`) o
 * restituzione del solo tentativo (`releaseAttempt`).
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { AuthConfig } from '../config.js';
import { sha256hex } from './crypto.js';

export type ThrottleRule = { max: number };

export const throttleKey = (scope: string, value: string) => sha256hex(`agh-throttle:${scope}:${value}`);

const rows = (r: unknown) => (r as { rows: any[] }).rows;

/** Secondi di blocco rimanenti (0 = libero) sul più restrittivo dei valori. */
export async function lockedFor(db: Executor, keys: string[]): Promise<number> {
  if (!keys.length) return 0;
  const r = rows(
    await db.execute(sql`
      select coalesce(max(ceil(extract(epoch from (locked_until - now())))), 0)::int as s
      from auth_throttle where key_hash in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)}) and locked_until > now()`),
  );
  return Math.max(0, Number(r[0]?.s ?? 0));
}

/** Durata del prossimo blocco per il livello attuale (60 s, 120 s, 240 s… fino al tetto). */
const lockSecondsFor = (level: number, cfg: AuthConfig) => Math.min(cfg.lockBaseSeconds * 2 ** Math.min(level, 20), cfg.lockMaxSeconds);

export type Reservation = {
  /** Numero d'ordine del tentativo nella finestra (1 = primo). */
  n: number;
  /** Il tentativo può essere valutato (non bloccato e n ≤ max). */
  allowed: boolean;
  /** Se non ammesso: secondi da indicare in Retry-After. */
  retryAfter: number;
  /** È il max-esimo tentativo: se fallisce scatta il blocco. */
  last: boolean;
};

/**
 * Prenota un tentativo sulla chiave, in modo atomico (riga bloccata dall'upsert). Durante un blocco non conta nulla e
 * risponde «non ammesso» con i secondi rimanenti.
 */
export async function reserveAttempt(db: Executor, key: string, rule: ThrottleRule, cfg: AuthConfig): Promise<Reservation> {
  const win = cfg.failureWindowSeconds;
  const r = rows(
    await db.execute(sql`
      insert into auth_throttle as t (key_hash, failures, window_started_at, lock_level, last_failure_at)
      values (${key}, 1, now(), 0, now())
      on conflict (key_hash) do update set
        failures = case
          when t.locked_until > now() then t.failures
          when t.window_started_at < now() - make_interval(secs => ${win}) then 1
          else t.failures + 1 end,
        window_started_at = case
          when t.locked_until > now() then t.window_started_at
          when t.window_started_at < now() - make_interval(secs => ${win}) then now()
          else t.window_started_at end,
        lock_level = case when t.last_failure_at < now() - interval '24 hours' then 0 else t.lock_level end,
        last_failure_at = case when t.locked_until > now() then t.last_failure_at else now() end
      returning failures, lock_level,
        greatest(coalesce(ceil(extract(epoch from (locked_until - now()))), 0), 0)::int as locked_s`),
  );
  const n = Number(r[0].failures);
  const locked = Number(r[0].locked_s);
  if (locked > 0) return { n, allowed: false, retryAfter: locked, last: false };
  if (n > rule.max) return { n, allowed: false, retryAfter: lockSecondsFor(Number(r[0].lock_level), cfg), last: false };
  return { n, allowed: true, retryAfter: 0, last: n >= rule.max };
}

/**
 * Applica subito il blocco progressivo alla chiave (dopo il max-esimo errore). Restituisce i secondi di blocco (se un
 * blocco è già in corso, quelli rimanenti).
 */
export async function lockNow(db: Executor, key: string, cfg: AuthConfig): Promise<number> {
  const r = rows(
    await db.execute(sql`
      update auth_throttle set failures = 0, lock_level = lock_level + 1, window_started_at = now(),
        locked_until = now() + make_interval(secs => least(${cfg.lockBaseSeconds}::float8 * power(2, least(lock_level, 20)), ${cfg.lockMaxSeconds}::float8))
      where key_hash = ${key} and (locked_until is null or locked_until <= now())
      returning ceil(extract(epoch from (locked_until - now())))::int as s`),
  );
  if (r.length) return Math.max(1, Number(r[0].s));
  return Math.max(1, await lockedFor(db, [key]));
}

/** Restituisce un tentativo prenotato che non è un errore (es. collegamento valido): il contatore scende di uno. */
export async function releaseAttempt(db: Executor, key: string): Promise<void> {
  await db.execute(sql`update auth_throttle set failures = greatest(failures - 1, 0) where key_hash = ${key}`);
}

/**
 * Registra un errore (o un uso, per i limiti di frequenza) su una chiave. Restituisce i secondi di blocco appena
 * applicati (0 se il limite non è stato raggiunto). Conservata per compatibilità: le rotte usano `reserveAttempt`.
 */
export async function registerFailure(db: Executor, key: string, rule: ThrottleRule, cfg: AuthConfig): Promise<number> {
  const res = await reserveAttempt(db, key, rule, cfg);
  if (!res.allowed) return res.retryAfter;
  return res.last ? lockNow(db, key, cfg) : 0;
}

/** Successo: azzera errori e livello della chiave (non tocca un blocco già in corso su altre chiavi). */
export async function clearFailures(db: Executor, key: string): Promise<void> {
  await db.execute(sql`update auth_throttle set failures = 0, lock_level = 0, locked_until = null where key_hash = ${key}`);
}

/**
 * Contatore senza blocco (errori per indirizzo, T-154): conta nella finestra e restituisce il totale. Serve a decidere
 * quanto rallentare, mai a negare l'accesso.
 */
export async function countFailure(db: Executor, key: string, cfg: AuthConfig): Promise<number> {
  const win = cfg.failureWindowSeconds;
  const r = rows(
    await db.execute(sql`
      insert into auth_throttle as t (key_hash, failures, window_started_at, lock_level, last_failure_at)
      values (${key}, 1, now(), 0, now())
      on conflict (key_hash) do update set
        failures = case when t.window_started_at < now() - make_interval(secs => ${win}) then 1 else t.failures + 1 end,
        window_started_at = case when t.window_started_at < now() - make_interval(secs => ${win}) then now() else t.window_started_at end,
        last_failure_at = now()
      returning failures`),
  );
  return Number(r[0].failures);
}

/** Errori contati nella finestra corrente per la chiave (0 se la finestra è scaduta). */
export async function failuresInWindow(db: Executor, key: string, cfg: AuthConfig): Promise<number> {
  const r = rows(
    await db.execute(sql`
      select failures from auth_throttle
      where key_hash = ${key} and window_started_at >= now() - make_interval(secs => ${cfg.failureWindowSeconds})`),
  );
  return Number(r[0]?.failures ?? 0);
}
