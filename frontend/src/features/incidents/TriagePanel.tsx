import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { WhyItMatters } from '../../components/WhyItMatters';
import { ApiError, errorMessage } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { personOption, useNotAnIncident, usePeople, useTriage, type IncidentDetail } from '../../api/incidents';
import { isLapsed, lapsedText } from '../../lib/pendingReduction';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { whenText } from '../../lib/countdown';
import { computeSeverity, CONTAINMENT_LEVELS, DEFAULT_POLICY, EXTENT_OPTIONS, HARM_OPTIONS, REVERSIBILITY_OPTIONS, type Answer3 } from '../../lib/severity';
import { ANSWER3, FAMILY_OPTIONS, ROLE_TEXT } from './incidentText';
import { locale, t, tp } from '../../i18n';

/** Domanda a scelta singola con un esempio per ogni risposta (usata anche dalla revisione della gravità). */
export function Choice<T extends string | number>({ legend, help, options, value, onChange, name, error }: {
  legend: string;
  help?: ReactNode;
  options: readonly { value: T; label: string; example?: string }[];
  value: T | null;
  onChange: (v: T) => void;
  name: string;
  error?: string | null;
}) {
  const errId = useId();
  return (
    <fieldset className="field choice" aria-describedby={error ? errId : undefined}>
      <legend className="field__label">{legend}</legend>
      <div className="choice__row">
        {options.map((o) => (
          <label key={String(o.value)} className={`choice__pill${value === o.value ? ' is-on' : ''}`}>
            <input type="radio" name={name} value={String(o.value)} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>
              {o.label}
              {o.example && <span className="choice__example">{t('es. {example}', { example: o.example })}</span>}
            </span>
          </label>
        ))}
      </div>
      {help}
      {error && (
        <span id={errId} className="field__error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/**
 * Classificazione (§7.5): tre domande sulla gravità, due sulle norme, la domanda sull'art. 26(5) solo se
 * pertinente, il tipo di problema e il responsabile. La gravità calcolata resta sempre visibile.
 */
export function TriagePanel({ incident: inc, onDone }: { incident: IncidentDetail; onDone: (msg: string) => void }) {
  const sn = useShortNameOf();
  const me = useMe();
  const people = usePeople('incident_manager', { incidentId: inc.id });
  const triage = useTriage(inc.id);
  const notIncident = useNotAnIncident(inc.id);
  const n = useId();
  const [harm, setHarm] = useState<number | null>(null);
  const [extent, setExtent] = useState<number | null>(null);
  const [rev, setRev] = useState<number | null>(null);
  const [sic, setSic] = useState<Answer3 | null>(null);
  const [pdb, setPdb] = useState<Answer3 | null>(null);
  const [bhr, setBhr] = useState<Answer3 | null>(null);
  const [art265, setArt265] = useState<'yes' | 'no' | null>(null);
  const [family, setFamily] = useState<string | null>(null);
  const [manager, setManager] = useState<string>('');
  const [rationale, setRationale] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notOpen, setNotOpen] = useState(false);
  const [notWhy, setNotWhy] = useState('');
  const [notErr, setNotErr] = useState<string | null>(null);
  const ids = { mgr: useId(), why: useId(), not: useId() };

  // art. 26(5): la domanda c'è solo se il requisito vale per l'impiego ed è già in vigore
  const art265Asked = inc.legal.art26_5.relevant && inc.legal.art26_5.inForce;
  const candidates = useMemo(() => people.data ?? [], [people.data]);
  const managerId = manager || (me.data && candidates.some((p) => p.id === me.data!.id && !p.excluded) ? me.data.id : '');

  const sev = computeSeverity({ harmLevel: harm, extent, reversibility: rev, seriousIncidentCandidate: sic, personalDataBreach: pdb, art26_5Risk: art265 });
  const containHours = sev ? DEFAULT_POLICY.containmentHours[sev.value] : null;
  const containBy = containHours && inc.times.detectedAt ? new Date(new Date(inc.times.detectedAt).getTime() + containHours * 3_600_000).toISOString() : null;
  const minLevel = sev ? (art265 === 'yes' ? 'c4' : DEFAULT_POLICY.minLevel[sev.value]) : null;
  const minLabel = CONTAINMENT_LEVELS.find((l) => l.level === minLevel)?.label;
  const aware = inc.times.becameAwareAt ?? inc.times.detectedAt;
  const gdprBy = aware ? new Date(new Date(aware).getTime() + 72 * 3_600_000).toISOString() : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!harm) errs.harm = t('Scegli una risposta.');
    if (!extent) errs.extent = t('Scegli una risposta.');
    if (!rev) errs.rev = t('Scegli una risposta.');
    if (!sic) errs.sic = t('Scegli una risposta: «Da valutare» va bene.');
    if (!pdb) errs.pdb = t('Scegli una risposta: «Da valutare» va bene.');
    if (pdb === 'yes' && !bhr) errs.bhr = t('Scegli una risposta.');
    if (art265Asked && !art265) errs.art265 = t('Scegli una risposta.');
    if (!family) errs.family = t('Scegli il tipo di problema.');
    if (!managerId) errs.mgr = t('Indica chi segue l’incidente fino alla chiusura.');
    if (rationale.trim().length < MIN_RATIONALE) errs.why = t('Scrivi almeno {n} caratteri: perché queste risposte.', { n: MIN_RATIONALE });
    setErrors(errs);
    if (Object.keys(errs).length) {
      // si porta la persona alla prima domanda senza risposta, invece di lasciarla a cercare
      window.setTimeout(() => {
        const first = (e.currentTarget as HTMLFormElement | null)?.querySelector?.('.field__error') ?? document.querySelector('form.triage .field__error');
        (first?.closest('fieldset, .field') as HTMLElement | null)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      }, 0);
      return;
    }
    triage.mutate(
      {
        family: family!,
        harmLevel: harm!,
        extent: extent!,
        reversibility: rev!,
        seriousIncidentCandidate: sic!,
        personalDataBreach: pdb!,
        ...(pdb === 'yes' ? { breachHighRisk: bhr! } : {}),
        ...(art265Asked ? { art26_5Risk: art265! } : {}),
        incidentManagerId: managerId,
        rationale: rationale.trim(),
      },
      { onSuccess: () => onDone(t('Classificazione registrata: {text}.', { text: sev?.explanation.split('.')[0] ?? '' })) },
    );
  }

  function proposeNot() {
    if (notWhy.trim().length < MIN_RATIONALE) {
      setNotErr(t('Scrivi almeno {n} caratteri: perché non è un incidente.', { n: MIN_RATIONALE }));
      return;
    }
    setNotErr(null);
    notIncident.mutate(notWhy.trim(), { onSuccess: (res) => onDone(isLapsed(res) ? lapsedText('incident_not_incident') : t('Proposta registrata: serve la conferma di un’altra persona (Compliance o CAIO). Nel frattempo è un incidente e la classificazione prosegue.')) });
  }

  const serverError = triage.isError
    ? triage.error instanceof ApiError && triage.error.code === 'SEGREGATION_OF_DUTIES'
      ? t('Non puoi classificare questo incidente perché sei responsabile dell’impiego «{name}»: la gravità la decide un’altra persona{who}.', { name: sn(inc.system.id, inc.system.name), who: inc.people.classifier ? ` (${inc.people.classifier.name})` : '' })
      : errorMessage(triage.error)
    : null;

  return (
    <form className="triage" onSubmit={submit} noValidate aria-label={t('Classificazione dell’incidente')}>
      <div className="triage__questions">
        <Choice legend={t('1. Quanto è grave per le persone?')} name={`${n}h`} options={HARM_OPTIONS} value={harm} onChange={setHarm} error={errors.harm} />
        <Choice legend={t('2. Quante persone o casi tocca?')} name={`${n}e`} options={EXTENT_OPTIONS} value={extent} onChange={setExtent} error={errors.extent} />
        <Choice legend={t('3. Si può rimediare?')} name={`${n}r`} options={REVERSIBILITY_OPTIONS} value={rev} onChange={setRev} error={errors.rev} />
        <Choice
          legend={t('4. Potrebbe essere un incidente grave secondo l’AI Act?')}
          name={`${n}s`}
          options={ANSWER3}
          value={sic}
          onChange={setSic}
          error={errors.sic}
          help={
            <details className="hint-more">
              <summary>{t('Che cosa vuol dire «grave»?')}</summary>
              {t('Per esempio morte o danno grave alla salute, grave perturbazione di infrastrutture critiche, violazione di obblighi a tutela dei diritti fondamentali, danno grave a beni o ambiente. ')}<em>{t('(Riassunto dell’art. 3(49) AI Act, da validare con un legale.)')}</em>
            </details>
          }
        />
        <Choice legend={t('5. Dati personali persi, esposti, alterati o non disponibili?')} name={`${n}p`} options={ANSWER3} value={pdb} onChange={setPdb} error={errors.pdb} />
        {pdb === 'yes' && <Choice legend={t('Rischio elevato per le persone?')} name={`${n}b`} options={ANSWER3} value={bhr} onChange={setBhr} error={errors.bhr} />}
        {art265Asked && (
          <Choice
            legend={t('6. C’è motivo di ritenere che, anche usandolo secondo le istruzioni, il sistema presenti un rischio per salute, sicurezza o diritti?')}
            name={`${n}a`}
            options={[{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No') }] as const}
            value={art265}
            onChange={setArt265}
            error={errors.art265}
          />
        )}
        <Choice legend={t('{n}. Di che tipo di problema si tratta?', { n: art265Asked ? 7 : 6 })} name={`${n}f`} options={FAMILY_OPTIONS} value={family} onChange={setFamily} error={errors.family} />
        <div className="field">
          <label htmlFor={ids.mgr} className="field__label">
            {t('{n}. Chi segue l’incidente fino alla chiusura?', { n: art265Asked ? 8 : 7 })}
          </label>
          <span className="field__hint">{t('Una sola persona: limita il danno, scrive l’analisi delle cause e decide le azioni.')}</span>
          <select id={ids.mgr} className="select" value={managerId} onChange={(e) => setManager(e.target.value)} aria-invalid={errors.mgr ? 'true' : 'false'}>
            <option value="">{t('— scegli —')}</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id} disabled={p.excluded}>
                {personOption(p, ROLE_TEXT)}
                {p.id === me.data?.id ? t(' (tu)') : ''}
              </option>
            ))}
          </select>
          {errors.mgr && <span className="field__error" role="alert">{errors.mgr}</span>}
        </div>
      </div>

      <aside className="triage__result" aria-live="polite" aria-label={t('Gravità calcolata')}>
        <div className="eyebrow">{t('Risultato')}</div>
        {sev ? (
          <>
            <p className="triage__sev">
              {t('Gravità: ')}<strong>{sev.explanation.split('.')[0]}</strong>.
            </p>
            <p className="small">{sev.explanation.split('. ').slice(1).join('. ')}</p>
            <p className="small">
              {containBy
                ? t('Contenimento di norma entro {when}; minimo «{level}».', { when: whenText(containBy), level: minLabel })
                : t('Per questa gravità il contenimento è facoltativo.')}
            </p>
          </>
        ) : (
          <p className="small muted">{t('Rispondi alle prime tre domande: qui compare la gravità con il perché.')}</p>
        )}
        <p className="small">
          <strong>{t('Comunicazioni:')}</strong>{' '}
          {pdb === 'yes'
            ? t('Garante privacy: entro 72 ore dalla conoscenza, cioè entro {when}.', { when: whenText(gdprBy) })
            : pdb === 'to_assess'
              ? t('Garante privacy: da valutare subito (termine di 72 ore dalla conoscenza).')
              : pdb === 'no'
                ? t('Garante: no, nessuna violazione di dati.')
                : t('le calcola la piattaforma dalle risposte e dal profilo del sistema.')}
          {inc.legal.art26_5.inForceFrom && !inc.legal.art26_5.inForce && t(' L’obbligo di sospendere l’uso e avvisare il fornitore se il sistema è rischioso anche usato come previsto non vale ancora per questo impiego (dal {date}).', { date: new Date(inc.legal.art26_5.inForceFrom).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) })}
        </p>
        {inc.legal.art26_5.inForceFrom && !inc.legal.art26_5.inForce && (
          <WhyItMatters
            why={t('Chi usa un sistema ad alto rischio deve fermarlo e avvisare il fornitore se ha motivo di ritenere che sia rischioso anche usato secondo le istruzioni.')}
            law={t('AI Act, art. 26(5)')}
            checkWithLawyer
          />
        )}
      </aside>

      <div className="field triage__why">
        <label htmlFor={ids.why} className="field__label">
          {t('Perché queste risposte (obbligatorio)')}
        </label>
        <textarea id={ids.why} className="textarea" value={rationale} onChange={(e) => setRationale(e.target.value)} aria-invalid={errors.why ? 'true' : 'false'} />
        {errors.why && <span className="field__error" role="alert">{errors.why}</span>}
      </div>

      {serverError && (
        <div className="notice notice--warn" role="alert">
          {serverError}
        </div>
      )}

      {Object.keys(errors).length > 0 && (
        <p className="field__error" role="status">
          {tp('Manca una risposta: sono segnate in rosso qui sopra.|Mancano {count} risposte: sono segnate in rosso qui sopra.', Object.keys(errors).length)}
        </p>
      )}
      <div className="triage__actions">
        <button type="submit" className="btn btn--primary btn--cta" disabled={triage.isPending}>
          {triage.isPending ? t('Invio in corso…') : t('Conferma la classificazione')}
        </button>
      </div>

      <details className="collapsible" open={notOpen} onToggle={(e) => setNotOpen((e.target as HTMLDetailsElement).open)}>
        <summary>{t('Non è un incidente?')}</summary>
        <p className="small">{t('Se dopo averlo guardato non si tratta di un problema del sistema, proponilo con il motivo: lo conferma un’altra persona (Compliance o CAIO). Resta comunque tra i casi dubbi.')}</p>
        <div className="field">
          <label htmlFor={ids.not} className="field__label">
            {t('Perché non è un incidente')}
          </label>
          <textarea id={ids.not} className="textarea" value={notWhy} onChange={(e) => setNotWhy(e.target.value)} />
          {notErr && <span className="field__error" role="alert">{notErr}</span>}
        </div>
        {notIncident.isError && <div className="notice notice--warn" role="alert">{errorMessage(notIncident.error)}</div>}
        <button type="button" className="btn" onClick={proposeNot} disabled={notIncident.isPending}>
          {t('Proponi «non è un incidente»')}
        </button>
      </details>
    </form>
  );
}
