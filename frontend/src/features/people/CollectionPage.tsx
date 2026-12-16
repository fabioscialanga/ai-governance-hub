import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { PageError } from '../../components/PageError';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe } from '../../api/hooks';
import { useCollection, useProposeQualifier, useQualifiers, useSignCollection, useUpdateCollection, type WorkerDataCollection } from '../../api/people';
import { usePeople } from '../../api/incidents';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { type NextTone } from '../../components/NextStepBox';
import { NextStepHeader } from '../../components/NextStepHeader';
import { Loading } from '../../components/States';
import { longDate, mediumDate } from '../../lib/format';
import { peopleError } from './PeopleDialogs';
import { ART4_TEXT, COLLECTION_STATUS_TEXT } from './peopleText';
import { t } from '../../i18n';

const EDITORS = ['hr', 'compliance', 'caio'];

function DraftForm({ c, onDone }: { c: WorkerDataCollection; onDone: (m: string) => void }) {
  const update = useUpdateCollection(c.id);
  const ids = { r: useId(), d: useId(), b: useId(), a: useId(), m: useId() };
  const [ref, setRef] = useState(c.noticeReference ?? '');
  const [given, setGiven] = useState(c.noticeGivenOn ?? '');
  const [basis, setBasis] = useState(c.legalBasisNote ?? '');
  const [art4, setArt4] = useState(c.statuteArt4Assessment ?? 'not_applicable');
  const [months, setMonths] = useState(String(c.retentionMonths ?? 36));
  const signed = !!(c.signatures.hr || c.signatures.dpo);
  function submit(e: FormEvent) {
    e.preventDefault();
    update.mutate(
      { noticeReference: ref.trim() || null, noticeGivenOn: given || null, legalBasisNote: basis.trim() || null, statuteArt4Assessment: art4, retentionMonths: Number(months) || null },
      { onSuccess: () => onDone(signed ? t('Scheda aggiornata: le firme già apposte sono state annullate e vanno ripetute.') : t('Scheda aggiornata.')) },
    );
  }
  return (
    <form className="measure-form" onSubmit={submit} noValidate aria-label={t('Dati della scheda')}>
      {signed && <p className="notice notice--warn" style={{ margin: 0 }}>{t('Se cambi il contenuto, le firme già apposte si annullano e vanno ripetute.')}</p>}
      <div className="form-row">
        <div className="field">
          <label htmlFor={ids.r} className="field__label">{t('Informativa (titolo o versione)')}</label>
          <p className="small muted" style={{ margin: 0 }}>{t('Il documento con cui si è spiegato alle persone quali dati si raccolgono e perché.')}</p>
          <input id={ids.r} className="input" value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.d} className="field__label">{t('Data in cui è stata resa l’informativa')}</label>
          <p className="small muted" style={{ margin: 0 }}>{t('Il giorno in cui le persone l’hanno ricevuta.')}</p>
          <input id={ids.d} className="input" type="date" value={given} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setGiven(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.b} className="field__label">{t('Base giuridica (la scrive il DPO)')}</label>
        <p className="small muted" style={{ margin: 0 }}>{t('Il motivo di legge che permette di trattare questi dati. Se non sei il DPO, lascia com’è.')}</p>
        <textarea id={ids.b} className="textarea" value={basis} onChange={(e) => setBasis(e.target.value)} />
      </div>
      <div className="form-row">
        <div className="field">
          <label htmlFor={ids.a} className="field__label">{t('Statuto dei lavoratori, art. 4')}</label>
          <p className="small muted" style={{ margin: 0 }}>{t('La raccolta può servire a controllare a distanza chi lavora? Indica la valutazione fatta.')}</p>
          <select id={ids.a} className="select" value={art4} onChange={(e) => setArt4(e.target.value)}>
            {Object.entries(ART4_TEXT).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.m} className="field__label">{t('Conservazione (mesi)')}</label>
          <p className="small muted" style={{ margin: 0 }}>{t('Per quanti mesi si tengono i dati prima di cancellarli.')}</p>
          <input id={ids.m} className="input" type="number" min={1} max={120} value={months} onChange={(e) => setMonths(e.target.value)} />
        </div>
      </div>
      {update.isError && <div className="notice notice--warn" role="alert">{peopleError(update.error)}</div>}
      <div>
        <button type="submit" className="btn btn--primary" disabled={update.isPending}>{update.isPending ? t('Salvataggio…') : t('Salva i dati della scheda')}</button>
      </div>
    </form>
  );
}

