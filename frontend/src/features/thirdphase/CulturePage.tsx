import { useState } from 'react';
import { Link } from 'react-router';
import { useCultureOverview, useCultureSettings, useDiscardSurvey, useImportSurvey, usePublishSurvey, useQuestionLibrary, type CultureOverview } from '../../api/culture';
import { useMe } from '../../api/hooks';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
import { Field, FormDialog, IniError } from '../initiatives/IniShared';

const TITLE = t('Cultura e adesione');
const LEAD = t('Non misura chi ha fatto i corsi: misura come le persone vedono gli strumenti AI e quanto condividono.');

/** Semestri proposti nel caricamento: quello in corso e il precedente («AAAA-S1» / «AAAA-S2»). */
function semesters(): { value: string; label: string }[] {
  const d = new Date();
  const y = d.getUTCFullYear();
  const cur = d.getUTCMonth() < 6 ? 1 : 2;
  const prev = cur === 1 ? { y: y - 1, s: 2 } : { y, s: 1 };
  const label = (yy: number, s: number) => (s === 1 ? t('primo semestre {year}', { year: yy }) : t('secondo semestre {year}', { year: yy }));
  return [{ value: `${y}-S${cur}`, label: label(y, cur) }, { value: `${prev.y}-S${prev.s}`, label: label(prev.y, prev.s) }];
}

function UploadDialog({ version, onClose, onDone }: { version: string; onClose: () => void; onDone: (m: string) => void }) {
  const up = useImportSurvey();
  const opts = semesters();
  const [period, setPeriod] = useState(opts[0].value);
  const [file, setFile] = useState<File | null>(null);
  return (
    <FormDialog
      title={t('Carica i risultati del questionario')}
      description={t('Un file CSV con una riga per area e le risposte già sommate: mai una riga per persona. Il file non si conserva: restano solo i totali.')}
      confirmLabel={t('Conferma il caricamento')}
      pending={up.isPending}
      error={up.error}
      onClose={onClose}
      onSubmit={() => {
        if (!file) return t('Scegli il file con i risultati.');
        up.mutate({ period, questionSetVersion: version, file }, {
          onSuccess: (r) => { onDone([r.preview, r.ignored.length ? t('Colonne ignorate: {list}.', { list: r.ignored.join(', ') }) : '', r.whatHappensNext].filter(Boolean).join(' ')); onClose(); },
        });
        return null;
      }}
    >
      <div className="field">
        <label className="field__label" htmlFor="cul-per">{t('1. Semestre')}</label>
        <select id="cul-per" className="select" value={period} onChange={(e) => setPeriod(e.target.value)}>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="cul-file">{t('2. File dei risultati (CSV)')}</label>
        <input id="cul-file" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <span className="field__hint">{t('Le aree sotto la soglia di anonimato fanno rifiutare il file per intero: nulla viene salvato.')}</span>
      </div>
    </FormDialog>
  );
}

function Summary({ o }: { o: CultureOverview }) {
  const p = o.perceptions;
  const e = o.experiences;
  return (
    <div className="sh-numbers cul-numbers">
      <div className="card sh-number">
        <div className="sh-number__value">{p?.value ?? '—'} <span className="muted">{t('su 100')}</span></div>
        <div className="sh-number__label">{t('Percezioni')}{o.periodLabel ? `, ${o.periodLabel}` : ''}</div>
        {p && <p className="small muted sh-tight">{p.previous !== null ? (p.comparable ? t('Prima {value}, confrontabile. ', { value: p.previous }) : t('Prima {value}, non confrontabile. ', { value: p.previous })) : ''}{p.comparableNote ?? ''}{p.scaleNote ? ` ${p.scaleNote}.` : ''}</p>}
      </div>
      <div className="card sh-number">
        <div className="sh-number__value">{e?.publishedInPeriod ?? '—'}</div>
        <div className="sh-number__label">{t('Esperienze pubblicate nel semestre')}</div>
        {e && <p className="small muted sh-tight">{tx('{failures} andate male · {pending} da controllare. <link>Leggile</link>', { failures: e.failures, pending: e.awaitingCheck, link: (c) => <Link to="/esperienze">{c}</Link> })}</p>}
      </div>
    </div>
  );
}

