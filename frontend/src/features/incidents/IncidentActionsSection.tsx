import { useId, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage } from '../../api/client';
import { personOption, useActions, useCreateAction, usePeople, useRca, type ActionListItem, type IncidentDetail, type RcaItem } from '../../api/incidents';
import { ErrorState, Loading } from '../../components/States';
import { dayCountdown, useNow } from '../../lib/countdown';
import { mediumDate, afterText } from '../../lib/format';
import { ACTION_KIND_TEXT, ACTION_STATUS_TEXT, ROLE_TEXT } from './incidentText';
import { t } from '../../i18n';

/**
 * L'origine com'è scritta dal server. Dalla 0.10.1 `originLabel` non porta più il codice (sta in `originCode`) e usa il
 * titolo dell'incidente («dall’incidente «…»»): il titolo è scritto da una persona, quindi qui non si tocca niente.
 */
export function plainOrigin(raw: string | null | undefined): string | null {
  return raw?.trim() || null;
}

export function ActionRow({ a, turn }: { a: ActionListItem; turn?: { what: string; after: string; verb: string } }) {
  const now = useNow();
  const cd = a.status === 'open' ? dayCountdown(a.dueDate, now) : null;
  const badge = a.statusLabel ?? ACTION_STATUS_TEXT[a.status] ?? a.status;
  // il server dà spesso la stessa parola come prossimo passo e come stato («Da decidere», «Chiusa con verifica»): una volta sola
  const next = a.nextStep?.label && a.nextStep.label.trim().toLowerCase() !== badge.trim().toLowerCase() ? a.nextStep.label : '';
  return (
    <li className="act-row">
      <Link to={`/azioni/${a.id}`} className="act-row__link">
        <span className="act-row__title">{a.title}</span>
        {turn && (
          <span className="act-row__meta">
            <strong>{t('Tocca a te: {what}.', { what: turn.what })}</strong> {afterText(turn.after)}
          </span>
        )}
        <span className="act-row__meta">
          {[plainOrigin(a.originLabel), a.ownerName ? t('responsabile {name}', { name: a.ownerName }) : null, a.verifierName && a.status !== 'closed' ? t('verifica {name}', { name: a.verifierName }) : null].filter(Boolean).join(' · ')}
        </span>
        {turn && <span className="inc-row__go" aria-hidden="true">{turn.verb} →</span>}
      </Link>
      <span className={`act-row__due${cd?.overdue ? ' is-overdue' : cd?.urgent ? ' is-urgent' : ''}`}>
        {a.status === 'open' ? t('entro il {date}', { date: mediumDate(a.dueDate) }) + (cd ? ` · ${cd.text}` : '') : next}
      </span>
      <span className={`badge${a.status === 'closed' ? ' badge--brand' : a.overdue ? ' badge--warn' : ''}`}>{badge}</span>
    </li>
  );
}

