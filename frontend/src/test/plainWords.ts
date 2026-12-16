import { expect } from 'vitest';
import { screen } from '@testing-library/react';

/**
 * Testo visibile a schermo senza aprire nulla: si tolgono i contenuti delle righe apribili (<details>),
 * tranne la loro etichetta. Il gergo e i rimandi di legge possono stare solo lì dentro.
 */
export function visibleText(root: HTMLElement = document.body): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('details').forEach((d) => {
    [...d.childNodes].forEach((n) => {
      if (!(n instanceof HTMLElement && n.tagName === 'SUMMARY')) n.parentNode?.removeChild(n);
    });
  });
  clone.querySelectorAll('[role="status"], .sr-only, [aria-hidden="true"]').forEach((n) => n.remove());
  // eccezioni motivate (attributo con il motivo): per esempio la relazione al vertice, documento formale che cita fonti e norme
  clone.querySelectorAll('[data-plain-exempt]').forEach((n) => n.remove());
  return clone.textContent ?? '';
}

/** Codici interni (INC-2026-001, AZ-2026-0003, VER-2026-002, CONT-2026-001, SCH-001), sigle delle regole, rimandi di legge. */
export const JARGON: RegExp[] = [
  /\b[A-Z]{2,5}-\d{4}-\d{2,}\b/,
  /\b(INC|AZ|VER|CONT|SCH|DP|RIL|PIA)-\d{3,}\b/,
  /\bSoD-[A-Z]{2,4}-\d+\b/,
  /\bart\. ?\d/i,
  /\bAllegato (I|III)\b/,
  // 0.10.0: una sola voce («Ti avvisiamo»), il sollecito è un pulsante, nessun nome tecnico di campo o di errore a schermo
  /\b[Tt]i avviso\b/,
  /\bte lo dico\b/,
  /\b[Ll]’ho letto\b/,
  /puoi scrivergli per sollecitarlo/,
  /\b(canNudge|whatHappensNext|shortName|myBadges|nextPostponement|NUDGE_[A-Z_]+|ROLE_CHANGE_BLOCKED|EMAIL_NOT_AVAILABLE|LAST_CAIO)\b/,
  // M18: gergo trovato dal revisore (owner, change, workflow, Navigator, evidenza, screening, SLA, impronte, tenant)
  /\bowner\b/i,
  /\bchange\b/i,
  /\bworkflow\b/i,
  /\bNavigator\b/,
  /\bevidenz[ae]\b/i,
  /\bscreening\b/i,
  /\bSLA\b/,
  /SHA-256/,
  /\btenant\b/i,
];

/**
 * «Sistema» detto per «impiego» (la voce del registro, chi ne risponde, dove si sceglie) o per «la piattaforma».
 * Resta ammesso «sistema» come oggetto tecnico («il sistema segnala i casi incerti», «sistema AI», «sistemi ad alto
 * rischio»): per questo l'elenco è di frasi precise, non della parola.
 */
export const SYSTEM_AS_USE: RegExp[] = [
  /\bresponsabil[ei] (del|di|dei) sistem[ai]\b/i,
  /\bscheda (del )?sistema\b/i,
  /\b(su|di|in) quale sistema\b/i,
  /\b(scegli|cerca) il sistema\b/i,
  /\bsistem[ai] (nel|del) portafoglio\b/i,
  /\bnessun sistema\b/i,
  /\bprimo sistema\b/i,
  /\bstesso sistema\b/i,
  /\bsu questo sistema\b/i,
  /\baperte sui sistemi\b/i,
  // la piattaforma che registra un file; «il sistema registra punteggio e decisione» (l'AI che traccia) resta ammesso
  /\bil sistema ne registra\b/i,
  /\bsistem[ai] (in|nel) registro\b/i,
];

/**
 * Titoli di attività scritti dal server: si mostrano come arrivano (regola M10, il titolo non si ripulisce).
 * Hanno ancora «DPIA» non spiegata ed «evidenza»: la correzione va fatta nei dati del server; qui non contano.
 */
export const SERVER_VERBATIM_TITLES: RegExp[] = [
  /[Cc]ar(?:icare|ica) la DPIA aggiornata/g,
  /[Rr]evision(?:are|a) l['’]evidenza/g,
];

export function expectPlain(raw: string) {
  const text = SERVER_VERBATIM_TITLES.reduce((t, re) => t.replace(re, '[titolo del server]'), raw);
  for (const re of JARGON) expect(text, `gergo a schermo: ${re} in «${text.match(re)?.[0]}»`).not.toMatch(re);
  for (const re of SYSTEM_AS_USE) expect(text, `«sistema» per «impiego» o «piattaforma»: «${text.match(re)?.[0]}»`).not.toMatch(re);
  // la sigla DPIA si spiega la prima volta che compare
  if (/\bDPIA\b/.test(text)) expect(text, 'DPIA senza spiegazione').toMatch(/valutazione d[’']impatto/i);
  // «Tocca a te» mai da solo: sempre seguito da che cosa fare
  expect(text, '«Tocca a te» senza azione').not.toMatch(/Tocca a te(?!:| \(\d+ attività\):)/);
}

const norm = (s: string) => s.replace(/[:.]/g, '').replace(/\s+/g, ' ').trim();

/**
 * L'intestazione della pagina (StatusHeader) che contiene il «prossimo passo» indicato: titolo del server
 * («Tocca a te contestare», «In attesa di Chiara Bassi»), in qualunque punto dell'intestazione (chi agisce o stato).
 */
export function findNextStep(name: string) {
  return screen.findByText((_, el) => !!el && el.matches('header.sh') && norm(el.textContent ?? '').includes(norm(name)));
}
export function getNextStep(name: string) {
  return screen.getByText((_, el) => !!el && el.matches('header.sh') && norm(el.textContent ?? '').includes(norm(name)));
}
