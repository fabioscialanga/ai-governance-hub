import { useId, useState, type FormEvent } from 'react';
import { WhyItMatters } from '../../components/WhyItMatters';
import { ApiError, errorMessage } from '../../api/client';
import { useMe } from '../../api/hooks';
import { useAddContainment, useConfirmContainment, useLiftContainment, useMarkContained, type IncidentDetail } from '../../api/incidents';
import { RationaleDialog } from '../../components/RationaleDialog';
import { clock } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { CONTAINMENT_LEVELS, levelLabel, levelRank } from '../../lib/severity';
import { toLocalInput } from './ReportDialog';
import { t } from '../../i18n';

type Dialog = { kind: 'contained' } | { kind: 'confirm'; id: string } | { kind: 'lift'; id: string; mode: 'lifted' | 'made_permanent' };

/**
 * Contenimento (§7.6): le misure dalla più leggera alla più forte, quelle sotto il minimo disattivate con il
 * motivo; per chi non è CAIO le misure forti richiedono di dichiarare l'urgenza (ratifica entro 24 ore).
 */
export function ContainmentSection({ incident: inc, onDone, autoForm }: { incident: IncidentDetail; onDone: (msg: string) => void; autoForm: boolean }) {
  const me = useMe();
  const add = useAddContainment(inc.id);
  const mark = useMarkContained(inc.id);
  const confirm = useConfirmContainment(inc.id);
  const lift = useLiftContainment(inc.id);
  const [formOpen, setFormOpen] = useState(autoForm);
  const [level, setLevel] = useState<string | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [desc, setDesc] = useState('');
  const [why, setWhy] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  // PRESERVATION_REQUIRED: prima di modificare il sistema vanno conservati log e configurazione (AIA-73)
  const [needPreservation, setNeedPreservation] = useState(false);
  const [preserved, setPreserved] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [containedAt, setContainedAt] = useState(() => toLocalInput(new Date()));
  const ids = { desc: useId(), why: useId(), at: useId(), lv: useId() };

  const isCaio = me.data?.role === 'caio';
  const minL = inc.minContainmentLevel ?? 'c0';
  const sevShort = inc.severity.value?.toUpperCase() ?? '';
  const art = inc.legal.art26_5.risk === 'yes';
  const canContain = inc.allowedActions.includes('add_containment');
  const isSystemOwner = !!me.data?.id && inc.system.ownerId === me.data.id;
  const active = inc.containments.filter((c) => !c.liftedAt);
  const lifted = inc.containments.filter((c) => c.liftedAt);
  const strongest = [...active].sort((a, b) => levelRank(b.level) - levelRank(a.level))[0];
  const needsConfirm = (inc.severity.value === 's1' || inc.severity.value === 's2') && !!strongest && !strongest.confirmedByName && inc.status === 'containing';

  const levels = art ? CONTAINMENT_LEVELS.filter((l) => l.level === 'c4') : CONTAINMENT_LEVELS;

  function reasonDisabled(l: (typeof CONTAINMENT_LEVELS)[number]): string | null {
    if (levelRank(l.level) < levelRank(minL)) return t('sotto il minimo per {sev}', { sev: sevShort });
    if (l.strong && !isCaio && !urgent) return t('la dispone il CAIO; puoi farlo tu solo se è urgente (casella qui sotto)');
    return null;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!level) er.level = t('Scegli una misura.');
    if (desc.trim().length < 10) er.desc = t('Scrivi che cosa fate concretamente (almeno 10 caratteri).');
    if (why.trim().length < 10) er.why = t('Spiega perché basta questa misura (almeno 10 caratteri).');
    if (needPreservation && !preserved) er.pres = t('Conferma di aver conservato log e configurazione: senza, la misura non si può registrare.');
    setErrs(er);
    if (Object.keys(er).length) return;
    const strong = CONTAINMENT_LEVELS.find((l) => l.level === level)?.strong;
    add.mutate(
      { level: level!, description: desc.trim(), proportionalityRationale: why.trim(), appliedAt: new Date().toISOString(), ...(strong && !isCaio ? { urgent: true } : {}), ...(preserved ? { preservationConfirmed: true } : {}) },
      {
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'PRESERVATION_REQUIRED') setNeedPreservation(true);
        },
        onSuccess: () => {
          setFormOpen(false);
          setLevel(null);
          setDesc('');
          setWhy('');
          onDone(t('Misura «{label}» registrata.', { label: levelLabel(level) }) + (inc.status === 'containing' ? t(' Quando il danno è sotto controllo, segnalo con «Sì, segna contenuto».') : ''));
        },
      },
    );
  }

  function submitDialog(rationale: string) {
    if (!dialog) return;
    if (dialog.kind === 'contained') {
      mark.mutate({ containedAt: new Date(containedAt).toISOString(), rationale }, { onSuccess: () => { setDialog(null); onDone(t('Registrato: il danno è sotto controllo.')); } });
    } else if (dialog.kind === 'confirm') {
      confirm.mutate({ containmentId: dialog.id, rationale }, { onSuccess: () => { setDialog(null); onDone(t('Contenimento confermato.')); } });
    } else {
      const mode = dialog.mode;
      lift.mutate({ containmentId: dialog.id, mode, rationale }, { onSuccess: () => { setDialog(null); onDone(mode === 'lifted' ? t('Misura revocata.') : t('Misura resa permanente.')); } });
    }
  }
  const dialogMutation = dialog?.kind === 'contained' ? mark : dialog?.kind === 'confirm' ? confirm : lift;

  return (
    <div className="inc-section">
      {active.length === 0 && lifted.length === 0 && <p>{t('Nessuna misura applicata finora.')}</p>}
      {active.length > 0 && (
        <ul className="measure-list">
          {active.map((c) => (
            <li key={c.id} className="measure">
              <div className="measure__head">
                <strong>{c.levelLabel ?? levelLabel(c.level)}</strong>
                <span className="small muted">
                  {t('dalle {time} del {date} · disposta da {name}', { time: clock(c.appliedAt), date: mediumDate(c.appliedAt), name: c.decidedByName ?? '—' })}
                </span>
              </div>
              <p className="measure__text">{c.description}</p>
              {c.proportionalityRationale && <p className="small">{t('Perché basta: {text}', { text: c.proportionalityRationale })}</p>}
              <p className="small">
                {c.confirmedByName ? t('Confermata da {name}{when}.', { name: c.confirmedByName, when: c.confirmedAt ? t(' alle {time}', { time: clock(c.confirmedAt) }) : '' }) : null}
                {c.urgent && !c.ratifiedByName ? t(' Disposta in urgenza: la deve ratificare il CAIO{when}.', { when: c.ratifyBy ? t(' entro le {time} del {date}', { time: clock(c.ratifyBy), date: mediumDate(c.ratifyBy) }) : t(' entro 24 ore') }) : ''}
                {c.urgent && c.ratifiedByName ? t(' Ratificata da {name}.', { name: c.ratifiedByName }) : ''}
              </p>
              {inc.allowedActions.includes('lift_containment') && (
                <div className="measure__actions">
                  {/* contratto 0.9.5 (SoD-RED-1): revocare riduce la tutela; il responsabile dell'impiego può solo renderla permanente */}
                  {isSystemOwner ? null : (
                    <button type="button" className="btn btn--sm" onClick={() => { lift.reset(); setDialog({ kind: 'lift', id: c.id, mode: 'lifted' }); }}>
                      {t('Revoca la misura')}
                    </button>
                  )}
                  <button type="button" className="btn btn--sm" onClick={() => { lift.reset(); setDialog({ kind: 'lift', id: c.id, mode: 'made_permanent' }); }}>
                    {t('Rendila permanente')}
                  </button>
                  {isSystemOwner && (
                    <p className="who-decides">
                      {t('Revocare la misura non puoi farlo tu, perché sei il responsabile di questo impiego: lo decide il CAIO, Security o chi gestisce l’incidente. Puoi renderla permanente.')}
                    </p>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {lifted.length > 0 && (
        <p className="small muted">
          {t('Misure non più in vigore: {list}.', { list: lifted.map((c) => t('{label} ({mode} il {date})', { label: c.levelLabel ?? levelLabel(c.level), mode: c.liftMode === 'made_permanent' ? t('resa permanente') : t('revocata'), date: mediumDate(c.liftedAt) })).join('; ') })}
        </p>
      )}

      {inc.allowedActions.includes('mark_contained') && (
        <div className="inc-cta">
          <p>
            <strong>{t('Il danno è sotto controllo?')}</strong>{t(' Da qui si misura il tempo di contenimento.')}
          </p>
          <button type="button" className="btn btn--primary" onClick={() => { mark.reset(); setDialog({ kind: 'contained' }); }}>
            {t('Sì, segna contenuto')}
          </button>
        </div>
      )}

      {isSystemOwner && canContain && inc.status === 'containing' && !inc.allowedActions.includes('mark_contained') && (
        <p className="who-decides">
          {t('Dichiarare il danno sotto controllo non puoi farlo tu, perché sei il responsabile di questo impiego: lo dichiara il CAIO, Security o chi gestisce l’incidente. Tu puoi aggiungere misure.')}
        </p>
      )}

      {needsConfirm && (
        inc.allowedActions.includes('confirm_containment') ? (
          <div className="inc-cta">
            <p>
              <strong>{t('Serve la conferma di una seconda persona.')}</strong> {t('{name} ha applicato «{label}» alle {time}.', { name: strongest.decidedByName, label: strongest.levelLabel ?? levelLabel(strongest.level), time: clock(strongest.appliedAt) })}
            </p>
            <button type="button" className="btn btn--primary" onClick={() => { confirm.reset(); setDialog({ kind: 'confirm', id: strongest.id }); }}>
              {t('Conferma')}
            </button>
          </div>
        ) : strongest.decidedById === me.data?.id ? (
          <p className="notice">{t('Non puoi confermare tu la misura che hai disposto: per un {sev} serve una seconda persona (il CAIO o Security). L’attività di conferma è già assegnata.', { sev: sevShort })}</p>
        ) : null
      )}

      {canContain && !formOpen && (
        <button type="button" className="btn" onClick={() => setFormOpen(true)}>
          {active.length ? t('Aggiungi o rafforza una misura') : t('Scegli la misura')}
        </button>
      )}

      {canContain && formOpen && (
        <form className="measure-form" onSubmit={submit} noValidate aria-label={t('Nuova misura di contenimento')}>
          <fieldset className="field">
            <legend className="field__label" id={ids.lv}>
              {art ? t('L’unica misura ammessa') : t('Quale misura? (dalla più leggera alla più forte)')}
            </legend>
            {art && (
              <>
                <p className="small">{t('Hai indicato un rischio anche nell’uso previsto: si sospende l’uso e si informa il fornitore.')}</p>
                <WhyItMatters why={t('Se un sistema è rischioso anche usato secondo le istruzioni, chi lo usa deve fermarlo e avvisare il fornitore.')} law={t('AI Act, art. 26(5)')} checkWithLawyer />
              </>
            )}
            <div className="measure-cards">
              {levels.map((l) => {
                const reason = reasonDisabled(l);
                return (
                  <label key={l.level} className={`measure-card${level === l.level ? ' is-on' : ''}${reason ? ' is-off' : ''}`}>
                    <input type="radio" name={ids.lv} value={l.level} checked={level === l.level} disabled={!!reason} onChange={() => setLevel(l.level)} />
                    <span className="measure-card__label">{art ? t('Sospendi l’uso e informa il fornitore') : l.label}</span>
                    <span className="measure-card__help">{l.help}</span>
                    {reason && <span className="measure-card__why">{t('Non disponibile: {reason}.', { reason })}</span>}
                  </label>
                );
              })}
            </div>
            {!isCaio && levels.some((l) => l.strong) && (
              <label className="check">
                <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> {t('È urgente: la ratifica il CAIO entro 24 ore')}
              </label>
            )}
            {errs.level && <span className="field__error" role="alert">{errs.level}</span>}
          </fieldset>
          <div className="field">
            <label htmlFor={ids.desc} className="field__label">{t('Che cosa fate concretamente')}</label>
            <textarea id={ids.desc} className="textarea" value={desc} onChange={(e) => setDesc(e.target.value)} aria-invalid={errs.desc ? 'true' : 'false'} />
            {errs.desc && <span className="field__error" role="alert">{errs.desc}</span>}
          </div>
          <div className="field">
            <label htmlFor={ids.why} className="field__label">{t('Perché basta questa misura')}</label>
            <textarea id={ids.why} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} aria-invalid={errs.why ? 'true' : 'false'} />
            {errs.why && <span className="field__error" role="alert">{errs.why}</span>}
          </div>
          {needPreservation && (
            <div className="notice notice--warn">
              <p style={{ margin: '0 0 6px' }}>
                <strong>{t('Prima di cambiare il sistema, conserva le prove.')}</strong>{t(' Per questo incidente potrebbe servire una comunicazione all’autorità (AI Act art. 73): salva i log e la configurazione attuale del sistema, poi conferma qui.')}
              </p>
              <label className="check">
                <input type="checkbox" checked={preserved} onChange={(e) => setPreserved(e.target.checked)} /> {t('Ho conservato log e configurazione del sistema')}
              </label>
              {errs.pres && <span className="field__error" role="alert">{errs.pres}</span>}
            </div>
          )}
          {add.isError && !(add.error instanceof ApiError && add.error.code === 'PRESERVATION_REQUIRED' && needPreservation) && (
            <div className="notice notice--warn" role="alert">
              {add.error instanceof ApiError && add.error.code === 'FORBIDDEN' ? t('Questa misura la dispone il CAIO: se è urgente spunta la casella e la ratificherà entro 24 ore.') : errorMessage(add.error)}
            </div>
          )}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={() => setFormOpen(false)}>{t('Annulla')}</button>
            <button type="submit" className="btn btn--primary" disabled={add.isPending}>{add.isPending ? t('Invio…') : t('Applica la misura')}</button>
          </div>
        </form>
      )}

      {dialog && (
        <RationaleDialog
          title={dialog.kind === 'contained' ? t('Segna il danno sotto controllo') : dialog.kind === 'confirm' ? t('Conferma il contenimento') : dialog.mode === 'lifted' ? t('Revoca la misura') : t('Rendi permanente la misura')}
          description={
            dialog.kind === 'contained'
              ? t('Indica da quando il danno è sotto controllo e perché lo pensi.')
              : dialog.kind === 'confirm'
                ? t('Confermi, come seconda persona, che la misura ha messo il danno sotto controllo.')
                : t('Si fa dopo la validazione dell’analisi delle cause: spiega perché la misura non serve più o perché resta.')
          }
          confirmLabel={dialog.kind === 'contained' ? t('Registra') : dialog.kind === 'confirm' ? t('Conferma e registra') : t('Registra la decisione')}
          pending={dialogMutation.isPending}
          serverError={dialogMutation.isError ? errorMessage(dialogMutation.error) : undefined}
          onClose={() => setDialog(null)}
          onSubmit={submitDialog}
        >
          {dialog.kind === 'contained' && (
            <div className="field">
              <label htmlFor={ids.at} className="field__label">{t('Sotto controllo dalle')}</label>
              <input id={ids.at} className="input" type="datetime-local" value={containedAt} max={toLocalInput(new Date())} onChange={(e) => setContainedAt(e.target.value)} />
            </div>
          )}
        </RationaleDialog>
      )}
    </div>
  );
}