function plusDays(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

function NewActionForm({ inc, causes, gaps, preset, onClose, onDone }: { inc: IncidentDetail; causes: RcaItem[]; gaps: RcaItem[]; preset: string; onClose: () => void; onDone: (msg: string) => void }) {
  const create = useCreateAction();
  const ids = { ref: useId(), kind: useId(), title: useId(), owner: useId(), due: useId(), crit: useId(), ev: useId(), ver: useId() };
  const [ref, setRef] = useState(preset);
  const isGap = gaps.some((g) => g.id === ref);
  const [kind, setKind] = useState(isGap ? 'detective' : 'corrective');
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState(plusDays(14));
  const [crit, setCrit] = useState('');
  const [ev, setEv] = useState('');
  const [verifier, setVerifier] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});

  // il server dice chi non può essere responsabile o verificatore, e perché (GET /people)
  const ownersQ = usePeople('action_owner', { incidentId: inc.id });
  const verifiersQ = usePeople('action_verifier', { incidentId: inc.id, ownerId: owner || null });
  const owners = ownersQ.data ?? [];
  const verifiers = verifiersQ.data ?? [];
  const proposed = verifiers.find((p) => p.role === 'auditor' && !p.excluded) ?? verifiers.find((p) => !p.excluded);
  const verifierId = verifier || proposed?.id || '';
  const ownerName = owners.find((p) => p.id === owner)?.name;

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (title.trim().length < 5) er.title = t('Scrivi che cosa va fatto, con un verbo («Aggiornare…»).');
    if (!owner) er.owner = t('Indica una persona responsabile.');
    if (!due || due < new Date().toISOString().slice(0, 10)) er.due = t('La scadenza non può essere nel passato.');
    if (crit.trim().length < 10) er.crit = t('Scrivi come si capirà che ha funzionato.');
    if (ev.trim().length < 5) er.ev = t('Indica quale prova mostrerai.');
    const ver = verifiers.find((p) => p.id === verifierId);
    if (verifierId && (verifierId === owner || ver?.excluded)) er.ver = ver?.excludedReason ?? t('Chi verifica non può essere chi esegue l’azione.');
    setErrs(er);
    if (Object.keys(er).length) return;
    create.mutate(
      {
        originType: 'incident',
        originId: inc.id,
        kind,
        ...(ref ? { addresses: isGap ? 'detection_gap' : 'cause', addressesRef: ref } : {}),
        title: title.trim(),
        ownerId: owner,
        dueDate: due,
        closureCriterion: crit.trim(),
        expectedEvidence: ev.trim(),
        ...(verifierId ? { verifierId } : {}),
      },
      { onSuccess: (a) => onDone(t('Azione {code} creata: {name} la trova in «Le mie attività».', { code: a.code, name: ownerName ?? t('il responsabile') })) },
    );
  }

  return (
    <form className="measure-form" onSubmit={submit} noValidate aria-label={t('Nuova azione correttiva')}>
      <div className="field">
        <label htmlFor={ids.ref} className="field__label">{t('Che cosa corregge')}</label>
        <select
          id={ids.ref}
          className="select"
          value={ref}
          onChange={(e) => {
            setRef(e.target.value);
            setKind(gaps.some((g) => g.id === e.target.value) ? 'detective' : 'corrective');
          }}
        >
          <option value="">{t('Altro (non legata a una causa)')}</option>
          {causes.length > 0 && (
            <optgroup label={t('Cause')}>
              {causes.map((c) => (
                <option key={c.id} value={c.id}>{c.text}</option>
              ))}
            </optgroup>
          )}
          {gaps.length > 0 && (
            <optgroup label={t('Lacune nei controlli')}>
              {gaps.map((g) => (
                <option key={g.id} value={g.id}>{g.text}</option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      {isGap && (
        <div className="field">
          <label htmlFor={ids.kind} className="field__label">{t('Tipo di azione')}</label>
          <select id={ids.kind} className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="detective">{t('Di rilevazione: ce ne accorgeremo prima')}</option>
            <option value="preventive">{t('Preventiva: non succederà più')}</option>
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.title} className="field__label">{t('Che cosa va fatto')}</label>
        <input id={ids.title} className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-invalid={errs.title ? 'true' : 'false'} />
        {errs.title && <span className="field__error" role="alert">{errs.title}</span>}
      </div>
      <div className="form-row">
        <div className="field">
          <label htmlFor={ids.owner} className="field__label">{t('Chi la esegue (una persona)')}</label>
          <select id={ids.owner} className="select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-invalid={errs.owner ? 'true' : 'false'}>
            <option value="">{t('— scegli —')}</option>
            {owners.map((p) => (
              <option key={p.id} value={p.id} disabled={p.excluded}>{personOption(p, ROLE_TEXT)}</option>
            ))}
          </select>
          {errs.owner && <span className="field__error" role="alert">{errs.owner}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.due} className="field__label">{t('Entro quando')}</label>
          <input id={ids.due} className="input" type="date" value={due} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDue(e.target.value)} aria-invalid={errs.due ? 'true' : 'false'} />
          {errs.due && <span className="field__error" role="alert">{errs.due}</span>}
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.crit} className="field__label">{t('Come capiremo che ha funzionato (criterio di chiusura)')}</label>
        <span className="field__hint">{t('Si fissa adesso e poi non si modifica: sarà la base della verifica.')}</span>
        <textarea id={ids.crit} className="textarea" value={crit} onChange={(e) => setCrit(e.target.value)} aria-invalid={errs.crit ? 'true' : 'false'} />
        {errs.crit && <span className="field__error" role="alert">{errs.crit}</span>}
      </div>
      <div className="field">
        <label htmlFor={ids.ev} className="field__label">{t('Quale prova mostrerai')}</label>
        <input id={ids.ev} className="input" placeholder={t('es. procedura approvata e registro di dicembre')} value={ev} onChange={(e) => setEv(e.target.value)} aria-invalid={errs.ev ? 'true' : 'false'} />
        {errs.ev && <span className="field__error" role="alert">{errs.ev}</span>}
      </div>
      <div className="field">
        <label htmlFor={ids.ver} className="field__label">{t('Chi verifica che abbia funzionato')}</label>
        <select id={ids.ver} className="select" value={verifierId} onChange={(e) => setVerifier(e.target.value)} aria-invalid={errs.ver ? 'true' : 'false'}>
          {verifiers.map((p) => (
            <option key={p.id} value={p.id} disabled={p.excluded}>
              {personOption(p, ROLE_TEXT)}
              {!p.excluded && p.id === proposed?.id ? t(' (proposta)') : ''}
            </option>
          ))}
        </select>
        <span className="field__hint">{t('Deve essere una persona diversa da chi esegue l’azione.')}</span>
        {errs.ver && <span className="field__error" role="alert">{errs.ver}</span>}
      </div>
      {create.isError && (
        <div className="notice notice--warn" role="alert">
          {create.error instanceof ApiError && create.error.code === 'SEGREGATION_OF_DUTIES' && !create.error.details.rule ? t('Chi verifica non può essere chi esegue l’azione: scegli un’altra persona.') : errorMessage(create.error)}
        </div>
      )}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose}>{t('Annulla')}</button>
        <button type="submit" className="btn btn--primary" disabled={create.isPending}>{create.isPending ? t('Invio…') : t('Crea l’azione')}</button>
      </div>
    </form>
  );
}

/** Azioni dell'incidente: copertura di cause e lacune, elenco e creazione. */
export function IncidentActionsSection({ incident: inc, onDone, autoForm }: { incident: IncidentDetail; onDone: (msg: string) => void; autoForm: boolean }) {
  // 0.7.1: filtro per incidente d'origine
  const actions = useActions('all', { originId: inc.id });
  const rca = useRca(inc.id, !!inc.rca && ['validated'].includes(inc.rca.status));
  const canCreate = inc.allowedActions.includes('create_action');
  const [form, setForm] = useState<string | null>(autoForm ? '' : null);
  const list = useMemo(() => (actions.data ?? []).filter((a) => a.originId === inc.id), [actions.data, inc.id]);

  if (actions.isPending) return <Loading lines={2} label={t('Caricamento delle azioni…')} />;
  if (actions.isError) return <ErrorState error={actions.error} onRetry={() => void actions.refetch()} />;

  const causes = (rca.data?.rootCauses ?? []).filter((c) => c.canAct !== false);
  const gaps = rca.data?.detectionGaps ?? [];
  const coveredBy = (id: string, gap: boolean) => list.filter((a) => a.addressesRef === id && a.status !== 'withdrawn' && (gap ? a.kind !== 'corrective' : a.kind === 'corrective'));

  return (
    <div className="inc-section">
      {inc.rca?.status !== 'validated' && list.length === 0 && <p>{t('Le azioni correttive si decidono dopo la validazione dell’analisi delle cause.')}</p>}
      {(causes.length > 0 || gaps.length > 0) && (
        <ul className="coverage">
          {[...causes.map((c) => ({ ...c, gap: false })), ...gaps.map((g) => ({ ...g, gap: true }))].map((x) => {
            const by = coveredBy(x.id, x.gap);
            return (
              <li key={x.id} className={by.length ? 'is-covered' : 'is-missing'}>
                <span className="coverage__kind">{x.gap ? t('Lacuna') : t('Causa')}</span> {x.text}{' '}
                <span className="small">
                  {by.length ? `→ ${by.map((a) => a.code).join(', ')}` : t('→ manca un’azione')}
                  {!by.length && canCreate && (
                    <>
                      {' · '}
                      <button type="button" className="link-btn" onClick={() => setForm(x.id)}>{t('aggiungila')}</button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {list.length > 0 && (
        <ul className="act-list">
          {list.map((a) => (
            <ActionRow key={a.id} a={{ ...a, originLabel: a.kind ? t('azione {kind}', { kind: ACTION_KIND_TEXT[a.kind] ?? a.kind }) : null }} />
          ))}
        </ul>
      )}
      {canCreate && form === null && (
        <button type="button" className="btn" onClick={() => setForm('')}>
          {t('Aggiungi un’azione')}
        </button>
      )}
      {canCreate && form !== null && (
        <NewActionForm key={form} inc={inc} causes={causes} gaps={gaps} preset={form || (causes.find((c) => !coveredBy(c.id, false).length)?.id ?? gaps.find((g) => !coveredBy(g.id, true).length)?.id ?? '')} onClose={() => setForm(null)} onDone={(m) => { setForm(null); onDone(m); }} />
      )}
    </div>
  );
}
