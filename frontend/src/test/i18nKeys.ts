/**
 * Raccoglie dal codice le chiavi di traduzione (il testo italiano scritto in t(), tp(), tx() e, nei dati finti, in
 * mt(), mtp()). Serve ai test: ogni chiave deve avere la sua traduzione inglese e viceversa.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const SRC = join(process.cwd(), 'src');

export function listSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listSources(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

export const rel = (p: string) => relative(SRC, p).split(sep).join('/');

function unescape(body: string): string {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|.)/g, (_, c: string) => {
    if (c === 'n') return '\n';
    if (c === 't') return '\t';
    if (c.startsWith('u')) return String.fromCodePoint(parseInt(c.replace(/[u{}]/g, ''), 16));
    return c;
  });
}

export interface Found {
  key: string;
  file: string;
  fn: string;
}

/** Le chiavi delle funzioni indicate (es. ['t','tp','tx']) e le chiamate con un primo argomento non letterale. */
export function extract(files: string[], fns: string[]): { keys: Found[]; dynamic: string[] } {
  const names = fns.join('|');
  const lit = new RegExp(`(?<![\\w.$])(${names})\\(\\s*(['"\`])((?:\\\\[\\s\\S]|(?!\\2)[^\\\\])*)\\2`, 'g');
  const any = new RegExp(`(?<![\\w.$])(${names})\\(\\s*([^\\s)])`, 'g');
  const keys: Found[] = [];
  const dynamic: string[] = [];
  // tc('contesto', 'testo'): chiave «contesto::testo»
  const ctxFn = fns.includes('mt') ? 'mtc' : 'tc';
  const ctx = new RegExp(`(?<![\\w.$])${ctxFn}\\(\\s*'([^'\\\\]+)'\\s*,\\s*(['"\`])((?:\\\\[\\s\\S]|(?!\\2)[^\\\\])*)\\2`, 'g');
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(ctx)) keys.push({ key: `${m[1]}::${unescape(m[3]!)}`, file: rel(f), fn: 'tc' });
    for (const m of src.matchAll(lit)) {
      if (m[2] === '`' && m[3]!.includes('${')) continue; // trattata sotto come dinamica
      keys.push({ key: unescape(m[3]!), file: rel(f), fn: m[1]! });
    }
    const lines = src.split('\n');
    for (const m of src.matchAll(any)) {
      const first = m[2]!;
      const at = m.index ?? 0;
      const line = src.slice(0, at).split('\n').length;
      const text = lines[line - 1] ?? '';
      const isLiteral = first === "'" || first === '"' || (first === '`' && !/^`[^`]*\$\{/.test(src.slice(at + m[0].length - 1)));
      if (isLiteral || /i18n-dynamic/.test(text) || /i18n-dynamic/.test(lines[line - 2] ?? '')) continue;
      // definizioni e firme (function t(key: string…)) non sono chiamate
      if (/function\s+\w+\s*\($/.test(src.slice(Math.max(0, at - 12), at + m[1]!.length + 1))) continue;
      dynamic.push(`${rel(f)}:${line}: ${text.trim()}`);
    }
  }
  return { keys, dynamic };
}

export const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
export const tags = (s: string) => [...s.matchAll(/<(\w+)>/g)].map((m) => m[1]).sort().join(',');
