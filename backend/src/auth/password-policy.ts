/**
 * Regole della password (OWASP ASVS V6 / Password Storage e Authentication Cheat Sheet):
 * lunghezza minima da configurazione, massimo ragionevole, NESSUNA regola di composizione; rifiuto delle password
 * comuni (elenco locale, nessuna chiamata esterna) e di quelle che contengono l'e-mail o il nome.
 * Codici di `details.reasons[]` (contratto auth-0.1.0 §5): TOO_SHORT, TOO_LONG, TOO_COMMON, CONTAINS_EMAIL, SAME_AS_CURRENT.
 * `BREACHED` non è prodotto: richiederebbe un servizio esterno o un elenco di password rubate (vedi auth-0.1.1).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

let common: Set<string> | null = null;
export function commonPasswords(): Set<string> {
  if (!common) {
    const text = readFileSync(path.join(here, 'common-passwords.txt'), 'utf8');
    common = new Set(
      text
        .split(/\r?\n/)
        .map((l) => l.trim().toLowerCase())
        .filter((l) => l && !l.startsWith('#')),
    );
  }
  return common;
}

/** Lunghezza in caratteri (code point), non in unità UTF-16. */
export const passwordLength = (pw: string) => [...pw.normalize('NFC')].length;

export type PasswordContext = { email: string; name?: string | null };

export function isCommonPassword(pw: string): boolean {
  const list = commonPasswords();
  const lower = pw.normalize('NFC').toLowerCase();
  if (list.has(lower)) return true;
  const alnum = lower.replace(/[^\p{L}\p{N}]/gu, '');
  if (list.has(alnum)) return true;
  // parola comune con poche cifre o simboli attorno: «Password2026!», «!!juventus1897»
  const letters = lower.replace(/[^\p{L}]/gu, '');
  if (letters && list.has(letters) && [...lower].length - [...letters].length <= 6) return true;
  // pochissimi caratteri diversi: «aaaaaaaaaaaa», «abababababab», «121212121212»
  if (new Set(lower).size < 4) return true;
  return false;
}

/** Frammenti personali da non ammettere nella password: e-mail, parte locale e suoi pezzi, nome e cognome. */
function personalFragments(ctx: PasswordContext): string[] {
  const email = ctx.email.trim().toLowerCase();
  const local = email.split('@')[0] ?? '';
  const out = new Set<string>();
  if (email) out.add(email);
  if (local.length >= 3) out.add(local);
  for (const part of local.split(/[._+\-]+/)) if (part.length >= 4) out.add(part);
  for (const part of (ctx.name ?? '').toLowerCase().normalize('NFC').split(/[\s'’.-]+/)) if (part.length >= 4) out.add(part);
  return [...out];
}

export function passwordReasons(pw: string, ctx: PasswordContext, policy: { minLength: number; maxLength: number }): string[] {
  const reasons: string[] = [];
  const len = passwordLength(pw);
  if (len < policy.minLength) reasons.push('TOO_SHORT');
  if (len > policy.maxLength) reasons.push('TOO_LONG');
  if (len <= policy.maxLength) {
    if (isCommonPassword(pw)) reasons.push('TOO_COMMON');
    const lower = pw.normalize('NFC').toLowerCase();
    const compact = lower.replace(/[^\p{L}\p{N}@.]/gu, '');
    if (personalFragments(ctx).some((f) => lower.includes(f) || compact.includes(f))) reasons.push('CONTAINS_EMAIL');
  }
  return reasons;
}