/** Per il CAIO: proporre il DPO (vale dopo la conferma di una seconda persona). */
function ProposeDpo({ onDone }: { onDone: (m: string) => void }) {
  const people = usePeople('action_owner');
  const propose = useProposeQualifier();
  const ids = { u: useId(), r: useId() };
  const [user, setUser] = useState('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="measure-form"
      aria-label={t('Proponi il DPO')}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!user) return setErr(t('Scegli la persona da designare.'));
        if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi la motivazione (almeno {min} caratteri).', { min: MIN_RATIONALE }));
        setErr(null);
        propose.mutate({ userId: user, qualifier: 'is_dpo', rationale: why.trim() }, { onSuccess: () => onDone(t('Nomina proposta: vale dopo la conferma di una seconda persona (il vertice o un altro CAIO).')) });
      }}
    >
      <div className="form-row">
        <div className="field">
          <label htmlFor={ids.u} className="field__label">{t('Chi è il DPO')}</label>
          <select id={ids.u} className="select" value={user} onChange={(e) => setUser(e.target.value)}>
            <option value="">{t('— scegli —')}</option>
            {(people.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.r} className="field__label">{t('Motivazione')}</label>
          <input id={ids.r} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />
        </div>
      </div>
      {(err || propose.isError) && <p className="notice notice--warn" role="alert">{err ?? peopleError(propose.error)}</p>}
      <div>
        <button type="submit" className="btn btn--primary" disabled={propose.isPending}>{t('Proponi la nomina')}</button>
      </div>
    </form>
  );
}

