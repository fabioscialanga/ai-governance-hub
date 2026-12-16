import { useId, useState } from 'react';
import type { AuditEvent } from '../api/types';
import { mediumDate } from '../lib/format';
import { t } from '../i18n';

/** Eventi il cui riepilogo del backend resta tecnico: la frase mostrata in parole semplici. */
const PLAIN_SUMMARY: Record<string, string> = {
  'workflow.moved_to_registry':
    t('La verifica della modifica rilevante resta aperta e si può ancora decidere: il presidio «Modifiche importanti» è stato spento, quindi ora la segue il registro degli impieghi.'),
};

/** La frase da mostrare: quella del server (`presentation`), altrimenti il testo salvato. */
export function shownOf(e: Pick<AuditEvent, 'action' | 'summary' | 'presentation'>): string {
  return PLAIN_SUMMARY[e.action] ?? (e.presentation || e.summary);
}

/**
 * Elenco di fatti della storia (impiego o organizzazione) con il riepilogo in parole semplici del backend.
 * I dettagli tecnici (testo registrato e codici) si vedono solo su richiesta.
 */
/** Nota sulla registrazione: con la data di registrazione del server, se diversa; altrimenti se il fatto è più vecchio di fatti registrati prima. */
function registeredNote(e: AuditEvent, registeredBefore: AuditEvent[]): string {
  // 0.9.4: `recordedAt` uguale a `occurredAt` vuol dire anche «registrazione non nota» (righe di prima): lì vale il confronto con gli altri fatti
  if (e.recordedAt && e.recordedAt !== e.occurredAt) return day(e.recordedAt) !== day(e.occurredAt) ? t(' · registrato il {date}', { date: mediumDate(e.recordedAt) }) : '';
  const newer = registeredBefore.some((x) => x.occurredAt && e.occurredAt && x.occurredAt > e.occurredAt && day(x.occurredAt) !== day(e.occurredAt));
  return newer ? t(' · registrato più tardi, dopo fatti più recenti') : '';
}

/** Stesso giorno (le registrazioni nella stessa giornata del fatto non si segnalano). */
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');

/**
 * Con `registrationOrder` l'elenco è nell'ordine in cui i fatti sono stati registrati (paginazione per numero di
 * registrazione), mentre la data mostrata è quella del fatto: dove le due cose non coincidono lo si dice, invece di
 * riordinare (riordinare una pagina sola confonderebbe con quelle successive).
 */
export function AuditList({
  items,
  withRationale = true,
  compact = false,
  registrationOrder = false,
}: {
  items: AuditEvent[];
  withRationale?: boolean;
  compact?: boolean;
  registrationOrder?: boolean;
}) {
  const [technical, setTechnical] = useState(false);
  const id = useId();
  return (
    <>
      {!compact && (
        <label htmlFor={id} className="small" style={{ display: 'inline-flex', gap: 8, alignItems: 'center', minHeight: 32 }}>
          <input id={id} type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} />
          {t('Mostra i dettagli tecnici (testo registrato e codici)')}
        </label>
      )}
      <ol className={compact ? 'events' : 'audit'}>
        {items.map((e, i) => (
          <li key={e.id}>
            <div className="events__title">{shownOf(e)}</div>
            <div className="small muted">
              {[e.actorName, registrationOrder ? t('fatto del {date}', { date: mediumDate(e.occurredAt) }) : mediumDate(e.occurredAt)].filter(Boolean).join(' · ')}
              {registrationOrder && registeredNote(e, items.slice(i + 1))}
            </div>
            {withRationale && e.rationale && <div className="small" data-plain-exempt="parole scritte da una persona, citate">{t('Motivazione:')} {e.rationale}</div>}
            {(e.action === 'wizard.audit_viewed' || e.action === 'wizard.exam_viewed') && (
              <div className="small muted">
                {e.action === 'wizard.audit_viewed'
                  ? t('Consultazione in sola lettura di racconto ed esame: nessuna modifica.')
                  : t('Ha aperto un esame che non gli era assegnato: nessuna modifica.')}
              </div>
            )}
            {e.storyRead && (
              <div className="small">
                {t('Ha letto il racconto')}{e.storyRead.version ? t(' (versione {version})', { version: e.storyRead.version }) : ''}
                {e.storyRead.quote ? t(', citando: «{quote}»', { quote: e.storyRead.quote }) : t(', senza citare il racconto')}
                {e.storyRead.answers.length > 0
                  ? t('; risposte alle domande guida: {answers}', { answers: e.storyRead.answers.map((x) => `«${x.answer}»`).join('; ') })
                  : ''}
                .
              </div>
            )}
            {technical && (
              <div className="small muted tech">
                {/* il testo come è stato salvato nel registro, identico (0.10.1) */}
                {e.summary !== shownOf(e) && <div data-plain-exempt="testo del registro, identico">{t('Registrato come:')} {e.summary}</div>}
                {e.codes.length > 0 && <div>{t('Codici:')} {e.codes.join(', ')}</div>}
                <div>{t('Azione:')} {e.action}</div>
              </div>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}
