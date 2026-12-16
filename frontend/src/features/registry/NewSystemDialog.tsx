import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useApplications, useCreateSystem, useSystems } from '../../api/hooks';
import { ApiError, errorMessage } from '../../api/client';
import type { NewSystemInput } from '../../api/types';
import { Modal } from '../../components/Modal';
import { USE_VS_APP } from '../../lib/vocabulary';
import { mediumDate } from '../../lib/format';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const ROLE_CHOICES: { value: string; label: string; roles?: string[] }[] = [
  { value: 'deployer', label: t('Lo usiamo (utilizzatore)'), roles: ['deployer'] },
  { value: 'provider', label: t('Lo sviluppiamo o lo forniamo con il nostro nome (fornitore)'), roles: ['provider'] },
  { value: 'both', label: t('Entrambe le cose'), roles: ['provider', 'deployer'] },
  { value: 'unknown', label: t('Non lo so ancora') },
];

const MAX_PILOT_DAYS = 180;

/** Errori della registrazione in parole semplici (sperimentazioni scadute, sostituzioni). */
function CreateError({ err, replacedId, replacedName, nameOf }: { err: unknown; replacedId: string | null; replacedName: string | null; nameOf: (id: string) => string | null }) {
  if (err instanceof ApiError) {
    const d = err.details;
    if (err.code === 'PILOT_EXPIRED_UNDECIDED') {
      const which = `«${String(d.name ?? '')}» (${String(d.code ?? '')})`;
      const link = typeof d.taskId === 'string' && <Link to={`/attivita/${d.taskId}`}>{t('Apri la decisione in sospeso')}</Link>;
      return replacedId && d.systemId === replacedId ? (
        tx('<strong>Questa sperimentazione non si può ancora sostituire.</strong> La sperimentazione {which} è scaduta e aspetta la decisione del CAIO: metterla in uso con il percorso completo oppure ritirarla. Prima decide il CAIO, poi si vede se serve una sostituzione. {link}', { strong: (c) => <strong>{c}</strong>, which, link })
      ) : (
        tx('<strong>Non si può avviare una nuova sperimentazione per ora.</strong> La sperimentazione {which} è scaduta e aspetta la decisione del CAIO: metterla in uso con il percorso completo oppure ritirarla. Dopo quella decisione potrai registrarne una nuova. {link}', { strong: (c) => <strong>{c}</strong>, which, link })
      );
    }
    if (err.code === 'SYSTEM_ALREADY_REPLACED') {
      const by = typeof d.replacedBy === 'string' ? d.replacedBy : null;
      return (
        <>
          <strong>{replacedName ? t('«{name}» è già stato sostituito', { name: replacedName }) : t('Questo impiego è già stato sostituito')}</strong>
          {by && nameOf(by) ? t(' da «{name}»', { name: nameOf(by) }) : ''}{t(': un impiego si sostituisce una volta sola. Scegli «No» nel campo «Sostituisce», oppure lavora sull’impiego che lo ha già sostituito.')}{' '}
          {by && <Link to={`/sistemi/${by}`}>{t('Apri l’impiego che lo sostituisce')}</Link>}
        </>
      );
    }
    if (err.code === 'VALIDATION_ERROR' && d.field === 'pilotEndsOn') {
      return (
        <>
          <strong>{t('La data di fine non va bene.')}</strong> {err.message.replace(/\d{4}-\d{2}-\d{2}/g, (x) => mediumDate(x))}.{' '}
          {replacedName ? t('La sperimentazione sostitutiva continua il periodo di quella che sostituisce e non può finire dopo di lei.') : ''}
        </>
      );
    }
  }
  return <>{t('L’impiego non è stato registrato: {error}', { error: errorMessage(err) })}</>;
}
const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Registrazione essenziale di un impiego (la registrazione guidata arriverà con il Wizard).
 * Campi: nome, a che cosa serve, applicativo, ruolo, sperimentazione o bozza.
 */
