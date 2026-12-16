import { useId, useMemo, useState } from 'react';
import { errorMessage } from '../../api/client';
import { useCatalogRequirements, useUpdateSystem } from '../../api/hooks';
import { DeclarationSummary } from '../../components/DeclarationSummary';
import type { Declaration, ObligationsChange, ProfileFact } from '../../api/types';
import { Modal } from '../../components/Modal';
import { RationaleDialog } from '../../components/RationaleDialog';
import { useVocabulary } from '../../lib/useVocabulary';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

type Value = ProfileFact['value'];

const ROLE_FACT = 'system.aiActRoles';

const same = (a: Value, b: Value) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function Question({ fact, value, open, onChange }: { fact: ProfileFact; value: Value; open: boolean; onChange: (v: Value) => void }) {
  const name = useId();
  const voc = useVocabulary();
  const q = { question: fact.question ?? voc.factText(fact.key).question, askWho: fact.askWho ?? voc.factText(fact.key).askWho };
  const unknown = value === null || value === undefined;
  return (
    <fieldset className={`question${open && unknown ? ' question--open' : ''}`}>
      <legend>{q.question}</legend>
      {fact.pendingValue !== undefined && (
        <div className="pending-tag">
          {t('Risposta proposta e in attesa di conferma: «{value}». Intanto vale quella qui sotto.', { value: voc.valueText(fact.key, fact.pendingValue) })}
        </div>
      )}
      {fact.type === 'boolean' && (
        <div className="question__options">
          {[
            [true, t('Sì')],
            [false, t('No')],
            [null, t('Non lo so ancora')],
          ].map(([v, label]) => (
            <label key={String(v)}>
              <input type="radio" name={name} checked={same(value, v as Value)} onChange={() => onChange(v as Value)} />
              {label as string}
            </label>
          ))}
        </div>
      )}
      {fact.type === 'enum' && (
        <div className="question__options">
          {[...(fact.values ?? []), null].map((v) => (
            <label key={String(v)}>
              <input type="radio" name={name} checked={same(value, v)} onChange={() => onChange(v)} />
              {v === null ? t('Non lo so ancora') : voc.valueText(fact.key, v)}
            </label>
          ))}
        </div>
      )}
      {fact.type === 'enumArray' && (
        <div className="question__options">
          {(fact.values ?? []).map((v) => {
            const arr = Array.isArray(value) ? value : [];
            return (
              <label key={v}>
                <input
                  type="checkbox"
                  checked={arr.includes(v)}
                  onChange={(e) => onChange(e.target.checked ? [...arr, v] : arr.filter((x) => x !== v))}
                />
                {voc.valueText(fact.key, v)}
              </label>
            );
          })}
          <label>
            <input type="checkbox" checked={unknown} onChange={(e) => onChange(e.target.checked ? null : [])} />
            {t('Non lo so ancora')}
          </label>
        </div>
      )}
      <div className="question__hint">
        {open && unknown ? t('Risposta mancante. ') : ''}{t('Chi lo sa di solito: {who}.', { who: q.askWho })}
      </div>
    </fieldset>
  );
}

interface Props {
  systemId: string;
  facts: ProfileFact[];
  /** fatti ignoti che rendono "da chiarire" qualche obbligo (chiavi con prefisso "system.") */
  openFacts: string[];
  onClose: () => void;
}

/**
 * Domande sull'impiego che decidono quali obblighi valgono.
 * Salva con PATCH /systems/:id { profile, rationale } e mostra che cosa è cambiato negli obblighi.
 */
