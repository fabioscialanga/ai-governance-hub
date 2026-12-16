import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { CSV_MAX_BYTES, CSV_MAX_ROWS, useCreatePoint, useImportMetrics, useRecordMetrics, useRegisterTimeBasis, type IdentifyInput, type MetricsInput, type MetricsResult } from '../../api/oversight';
import { Modal } from '../../components/Modal';
import { longDate } from '../../lib/format';
import { Choice, SignalList } from './OversightShared';
import { useSystem } from '../../api/hooks';
import { EFFECT_OPTIONS, firstUploadMonth, lastClosedMonth, METRICS_MAX_MONTHS_BACK, oversightError, periodText, REVERSIBILITY, romeToday, SUBJECT_OPTIONS } from './oversightText';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/* ---------- Descrizione della decisione (usata da «Indica una decisione» e dal passo 1) ---------- */

export interface IdentifyDraft {
  name: string;
  whereFormed: string;
  affects: string;
  effectType: string | null;
  reversibility: number | null;
  volumePerMonth: string;
  automatedWithoutReview: boolean | null;
  subjectMatter: string;
}
export const emptyDraft = (): IdentifyDraft => ({ name: '', whereFormed: '', affects: '', effectType: null, reversibility: null, volumePerMonth: '', automatedWithoutReview: null, subjectMatter: 'other' });

/** Controlli lato client (il server ripete gli stessi): una frase per campo. */
export function checkDraft(d: IdentifyDraft): Record<string, string> {
  const e: Record<string, string> = {};
  if (d.name.trim().length < 3) e.name = t('Scrivi che cosa viene deciso, in poche parole.');
  if (d.whereFormed.trim().length < 10) e.whereFormed = t('Scrivi dove si decide davvero (almeno 10 caratteri).');
  if (d.affects.trim().length < 2) e.affects = t('Scrivi chi riceve l’effetto della decisione.');
  if (!d.effectType) e.effectType = t('Scegli che effetto ha la decisione.');
  if (!d.reversibility) e.reversibility = t('Scegli quanto si può rimediare.');
  if (d.volumePerMonth.trim() && !/^\d+$/.test(d.volumePerMonth.trim())) e.volumePerMonth = t('Scrivi un numero intero, senza punti.');
  if (d.automatedWithoutReview === null) e.automatedWithoutReview = t('Rispondi sì o no.');
  return e;
}
export function draftToInput(d: IdentifyDraft): IdentifyInput {
  return {
    name: d.name.trim(), whereFormed: d.whereFormed.trim(), affects: d.affects.trim(), effectType: d.effectType ?? '', reversibility: d.reversibility ?? 0,
    volumePerMonth: d.volumePerMonth.trim() ? Number(d.volumePerMonth.trim()) : undefined, automatedWithoutReview: d.automatedWithoutReview ?? false, subjectMatter: d.subjectMatter,
  };
}