/** Scheda di rilevazione sui lavoratori (CC-2): che cosa manca, le due firme (HR e DPO), che cosa si raccoglie. */
export function CollectionPage() {
  const { collectionId } = useParams();
  const q = useCollection(collectionId);
  const me = useMe();
  const role = String(me.data?.role ?? '');
  const qualifiers = useQualifiers(['caio', 'compliance', 'hr', 'auditor'].includes(role));
  const sign = useSignCollection(collectionId ?? '');
  const [announce, setAnnounce] = useState('');
  const formRef = useRef<HTMLDivElement>(null);
  const [focusForm, setFocusForm] = useState(false);
  useEffect(() => {
    if (focusForm) formRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [focusForm]);

  if (q.isPending) return <Loading lines={5} label={t('Caricamento della scheda…')} />;
  if (q.isError) return <PageError title={t('Scheda di rilevazione')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/persone', label: t('Persone e competenze') }} />;
  const c = q.data;
  const meId = me.data?.id;
  // mvp3-0.2.0: vale solo la designazione confermata (status active)
  const dpos = (qualifiers.data ?? []).filter((x) => x.qualifier === 'is_dpo' && x.status === 'active');
  const proposedDpo = (qualifiers.data ?? []).find((x) => x.qualifier === 'is_dpo' && x.status === 'proposed');
  const iAmDpo = !!meId && dpos.some((d) => d.userId === meId);
  const canEdit = c.status === 'draft' && EDITORS.includes(role);
  const contentMissing = c.missing.filter((m) => !/firma|signature/i.test(m) && !/in bozza|in draft/i.test(m));
  const hrSig = c.signatures.hr;
  const dpoSig = c.signatures.dpo;
  const doSign = (as: 'hr' | 'dpo') =>
    sign.mutate(as, { onSuccess: (r) => setAnnounce(r.status === 'active' ? t('Firma registrata: la scheda è attiva e la raccolta può partire.') : t('Firma registrata: ora manca l’altra firma.')) });

  let tone: NextTone = 'waiting';
  let heading: string;
  let sentence: string;
  let detail: string | null = null;
  let action: ReactNode = null;
  if (c.status === 'active') {
    tone = 'calm';
    heading = t('Scheda attiva: la raccolta è consentita');
    sentence = `${t('Firmata da {hr} (HR) e da {dpo} (DPO).', { hr: hrSig?.name ?? 'HR', dpo: dpoSig?.name ?? t('il DPO') })}${c.reviewDueOn ? t(' Va rivista entro il {date}.', { date: longDate(c.reviewDueOn) }) : ''}`;
  } else if (c.status !== 'draft') {
    tone = 'fix';
    heading = COLLECTION_STATUS_TEXT[c.status] ?? c.status;
    sentence = t('Con questa scheda non si raccolgono nuovi dati. Per riprendere serve una nuova scheda.');
  } else if (contentMissing.length) {
    tone = canEdit ? 'you' : 'waiting';
    heading = canEdit ? t('Completa la scheda prima delle firme') : t('La scheda non è ancora completa');
    sentence = t('Manca: {list}.', { list: contentMissing.map((m) => m.replace(/\.$/, '')).join('; ') });
    detail = canEdit ? t('Poi firmano HR e il DPO: due persone diverse.') : t('La completano HR, Compliance o il CAIO; poi firmano HR e il DPO.');
    if (canEdit)
      action = (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => setFocusForm((v) => !v)}>
          {t('Vai ai dati che mancano')}
        </button>
      );
  } else if (!hrSig) {
    if (role === 'hr') {
      tone = 'you';
      heading = t('Tocca a te: firmare come HR');
      sentence = t('Controlla che cosa si raccoglie e per che cosa, poi firma. Dopo di te firma il DPO.');
      action = (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => doSign('hr')} disabled={sign.isPending}>
          {t('Firma come HR')}
        </button>
      );
    } else {
      heading = t('In attesa della firma di HR');
      sentence = t('La scheda è completa: ora la firma una persona di HR, poi il DPO.');
    }
  } else if (!dpoSig) {
    if (iAmDpo && hrSig.userId !== meId) {
      tone = 'you';
      heading = t('Tocca a te: firmare come DPO');
      sentence = t('{name} ha firmato come HR. Con la tua firma la scheda diventa attiva e la raccolta può partire.', { name: hrSig.name });
      action = (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => doSign('dpo')} disabled={sign.isPending}>
          {t('Firma come DPO')}
        </button>
      );
    } else if (qualifiers.isSuccess && dpos.length === 0) {
      tone = role === 'caio' && !proposedDpo ? 'you' : 'waiting';
      heading = proposedDpo ? t('In attesa della conferma della nomina del DPO ({name})', { name: proposedDpo.userName }) : t('Manca un DPO designato');
      sentence = proposedDpo
        ? t('La nomina vale dopo la conferma di una seconda persona (il vertice o un altro CAIO). Poi il DPO firma la scheda.')
        : t('{name} ha firmato come HR. Per la seconda firma serve un DPO: lo propone il CAIO e lo conferma una seconda persona.', { name: hrSig.name });
    } else {
      heading = `${t('In attesa della firma del DPO')}${dpos.length ? ` (${dpos.map((d) => d.userName).join(', ')})` : ''}`;
      sentence = t('{name} ha firmato come HR. Manca la seconda firma.', { name: hrSig.name });
      detail = iAmDpo && hrSig.userId === meId ? t('Non puoi firmare anche come DPO: hai già firmato come HR, servono due persone diverse.') : null;
    }
  } else {
    heading = t('Firme complete');
    sentence = t('La scheda sta per diventare attiva.');
  }

  return (
    <div className="inc-page">
      <NextStepHeader
        crumbs={<><Link to="/persone">{t('Persone e competenze')}</Link> / <span aria-current="page">{t('scheda di rilevazione')}</span></>}
        badge={{ text: COLLECTION_STATUS_TEXT[c.status] ?? c.status, tone: c.status === 'active' ? 'calm' : 'warn' }}
        title={c.title}
        heading={heading}
        sentence={sentence}
        detail={detail}
        tone={tone}
        action={action ?? undefined}
        actionLabel={canEdit && contentMissing.length > 0 && c.status === 'draft' ? t('completare i dati della scheda') : heading === t('Manca un DPO designato') ? t('proporre un DPO, qui sotto') : null}
      >
        <p className="small">
          <strong>{t('A che cosa serve questa pagina.')}</strong> {t('Prima di raccogliere dati sulle persone (qui: {purpose}) l’organizzazione mette per iscritto che cosa raccoglie, perché e per quanto tempo. La raccolta può partire solo dopo due firme di due persone diverse: HR e il responsabile della protezione dei dati (DPO).', { purpose: c.purposeLabel.toLowerCase() })}
        </p>
      </NextStepHeader>
      <div role="status" aria-live="polite" className="inc-announce">{announce}</div>
      {role === 'caio' && qualifiers.isSuccess && dpos.length === 0 && !proposedDpo && c.status === 'draft' && <ProposeDpo onDone={setAnnounce} />}
      {sign.isError && (
        <p className="notice notice--warn" role="alert">
          {sign.error instanceof ApiError && sign.error.code === 'FORBIDDEN' ? `${sign.error.message}.` : peopleError(sign.error)}
        </p>
      )}

      <ol className="plain-list small" aria-label={t('I passi, in ordine')}>
        <li>{contentMissing.length === 0 ? '✓' : '1.'} {t('Completare i dati della scheda (HR, Compliance o il CAIO)')}</li>
        <li>{hrSig ? '✓' : '2.'} {t('Firma di HR')}</li>
        <li>{dpoSig ? '✓' : '3.'} {t('Firma del DPO')}</li>
        <li>{c.status === 'active' ? '✓' : '4.'} {t('La raccolta dei dati può partire')}</li>
      </ol>
      <dl className="times" aria-label={t('Firme')}>
        <div className={`times__item${hrSig ? '' : ' is-warn'}`}>
          <dt>{t('Firma di HR')}</dt>
          <dd>{hrSig ? hrSig.name : t('manca')}{hrSig?.at && <span className="times__note">{t('il {date}', { date: mediumDate(hrSig.at) })}</span>}</dd>
        </div>
        <div className={`times__item${dpoSig ? '' : ' is-warn'}`}>
          <dt>{t('Firma del DPO')}</dt>
          <dd>{dpoSig ? dpoSig.name : t('manca')}{dpoSig?.at && <span className="times__note">{t('il {date}', { date: mediumDate(dpoSig.at) })}</span>}</dd>
        </div>
        <div className="times__item">
          <dt>{t('Informativa')}</dt>
          <dd>{c.noticeGivenOn ? t('resa il {date}', { date: mediumDate(c.noticeGivenOn) }) : t('data da indicare')}<span className="times__note">{c.noticeReference ?? ''}</span></dd>
        </div>
      </dl>

      {canEdit && (
        <div ref={formRef}>
          <details className="collapsible" open={focusForm || contentMissing.length > 0}>
            <summary>{t('Dati della scheda')}</summary>
            <DraftForm c={c} onDone={setAnnounce} />
          </details>
        </div>
      )}

      <details className="collapsible">
        <summary>{t('Che cosa si raccoglie e per che cosa ({count} dati)', { count: c.dataItems.length })}</summary>
        {c.description && <p>{c.description}</p>}
        <ul className="plain-list">
          {c.dataItems.map((d) => (
            <li key={d.key}>{d.label}</li>
          ))}
        </ul>
        {c.destinationConstraints && <p className="notice">{c.destinationConstraints}</p>}
        <p className="small">
          {t('Statuto dei lavoratori, art. 4: {art4} · Conservazione: {months} mesi · Vede i dati di una persona: la persona stessa', { art4: ART4_TEXT[c.statuteArt4Assessment ?? ''] ?? '—', months: c.retentionMonths ?? '—' })}
          {c.individualVisibility.includes('hr') ? ', HR' : ''}
          {c.individualVisibility.includes('dpo') ? t(', il DPO') : ''}.
        </p>
      </details>
      {c.legalWarnings.length > 0 && (
        <details className="collapsible">
          <summary>{t('Avvisi da verificare (non sono obblighi)')}</summary>
          <ul className="plain-list">
            {c.legalWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
