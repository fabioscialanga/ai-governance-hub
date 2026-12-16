/**
 * Collegamenti con altri sistemi — controllo dell'indirizzo del canale (difesa dalle richieste dal server verso
 * indirizzi interni, minacce C-01…C-03 del contratto). Funzioni pure, senza rete.
 *
 * Regole sull'indirizzo scritto dall'amministratore (`validateDestination`):
 * - solo `https://` (controllato sul testo grezzo, prima dell'analisi: niente `https:/x`, `https:\\x`);
 * - niente credenziali nell'indirizzo (`utente@host`, anche solo una «@» nell'autorità), niente «%» o «\» nell'host;
 * - porta assente o 443; niente indirizzi IP scritti come numeri (IPv4 in ogni forma: l'analisi WHATWG converte le forme
 *   decimali, ottali ed esadecimali in quella puntata e qui sono rifiutate; IPv6 tra parentesi);
 * - host normalizzato (minuscole, IDN in punycode, punto finale tolto) confrontato con l'elenco della piattaforma:
 *   uguale, oppure `*.suffisso` con confine di etichetta (`hooks.slack.com.attaccante.example` non passa);
 * - frammento scartato; lunghezza massima 2048.
 * Il motivo del rifiuto è un codice: l'indirizzo non si ripete mai (né nei messaggi né nei dettagli).
 *
 * Regole sugli indirizzi risolti (`isPublicAddress`): ammessi solo indirizzi pubblici. IPv4: rifiutati 0/8, 10/8,
 * 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15,
 * 198.51.100/24, 203.0.113/24, 224/4, 240/4 e 168.63.129.16 (servizio interno del cloud). IPv6: ammesso solo 2000::/3,
 * esclusi 2001::/23, 2001:db8::/32, 2002::/16, 3fff::/20; quindi rifiutati loopback, non specificato, mappati e
 * compatibili IPv4 (::ffff:0:0/96, ::/96), 64:ff9b::/96, locali unici, link-local, multicast e indirizzi con zona.
 */
import crypto from 'node:crypto';
import net from 'node:net';
import type { ChatProvider } from './config.js';

export type DestinationReason = 'too_long' | 'not_https' | 'userinfo' | 'port' | 'ip_literal' | 'host_not_allowed';

export class DestinationError extends Error {
  constructor(public readonly reason: DestinationReason) {
    // mai l'indirizzo nel messaggio
    super(`destinazione non ammessa: ${reason}`);
  }
}

export type CheckedDestination = {
  /** indirizzo ricostruito dalle parti controllate (senza credenziali, porta, frammento) */
  url: string;
  host: string;
  /** «…webhook.office.com» (jolly) o l'host esatto: si può mostrare */
  hostHint: string;
  /** ultime 4 cifre esadecimali dell'impronta SHA-256 dell'indirizzo */
  fingerprint: string;
};

export const MAX_DESTINATION_LENGTH = 2048;

/** L'host corrisponde a una voce dell'elenco? Restituisce la voce, o null. */
export function matchAllowedHost(host: string, allowed: readonly string[]): string | null {
  for (const entry of allowed) {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(2);
      if (host.length > suffix.length + 1 && host.endsWith(`.${suffix}`)) return entry;
    } else if (host === entry) return entry;
  }
  return null;
}

const HOST_CHARS = /^[a-z0-9.-]+$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Host DNS ben formato (già in minuscolo e punycode). */
function wellFormedHost(host: string): boolean {
  if (!host || host.length > 253 || !HOST_CHARS.test(host)) return false;
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  // ultima etichetta numerica: forma di IPv4 sfuggita all'analisi
  return !/^[0-9]+$/.test(labels[labels.length - 1]) && !/^0x[0-9a-f]*$/i.test(labels[labels.length - 1]);
}

export const destinationFingerprint = (url: string) => crypto.createHash('sha256').update(url, 'utf8').digest('hex').slice(-4);