export function IdentifyFields({ d, set, errors }: { d: IdentifyDraft; set: (p: Partial<IdentifyDraft>) => void; errors: Record<string, string> }) {
  const ids = { name: useId(), where: useId(), affects: useId(), volume: useId() };
  const err = (k: string) => (errors[k] ? <span className="field__error" role="alert">{errors[k]}</span> : null);
  return (
    <>
      <div className="field">
        <label htmlFor={ids.name} className="field__label">{t('Che cosa viene deciso?')}</label>
        <input id={ids.name} className="input" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('Es. Esclusione dei candidati dalla selezione')} aria-invalid={errors.name ? 'true' : 'false'} />
        {err('name')}
      </div>
      <div className="field">
        <label htmlFor={ids.where} className="field__label">{t('Dove si decide davvero?')}</label>
        <span className="field__help small muted">{t('Il momento in cui l’esito diventa effettivo: chi lo vede, con quale strumento, prima o dopo che la persona lo riceva.')}</span>
        <textarea id={ids.where} className="input" rows={3} value={d.whereFormed} onChange={(e) => set({ whereFormed: e.target.value })} aria-invalid={errors.whereFormed ? 'true' : 'false'} />
        {err('whereFormed')}
      </div>
      <div className="field">
        <label htmlFor={ids.affects} className="field__label">{t('Chi riceve l’effetto?')}</label>
        <input id={ids.affects} className="input" value={d.affects} onChange={(e) => set({ affects: e.target.value })} placeholder={t('Es. candidati esterni')} aria-invalid={errors.affects ? 'true' : 'false'} />
        {err('affects')}
      </div>
      <Choice legend={t('Che effetto ha sulla persona?')} name="effectType" options={EFFECT_OPTIONS} value={d.effectType} onChange={(v) => set({ effectType: v })} error={errors.effectType} />
      <Choice legend={t('Se l’esito è sbagliato, si può rimediare?')} name="reversibility" options={REVERSIBILITY.map((o) => ({ value: o.value, label: o.label }))} value={d.reversibility} onChange={(v) => set({ reversibility: v })} error={errors.reversibility} />
      <Choice
        legend={t('L’esito arriva alla persona senza che nessuno lo guardi?')}
        help={<span className="small muted">{t('Per esempio un rifiuto inviato in automatico. Non c’entra se qualcuno lo potrebbe guardare: conta se oggi lo guarda.')}</span>}
        name="automatedWithoutReview"
        options={[{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No, una persona lo vede prima') }]}
        value={d.automatedWithoutReview === null ? null : d.automatedWithoutReview ? 'yes' : 'no'}
        onChange={(v) => set({ automatedWithoutReview: v === 'yes' })}
        error={errors.automatedWithoutReview}
      />
      <Choice legend={t('Riguarda uno di questi ambiti?')} name="subjectMatter" options={SUBJECT_OPTIONS} value={d.subjectMatter} onChange={(v) => set({ subjectMatter: v })} />
      <div className="field">
        <label htmlFor={ids.volume} className="field__label">{t('Quante decisioni al mese, circa?')} <span className="muted">{t('(facoltativo)')}</span></label>
        <input id={ids.volume} className="input ovs-narrow" inputMode="numeric" value={d.volumePerMonth} onChange={(e) => set({ volumePerMonth: e.target.value })} aria-invalid={errors.volumePerMonth ? 'true' : 'false'} />
        {err('volumePerMonth')}
      </div>
    </>
  );
}

/** «Indica una decisione» (§7.3 passo 1): la descrizione; la categoria si propone dopo e si conferma nella pagina del punto. */
export function NewPointDialog({ systemId, systemName, onClose }: { systemId: string; systemName: string | null; onClose: () => void }) {
  const create = useCreatePoint(systemId);
  const navigate = useNavigate();
  const [d, setD] = useState<IdentifyDraft>(emptyDraft());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<IdentifyDraft>) => setD((x) => ({ ...x, ...p }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs = checkDraft(d);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    create.mutate(draftToInput(d), { onSuccess: (p) => { onClose(); navigate(`/sorveglianza/punti/${p.id}`); } });
  }

  return (
    <Modal title={systemName ? t('Indica una decisione di {name}', { name: systemName }) : t('Indica una decisione')} description={t('Un punto in cui il sistema contribuisce a decidere qualcosa su una persona. Dopo il salvataggio la piattaforma propone una categoria: la confermi tu.')} onClose={onClose} busy={create.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <IdentifyFields d={d} set={set} errors={errors} />
        {create.isError && <div className="notice notice--warn" role="alert">{oversightError(create.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={create.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={create.isPending}>{create.isPending ? t('Salvataggio…') : t('Salva e vedi la proposta')}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Dati del mese (§7.4) ---------- */

const intOrUndef = (s: string) => (s.trim() === '' ? undefined : /^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);

function resultSentence(r: MetricsResult): string {
  if (r.signals.length === 0) return t('Dati di {period} registrati: nessun segnale. Il controllo risulta reale per questo mese.', { period: periodText(r.period) });
  const alarms = r.signals.filter((s) => s.level === 'alarm').length;
  return alarms
    ? t('Dati di {period} registrati: {signals}.', { period: periodText(r.period), signals: tp('un segnale in allarme|{count} segnali in allarme', alarms) })
    : t('Dati di {period} registrati, con un segnale da tenere d’occhio.', { period: periodText(r.period) });
}

/** Riga ripetuta per punto e mese (sorv-0.2.1, T-177): il server non importa niente e lo dice riga per riga. */
const DUPLICATE_RE = /stesso punto e mese|una sola riga per punto e mese|righe ripetute|same point and month|one row per point and month|repeated rows/i;
const DUPLICATE_LINE_RE = /già presenti alla riga|ripetuti più avanti|already on row|repeated further down/i;

/** Esito dell'import CSV in parole: quante righe, e se il file è stato rifiutato per righe ripetute. */
export function ImportResult({ r }: { r: { imported: number; rejected: { line: number; reason: string }[] } }) {
  const duplicated = r.imported === 0 && r.rejected.length > 0 && r.rejected.some((x) => DUPLICATE_RE.test(x.reason));
  if (duplicated) {
    const dupLines = r.rejected.filter((x) => DUPLICATE_LINE_RE.test(x.reason));
    const shown = dupLines.length ? dupLines : r.rejected;
    return (
      <div role="status" className="notice notice--warn small" style={{ marginTop: 8 }}>
        <strong>{t('Nel file lo stesso mese compare più volte per la stessa decisione: non abbiamo importato niente.')}</strong>{' '}
        {t('Tieni una sola riga per decisione e mese, poi carica di nuovo il file.')}
        <ul className="plain-list">
          {shown.map((x) => (
            <li key={x.line}>{t('Riga {n}:', { n: x.line })} {x.reason}</li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div role="status" className="small" style={{ marginTop: 8 }}>
      {r.imported === 0 ? t('Nessuna riga importata: correggi le righe qui sotto e carica di nuovo il file.') : tp('Importata {count} riga.|Importate {count} righe.', r.imported)}
      {r.rejected.length > 0 && (
        <ul className="plain-list">
          {r.rejected.map((x) => (
            <li key={x.line}>{t('Riga {n}:', { n: x.line })} {x.reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * «Carica i dati del mese»: cinque numeri obbligatori, gli altri facoltativi. Solo numeri aggregati, mai nomi.
 * Il tempo mediano richiede la base registrata (chi è informato e perché): senza, il campo è disattivato.
 */
export function MetricsDialog({ pointId, pointName, pointCode, systemId, period: initialPeriod, minReviewSeconds, timeBasisRegistered, onClose }: {
  pointId: string;
  pointName: string;
  pointCode: string;
  /** per leggere l'entrata in esercizio dell'impiego: prima di quel mese non si caricano dati (sorv-0.2.1) */
  systemId?: string;
  period: string | null;
  minReviewSeconds: number | null;
  timeBasisRegistered: boolean;
  onClose: () => void;
}) {
  const record = useRecordMetrics(pointId);
  const importCsv = useImportMetrics();
  const system = useSystem(systemId);
  const firstMonth = firstUploadMonth(system.data?.activatedAt ?? null);
  const fromActivation = !!system.data?.activatedAt && firstMonth === system.data.activatedAt.slice(0, 7);
  const ids = { period: useId(), total: useId(), reviewed: useId(), auto: useId(), dev: useId(), median: useId(), unc: useId(), uncDev: useId(), reasons: useId(), file: useId() };
  const [period, setPeriod] = useState(initialPeriod ?? lastClosedMonth());
  const [v, setV] = useState({ totalCritical: '', reviewed: '', autoWithoutReview: '', deviations: '', median: '', uncertainCases: '', uncertainDeviations: '', missingOrRepeatedReasons: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<MetricsResult | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const serverField = record.error instanceof ApiError ? String(record.error.details.field ?? '') : '';

  function submit(e: FormEvent) {
    e.preventDefault();
    const n = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, intOrUndef(x)])) as Record<keyof typeof v, number | undefined>;
    const errs: Record<string, string> = {};
    if (!/^\d{4}-\d{2}$/.test(period)) errs.period = t('Scegli il mese.');
    else if (period > lastClosedMonth()) errs.period = t('Si caricano solo mesi già chiusi.');
    else if (period < firstMonth) errs.period = `${t('Mese troppo vecchio: si caricano i dati da {month} in poi', { month: periodText(firstMonth) })}${fromActivation ? t(' (entrata in esercizio dell’impiego)') : t(' (al più {n} mesi indietro)', { n: METRICS_MAX_MONTHS_BACK })}.`;
    for (const k of ['totalCritical', 'reviewed', 'autoWithoutReview', 'deviations'] as const) {
      if (n[k] === undefined) errs[k] = t('Obbligatorio: scrivi 0 se non ce ne sono.');
      else if (Number.isNaN(n[k])) errs[k] = t('Scrivi un numero intero, senza punti.');
    }
    for (const k of ['median', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons'] as const) if (Number.isNaN(n[k])) errs[k] = t('Scrivi un numero intero, senza punti.');
    if (!errs.totalCritical && !errs.reviewed && !errs.autoWithoutReview && n.reviewed! + n.autoWithoutReview! !== n.totalCritical) {
      errs.totalCritical = t('Esaminate ({reviewed}) più senza esame ({auto}) devono dare il totale ({total}).', { reviewed: n.reviewed, auto: n.autoWithoutReview, total: n.totalCritical });
    }
    if (!errs.deviations && !errs.reviewed && n.deviations! > n.reviewed!) errs.deviations = t('Gli esiti cambiati non possono essere più delle decisioni esaminate.');
    // stessi controlli del server (sorv-0.2.0, S.12 punto 11)
    const ok = (x: number | undefined): x is number => x !== undefined && !Number.isNaN(x);
    if (!errs.uncertainCases && ok(n.uncertainCases) && ok(n.totalCritical) && n.uncertainCases > n.totalCritical) errs.uncertainCases = t('I casi incerti non possono essere più del totale.');
    if (!errs.uncertainDeviations && ok(n.uncertainDeviations)) {
      if (!ok(n.uncertainCases)) errs.uncertainDeviations = t('Indica prima quanti sono i casi incerti.');
      else if (n.uncertainDeviations > n.uncertainCases) errs.uncertainDeviations = t('Gli esiti cambiati sui casi incerti non possono essere più dei casi incerti.');
      else if (ok(n.deviations) && n.uncertainDeviations > n.deviations) errs.uncertainDeviations = t('Gli esiti cambiati sui casi incerti non possono essere più degli esiti cambiati.');
    }
    if (!errs.missingOrRepeatedReasons && ok(n.missingOrRepeatedReasons) && ok(n.reviewed) && n.missingOrRepeatedReasons > n.reviewed) errs.missingOrRepeatedReasons = t('Non possono essere più delle decisioni esaminate.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const body: MetricsInput = { period, totalCritical: n.totalCritical!, reviewed: n.reviewed!, autoWithoutReview: n.autoWithoutReview!, deviations: n.deviations! };
    if (n.median !== undefined) body.medianReviewSeconds = { ordinary: n.median };
    if (n.uncertainCases !== undefined) body.uncertainCases = n.uncertainCases;
    if (n.uncertainDeviations !== undefined) body.uncertainDeviations = n.uncertainDeviations;
    if (n.missingOrRepeatedReasons !== undefined) body.missingOrRepeatedReasons = n.missingOrRepeatedReasons;
    record.mutate(body, { onSuccess: setResult });
  }

  if (result) {
    const early = result.actionsCreated.find((a) => a.kind === 'early_verification');
    return (
      <Modal title={t('Dati registrati')} onClose={onClose}>
        <div role="status" className={`ovs-result${result.signals.some((s) => s.level === 'alarm') ? ' is-alarm' : ''}`}>
          <p style={{ margin: 0 }}>{resultSentence(result)}</p>
          <SignalList signals={result.signals} />
          {early && <p className="small" style={{ marginBottom: 0 }}>{t('È stata chiesta una verifica anticipata e chi può sospendere ha ricevuto un’attività per valutare se farlo.')}</p>}
        </div>
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }

  const field = (k: keyof typeof v, id: string, label: string, help?: string, disabled = false) => {
    const msg = errors[k] ?? (serverField && (serverField === k || (k === 'median' && serverField === 'medianReviewSeconds')) ? oversightError(record.error) : null);
    return (
      <div className="field">
        <label htmlFor={id} className="field__label">{label}</label>
        <input id={id} className="input ovs-narrow" inputMode="numeric" value={v[k]} onChange={set(k)} disabled={disabled} aria-invalid={msg ? 'true' : 'false'} />
        {help && <span className="field__help small muted">{help}</span>}
        {msg && <span className="field__error" role="alert">{msg}</span>}
      </div>
    );
  };

  return (
    <Modal title={t('Carica i dati: {name}', { name: pointName })} description={t('Numeri del mese per questa decisione, presi dal sistema o dal registro dei revisori. Solo totali: la piattaforma non riceve nomi né le scelte dei singoli.')} onClose={onClose} busy={record.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.period} className="field__label">{t('Mese')}</label>
          <input id={ids.period} className="input ovs-narrow" type="month" value={period} min={firstMonth} max={lastClosedMonth()} onChange={(e) => setPeriod(e.target.value)} aria-invalid={errors.period || serverField === 'period' ? 'true' : 'false'} aria-describedby={`${ids.period}-help`} />
          <span id={`${ids.period}-help`} className="field__help small muted">{t('Da {from} a {to}: solo mesi chiusi', { from: periodText(firstMonth), to: periodText(lastClosedMonth()) })}{fromActivation ? t(', dall’entrata in esercizio dell’impiego') : t(', al più {n} mesi indietro', { n: METRICS_MAX_MONTHS_BACK })}.</span>
          {errors.period && <span className="field__error" role="alert">{errors.period}</span>}
          {!errors.period && serverField === 'period' && <span className="field__error" role="alert">{oversightError(record.error)}</span>}
        </div>
        <div className="ovs-grid2">
          {field('totalCritical', ids.total, t('Decisioni in totale'))}
          {field('reviewed', ids.reviewed, t('Esaminate da una persona'))}
          {field('autoWithoutReview', ids.auto, t('Prese senza esame'))}
          {field('deviations', ids.dev, t('Esiti cambiati da chi esamina'), t('Quante volte la persona non ha confermato la proposta del sistema.'))}
        </div>
        {timeBasisRegistered ? (
          field('median', ids.median, t('Tempo mediano d’esame, in secondi'), minReviewSeconds ? t('Il minimo stimato per un esame reale è {n} secondi.', { n: minReviewSeconds }) : undefined)
        ) : (
          <>
            {field('median', ids.median, t('Tempo mediano d’esame, in secondi'), undefined, true)}
            <p className="small muted ovs-tight">{t('Per caricare i tempi serve prima la base: chi è stato informato e perché. La registra il CAIO, Compliance o HR nella pagina «Sorveglianza umana».')}</p>
          </>
        )}
        <details className="collapsible">
          <summary>{t('Casi incerti')} <span className="inc-details__hint">{t('facoltativo, se il sistema li segnala')}</span></summary>
          <div className="ovs-grid2">
            {field('uncertainCases', ids.unc, t('Casi segnalati come incerti'))}
            {field('uncertainDeviations', ids.uncDev, t('Di questi, esiti cambiati'))}
          </div>
        </details>
        <details className="collapsible">
          <summary>{t('Motivazioni')} <span className="inc-details__hint">{t('facoltativo')}</span></summary>
          {field('missingOrRepeatedReasons', ids.reasons, t('Esami con la motivazione mancante o copiata'), t('Quante decisioni esaminate non hanno un perché scritto, o lo hanno identico a molte altre: è un segnale di esame solo formale.'))}
        </details>
        {record.isError && !serverField && <div className="notice notice--warn" role="alert">{oversightError(record.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={record.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={record.isPending}>{record.isPending ? t('Registrazione…') : t('Registra i dati')}</button>
        </div>
      </form>
      <details className="collapsible">
        <summary>{t('Importa da file CSV')}</summary>
        <p className="small">
          {t('Intestazione:')} <code>pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations</code>{t(', più se servono')} <code>medianReviewSecondsOrdinary,uncertainCases,uncertainDeviations,missingOrRepeatedReasons</code>
          {tx('. Il codice di questa decisione è {code}. Al massimo {rows} righe e {kb} KB. Una colonna non prevista (per esempio nomi o identificativi di persone) fa rifiutare tutto il file.', { code: <code>{pointCode}</code>, rows: CSV_MAX_ROWS, kb: CSV_MAX_BYTES / 1024 })}
        </p>
        <div className="field">
          <label htmlFor={ids.file} className="field__label">{t('File CSV')}</label>
          <input
            id={ids.file}
            type="file"
            accept=".csv,text/csv"
            aria-invalid={fileError ? 'true' : 'false'}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFileError(f && f.size > CSV_MAX_BYTES ? t('Il file è troppo grande ({size} KB): al massimo {max} KB.', { size: Math.ceil(f.size / 1024), max: CSV_MAX_BYTES / 1024 }) : null);
              setFile(f && f.size <= CSV_MAX_BYTES ? f : null);
            }}
          />
          {fileError && <span className="field__error" role="alert">{fileError}</span>}
        </div>
        <button type="button" className="btn btn--sm" disabled={!file || importCsv.isPending} onClick={() => file && importCsv.mutate(file)}>
          {importCsv.isPending ? t('Importazione…') : t('Importa')}
        </button>
        {importCsv.data && <ImportResult r={importCsv.data} />}
        {importCsv.isError && <p className="field__error" role="alert">{oversightError(importCsv.error)}</p>}
      </details>
    </Modal>
  );
}

/* ---------- Base per i dati sui tempi (§2.5, U5) ---------- */

/** Registra la base: il documento con cui le persone sono informate e la data. Vale per tutta l’organizzazione. */
export function TimeBasisDialog({ current, onClose }: { current: { registered: boolean; documentTitle: string | null; workersInformedAt: string | null }; onClose: () => void }) {
  const reg = useRegisterTimeBasis();
  const ids = { title: useId(), date: useId(), file: useId() };
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!file) errs.file = t('Allega il documento con cui le persone sono state informate.');
    if (title.trim().length < 3) errs.title = t('Scrivi il titolo del documento.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.date = t('Indica la data.');
    else if (date > romeToday()) errs.date = t('La data non può essere nel futuro.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    reg.mutate({ file: file!, title: title.trim(), workersInformedAt: date, scope: 'tenant' }, { onSuccess: onClose });
  }

  return (
    <Modal
      title={t('Registra la base per i dati sui tempi')}
      description={`${t('I tempi d’esame servono a valutare il controllo, non le persone. Prima di caricarli, chi esamina va informato.')} ${current.registered ? `${t('Oggi vale «{doc}»', { doc: current.documentTitle ?? t('documento registrato') })}${current.workersInformedAt ? `, ${t('persone informate il {date}', { date: longDate(current.workersInformedAt) })}` : ''}${t(': la nuova base la sostituisce.')}` : ''}`}
      onClose={onClose}
      busy={reg.isPending}
    >
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.file} className="field__label">{t('Documento')}</label>
          <span className="field__help small muted">{t('Per esempio l’informativa o l’accordo con le rappresentanze.')}</span>
          <input id={ids.file} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-invalid={errors.file ? 'true' : 'false'} />
          {errors.file && <span className="field__error" role="alert">{errors.file}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.title} className="field__label">{t('Titolo')}</label>
          <input id={ids.title} className="input" value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={errors.title ? 'true' : 'false'} />
          {errors.title && <span className="field__error" role="alert">{errors.title}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date} className="field__label">{t('Le persone sono state informate il')}</label>
          <input id={ids.date} className="input ovs-narrow" type="date" value={date} max={romeToday()} onChange={(e) => setDate(e.target.value)} aria-invalid={errors.date ? 'true' : 'false'} />
          {errors.date && <span className="field__error" role="alert">{errors.date}</span>}
        </div>
        {reg.isError && <div className="notice notice--warn" role="alert">{oversightError(reg.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={reg.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={reg.isPending}>{reg.isPending ? t('Registrazione…') : t('Registra la base')}</button>
        </div>
      </form>
    </Modal>
  );
}