/** «Cultura e adesione» (§10.2): percezioni ed esperienze affiancate, senza punteggio unico né classifiche. */
export function CulturePage() {
  const me = useMe();
  const q = useCultureOverview();
  const role = me.data?.role ?? '';
  const settings = useCultureSettings(['caio', 'hr', 'compliance'].includes(role));
  const lib = useQuestionLibrary(true);
  const [uploading, setUploading] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const publish = usePublishSurvey(q.data?.surveyId ?? '');
  const discard = useDiscardSurvey(q.data?.surveyId ?? '');
  const [why, setWhy] = useState('');
  if (q.isPending) return <div className="inc-page"><StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Sto leggendo i risultati…') }} /><Loading label={t('Caricamento di cultura e adesione…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Non riesco a leggere i risultati'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const o = q.data;
  const canPublish = o.canPublish && o.surveyStatus === 'imported' && !!o.surveyId;
  const action = canPublish ? (
    <button type="button" className="btn btn--primary btn--cta" disabled={publish.isPending} onClick={() => publish.mutate(undefined, { onSuccess: () => setMsg(t('I risultati sono pubblicati: ora li vedono tutti nella pagina «Esperienze d’uso».')) })}>
      {publish.isPending ? t('Pubblico…') : t('Pubblica i risultati')}
    </button>
  ) : o.canUpload && o.surveyImportEnabled ? (
    <button type="button" className="btn btn--primary btn--cta" onClick={() => setUploading(true)}>{t('Carica i risultati del questionario')}</button>
  ) : undefined;
  return (
    <div className="inc-page cul-page">
      <StatusHeader
        title={TITLE}
        status={o.headline || LEAD}
        actor={canPublish ? { who: 'you', does: t('pubblica i risultati caricati da un’altra persona, dopo averli guardati') }
          : o.canUpload && o.surveyImportEnabled ? { who: 'you', does: t('carica i risultati del questionario del semestre') }
            : { who: 'none', label: t('Niente da fare per te'), meanwhile: t('è una pagina da leggere.') }}
        action={action}
      >
        <p className="small muted">{LEAD}</p>
      </StatusHeader>

      {msg && <p className="notice" role="status">{msg}</p>}
      <IniError error={publish.error} />
      {!o.surveyImportEnabled && <p className="notice">{settings.data?.statusText || t('Il caricamento dei risultati del questionario è spento: qui si vedono solo le esperienze.')}</p>}

      {o.perceptions || o.experiences ? <Summary o={o} /> : (
        <p className="notice">{tx('Non ci sono ancora risultati del questionario né esperienze contate per questo semestre. Intanto puoi leggere le <link>esperienze d’uso</link> già pubblicate.', { link: (c) => <Link to="/esperienze">{c}</Link> })}</p>
      )}
      {o.responseRate && <p>{t('Hanno risposto {count} persone su {total}', { count: o.responseRate.respondents, total: o.responseRate.invited })}{o.responseRate.pct !== null ? ` (${o.responseRate.pct}%)` : ''}.</p>}
      {o.signals.map((s) => <p key={s} className="notice">{s}</p>)}
      {o.texts.resultsNote && <p className="small muted">{o.texts.resultsNote}</p>}

      {o.byArea.length > 0 && (
        <details className="collapsible">
          <summary>{t('Per area')} <span className="inc-details__hint">{t('{count} aree, in ordine alfabetico', { count: o.byArea.length })}</span></summary>
          <table className="table table--stack cul-table">
            <caption className="sr-only">{t('Percezioni per area')}</caption>
            <thead><tr><th scope="col">{t('Area')}</th><th scope="col">{t('Percezioni')}</th><th scope="col">{t('Prima')}</th><th scope="col">{t('Risposte')}</th></tr></thead>
            <tbody>
              {o.byArea.map((a) => (
                <tr key={a.area}>
                  <th scope="row">{a.area}</th>
                  <td data-label={t('Percezioni')}>{a.perceptions ?? '—'}</td>
                  <td data-label={t('Prima')}>{a.previous ?? '—'}</td>
                  <td data-label={t('Risposte')}>{t('{count} su {total}', { count: a.respondents, total: a.invited })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {o.byQuestion && o.byQuestion.length > 0 && (
        <details className="collapsible">
          <summary>{t('Per domanda')} <span className="inc-details__hint">{t('sul totale, mai per area')}</span></summary>
          <ul className="plain-list cul-questions">
            {o.byQuestion.map((x) => (
              <li key={x.code} className="small">
                <strong>{x.text}</strong>: {t('{value} su 100', { value: x.value ?? '—' })}
                {x.distributionPct.length === 5 && <span className="muted">{t(' · per nulla {a}%, poco {b}%, abbastanza {c}%, molto {d}%, del tutto {e}%', { a: x.distributionPct[0], b: x.distributionPct[1], c: x.distributionPct[2], d: x.distributionPct[3], e: x.distributionPct[4] })}{x.naPct !== null ? t(', non mi riguarda {pct}%', { pct: x.naPct }) : ''}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {lib.data && (
        <details className="collapsible">
          <summary>{t('Domande e modello del file')} <span className="inc-details__hint">{t('{count} domande', { count: lib.data.questions.length })}</span></summary>
          <ol className="small">{lib.data.questions.map((x) => <li key={x.code}>{x.text}</li>)}</ol>
          {lib.data.scale.length > 0 && <p className="small">{t('Risposte: {list}', { list: lib.data.scale.join(' · ') })}{lib.data.naLabel ? ` · ${lib.data.naLabel}` : ''}.</p>}
          {lib.data.notes.length > 0 && <ul className="small">{lib.data.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {lib.data.columns.length > 0 && <p className="small muted">{t('Colonne del file: {list}… ({count} in tutto).', { list: lib.data.columns.slice(0, 9).join(', '), count: lib.data.columns.length })}</p>}
        </details>
      )}
      {o.canDiscard && o.surveyStatus === 'imported' && o.surveyId && (
        <p className="small">{t('Il caricamento ha un errore?')} <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDiscarding(true)}>{t('Scarta i risultati caricati')}</button></p>
      )}

      <WhyItMatters
        why={o.texts.why ?? t('Le regole funzionano se le persone le capiscono e le trovano ragionevoli. Guardare le aree, non le persone, permette di capire dove serve più sostegno senza giudicare nessuno.')}
        law={t('Divieto di indagini sulle opinioni dei lavoratori e controllo a distanza (Statuto dei lavoratori, artt. 4 e 8)')}
        checkWithLawyer
      />
      {uploading && <UploadDialog version={lib.data?.version || 'domande-1.0'} onClose={() => setUploading(false)} onDone={setMsg} />}
      {discarding && (
        <FormDialog
          title={t('Scarta i risultati caricati')}
          description={t('I risultati non sono ancora pubblicati: scartarli non cambia niente di ciò che vedono gli altri. Poi si può ricaricare il file corretto.')}
          confirmLabel={t('Scarta')}
          pending={discard.isPending}
          error={discard.error}
          onClose={() => setDiscarding(false)}
          onSubmit={() => {
            if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
            discard.mutate({ rationale: why.trim() }, { onSuccess: () => { setMsg(t('I risultati caricati sono stati scartati.')); setDiscarding(false); } });
            return null;
          }}
        >
          <Field label={t('Perché')} value={why} onChange={setWhy} area />
        </FormDialog>
      )}
    </div>
  );
}
