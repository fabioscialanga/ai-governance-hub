import { useState } from 'react';
import { Link } from 'react-router';
import {
  GROUP_BY_LABEL, useComparison, useComparisonGroup, useDecideReference, useSetReference, useWithdrawReference,
  type ComparisonView, type GroupBy, type Indicator, type ReferenceResult,
} from '../../api/comparison';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { t, tp } from '../../i18n';
import { dayText, Field, FormDialog, parseNumber } from '../initiatives/IniShared';

const TITLE = t('Confronto');
const LEAD = t('Gli indicatori di governo messi a confronto con voi stessi: nel tempo e tra gruppi di impieghi. Mai tra persone.');
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`);
const MONTHS = [t('gennaio–marzo'), t('aprile–giugno'), t('luglio–settembre'), t('ottobre–dicembre')];
/** «2026-Q4» → «ottobre–dicembre 2026». */
export const quarter = (p: string | null | undefined) => {
  const m = /^(\d{4})-Q([1-4])$/.exec(p ?? '');
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : p ?? '';
};
/** Il motivo del server («regole diverse (score-1.1.0)») detto in parole. */
const reasonText = (r: string | null) => (!r ? '' : /regole diverse|different rules/i.test(r) ? t('le regole di calcolo erano diverse') : r);

/** Piccola linea dei trimestri confrontabili: dal più vecchio al più recente, solo valori con le stesse regole. */
function Trend({ i }: { i: Indicator }) {
  const points = [...i.previous.filter((p) => p.comparable && p.value !== null)].reverse().map((p) => ({ period: p.period, value: p.value! }));
  if (i.current?.value !== null && i.current?.value !== undefined) points.push({ period: i.current.period, value: i.current.value });
  const notComparable = i.previous.filter((p) => !p.comparable);
  if (points.length < 2 && !notComparable.length) return null;
  return (
    <p className="small muted cmp-trend">
      {points.length >= 2 && <>{t('Nel tempo: {list}.', { list: points.map((p) => `${quarter(p.period)} ${p.value}%`).join(' → ') })}</>}
      {notComparable.map((p) => (p.reason ? t(' {period}: non confrontabile, {reason}.', { period: quarter(p.period), reason: reasonText(p.reason) }) : t(' {period}: non confrontabile.', { period: quarter(p.period) }))).join('')}
    </p>
  );
}

function IndicatorRow({ i, canSet, onSet, onWithdraw }: { i: Indicator; canSet: boolean; onSet: () => void; onWithdraw: () => void }) {
  const r = i.reference;
  return (
    <li className="cmp-ind">
      <div className="cmp-ind__text">
        <span className="cmp-ind__label">{i.label}</span>
        <span>{i.sentence}</span>
        {i.current && i.current.numerator !== null && i.current.denominator !== null && (
          <span className="small muted">{t('{count} su {total}, {period}.', { count: i.current.numerator, total: i.current.denominator, period: quarter(i.current.period) })}</span>
        )}
        <Trend i={i} />
        {r && <span className="small">{t('Riferimento: {kind}, {value}', { kind: r.kindLabel, value: pct(r.value) })}{r.sourceText ? ` — ${r.sourceText}` : ''}.</span>}
        {r?.pending && <span className="small cmp-pending">{r.pending.sentence || t('È stato proposto di cambiarlo: decide {name}.', { name: r.pending.deciderName })}</span>}
      </div>
      {canSet && (
        <div className="cmp-ind__actions">
          <button type="button" className="btn btn--sm" onClick={onSet}>
            {r ? t('Cambia il riferimento') : t('Imposta un riferimento')}<span className="sr-only">: {i.label}</span>
          </button>
          {r && !r.pending && (
            <button type="button" className="btn btn--sm btn--ghost" onClick={onWithdraw}>
              {t('Ritira')}<span className="sr-only">{t(' il riferimento di {name}', { name: i.label })}</span>
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function GroupSystems({ groupBy, groupKey }: { groupBy: GroupBy; groupKey: string }) {
  const q = useComparisonGroup(groupBy, groupKey);
  if (q.isPending) return <Loading label={t('Sto leggendo gli impieghi del gruppo…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const g = q.data;
  return (
    <div className="cmp-group-detail">
      <p className="small">
        <strong>{g.label}</strong>: {tp('un impiego|{count} impieghi', g.systems.length)}
        {g.merged.length ? t(' (qui confluiscono {list})', { list: g.merged.join(', ') }) : ''}.
      </p>
      <ul className="plain-list cmp-systems">
        {g.systems.map((s) => (
          <li key={s.id}><Link to={`/sistemi/${encodeURIComponent(s.id)}`}>{s.name}</Link> <span className="small muted">· {s.lifecycleLabel}</span></li>
        ))}
      </ul>
      {g.note && <p className="small muted">{g.note}</p>}
    </div>
  );
}

function Groups({ v, groupBy, setGroupBy }: { v: ComparisonView; groupBy: GroupBy | null; setGroupBy: (g: GroupBy) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const g = v.groups;
  return (
    <section className="card cmp-groups" aria-labelledby="cmp-groups-h">
      <h2 id="cmp-groups-h" className="card__title">{t('Confronta per gruppi di impieghi')}</h2>
      <fieldset className="cmp-choices">
        <legend className="small">{t('Confronta per:')}</legend>
        {v.groupOptions.map((o) => (
          <button key={o.key} type="button" className={`btn btn--sm${groupBy === o.key ? ' btn--primary' : ''}`} aria-pressed={groupBy === o.key} onClick={() => { setOpen(null); setGroupBy(o.key); }}>
            {o.label || GROUP_BY_LABEL[o.key]}
          </button>
        ))}
      </fieldset>
      {!groupBy && <p className="small muted">{t('Scegli un criterio: i gruppi compaiono in un ordine fisso, mai per valore.')}</p>}
      {groupBy && g && g.groupBy === groupBy && (
        g.items.length === 0 ? (
          <p className="small">{g.note ?? t('Troppo pochi impieghi per confrontare gruppi con questo criterio.')}</p>
        ) : (
          <>
            <div className="cmp-scroll">
            <table className="table table--stack cmp-table">
              <caption className="sr-only">{t('Valori per {group}', { group: g.label })}</caption>
              <thead>
                <tr>
                  <th scope="col">{g.label}</th>
                  <th scope="col">{t('Impieghi')}</th>
                  {v.indicators.map((i) => <th key={i.key} scope="col">{i.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {g.items.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">
                      <button type="button" className="link-btn" aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? null : row.key)}>
                        {row.label}
                      </button>
                      {row.merged.length > 0 && <span className="small muted cmp-merged"> ({row.merged.join(', ')})</span>}
                      {open === row.key && <GroupSystems groupBy={groupBy} groupKey={row.key} />}
                    </th>
                    <td data-label={t('Impieghi')}>{row.systems}</td>
                    {v.indicators.map((i) => (
                      <td key={i.key} data-label={i.label}>
                        {row.hiddenValues.includes(i.key) || row.values[i.key] === null || row.values[i.key] === undefined
                          ? <span className="muted" title={row.hiddenText ?? undefined}>{t('non mostrato')}</span>
                          : pct(row.values[i.key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            {g.items.some((r) => r.hiddenValues.length) && <p className="small muted">{t('«Non mostrato»: {why}', { why: g.items.find((r) => r.hiddenText)?.hiddenText ?? t('troppo pochi impieghi per mostrare il valore senza riconoscere le persone.') })}</p>}
            {g.note && <p className="small muted">{g.note}</p>}
          </>
        )
      )}
      {groupBy && (!g || g.groupBy !== groupBy) && <Loading label={t('Sto leggendo i gruppi…')} />}
    </section>
  );
}

function SetDialog({ v, indicatorKey, onClose, onDone }: { v: ComparisonView; indicatorKey: string | null; onClose: () => void; onDone: (r: ReferenceResult) => void }) {
  const set = useSetReference();
  const [key, setKey] = useState(indicatorKey ?? v.indicators[0]?.key ?? '');
  const [kind, setKind] = useState<'internal_target' | 'external_cited'>('internal_target');
  const [value, setValue] = useState('');
  const [source, setSource] = useState('');
  const [why, setWhy] = useState('');
  const ind = v.indicators.find((i) => i.key === key);
  const n = parseNumber(value);
  const lower = ind?.reference && n !== null && n < ind.reference.value;
  function submit() {
    if (!ind) return t('Scegli l’indicatore.');
    if (n === null || n < 0 || n > 100) return t('Scrivi il valore come percentuale, da 0 a 100.');
    if (kind === 'external_cited' && source.trim().length < 10) return t('Per un valore di una fonte esterna scrivi la fonte (titolo, autore, anno), almeno 10 caratteri.');
    if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
    set.mutate({ indicatorKey: ind.key, kind, value: n, ...(source.trim() ? { sourceText: source.trim() } : {}), rationale: why.trim() }, { onSuccess: (r) => { onDone(r); onClose(); } });
    return null;
  }
  return (
    <FormDialog title={t('Imposta un riferimento')} description={t('È un valore dichiarato da voi: la piattaforma lo mostra accanto all’indicatore, non lo verifica.')} confirmLabel={lower ? t('Proponi il riferimento più basso') : t('Imposta il riferimento')} pending={set.isPending} error={set.error} onSubmit={submit} onClose={onClose}>
      <div className="field">
        <label className="field__label" htmlFor="cmp-ind">{t('Indicatore')}</label>
        <select id="cmp-ind" className="select" value={key} onChange={(e) => setKey(e.target.value)}>
          {v.indicators.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
        </select>
      </div>
      <fieldset className="field">
        <legend className="field__label">{t('Tipo')}</legend>
        <label className="choice-line"><input type="radio" name="cmp-kind" checked={kind === 'internal_target'} onChange={() => setKind('internal_target')} /> {t('Obiettivo interno (una vostra decisione)')}</label>
        <label className="choice-line"><input type="radio" name="cmp-kind" checked={kind === 'external_cited'} onChange={() => setKind('external_cited')} /> {t('Valore di una fonte esterna (citato da voi, non verificato)')}</label>
      </fieldset>
      <Field label={t('Valore (%)')} value={value} onChange={setValue} inputMode="decimal" help={ind?.reference ? t('Quello attuale è {value}%.', { value: ind.reference.value }) : undefined} />
      {lower && <p className="notice notice--warn small" role="status">{t('È più basso di quello attuale: lo approva un’altra persona. Fino ad allora vale quello attuale.')}</p>}
      <Field label={kind === 'external_cited' ? t('Fonte (titolo, autore, anno)') : t('Decisione interna a cui si riferisce (facoltativa)')} value={source} onChange={setSource} />
      <Field label={t('Perché')} value={why} onChange={setWhy} area />
    </FormDialog>
  );
}

function WithdrawDialog({ i, onClose, onDone }: { i: Indicator; onClose: () => void; onDone: (r: ReferenceResult) => void }) {
  const w = useWithdrawReference(i.reference?.id ?? '');
  const [why, setWhy] = useState('');
  return (
    <FormDialog
      title={t('Ritira il riferimento di «{name}»', { name: i.label })}
      description={t('Ritirare un riferimento vale come abbassarlo: lo approva un’altra persona e, fino ad allora, resta quello attuale.')}
      confirmLabel={t('Proponi il ritiro')}
      pending={w.isPending}
      error={w.error}
      onSubmit={() => {
        if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
        w.mutate({ rationale: why.trim() }, { onSuccess: (r) => { onDone(r); onClose(); } });
        return null;
      }}
      onClose={onClose}
    >
      <Field label={t('Perché')} value={why} onChange={setWhy} area />
    </FormDialog>
  );
}

function DecideDialog({ v, referenceId, onClose }: { v: ComparisonView; referenceId: string; onClose: () => void }) {
  const d = useDecideReference(referenceId);
  const [choice, setChoice] = useState<'approve' | 'reject' | null>(null);
  const [why, setWhy] = useState('');
  const ind = v.indicators.find((i) => i.reference?.pending?.id === referenceId);
  const p = ind?.reference?.pending;
  return (
    <FormDialog
      title={t('Decidi sul nuovo riferimento')}
      description={ind && p ? <>{t('«{name}»: oggi {now}, proposto {proposed}.', { name: ind.label, now: pct(ind.reference!.value), proposed: p.action === 'withdraw' ? t('il ritiro') : pct(p.value) })} {p.dueDate ? t('Decidi entro il {date}.', { date: dayText(p.dueDate) }) : ''} {t('Se non decidi resta quello attuale.')}</> : t('Se non decidi resta il riferimento attuale.')}
      confirmLabel={choice === 'reject' ? t('Mantieni quello attuale') : t('Approva il nuovo riferimento')}
      pending={d.isPending}
      error={d.error}
      onSubmit={() => {
        if (!choice) return t('Scegli se approvare o mantenere quello attuale.');
        if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
        d.mutate({ decision: choice, rationale: why.trim() }, { onSuccess: onClose });
        return null;
      }}
      onClose={onClose}
    >
      <fieldset className="field">
        <legend className="field__label">{t('La tua decisione')}</legend>
        <label className="choice-line"><input type="radio" name="cmp-dec" checked={choice === 'approve'} onChange={() => setChoice('approve')} /> {t('Approva il nuovo riferimento')}</label>
        <label className="choice-line"><input type="radio" name="cmp-dec" checked={choice === 'reject'} onChange={() => setChoice('reject')} /> {t('Mantieni quello attuale')}</label>
      </fieldset>
      <Field label={t('Perché')} value={why} onChange={setWhy} area />
    </FormDialog>
  );
}

/** «Confronto» (§10.1): una pagina da leggere; chi ha il permesso imposta riferimenti, chi decide un abbassamento decide. */
export function ComparisonPage() {
  const [groupBy, setGroupBy] = useState<GroupBy | null>(null);
  const q = useComparison(groupBy);
  const [setting, setSetting] = useState<{ key: string | null } | null>(null);
  const [withdrawing, setWithdrawing] = useState<Indicator | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (q.isPending) return <div className="inc-page"><StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Sto leggendo gli indicatori…') }} /><Loading label={t('Caricamento del confronto…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Non riesco a leggere il confronto'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const v = q.data;
  const na = v.nextAction;
  const decideId = na?.kind === 'decide_reference' ? na.referenceId : null;
  const onDone = (r: ReferenceResult) => setDone(r.status === 'awaiting_decision' ? (r.whatHappensNext ?? `${t('Lo decide {name}.', { name: r.deciderName ?? t('un’altra persona') })} ${r.meanwhile ?? t('Fino ad allora vale il riferimento attuale.')}`) : (r.whatHappensNext ?? t('Il riferimento è in vigore.')));
  return (
    <div className="inc-page cmp-page">
      <StatusHeader
        title={TITLE}
        status={v.headline || LEAD}
        actor={decideId ? { who: 'you', does: t('decidi sul nuovo riferimento') } : { who: 'none', label: v.actorText }}
        action={
          decideId ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setDeciding(decideId)}>{na?.label || t('Decidi')}</button>
            : na?.kind === 'set_reference' && v.canSetReference ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setSetting({ key: null })}>{na.label || t('Imposta un obiettivo interno')}</button>
              : undefined
        }
      >
        <p className="small cmp-boundary">{v.boundary}</p>
      </StatusHeader>

      {done && <p className="notice" role="status">{done}</p>}

      <section aria-labelledby="cmp-ind-h">
        <h2 id="cmp-ind-h" className="eyebrow">{t('Indicatori')}{v.period ? `, ${quarter(v.period)}` : ''}</h2>
        <ul className="plain-list cmp-inds" aria-label={t('Indicatori')}>
          {v.indicators.map((i) => (
            <IndicatorRow key={i.key} i={i} canSet={v.canSetReference} onSet={() => setSetting({ key: i.key })} onWithdraw={() => setWithdrawing(i)} />
          ))}
        </ul>
        {v.notice && <p className="small muted">{v.notice}</p>}
      </section>

      <Groups v={v} groupBy={groupBy} setGroupBy={setGroupBy} />

      {v.history && v.history.length > 0 && (
        <details className="collapsible">
          <summary>{t('Storia dei riferimenti')} <span className="inc-details__hint">{v.history.length}</span></summary>
          <ul className="plain-list cmp-history">
            {v.history.map((h) => (
              <li key={h.id} className="small">
                <strong>{h.label}</strong>: {h.action === 'withdraw' ? t('ritiro') : `${h.kindLabel}, ${pct(h.value)}`}
                {h.previousValue !== null ? t(' (prima {value})', { value: pct(h.previousValue) }) : ''} · {h.statusLabel}
                {h.proposedByName ? t(' · proposto da {name}', { name: h.proposedByName }) : ''}{h.createdAt ? t(' il {date}', { date: dayText(h.createdAt) }) : ''}
                {h.decidedByName ? `${t(' · deciso da {name}', { name: h.decidedByName })}${h.decidedAt ? t(' il {date}', { date: dayText(h.decidedAt) }) : ''}` : ''}
                {h.rationale ? <> — «{h.rationale}»</> : null}
              </li>
            ))}
          </ul>
        </details>
      )}

      <WhyItMatters
        why={v.whyItMatters ?? t('Guardarsi nel tempo e tra gruppi di impieghi mostra dove il governo regge e dove no, senza confrontarsi con chi lavora in condizioni diverse.')}
        example={t('Un gruppo con pochi impieghi non compare da solo: confluisce in «Altri», così nessuno viene riconosciuto.')}
        law={t('Scambio di informazioni tra imprese concorrenti, rilevante per il futuro confronto con altre organizzazioni')}
        checkWithLawyer
      />
      {setting && <SetDialog v={v} indicatorKey={setting.key} onClose={() => setSetting(null)} onDone={onDone} />}
      {withdrawing && <WithdrawDialog i={withdrawing} onClose={() => setWithdrawing(null)} onDone={onDone} />}
      {deciding && <DecideDialog v={v} referenceId={deciding} onClose={() => setDeciding(null)} />}
    </div>
  );
}
