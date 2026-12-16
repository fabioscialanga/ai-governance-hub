import { useId, useState } from 'react';
import { ApiError, errorMessage } from '../api/client';
import { useNudgeTask } from '../api/hooks';
import { clock } from '../lib/countdown';
import { mediumDate } from '../lib/format';
import { Modal } from './Modal';
import { getLang, t } from '../i18n';

export interface NudgeInfo {
  id: string;
  assigneeName: string | null;
  canNudge?: boolean;
  lastNudgeAt?: string | null;
  lastNudgeByName?: string | null;
  nudgeAvailableAt?: string | null;
  /** 0.10.1: frase dell'ultimo sollecito e frasi fra cui scegliere */
  lastNudgeMessage?: string | null;
  nudgePhrases?: { key: string; text: string }[];
}

/** Se il server non le manda, le stesse quattro frasi del contratto 0.10.1. */
const DEFAULT_PHRASES = [
  { key: 'decision_needed', text: t('Serve una decisione.') },
  { key: 'deadline_close', text: t('La scadenza è vicina.') },
  { key: 'work_blocked', text: t('Il lavoro è fermo in attesa di questa attività.') },
  { key: 'info_ready', text: t('Le informazioni che servono sono pronte.') },
];

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
/** «oggi alle 10:42» / «il 9 dic 2026 alle 10:42» */
function whenText(iso: string): string {
  const d = new Date(iso);
  if (getLang() === 'en') return sameDay(d, new Date()) ? `today at ${clock(iso)}` : `on ${mediumDate(iso)} at ${clock(iso)}`;
  return `${sameDay(d, new Date()) ? 'oggi' : `il ${mediumDate(iso)}`} alle ${clock(iso)}`; // i18n-ok: forma italiana
}

/** 409 del sollecito in parole (il server dà `nextAllowedAt`). */
export function nudgeErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === 'NUDGE_TOO_SOON') {
    const at = typeof err.details.nextAllowedAt === 'string' ? err.details.nextAllowedAt : null;
    return at
      ? t('Questa attività è già stata sollecitata nelle ultime 24 ore: potrai sollecitarla di nuovo {when}.', { when: whenText(at) })
      : t('Questa attività è già stata sollecitata nelle ultime 24 ore.');
  }
  return errorMessage(err);
}

/**
 * 0.10.0 (voce 9): «Sollecita» su un'attività che aspetta un'altra persona. Si mostra solo se il server dice
 * `canNudge`; dopo l'invio dice a chi e quando, e da quando si potrà di nuovo. Senza permesso: niente pulsante,
 * solo l'ultimo sollecito (se c'è), così nessuno sollecita due volte la stessa cosa.
 */
export function NudgeButton({ task, compact = false }: { task: NudgeInfo; compact?: boolean }) {
  const nudge = useNudgeTask(task.id);
  const [open, setOpen] = useState(false);
  const phrases = task.nudgePhrases?.length ? task.nudgePhrases : DEFAULT_PHRASES;
  const [key, setKey] = useState<string>(phrases[0].key);
  const [sent, setSent] = useState<string | null>(null);
  const id = useId();
  const who = task.assigneeName ?? t('la persona a cui è assegnata');

  if (sent) {
    return (
      <p className="small nudge__done" role="status">
        {t('Sollecito inviato a {who} {when}. Potrai sollecitare di nuovo domani.', { who, when: whenText(sent) })}
      </p>
    );
  }
  const last = task.lastNudgeAt
    ? `${t('Ultimo sollecito {when}', { when: whenText(task.lastNudgeAt) })}${task.lastNudgeByName ? t(' da {name}', { name: task.lastNudgeByName }) : ''}${task.lastNudgeMessage ? `: «${task.lastNudgeMessage}»` : '.'}`
    : null;
  if (!task.canNudge) return last && !compact ? <p className="small muted nudge__last">{last}{task.nudgeAvailableAt ? t(' Di nuovo {when}.', { when: whenText(task.nudgeAvailableAt) }) : ''}</p> : null;
  return (
    <>
      <span className="nudge">
        <button type="button" className={compact ? 'btn btn--sm' : 'btn'} aria-label={t('Sollecita {who}', { who })} onClick={() => { nudge.reset(); setKey(phrases[0].key); setOpen(true); }}>
          {t('Sollecita')}
        </button>
        {last && !compact && <span className="small muted"> {last}</span>}
      </span>
      {open && (
        <Modal
          title={t('Sollecita {who}', { who })}
          description={t('{who} riceve subito un avviso con il collegamento a questa attività e il tuo nome. Si può sollecitare una volta al giorno.', { who })}
          onClose={() => setOpen(false)}
          busy={nudge.isPending}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              nudge.mutate(key, { onSuccess: (r) => { setSent(r?.nudgedAt ?? new Date().toISOString()); setOpen(false); } });
            }}
          >
            <fieldset className="choice" aria-describedby={`${id}-h`}>
              <legend className="field__label">{t('Che cosa vuoi dire a {who}?', { who })}</legend>
              <div className="choice__col">
                {phrases.map((p) => (
                  <label key={p.key} className="choice__pill">
                    <input type="radio" name={`${id}-phrase`} value={p.key} checked={key === p.key} onChange={() => setKey(p.key)} /> {p.text}
                  </label>
                ))}
              </div>
              <span id={`${id}-h`} className="field__hint">{t('Si sceglie una frase già pronta: il sollecito resta breve e uguale per tutti.')}</span>
            </fieldset>
            {nudge.isError && (
              <p className="notice notice--warn" role="alert">
                {nudgeErrorText(nudge.error)}
              </p>
            )}
            <div className="dialog__actions">
              <button type="button" className="btn" onClick={() => setOpen(false)} disabled={nudge.isPending}>
                {t('Annulla')}
              </button>
              <button type="submit" className="btn btn--primary" disabled={nudge.isPending}>
                {nudge.isPending ? t('Invio…') : t('Invia il sollecito')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
