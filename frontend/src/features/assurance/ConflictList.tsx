import { useId, useState, type FormEvent } from 'react';
import { useContestConflict, type Conflict } from '../../api/assurance';
import { Modal } from '../../components/Modal';
import { mediumDate } from '../../lib/format';
import { auditError } from './assuranceText';
import { plainServerText } from '../../api/client';

import { t } from '../../i18n';
const REF_WORD: Record<string, string> = {
  system: t('impiego'),
  ai_system: t('impiego'),
  decision_point: t('punto decisionale'),
  action: t('azione'),
  incident: t('incidente'),
  involvement: t('coinvolgimento registrato'),
  oversight_design: t('disegno della sorveglianza'),
};

/** Il conflitto in parole: che cosa ha fatto la persona, quando, su quale oggetto (audit-0.5.0, V.18 punto 2). */
export function conflictText(c: Conflict): string {
  // la descrizione può essere scritta da una persona (coinvolgimento dichiarato): si mostra identica; si ripulisce solo l'atto del server
  const what = c.label || plainServerText(c.act || t('coinvolgimento'));
  const when = c.date ? t(', il {date}', { date: mediumDate(c.date) }) : '';
  // l'oggetto, se non è già detto nella frase; mai il codice interno (DP-011-01, AZ-2026-0001)
  const word = c.ref ? REF_WORD[c.ref.type] ?? t('oggetto') : null;
  const on = c.ref && word && c.ref.type !== 'involvement' && !what.toLowerCase().includes(word) ? ` (${word})` : '';
  const how = c.source === 'registry' && c.act ? ` — ${c.act}` : '';
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}${when}${on}${how}`;
}

function ContestDialog({ systemId, c, onClose }: { systemId: string; c: Conflict; onClose: () => void }) {
  const contest = useContestConflict();
  const id = useId();
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (note.trim().length < 5) return setErr(t('Scrivi perché non sei d’accordo: per esempio che il fatto non è tuo o che la data è sbagliata.'));
    setErr(null);
    contest.mutate({ systemId, conflictKey: c.key, note: note.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Non sei d’accordo con questo conflitto')} onClose={onClose} busy={contest.isPending}
      description={t('Si fa una volta sola e non si riscrive. Il conflitto resta: la tua nota lo accompagna e la legge chi valuta l’indipendenza.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <p className="aud-tight"><strong>{conflictText(c)}</strong></p>
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Perché non sei d’accordo')}</label>
          <textarea id={id} className="input" rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} aria-invalid={err ? 'true' : 'false'} />
          <span className="field__hint small muted">{t('Che cosa non torna: il fatto, la data o l’oggetto.')}</span>
          {(err || contest.error) ? <span className="field__error" role="alert">{err ?? auditError(contest.error)}</span> : null}
        </div>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={contest.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={contest.isPending}>{contest.isPending ? t('Invio…') : t('Registra il mio disaccordo')}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Elenco dei conflitti trovati dalla piattaforma. `mine` = sono i conflitti di chi guarda: può dire «Non sono d'accordo»
 * una volta per conflitto (non per il ruolo di CAIO, che è una regola).
 */
export function ConflictList({ conflicts, systemId, mine = false }: { conflicts: Conflict[]; systemId: string; mine?: boolean }) {
  const [contesting, setContesting] = useState<Conflict | null>(null);
  if (!conflicts.length) return null;
  return (
    <>
      <ul className="plain-list aud-conflicts small">
        {conflicts.map((c) => (
          <li key={c.key}>
            <span>{conflictText(c)}</span>
            {c.contest ? (
              <span className="muted"> · {mine ? t('hai detto di non essere d’accordo') : t('ha detto di non essere d’accordo')}{c.contest.at ? ` ${t('il {date}', { date: mediumDate(c.contest.at) })}` : ''}: «{c.contest.note}»</span>
            ) : mine && c.contestable ? (
              <> · <button type="button" className="link-btn" onClick={() => setContesting(c)}>{t('Non sono d’accordo')}</button></>
            ) : null}
          </li>
        ))}
      </ul>
      {contesting && <ContestDialog systemId={systemId} c={contesting} onClose={() => setContesting(null)} />}
    </>
  );
}