/** Controlla l'indirizzo scritto per un tipo di chat. Lancia `DestinationError` con il solo motivo. */
export function validateDestination(raw: unknown, provider: ChatProvider, allowed: Record<ChatProvider, string[]>): CheckedDestination {
  if (typeof raw !== 'string') throw new DestinationError('not_https');
  const s = raw.trim();
  if (s.length > MAX_DESTINATION_LENGTH) throw new DestinationError('too_long');
  if (!/^https:\/\//i.test(s)) throw new DestinationError('not_https');
  // spazi, caratteri di controllo o barre rovesciate in qualunque punto: forme ambigue tra analizzatori diversi
  if (/[\u0000- \u007f\\]/.test(s)) throw new DestinationError('host_not_allowed');
  const rest = s.slice('https://'.length);
  const authority = rest.split(/[/?#]/, 1)[0];
  if (authority.includes('@')) throw new DestinationError('userinfo');
  if (authority.includes('%')) throw new DestinationError('host_not_allowed');
  if (authority.startsWith('[')) throw new DestinationError('ip_literal');
  const colon = authority.lastIndexOf(':');
  if (colon >= 0) {
    const port = authority.slice(colon + 1);
    if (port !== '443') throw new DestinationError('port');
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new DestinationError('host_not_allowed');
  }
  if (u.protocol !== 'https:') throw new DestinationError('not_https');
  if (u.username || u.password) throw new DestinationError('userinfo');
  if (u.port !== '') throw new DestinationError('port');
  let host = u.hostname.toLowerCase();
  if (host.startsWith('[') || net.isIP(host)) throw new DestinationError('ip_literal');
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (net.isIP(host)) throw new DestinationError('ip_literal');
  if (!wellFormedHost(host)) throw new DestinationError(/^[0-9.]+$/.test(host) || /(^|\.)0x/i.test(host) ? 'ip_literal' : 'host_not_allowed');
  const entry = matchAllowedHost(host, allowed[provider] ?? []);
  if (!entry) throw new DestinationError('host_not_allowed');
  const url = `https://${host}${u.pathname}${u.search}`;
  if (url.length > MAX_DESTINATION_LENGTH) throw new DestinationError('too_long');
  return { url, host, hostHint: entry.startsWith('*.') ? `…${entry.slice(2)}` : host, fingerprint: destinationFingerprint(url) };
}

/* ------------------------------------------------------------------ indirizzi risolti */

function parseV4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x, i) => x <= 255 && String(x) === m[i + 1]) ? b : null;
}

/** IPv6 in 8 gruppi da 16 bit (con IPv4 finale ammesso); null se non valido o con zona. */
export function parseV6(ip: string): number[] | null {
  if (ip.includes('%') || !/^[0-9a-f:.]+$/i.test(ip)) return null;
  let head = ip;
  let tail: number[] = [];
  const lastColon = ip.lastIndexOf(':');
  if (ip.includes('.')) {
    const v4 = parseV4(ip.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    head = ip.slice(0, lastColon + 1);
    // «::1.2.3.4» tiene il «::»; «::ffff:1.2.3.4» → «::ffff»
    if (!head.endsWith('::')) head = head.slice(0, -1);
  }
  const parts = head.split('::');
  if (parts.length > 2) return null;
  const toGroups = (x: string) => (x === '' ? [] : x.split(':'));
  const left = toGroups(parts[0]);
  const right = parts.length === 2 ? toGroups(parts[1]) : [];
  if ([...left, ...right].some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const known = left.length + right.length + tail.length;
  if (parts.length === 1 && known !== 8) return null;
  if (parts.length === 2 && known > 7) return null;
  const zeros = parts.length === 2 ? new Array(8 - known).fill(0) : [];
  return [...left.map((g) => parseInt(g, 16)), ...zeros, ...right.map((g) => parseInt(g, 16)), ...tail];
}

const V4_BLOCKED: [number[], number][] = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
  [[168, 63, 129, 16], 32],
];
const v4num = (b: number[]) => ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
function inV4(b: number[], net4: number[], bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((v4num(b) & mask) >>> 0) === ((v4num(net4) & mask) >>> 0);
}

/** Prefisso IPv6 (primi `bits` bit) uguale a quello della rete indicata in gruppi. */
function inV6(g: number[], net6: number[], bits: number): boolean {
  for (let i = 0; i < 8 && bits > 0; i++, bits -= 16) {
    const take = Math.min(16, bits);
    const mask = (0xffff << (16 - take)) & 0xffff;
    if ((g[i] & mask) !== ((net6[i] ?? 0) & mask)) return false;
  }
  return true;
}

/** Indirizzo risolto pubblico (unico tipo ammesso per la connessione). Qualunque dubbio: no. */
export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== 'string' || !ip) return false;
  const v4 = parseV4(ip);
  if (v4) return !V4_BLOCKED.some(([n, b]) => inV4(v4, n, b));
  if (net.isIP(ip) !== 6) return false;
  const g = parseV6(ip);
  if (!g) return false;
  // solo unicast globale
  if (!inV6(g, [0x2000], 3)) return false;
  if (inV6(g, [0x2001, 0x0000], 23)) return false; // assegnazioni di protocollo IETF (Teredo compreso)
  if (inV6(g, [0x2001, 0x0db8], 32)) return false; // documentazione
  if (inV6(g, [0x2002], 16)) return false; // 6to4 (porta a un IPv4 qualunque)
  if (inV6(g, [0x3fff, 0x0000], 20)) return false; // documentazione (RFC 9637)
  return true;
}