export function NewSystemDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string, pending: boolean) => void }) {
  const create = useCreateSystem();
  const apps = useApplications();
  const ids = {
    name: useId(), desc: useId(), app: useId(), newApp: useId(), pilot: useId(), nameErr: useId(), pilotErr: useId(), pilotHint: useId(),
    appHint: useId(), replaces: useId(), replacesHint: useId(),
  };
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [app, setApp] = useState('');
  const [newApp, setNewApp] = useState('');
  const [role, setRole] = useState('unknown');
  const [personal, setPersonal] = useState<'yes' | 'no' | 'unknown'>('unknown');
  const [mode, setMode] = useState<'draft' | 'pilot'>('draft');
  const [pilotEndsOn, setPilotEndsOn] = useState(isoIn(90));
  const [errors, setErrors] = useState<{ name?: string; pilot?: string }>({});
  const [replaces, setReplaces] = useState('');
  const systems = useSystems({});
  // 0.5.0: si sostituisce solo una sperimentazione ancora in corso, e non oltre la sua scadenza
  const replaceable = (systems.data ?? []).filter((s) => s.status === 'pilot' && !s.replacedBy && !!s.pilotEndsOn && s.pilotEndsOn >= isoIn(0));
  const replaced = replaceable.find((s) => s.id === replaces) ?? null;
  const maxEnd = replaced?.pilotEndsOn && replaced.pilotEndsOn < isoIn(MAX_PILOT_DAYS) ? replaced.pilotEndsOn : isoIn(MAX_PILOT_DAYS);

  function chooseReplaced(id: string) {
    setReplaces(id);
    const r = replaceable.find((s) => s.id === id);
    // la data proposta non va oltre la scadenza della sperimentazione sostituita
    if (r?.pilotEndsOn && pilotEndsOn > r.pilotEndsOn) setPilotEndsOn(r.pilotEndsOn);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!name.trim()) next.name = t('Il nome è obbligatorio.');
    if (mode === 'pilot' && (!pilotEndsOn || pilotEndsOn > maxEnd || pilotEndsOn < isoIn(0))) {
      next.pilot = replaced
        ? t('Indica una data entro il {date}: la nuova sperimentazione non può durare oltre quella che sostituisce.', { date: mediumDate(maxEnd) })
        : t('Indica una data entro {n} giorni da oggi.', { n: MAX_PILOT_DAYS });
    }
    setErrors(next);
    if (next.name || next.pilot) {
      document.getElementById(next.name ? ids.name : ids.pilot)?.focus();
      return;
    }
    const body: NewSystemInput = { name: name.trim(), lifecycleStatus: mode };
    if (description.trim()) body.description = description.trim();
    if (app === '__new' && newApp.trim()) body.applicationName = newApp.trim();
    else if (app && app !== '__new') body.applicationId = app;
    const roles = ROLE_CHOICES.find((r) => r.value === role)?.roles;
    if (roles) body.aiActRoles = roles;
    if (personal !== 'unknown') body.personalData = personal === 'yes';
    if (mode === 'pilot') body.pilotEndsOn = pilotEndsOn;
    if (mode === 'pilot' && replaces) body.replacesSystemId = replaces;
    create.mutate(body, { onSuccess: (s) => (s.id ? onCreated(s.id, !!s.pendingDeclaration) : onClose()) });
  }

  return (
    <Modal
      title={t('Registra un impiego dell’AI')}
      description={t('Bastano poche informazioni: il resto si completa dalla scheda, rispondendo alle domande che decidono gli obblighi.')}
      onClose={onClose}
      busy={create.isPending}
    >
      <form onSubmit={submit} noValidate className="form-grid">
        <div className="field">
          <label htmlFor={ids.name} className="field__label">{t('Nome dell’impiego (obbligatorio)')}</label>
          <input
            id={ids.name}
            className="input"
            value={name}
            placeholder={t('Es. Smistamento dei ticket di assistenza')}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={errors.name ? 'true' : 'false'}
            aria-describedby={errors.name ? ids.nameErr : undefined}
            autoComplete="off"
          />
          {errors.name && <span id={ids.nameErr} className="field__error" role="alert">{errors.name}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.desc} className="field__label">{t('A che cosa serve')}</label>
          <textarea id={ids.desc} className="textarea" style={{ minHeight: 70 }} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.app} className="field__label">{t('Applicativo che lo ospita')}</label>
          <span id={ids.appHint} className="field__hint">{USE_VS_APP}</span>
          <select id={ids.app} className="select" value={app} aria-describedby={ids.appHint} onChange={(e) => setApp(e.target.value)}>
            <option value="">{t('Nessuno / non lo so')}</option>
            {(apps.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.systems.length ? ` ${tp('(già {count} impiego)|(già {count} impieghi)', a.systems.length)}` : ''}
              </option>
            ))}
            <option value="__new">{t('Un altro applicativo…')}</option>
          </select>
          {app === '__new' && (
            <>
              <label htmlFor={ids.newApp} className="field__label small">{t('Nome dell’applicativo')}</label>
              <input id={ids.newApp} className="input" value={newApp} onChange={(e) => setNewApp(e.target.value)} />
            </>
          )}
        </div>
        <fieldset className="question">
          <legend>{t('Che cosa facciamo con questa AI?')}</legend>
          <div className="question__options" style={{ flexDirection: 'column' }}>
            {ROLE_CHOICES.map((r) => (
              <label key={r.value}>
                <input type="radio" name="role" value={r.value} checked={role === r.value} onChange={() => setRole(r.value)} />
                {r.label}
              </label>
            ))}
          </div>
          <div className="question__hint">
            {t('Serve a capire quali obblighi dell’AI Act valgono. Se la risposta toglie obblighi, vale dopo la conferma di Compliance: intanto l’impiego parte con gli obblighi del caso più prudente. Puoi andare avanti comunque.')}
          </div>
        </fieldset>
        <fieldset className="question">
          <legend>{t('Tratta dati personali?')}</legend>
          <div className="question__options">
            {([['yes', t('Sì')], ['no', t('No')], ['unknown', t('Non lo so ancora')]] as const).map(([v, l]) => (
              <label key={v}>
                <input type="radio" name="personal" checked={personal === v} onChange={() => setPersonal(v)} />
                {l}
              </label>
            ))}
          </div>
          <div className="question__hint">{t('Un «No» toglie gli obblighi privacy: vale dopo la conferma di Compliance, intanto restano.')}</div>
        </fieldset>
        <fieldset className="question">
          <legend>{t('Come parte?')}</legend>
          <div className="question__options" style={{ flexDirection: 'column' }}>
            <label>
              <input type="radio" name="mode" checked={mode === 'draft'} onChange={() => setMode('draft')} />
              {t('Da mettere in uso: parte il percorso di attivazione')}
            </label>
            <label>
              <input type="radio" name="mode" checked={mode === 'pilot'} onChange={() => setMode('pilot')} />
              {t('Sperimentazione a tempo (massimo {n} giorni)', { n: MAX_PILOT_DAYS })}
            </label>
          </div>
          {mode === 'pilot' && (
            <div className="field" style={{ marginTop: 8 }}>
              <label htmlFor={ids.pilot} className="field__label small">{t('La sperimentazione finisce il')}</label>
              <input
                id={ids.pilot}
                className="input"
                type="date"
                min={isoIn(0)}
                max={maxEnd}
                value={pilotEndsOn}
                onChange={(e) => setPilotEndsOn(e.target.value)}
                aria-invalid={errors.pilot ? 'true' : 'false'}
                aria-describedby={[ids.pilotHint, errors.pilot ? ids.pilotErr : ''].filter(Boolean).join(' ')}
              />
              <span id={ids.pilotHint} className="field__hint">
                {replaced
                  ? t('Al massimo fino al {date}, la scadenza della sperimentazione che sostituisce.', { date: mediumDate(maxEnd) })
                  : t('Al massimo {n} giorni da oggi.', { n: MAX_PILOT_DAYS })}
              </span>
              {errors.pilot && <span id={ids.pilotErr} className="field__error" role="alert">{errors.pilot}</span>}
            </div>
          )}
          {mode === 'pilot' && (
            <div className="field" style={{ marginTop: 8 }}>
              <label htmlFor={ids.replaces} className="field__label small">{t('Sostituisce una sperimentazione in corso (facoltativo)')}</label>
              <span id={ids.replacesHint} className="field__hint">
                {replaceable.length
                  ? t('Si può sostituire solo una sperimentazione ancora in corso, una volta sola: la nuova ne continua il periodo e finisce al più tardi alla stessa data.')
                  : t('Nessuna sperimentazione in corso da sostituire. Una sperimentazione già finita non si sostituisce con un’altra: va messa in uso con il percorso completo.')}
              </span>
              <select
                id={ids.replaces}
                className="select"
                value={replaces}
                aria-describedby={ids.replacesHint}
                disabled={replaceable.length === 0}
                onChange={(e) => chooseReplaced(e.target.value)}
              >
                <option value="">{t('No')}</option>
                {replaceable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.shortName} ({t('fino al {date}', { date: mediumDate(s.pilotEndsOn!) })})
                  </option>
                ))}
              </select>
            </div>
          )}
        </fieldset>
        {create.isError && (
          <div className="notice notice--warn" role="alert">
            <CreateError err={create.error} replacedId={replaced?.id ?? null} replacedName={replaced ? `${replaced.code} · ${replaced.shortName}` : null} nameOf={(id) => {
              const s = (systems.data ?? []).find((x) => x.id === id);
              return s ? `${s.code} · ${s.shortName}` : null;
            }} />
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={create.isPending}>
            {t('Annulla')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={create.isPending}>
            {create.isPending ? t('Registrazione…') : t('Registra')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
