/**
 * Rimandi di legge nei testi del server: a schermo vanno solo in «Perché conta». Nel testo principale si tolgono gli
 * incisi tra parentesi che contengono solo il rimando («Obblighi dell’utilizzatore (art. 26, 86)» → «Obblighi
 * dell’utilizzatore»). Il testo da cambiare resta segnalato al server.
 */
import { getLang } from '../i18n';

export function plainLaw(s: string): string {
  return s
    .replace(/\s*\((?:[^()]*\b)?art(?:t)?\.\s?\d[^()]*\)/gi, '')
    .replace(/\s+([.,;:])/g, '$1');
}

/** «art. 7» di un contratto detto per esteso: è l'articolo del contratto, non una norma. */
export function contractArticle(s: string): string {
  return s.replace(/\bart\.\s?(\d+)/gi, getLang() === 'en' ? 'article $1' : 'articolo $1');
}
