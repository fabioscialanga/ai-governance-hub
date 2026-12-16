import type { Actor } from './StatusHeader';
import { t } from '../i18n';

/**
 * Dal «prossimo passo» del server (titolo + tono) alla riga «chi deve agire» dell'intestazione.
 * - tocca a chi guarda: «Tocca a te: <che cosa>», mai «Tocca a te» da solo;
 * - tocca a un altro o a nessuno: il titolo del server, più che cosa può fare intanto chi guarda.
 */
export function nextActor(heading: string, mine: boolean, meanwhile?: string | null, actionLabel?: string | null): Actor {
  const h = heading.trim().replace(/[.:]\s*$/, '');
  // il server dice «Tocca a te …» anche quando il tono calcolato non lo è (per esempio senza pulsante): vale il server
  if (mine || /^(Tocca a te|Your turn)\b/i.test(h)) {
    // «Allarme: esame troppo rapido» non è un'azione: allora si dice il verbo del pulsante («registra la tua valutazione»)
    if (actionLabel && !/^(Tocca a te|Your turn)/i.test(h)) return { who: 'you', does: `${actionLabel.charAt(0).toLowerCase()}${actionLabel.slice(1)}` };
    // «Da limitare il danno (lo segue …)»: è un'azione da fare, si dice con il verbo
    const does = h.replace(/^(Tocca a te|Your turn)\s*:?\s*/i, '').replace(/^Da\s+(?=\p{L}+(?:are|ere|ire)(?!\p{L}))/iu, '');
    return { who: 'you', does: does ? `${does.charAt(0).toLowerCase()}${does.slice(1)}` : t('il passo qui sotto') };
  }
  return { who: 'none', label: h, meanwhile: meanwhile ?? undefined };
}

/** «Non devi fare nulla» già detto dal server? Allora non lo ripetiamo. */
export function saysNothingToDo(s: string | null | undefined): boolean {
  return !!s && /non devi fare (nulla|niente)|tu non devi|you (don’t|don't|do not) (need|have) to do anything/i.test(s);
}