export function ProfileDialog({ systemId, facts, openFacts, onClose }: Props) {
  const voc = useVocabulary();
  // Il ruolo AI Act non è un fatto del profilo: si aggiorna con il campo aiActRoles (stesso PATCH).
  const editable = useMemo(() => facts.filter((f) => f.editable || f.key === ROLE_FACT), [facts]);
  const [values, setValues] = useState<Record<string, Value>>(() => Object.fromEntries(editable.map((f) => [f.key, f.value])));
  const [showAll, setShowAll] = useState(openFacts.length === 0);
  // Le domande aperte all'apertura: dopo il salvataggio la scheda si ricarica e le domande cambiano.
  const [initialOpen] = useState(openFacts);
  const [askRationale, setAskRationale] = useState(false);
  const [result, setResult] = useState<{ obligations: ObligationsChange | null; declaration: Declaration | null; changedFields: string[] } | undefined>(undefined);
  const update = useUpdateSystem(systemId);
  const reqs = useCatalogRequirements();

  const open = editable.filter((f) => openFacts.includes(f.key));
  const others = editable.filter((f) => !openFacts.includes(f.key));
  const changed = editable.filter((f) => !same(values[f.key], f.value));

  const label = (code: string) => {
    const r = reqs.data?.find((x) => x.code === code);
    return r ? `${r.reference} — ${r.title}` : code;
  };

  if (result !== undefined) {
    const o = result.obligations;
    const d = result.declaration;
    const applied = result.changedFields.length > 0;
    const nothing = !o || o.added.length + o.removed.length + o.changed.length === 0;
    const resolved = initialOpen.filter((k) => !(o?.openFacts ?? initialOpen).includes(k));
    return (
      <Modal key="result" title={d && !applied ? t('Risposte in attesa di conferma') : t('Risposte salvate')} onClose={onClose}>
        {applied && (
          <div role="status" className="notice">
            {nothing ? t('Le risposte valgono già; gli obblighi di questo impiego non cambiano.') : t('Le risposte valgono già. Ecco che cosa cambia negli obblighi:')}
            {resolved.length > 0 && t(' Il dubbio è chiarito: se c’era un’attività per chiarirlo, si è chiusa da sola.')}
          </div>
        )}
        {o && o.added.length > 0 && (
          <div>
            <strong>{t('Ora valgono anche')}</strong>
            <ul>{o.added.map((c) => <li key={c}>{label(c)}</li>)}</ul>
          </div>
        )}
        {o && o.removed.length > 0 && (
          <div>
            <strong>{t('Non valgono più')}</strong>
            <ul>{o.removed.map((c) => <li key={c}>{label(c)}</li>)}</ul>
          </div>
        )}
        {o && o.changed.length > 0 && (
          <div>
            <strong>{t('Cambiano (per esempio da «da chiarire» a «vale»)')}</strong>
            <ul>{o.changed.map((c) => <li key={c}>{label(c)}</li>)}</ul>
          </div>
        )}
        {d && (
          <div className="pending-card" role="status">
            <div className="pending-card__label">{t('In attesa di conferma')}</div>
            <p style={{ margin: 0 }}>
              {applied
                ? tx('Una parte di ciò che hai dichiarato toglie o rinvia degli obblighi: è registrato ma <b>vale solo dopo la conferma di {name}</b>, che ha ricevuto una verifica tra le sue attività. Intanto valgono le risposte e gli obblighi di prima.', { b: (c) => <strong>{c}</strong>, name: d.confirmerName ?? t('un’altra persona') })
                : tx('Ciò che hai dichiarato toglie o rinvia degli obblighi: è registrato ma <b>vale solo dopo la conferma di {name}</b>, che ha ricevuto una verifica tra le sue attività. Intanto valgono le risposte e gli obblighi di prima.', { b: (c) => <strong>{c}</strong>, name: d.confirmerName ?? t('un’altra persona') })}
            </p>
            <DeclarationSummary d={d} />
          </div>
        )}
        {o && o.openFacts.length > 0 && (
          <p className="small" style={{ margin: 0 }}>
            {tp('Restano {count} domanda senza risposta:|Restano {count} domande senza risposta:', o.openFacts.length)}{' '}
            {o.openFacts.map((k) => voc.factText(k).question).join(' ')}
          </p>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>
            {t('Chiudi')}
          </button>
        </div>
      </Modal>
    );
  }

  if (askRationale) {
    return (
      <RationaleDialog
        title={t('Perché cambiano queste risposte')}
        description={tp('{count} risposta cambiata. Se una risposta toglie o rinvia obblighi, varrà solo dopo la conferma di un’altra persona.|{count} risposte cambiate. Se una risposta toglie o rinvia obblighi, varrà solo dopo la conferma di un’altra persona.', changed.length)}
        confirmLabel={t('Salva le risposte')}
        pending={update.isPending}
        serverError={update.isError ? errorMessage(update.error) : undefined}
        onClose={() => setAskRationale(false)}
        onSubmit={(rationale) => {
          const profile = Object.fromEntries(
            changed.filter((f) => f.key !== ROLE_FACT).map((f) => [f.key.replace(/^system\./, ''), values[f.key] ?? null]),
          );
          const body: Record<string, unknown> & { rationale: string } = { rationale };
          if (Object.keys(profile).length) body.profile = profile;
          if (changed.some((f) => f.key === ROLE_FACT) && Array.isArray(values[ROLE_FACT])) body.aiActRoles = values[ROLE_FACT];
          update.mutate(body, { onSuccess: (r) => setResult(r) });
        }}
      />
    );
  }
  return (
    <Modal
      title={t('Domande sull’impiego')}
      description={t('Le risposte decidono quali obblighi valgono. Se non sai rispondere lascia «Non lo so ancora»: l’obbligo resta da chiarire, non diventa un errore.')}
      onClose={onClose}
    >
      <form
        className="facts-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed.length > 0) setAskRationale(true);
        }}
      >
        {open.length > 0 && (
          <>
            <h3 className="chain-group-title">{t('Senza risposta ({n})', { n: open.length })}</h3>
            {open.map((f) => (
              <Question key={f.key} fact={f} open value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
            ))}
          </>
        )}
        {others.length > 0 &&
          (showAll ? (
            <>
              <h3 className="chain-group-title">{t('Già risposte')}</h3>
              {others.map((f) => (
                <Question key={f.key} fact={f} open={false} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
              ))}
            </>
          ) : (
            <button type="button" className="link-btn" onClick={() => setShowAll(true)}>
              {t('Rivedi anche le altre {n} risposte', { n: others.length })}
            </button>
          ))}
        {editable.length === 0 && <p>{t('Non ci sono informazioni modificabili per questo impiego.')}</p>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('Annulla')}
          </button>
          <button type="submit" className="btn btn--primary" aria-disabled={changed.length === 0 ? 'true' : undefined}>
            {changed.length === 0 ? t('Nessuna risposta cambiata') : t('Continua ({n})', { n: changed.length })}
          </button>
        </div>
      </form>
    </Modal>
  );
}
