import { DraftPreview } from './DraftPreview';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useSystem } from '../../api/hooks';
import {
  currentUseCase,
  useAnswer,
  useSaveStory,
  useSubmitWizard,
  useWizardCard,
  useCloseWizardSession,
  useWizardSession,
  type WizardCard,
  type WizardSession,
  type WizardUseCase,
} from '../../api/wizard';
import { ErrorState, Loading } from '../../components/States';
import { RationaleDialog } from '../../components/RationaleDialog';
import { mediumDate } from '../../lib/format';
import { CardForm } from './CardForm';
import { SameAsView } from './SameAs';
import { isUndetermined, ProposalView, rolesSentence } from './ProposalView';
import { StoryForm } from './StoryForm';
import { countUnderstood, fromStoryOf, UnderstoodPanel } from './UnderstoodPanel';
import { useTheme } from '../../theme';
import { WizardStepsViola, WizardTipViola, wizardStepOf } from './WizardViola';
import { plainServerText, readableDates, splitHeadline, wizardError } from './wizardText';
import { AssistantAlerts, AssistantChat, AssistantNotice, ReadingState, ToReview, ASSISTANT_ROLE_TEXT } from './Assistant';
import { useDismissProposal } from '../../api/wizard';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const EDITABLE = ['in_corso', 'rimandata'];
/** Stati in cui c'è un esame da aprire (o già fatto da rileggere). */
const EXAMINABLE = ['fermata', 'inviata', 'in_esame', 'confermata', 'chiusa'];

/* ---------- Testata: stato in una frase, chi deve agire, avanzamento ---------- */

function WizardTop({ s, uc, savedAt, saveFailed = false }: { s: WizardSession; uc: WizardUseCase | undefined; savedAt: string | null; saveFailed?: boolean }) {
  // 0.8.0: l'avviso che prevale (possibile uso vietato) si mostra prima e a parte; il titolo dice il resto
  const alert = s.screen.alert ?? null;
  const me = useMe();
  // chi guarda è proprio la persona di Compliance che deve esaminare: «Tocca a te», non «Tocca a <il tuo nome>»
  const iExamine = !s.isAuthor && !!s.review?.assigneeId && s.review.assigneeId === me.data?.id && ['submitted', 'in_review', 'prohibited'].includes(s.screen.state);
  // il titolo del server per la sessione chiusa parla all'autore («per continuare apri una sessione nuova»): chi guarda la sessione d'altri legge di chi è
  const serverHeadline = !s.isAuthor && s.status === 'abbandonata' ? t('La sessione di {name} è chiusa senza invio.', { name: s.author.name }) : s.screen.headline;
  const headline0 = alert && serverHeadline.startsWith(alert) ? serverHeadline.slice(alert.length).trim() : serverHeadline;
  // un «non so» decisivo: il titolo non dice «da determinare» e non mostra mai un esito basso
  const headline = uc?.proposal && isUndetermined(uc.proposal) ? headline0.replace(/\bda determinare\b/, t('non ancora inquadrabile, valgono gli obblighi più prudenti')) : headline0;
  const split = splitHeadline(plainServerText(readableDates(headline || serverHeadline)));
  // un solo contatore: il titolo dice la scheda («Scheda 3»), la barra e «ancora circa N» il resto (niente «di circa M» qui)
  const hint = split.hint;
  const main = split.main.replace(/^(Scheda \d+) di circa \d+$/, '$1');
  const model = s.assistant.mode === 'model';
  const isCard = s.screen.state === 'card';
  // 0.6.3: si contano le domande (schede), per la sessione intera anche con più usi
  const multi = s.useCases.length > 1;
  const done = multi ? (s.progress?.questions ?? 0) : (uc?.progress.questions ?? uc?.progress.cardsAnswered ?? 0);
  const total = multi ? (s.progress?.estimatedQuestions ?? 0) : (uc?.progress.estimatedQuestions ?? 0);
  const p = total > 0 ? { done, total } : null;
  const pct = p ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  const reviewer = s.review?.assigneeName;
  // «Tocca a …» porta sempre che cosa fare; quando tocca ad altri, che cosa può fare intanto chi guarda
  const DOES: Record<string, string> = {
    story: t('racconta il progetto'),
    card: t('rispondi alla domanda qui sotto'),
    returned: t('rivedi la risposta indicata da Compliance'),
    proposal: t('rileggi la proposta e mandala a Compliance'),
    confirmed: t('leggi qui sotto che cosa ti resta da fare'),
  };
  // la stessa cosa detta di un'altra persona («Tocca a Sara: rispondere alla domanda»)
  const AUTHOR_DOES: Record<string, string> = {
    story: t('raccontare il progetto'),
    card: t('rispondere alla domanda'),
    returned: t('rivedere la risposta indicata da Compliance'),
    proposal: t('rileggere la proposta e mandarla a Compliance'),
    confirmed: t('leggere qui sotto che cosa ti resta da fare'),
  };
  const doesYou = DOES[s.screen.state] ?? t('continua qui sotto');
  const authorDoes = AUTHOR_DOES[s.screen.state] ?? t('continuare');
  const sent = ['submitted', 'in_review', 'prohibited'].includes(s.screen.state);
  const actor =
    s.screen.actor === 'user'
      ? s.screen.state === 'closed'
        ? t('Sessione chiusa: niente da fare')
        : s.isAuthor
          ? t('Tocca a te: {what}', { what: doesYou })
          : t('Tocca a {name}: {what}. Tu non devi fare niente', { name: s.author.name, what: authorDoes })
      : iExamine
        ? s.screen.state === 'prohibited'
          ? t('Tocca a te: leggere il racconto e decidere se l’uso può partire, dall’esame')
          : t('Tocca a te: leggere il racconto e decidere, dall’esame')
        : `${reviewer ? t('Tocca a Compliance ({name})', { name: reviewer }) : t('Tocca a Compliance')}: ${s.screen.state === 'prohibited' ? t('legge il racconto e decide se l’uso può partire') : t('legge il racconto e decide')}`;
  const meanwhile =
    s.screen.actor !== 'user' && s.isAuthor && sent
      ? s.screen.state === 'prohibited'
        ? t('meglio non avviare l’uso. Ti avvisiamo tra le tue attività quando Compliance decide.')
        : t('niente di obbligatorio. Ti avvisiamo tra le tue attività quando Compliance decide; se vuoi, rileggi la bozza della scheda del progetto.')
      : null;
  const showBar = ['card', 'returned', 'proposal', 'story'].includes(s.screen.state) && p;
  return (
    <header className={`wz-top wz-top--${s.screen.state}`}>
      <div className="wz-top__row">
        <nav aria-label={t('Percorso')} className="small muted">
          <Link to="/wizard">Wizard</Link> / <span aria-current="page">{s.title ?? t('Nuovo progetto')}</span>
        </nav>
        {model ? (
          <span className="wz-top__mode wz-top__mode--ai" title={ASSISTANT_ROLE_TEXT}>
            {t('Con l’assistente · decidi tu')}
          </span>
        ) : s.assistant.used ? (
          <span className="wz-top__mode" title={ASSISTANT_ROLE_TEXT}>
            {s.status !== 'in_corso'
              ? t('Letto anche dall’assistente · decidi tu')
              : s.assistant.reason === 'budget_person'
                ? t('Tua quota di oggi finita · domande guidate')
                : t('Proposte dell’assistente · ora domande guidate')}
          </span>
        ) : (
          <span className="wz-top__mode" title={t('Nessun modello di AI legge il racconto: le domande le scelgono regole fisse e il racconto lo legge Compliance.')}>
            {t('Percorso guidato')}
          </span>
        )}
      </div>
      {alert ? (
        <>
          {/* l'avviso è il titolo: l'esito viene dopo, più piccolo, e non compare mai da solo in evidenza */}
          <h1 className="wz-top__headline wz-top__headline--alert" role="alert" tabIndex={-1}>
            {alert}
          </h1>
          <p className="wz-top__hint">{main}</p>
        </>
      ) : (
        <h1 className="wz-top__headline" tabIndex={-1}>{main}</h1>
      )}
      {multi && (isCard || s.screen.state === 'returned') && uc && (
        <p className="wz-top__hint">
          {t('Il progetto ha {n} lavori: ora rispondi per «{title}» (lavoro {i} di {n}). Le domande in comune contano una volta.', { n: s.useCases.length, title: uc.title, i: s.useCases.findIndex((u) => u.key === uc.key) + 1 })}
        </p>
      )}
      {isCard && hint && (
        <p className="wz-top__hint">
          <span className="wz-only-wide">{t('Quello che ho capito è qui a destra.')}</span>
          <span className="wz-only-narrow">{t('Quello che ho capito è qui sotto, nel pannello richiudibile.')}</span>
        </p>
      )}
      {s.screen.note && s.screen.state === 'story' && <p className="wz-top__note">{s.screen.note}</p>}
      <div className="wz-top__meta">
        <span className={`wz-actor wz-actor--${(s.screen.actor === 'user' && s.isAuthor && s.screen.state !== 'closed') || iExamine ? 'you' : 'other'}`}>{actor}</span>
        {showBar && p && (
          <span className="wz-progress">
            <span className="wz-progress__track" aria-hidden="true">
              <span className="wz-progress__bar" style={{ width: `${(s.screen.state === 'proposal' || !!uc?.complete) ? 100 : pct}%` }} />
            </span>
            <span className="wz-progress__text">
              {(s.screen.state === 'proposal' || !!uc?.complete)
                ? t('{n} schede: finite', { n: p.done })
                : `${tp('ancora circa {count} scheda|ancora circa {count} schede', Math.max(1, p.total - p.done))}${multi ? ` ${t('per {n} lavori', { n: s.useCases.length })}` : ''}`}
            </span>
          </span>
        )}
        {/* UX-24: «salvato» solo dopo la risposta del server; se l'ultimo invio non è arrivato non si dice «salvato» */}
        {EDITABLE.includes(s.status) && s.isAuthor && saveFailed && <span className="wz-saved wz-saved--failed" role="status">{t('Ultima modifica non salvata: controlla la connessione e riprova.')}</span>}
        {savedAt && EDITABLE.includes(s.status) && s.isAuthor && !saveFailed && (
          <span className="wz-saved">
            {t('Ultimo salvataggio alle {time}: puoi fermarti e riprendere quando vuoi', { time: savedAt })}{' '}
            <Link to="/wizard" className="wz-saved__exit">{t('Salva ed esci')}</Link>
          </span>
        )}
        {/* 0.8.1: la lettura di racconto e schede da parte di altri resta nel registro */}
        {!s.isAuthor && <span className="small muted">{t('La tua consultazione resta nella storia dell’organizzazione: chi e quando, senza il testo.')}</span>}
      </div>
      {meanwhile && (
        <p className="wz-top__hint">
          <strong>{t('Intanto:')}</strong> {meanwhile}
        </p>
      )}
    </header>
  );
}

/* ---------- Esiti finali ---------- */

function StopView({ s, onAck }: { s: WizardSession; onAck: () => void }) {
  const who = s.review?.assigneeName;
  return (
    <section className="wz-panel wz-stop" aria-labelledby="wz-stop-h">
      <div className="wz-stop__icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
          <circle cx="14" cy="14" r="13" stroke="currentColor" strokeWidth="2" />
          <rect x="9.5" y="8.5" width="3" height="11" rx="1.2" fill="currentColor" />
          <rect x="15.5" y="8.5" width="3" height="11" rx="1.2" fill="currentColor" />
        </svg>
      </div>
      <h2 id="wz-stop-h" className="wz-panel__title">{t('Le domande si fermano qui')}</h2>
      <p>
        {t('Alcune risposte descrivono un uso che il regolamento europeo sull’AI potrebbe vietare. Non è un’accusa e non hai sbagliato nulla: le domande servono proprio a vederlo in tempo. Non sono le regole a decidere: decide una persona.')}
      </p>
      <ul className="wz-steps">
        <li>
          <strong>{t('Chi è stato avvisato:')}</strong> {who ? `${who} (Compliance)` : 'Compliance'}
          {s.review?.dueDate ? readableDates(t(', che decide entro il {date}', { date: s.review.dueDate })) : ''}{t('; anche il CAIO ne è informato.')}
        </li>
        <li>
          <strong>{t('Che cosa succede adesso:')}</strong> {t('Compliance legge il tuo racconto e le risposte, poi ti contatta: può chiederti di rivedere una risposta, oppure decidere che l’uso non si avvia.')}
        </li>
        <li>
          <strong>{t('Nel frattempo:')}</strong> {t('meglio non avviare l’uso. Le tue risposte restano salvate.')}
        </li>
      </ul>
      {s.isAuthor && (
        <button type="button" className="btn btn--primary btn--cta" onClick={onAck}>
          {s.screen.primaryAction?.label ?? t('Ho capito')}
        </button>
      )}
    </section>
  );
}

function Timeline({ s }: { s: WizardSession }) {
  const status = s.status;
  const steps = [
    { key: 'sent', label: t('Proposta inviata'), detail: s.submittedAt ? mediumDate(s.submittedAt) : null, done: true },
    {
      key: 'read',
      label: s.review?.assigneeName ? t('Compliance legge il racconto ({name})', { name: s.review.assigneeName }) : t('Compliance legge il racconto'),
      detail: s.review?.storyReadBy.length ? readableDates(t('letto il {date}', { date: s.review.storyReadBy[0].at.slice(0, 10) })) : s.review?.dueDateText ? readableDates(t('entro il {date}', { date: s.review.dueDateText })) : s.review?.dueDate ? readableDates(t('entro il {date}', { date: s.review.dueDate })) : null,
      done: status === 'in_esame' || status === 'confermata' || !!s.review?.storyReadBy.length,
    },
    { key: 'decide', label: t('Conferma o ti chiede di rivedere una risposta'), detail: null, done: status === 'confermata' },
  ];
  return (
    <ol className="wz-timeline">
      {steps.map((st, i) => {
        const current = !st.done && (i === 0 || steps[i - 1].done);
        return (
          <li key={st.key} className={st.done ? 'is-done' : current ? 'is-current' : ''}>
            <span className="wz-timeline__dot" aria-hidden="true">{st.done ? '✓' : i + 1}</span>
            <span>
              <span className="sr-only">{st.done ? t('Fatto: ') : current ? t('Adesso: ') : t('Dopo: ')}</span>
              {st.label}
              {st.detail && <span className="muted"> · {st.detail}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function DoneView({ s }: { s: WizardSession }) {
  const nav = useNavigate();
  // 0.10.0: chi l'ha chiusa e perché li dice la sessione (`closure`), non più il titolo dell'avviso
  const c = s.closure ?? null;
  const other = s.isAuthor && s.status === 'abbandonata' && c && !c.byAuthor && c.byName ? { who: c.byName, why: c.reason } : null;
  const sys = s.useCases.find((u) => u.systemId)?.systemId ?? s.systemId;
  const pa = s.screen.primaryAction;
  const sent = s.screen.state === 'submitted' || s.screen.state === 'in_review';
  return (
    <section className="wz-panel wz-done" aria-labelledby="wz-done-h">
      {sent && (
        <div className="wz-done__check" aria-hidden="true">
          <svg width="30" height="30" viewBox="0 0 30 30" fill="none">
            <circle cx="15" cy="15" r="14" fill="url(#wzg)" />
            <path d="M9 15.5l4 4 8-9" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            <defs>
              <linearGradient id="wzg" x1="0" y1="0" x2="30" y2="30">
                <stop stopColor="#0FA896" />
                <stop offset="1" stopColor="#1D5FD0" />
              </linearGradient>
            </defs>
          </svg>
        </div>
      )}
      <h2 id="wz-done-h" className="wz-panel__title">
        {s.screen.state === 'confirmed' ? t('Inquadramento confermato: ecco che cosa ti resta') : s.screen.state === 'closed' ? t('Sessione chiusa') : t('Proposta inviata')}
      </h2>
      {sent && (
        <>
          <p>
            {t('Il progetto è nel registro come bozza. Finché Compliance non conferma valgono gli obblighi del caso più prudente: niente di definitivo è stato deciso.')}
          </p>
          <Timeline s={s} />
        </>
      )}
      {s.screen.state === 'confirmed' && <ConfirmedTodo s={s} />}
      {s.screen.state === 'closed' && (
        <p>
          {s.status === 'scaduta'
            ? t('La sessione è scaduta: 30 giorni senza risposte. Non blocca più nulla; se il progetto è ancora vivo, aprine una nuova dal Wizard.')
            : s.status === 'abbandonata'
              ? other
                ? <>{tx('L’ha chiusa <b>{who}</b>, senza inviarla.', { who: other.who, b: (c) => <strong>{c}</strong> })}{other.why ? <> {t('Il motivo: «{why}.»', { why: other.why.replace(/\.?\s*$/, '') })}</> : null} {t('Le risposte restano conservate; se il progetto va ancora raccontato, apri una sessione nuova dal Wizard.')}</>
                : !s.isAuthor && closedHere.has(s.id)
                  ? <>{t('L’hai chiusa tu, senza inviarla')}{s.systemId ? t(': l’impiego è di nuovo libero') : ''}. {t('{name} riceve un avviso con il tuo nome e il motivo. Le risposte restano conservate nella storia.', { name: s.author.name })}</>
                  : !s.isAuthor
                    ? c && c.byName && !c.byAuthor
                      ? <>{t('La sessione di {name} l’ha chiusa {by}, senza inviarla', { name: s.author.name, by: c.byName })}{c.reason ? <>. {t('Il motivo: «{why}.»', { why: c.reason.replace(/\.?\s*$/, '') })}</> : '.'} {t('Le risposte restano conservate nella storia.')}</>
                      : t('La sessione di {name} è stata chiusa senza inviarla. Le risposte restano conservate nella storia.', { name: s.author.name })
                    : t('La sessione è stata chiusa senza inviarla. Le risposte restano conservate nella storia.')
              : t('Compliance ha deciso su questo progetto. Le risposte restano conservate nella storia.')}
        </p>
      )}
      <div className="wz-done__actions">
        {pa?.key === 'open_system' && sys && (
          // appena inviata, l'azione principale è «Apri la bozza della scheda» nella proposta qui sotto: questo resta secondario
          <button type="button" className={sent ? 'btn' : 'btn btn--primary btn--cta'} onClick={() => nav(`/sistemi/${sys}`)}>
            {pa.label}
          </button>
        )}
        {pa?.key === 'open_exam' && (
          <Link className="btn btn--primary btn--cta" to={`/wizard/${s.id}/esame`}>
            {pa.label}
          </Link>
        )}
        {/* dopo l'invio il passo successivo è altrove: le proprie attività (lì arriverà la risposta di Compliance) */}
        <Link className="btn" to="/attivita">
          {t('Torna alle mie attività')}
        </Link>
        <Link className="link-btn" to="/wizard">
          {t('Torna al Wizard')}
        </Link>
      </div>
    </section>
  );
}

/** Dopo la conferma: che cosa è stato confermato e che cosa resta da fare all'autore (non «abbiamo finito»). */
function ConfirmedTodo({ s }: { s: WizardSession }) {
  return (
    <>
      {s.useCases.map((u) => {
        const p = u.proposal;
        const mine = p ? [...p.firstStage.documents, ...p.firstStage.activities].filter((d) => d.forUser) : [];
        return (
          <div key={u.key} className="wz-confirmed">
            <p>
              <strong>{s.useCases.length > 1 ? t('Confermato per «{title}»:', { title: u.title }) : t('Confermato:')}</strong> {p?.categoryText ?? t('l’inquadramento')}
              {p && rolesSentence(p) ? `, ${rolesSentence(p)}` : ''}.
            </p>
            {mine.length > 0 ? (
              <>
                <p style={{ margin: '8px 0 4px' }}>
                  <strong>{t('Ora tocca a te')}</strong> ({tp('{count} cosa|{count} cose', mine.length)}):
                </p>
                <ul className="wz-docs">
                  {mine.map((d) => (
                    <li key={d.id} className="wz-doc wz-doc--you">
                      <span className="wz-doc__label">
                        {d.label}
                        {d.why && <span className="wz-doc__why">{d.why}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{t('Per ora non ci sono documenti a tuo carico: gli altri li prepara Compliance.')}</p>
            )}
          </div>
        );
      })}
      <p className="small muted">{t('Nella scheda del progetto trovi tutti gli obblighi, chi se ne occupa e le scadenze.')}</p>
    </>
  );
}

/* ---------- Invio ---------- */

function SubmitPanel({ s, onSubmitted }: { s: WizardSession; onSubmitted: () => void }) {
  const submit = useSubmitWizard(s.id);
  const [declared, setDeclared] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ids = { decl: useId(), err: useId() };
  const again = s.status === 'rimandata';
  return (
    <section id="wz-submit" tabIndex={-1} className="wz-panel wz-submit" aria-labelledby="wz-submit-h" style={{ scrollMarginTop: 16 }}>
      <h2 id="wz-submit-h" className="wz-panel__title">
        {t('Ultimo passo: manda la proposta a Compliance')}
      </h2>
      <p className="wz-submit__after">
        <strong>{t('Che cosa succede dopo l’invio:')}</strong> {t('Compliance legge il racconto e le risposte, di solito entro una settimana, e conferma l’inquadramento oppure ti chiede di rivedere una risposta. Intanto valgono gli obblighi del caso più prudente.')}
      </p>
      <details className="wz-more">
        <summary>{t('Che cosa riceve Compliance e i passi dopo l’invio')}</summary>
      <div className="wz-packet">
        <h3 className="wz-packet__title">{t('Che cosa riceve Compliance')}</h3>
        <p className="small muted" style={{ margin: 0 }}>
          {t('Non devi preparare nessun documento: il fascicolo lo compone il Wizard con quello che hai già scritto e risposto. Dentro c’è:')}
        </p>
        <ol className="wz-packet__list">
          <li>
            {tx('<b>Il tuo racconto</b>, così come l’hai scritto o dettato.', { b: (c) => <strong>{c}</strong> })}
            <details>
              <summary>{t('Rileggilo')}</summary>
              <blockquote className="wz-packet__story">{s.story.text || '—'}</blockquote>
            </details>
          </li>
          <li>
            {tx('<b>Le tue risposte</b> alle domande ({n} schede). Le rivedi e le correggi in «Rivedi le tue risposte», qui sopra.', { n: s.useCases.reduce((n, u) => n + u.answeredCards.length, 0), b: (c) => <strong>{c}</strong> })}
          </li>
          <li>
            {tx('<b>La proposta di inquadramento</b> calcolata dal Wizard', { b: (c) => <strong>{c}</strong> })}
            {s.useCases.map((u) => u.proposal?.categoryText).filter(Boolean).length > 0 && (
              <>
                :{' '}
                <em>
                  {s.useCases
                    .map((u) => {
                      const c = u.proposal ? (isUndetermined(u.proposal) ? t('non ancora inquadrabile') : u.proposal.categoryText) : null;
                      return c ? (s.useCases.length > 1 ? `${u.title}: ${c}` : c) : null;
                    })
                    .filter(Boolean)
                    .join('; ')}
                </em>
              </>
            )}
            {t(', con i motivi che leggi in questa pagina.')}
          </li>
          {s.useCases.some((u) => u.understood.toClarify.items.length > 0) && (
            <li>
              {tx('<b>Le cose ancora da chiarire</b> ({n}): le chiediamo noi a chi le sa, non devi fare nulla.', { n: s.useCases.reduce((n, u) => n + u.understood.toClarify.items.length, 0), b: (c) => <strong>{c}</strong> })}
            </li>
          )}
        </ol>
      </div>
      <h3 className="wz-packet__title">{t('Che cosa succede dopo')}</h3>
      <ol className="wz-next">
        <li>
          <strong>{t('Mandi la proposta a Compliance.')}</strong> {t('Il progetto entra nel registro come bozza.')}
        </li>
        <li>
          {tx('<b>Compliance legge il tuo racconto e le risposte</b>, di solito entro una settimana. Intanto valgono gli obblighi del caso più prudente.', { b: (c) => <strong>{c}</strong> })}
        </li>
        <li>
          {tx('<b>Conferma l’inquadramento</b>, oppure ti chiede di rivedere una risposta: in quel caso torni qui e rispondi solo a quella.', { b: (c) => <strong>{c}</strong> })}
        </li>
      </ol>
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!declared) {
            setErr(t('Per mandarla conferma la dichiarazione qui sopra.'));
            document.getElementById(ids.decl)?.focus();
            return;
          }
          setErr(null);
          submit.mutate(undefined, { onSuccess: onSubmitted });
        }}
        noValidate
      >
        <label className="wz-declare" htmlFor={ids.decl}>
          <input id={ids.decl} type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} aria-describedby={err ? ids.err : undefined} />
          <span>{t('Le risposte descrivono il sistema come funziona davvero.')}</span>
        </label>
        {err && (
          <p id={ids.err} className="field__error" role="alert">
            {err}
          </p>
        )}
        {/* 0.8.4: all'invio l'assistente può rileggere il racconto e le stesure precedenti */}
        {submit.isPending && (s.assistant.mode === 'model' || s.assistant.used) && <ReadingState what="submit" />}
        {submit.isError && (
          <div className="notice notice--warn" role="alert">
            {wizardError(submit.error)}
          </div>
        )}
        <button type="submit" className="btn btn--primary btn--cta" disabled={submit.isPending}>
          {submit.isPending ? t('Invio…') : s.screen.primaryAction?.label ?? (again ? t('Manda di nuovo a Compliance') : t('Manda a Compliance'))}
        </button>
      </form>
    </section>
  );
}

/* ---------- Chiudere una sessione non inviata ---------- */

/** Sessioni d'altri chiuse da chi guarda, in questa scheda del browser: la sessione non porta chi l'ha chiusa. */
const closedHere = new Set<string>();

function CloseSession({ s, byOther = false }: { s: WizardSession; byOther?: boolean }) {
  const close = useCloseWizardSession(s.id);
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="small muted" style={{ margin: 0 }}>
        {byOther ? (s.systemId ? t('Questa sessione blocca l’impiego e {name} non la porta avanti?', { name: s.author.name }) : t('{name} non porta avanti questa sessione?', { name: s.author.name })) : t('Il progetto non serve più?')}{' '}
        <button type="button" className="link-btn" onClick={() => { close.reset(); setOpen(true); }}>
          {byOther ? t('Chiudi la sessione al posto dell’autore') : t('Chiudi la sessione senza inviarla')}
        </button>
      </p>
      {open && (
        <RationaleDialog
          title={t('Chiudi la sessione')}
          description={
            byOther
              ? s.systemId
                ? t('La sessione è di {name}: si chiude senza andare a Compliance e l’impiego si libera. Scrivi il motivo: {name} riceve subito un avviso con il tuo nome e il motivo. Le risposte restano conservate.', { name: s.author.name })
                : t('La sessione è di {name}: si chiude senza andare a Compliance. Scrivi il motivo: {name} riceve subito un avviso con il tuo nome e il motivo. Le risposte restano conservate.', { name: s.author.name })
              : t('La sessione si chiude senza andare a Compliance. Le risposte restano conservate; per riprendere il progetto ne aprirai una nuova.')
          }
          confirmLabel={t('Chiudi e registra')}
          danger
          pending={close.isPending}
          serverError={close.isError ? wizardError(close.error) : undefined}
          onClose={() => setOpen(false)}
          onSubmit={(rationale) => close.mutate(rationale, { onSuccess: () => { if (byOther) closedHere.add(s.id); setOpen(false); } })}
        />
      )}
    </>
  );
}

/* ---------- Pagina ---------- */

export function WizardSessionPage() {
  const { sessionId } = useParams();
  const q = useWizardSession(sessionId);
  const me = useMe();
  if (q.isPending) return <Loading label={t('Caricamento della sessione del Wizard…')} lines={6} />;
  if (q.isError) {
    const forbidden = q.error instanceof ApiError && q.error.status === 403;
    return (
      <>
        <h1 className="page-title">{t('Wizard')}</h1>
        <ErrorState
          error={q.error}
          title={forbidden ? t('Questa sessione è di un’altra persona: la può aprire chi l’ha compilata, Compliance o il CAIO.') : t('Non è stato possibile aprire la sessione.')}
          onRetry={() => void q.refetch()}
        />
        <p>
          <Link to="/wizard">{t('Torna al Wizard')}</Link>
        </p>
      </>
    );
  }
  return <SessionView key={q.data.id} s={q.data} role={me.data?.role ?? null} />;
}

/** UX-24: l'invio non è arrivato al server (rete o errore del server): la modifica non è salvata. Un rifiuto di merito (4xx) ha già il suo messaggio. */
function notSaved(err: unknown): boolean {
  if (!err) return false;
  return !(err instanceof ApiError) || err.status === 0 || err.status >= 500;
}

function nowTime() {
  return new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
}

function SessionView({ s, role }: { s: WizardSession; role: string | null }) {
  const nav = useNavigate();
  const [ucKey, setUcKey] = useState<string>(s.currentUseCase);
  const uc = s.useCases.find((u) => u.key === ucKey) ?? currentUseCase(s);
  const [editing, setEditing] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // ripresa: la prima scheda mostrata dopo l'apertura di una sessione già iniziata
  const [resumed, setResumed] = useState(() => s.screen.state === 'card' && (currentUseCase(s)?.progress.answered ?? 0) > 0);
  const answer = useAnswer(s.id);
  const saveStory = useSaveStory(s.id);
  const dismiss = useDismissProposal(s.id);
  const editable = s.isAuthor && EDITABLE.includes(s.status);
  // T-97/T-207: chiudono la sessione di un altro Compliance, il CAIO o il responsabile dell'impiego collegato, con il motivo
  const me = useMe();
  const linkedSystem = useSystem(!s.isAuthor && EDITABLE.includes(s.status) && s.systemId ? s.systemId : undefined);
  const canCloseOther = !s.isAuthor && EDITABLE.includes(s.status) && (['compliance', 'caio'].includes(role ?? '') || (!!me.data?.id && linkedSystem.data?.ownerId === me.data.id));
  // scheda già risposta da riaprire (0.6.1: GET …/cards/:cardId, com'era in quel punto della conversazione)
  const reopen = useWizardCard(s.id, editing && editing !== uc?.nextCard?.id ? editing : null, s.useCases.length > 1 ? uc?.key : undefined);
  // dopo il rimando di una scheda precisa si risponde solo a quella (le altre sono bloccate)
  const lockedByReturn = s.status === 'rimandata' && !!s.returned?.cardId;
  const mainRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const viola = useTheme() === 'viola';

  // cambio di impiego: si segue quello che il server indica come corrente
  useEffect(() => setUcKey(s.currentUseCase), [s.currentUseCase]);
  // dopo «Manda a Compliance» la conferma è in cima: la pagina torna su e il fuoco va sul titolo «Fatto…»
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (!justSent || EDITABLE.includes(s.status)) return;
    setJustSent(false);
    window.scrollTo?.({ top: 0 });
    rootRef.current?.querySelector<HTMLElement>('.wz-top__headline')?.focus({ preventScroll: true });
  }, [justSent, s.status]);

  const correctable = useMemo(() => new Set((uc?.answeredCards ?? []).map((c) => c.id)), [uc]);
  // 0.8.3: «No, cambia» su una scheda «vale lo stesso?» apre la scheda completa
  const [changeCard, setChangeCard] = useState<string | null>(null);
  // 0.8.3: quando una risposta apre altre domande, lo si dice
  const [grew, setGrew] = useState<string | null>(null);
  const target = editing;
  const [reanswered, setReanswered] = useState(false);
  // M19: sul telefono «Vai all’invio» resta fisso in fondo finché il pannello d'invio non è in vista
  const [submitInView, setSubmitInView] = useState(false);
  const watched = useRef<{ el: Element | null; io: IntersectionObserver | null }>({ el: null, io: null });
  useEffect(() => {
    const el = document.getElementById('wz-submit');
    const w = watched.current;
    if (el === w.el) return;
    w.io?.disconnect();
    w.el = el;
    w.io = null;
    if (!el || typeof IntersectionObserver === 'undefined') return void setSubmitInView(false);
    w.io = new IntersectionObserver(([e]) => setSubmitInView(e.isIntersecting || e.boundingClientRect.top < 0));
    w.io.observe(el);
  });
  useEffect(() => () => watched.current.io?.disconnect(), []);

  if (!uc) return <Loading lines={3} />;

  const card: WizardCard | null = target ? (uc.nextCard?.id === target ? uc.nextCard : reopen.data ?? null) : uc.nextCard;
  const lastAnswered = uc.answeredCards[uc.answeredCards.length - 1];
  const beforeCategory = uc.proposal?.categoryText ?? null;

  function rowText(rowId: string) {
    return card?.rows.find((r) => r.id === rowId)?.text ?? null;
  }

  function send(rows: Record<string, string[]>, extra?: { confirmedLines?: string[] }) {
    if (!card) return;
    // 0.8.4: quante domande apre la voce scelta lo dice il server (`opensQuestions`)
    let opened = 0;
    // più voci scelte sulla stessa riga: si prende la stima più alta, non la somma (le domande aperte spesso coincidono)
    for (const r of card.rows) for (const k of rows[r.id] ?? []) opened = Math.max(opened, r.options.find((o) => o.key === k)?.opensQuestions ?? 0);
    submitAnswer({ cardId: card.id, rows, ...(s.useCases.length > 1 ? { useCase: uc!.key } : {}), ...(extra?.confirmedLines?.length ? { confirmedLines: extra.confirmedLines } : {}) }, undefined, opened);
  }

  function sendSame() {
    if (!card?.sameAs) return;
    const id = card.id;
    submitAnswer({ cardId: id, useCase: uc!.key, sameAs: card.sameAs.useCase }, () => setChangeCard(id));
  }

  function submitAnswer(input: Parameters<typeof answer.mutate>[0], onInvalidSame?: () => void, opened = 0) {
    if (!card) return;
    const wasEditing = !!editing;
    answer.mutate(
      input,
      {
        onSuccess: (next) => {
          setChangeCard(null);
          // il totale cresce: lo si dice una volta, con il perché (mai un secondo contatore)
          setGrew(opened > 0 && next.screen.state === 'card' ? tp('Una scheda in più per via di questa risposta: servono a capire meglio il caso.|{count} schede in più per via di questa risposta: servono a capire meglio il caso.', opened) : null);
          setSavedAt(nowTime());
          setResumed(false);
          if (state === 'returned' && card.id === s.returned?.cardId) setReanswered(true);
          setEditing(null);
          const nu = next.useCases.find((u) => u.key === uc!.key) ?? currentUseCase(next);
          const after = nu?.proposal?.categoryText ?? null;
          const msgs: string[] = [];
          if (wasEditing) msgs.push(t('Risposta corretta: ho ricalcolato le domande che seguono.'));
          else msgs.push(t('Risposta salvata.'));
          if (wasEditing && beforeCategory && after && beforeCategory !== after) msgs.push(t('Con questa correzione la proposta passa da «{before}» a «{after}».', { before: beforeCategory, after }));
          if (next.screen.state === 'card') {
            msgs.push(splitHeadline(plainServerText(next.screen.headline)).main + '.');
            if (next.useCases.length > 1 && s.useCases.length < 2) msgs.push(t('Il progetto si divide in {n} lavori: in tutto circa {q} domande.', { n: next.useCases.length, q: next.progress?.estimatedQuestions ?? '' }));
          }
          if (next.screen.state === 'proposal') msgs.push(t('Schede finite: ecco la proposta.'));
          setAnnounce(msgs.join(' '));
          rootRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        },
        onError: (err) => {
          if (err instanceof ApiError && (err.code === 'CARD_NOT_DUE' || err.code === 'WIZARD_CARD_LOCKED')) setEditing(null);
          if (err instanceof ApiError && err.code === 'WIZARD_SAME_AS_INVALID') onInvalidSame?.();
        },
      },
    );
  }

  const reviewerView = !s.isAuthor;
  const { known, toClarify } = countUnderstood(uc.understood);
  // 0.8.0: ciò che l'assistente ha letto nel racconto compare subito nel pannello, «da confermare»
  const fromStory = fromStoryOf(s.assistant.proposals);
  const state = s.screen.state;
  const showCard = editable && (!!editing || (!!card && (state === 'card' || (state === 'returned' && !!uc.nextCard))));
  const returnedBanner = state === 'returned' && s.returned && !editing && (
    <div className="wz-returned" role="note">
      <div className="wz-returned__who">{t('{name} ti chiede di rivedere una risposta', { name: s.returned.byName ?? 'Compliance' })}</div>
      {s.returned.quote && (
        <blockquote className="wz-quote">
          <span className="sr-only">{t('Frase del tuo racconto: ')}</span>
          {s.returned.quote}
        </blockquote>
      )}
      <p>
        <strong>{t('Perché:')}</strong> {s.returned.note}
      </p>
      {reanswered ? (
        <p><strong>{t('Hai risposto di nuovo.')}</strong> {t('Controlla la proposta qui sotto e rimandala a Compliance.')}</p>
      ) : (
        <>
          <p className="small muted">
            {/* senza frase citata (rimando di tutta la sessione dall'esame) non si parla di «questa frase» */}
            {s.returned.quote ? t('Nel racconto c’è questa frase, e una risposta sembra dire un’altra cosa. ') : ''}{t('Rispondi di nuovo solo a questa scheda (le altre restano come sono), poi rimanda la proposta.')}
          </p>
          {editable && !uc.nextCard && (
            <button type="button" className="btn btn--primary btn--cta" style={{ alignSelf: 'flex-start' }} onClick={() => { answer.reset(); setEditing(s.returned!.cardId); }}>
              {t('Rispondi di nuovo: «{title}»', { title: uc.answeredCards.find((c) => c.id === s.returned!.cardId)?.title ?? t('la scheda') })}
            </button>
          )}
        </>
      )}
    </div>
  );

  let main: ReactNode;
  if (state === 'story' && editable) {
    main = (
      <section className="wz-panel" aria-label={t('Il racconto')}>
        <StoryForm
          askTitle={!s.title}
          initialTitle={s.title ?? ''}
          initialText={s.story.text ?? ''}
          previousText={s.story.text}
          submitLabel={s.screen.primaryAction?.label ?? t('Continua')}
          pending={saveStory.isPending}
          error={saveStory.isError ? wizardError(saveStory.error) : null}
          onSubmit={(v) => saveStory.mutate({ text: v.text, ...(v.title ? { title: v.title } : {}) }, { onSuccess: () => setSavedAt(nowTime()) })}
        />
        {saveStory.isPending && s.assistant.mode === 'model' && <ReadingState what="story" />}
      </section>
    );
  } else if (showCard) {
    const correcting = !!editing;
    main = (
      <>
        {returnedBanner}
        {!correcting && <ToReview s={s} onReview={(id) => { answer.reset(); setEditing(id); }} />}
        {correcting && state === 'returned' && editing === s.returned?.cardId && (
          <div className="wz-returned" role="note">
            {s.returned?.quote && <blockquote className="wz-quote">{s.returned.quote}</blockquote>}
            <p><strong>{s.returned?.byName ?? 'Compliance'}:</strong> {s.returned?.note}</p>
          </div>
        )}
        {correcting && !(state === 'returned' && editing === s.returned?.cardId) && (
          <div className="wz-correcting" role="note">
            <strong>{t('Stai correggendo una risposta.')}</strong> {t('Dopo il salvataggio ricalcolo le domande che seguono: alcune possono sparire, altre comparire.')}
          </div>
        )}
        {grew && !correcting && <p className="wz-grew" role="status">{grew}</p>}
        {card && !correcting && card.sameAs && changeCard !== card.id && card.editable !== false ? (
          <SameAsView
            key={`${card.id}-same`}
            card={card}
            same={card.sameAs}
            position={t('Lavoro {i} di {n}: «{title}»', { i: s.useCases.findIndex((u) => u.key === uc.key) + 1, n: s.useCases.length, title: uc.title ?? '' })}
            pending={answer.isPending}
            error={answer.isError ? wizardError(answer.error, rowText) : null}
            onSame={sendSame}
            onChange={() => { answer.reset(); setChangeCard(card.id); }}
            secondary={
              lastAnswered && state === 'card' ? (
                <button type="button" className="btn btn--ghost" onClick={() => { answer.reset(); setEditing(lastAnswered.id); }}>
                  {t('← Torna alla domanda precedente')}
                </button>
              ) : null
            }
          />
        ) : card && card.editable === false ? (
          <div className="notice" role="note">
            {t('Questa scheda adesso non si può cambiare')}{lockedByReturn ? t(': Compliance ha chiesto di rivedere solo un’altra scheda') : ''}.{' '}
            <button type="button" className="link-btn" onClick={() => setEditing(null)}>{t('Torna indietro')}</button>
          </div>
        ) : card ? (
          <CardForm
            key={`${card.id}-${correcting ? 'fix' : 'next'}`}
            card={card}
            primaryLabel={correcting ? (state === 'returned' && editing === s.returned?.cardId ? t('Salva la nuova risposta') : t('Salva la correzione')) : s.screen.primaryAction?.key === 'answer' ? s.screen.primaryAction.label : t('Avanti')}
            pending={answer.isPending}
            error={answer.isError ? wizardError(answer.error, rowText) : null}
            onSubmit={send}
            onDismissProposal={(id) => dismiss.mutate({ proposalId: id }, { onSuccess: () => setAnnounce(t('Proposta scartata: resta la tua risposta. Compliance lo vede.')) })}
            eyebrow={
              correcting ? (state === 'returned' && editing === s.returned?.cardId ? t('Scheda da rivedere') : t('Correzione')) : state === 'returned' ? t('Scheda da rivedere') : resumed ? t('Riprendiamo da qui: il racconto e le risposte date sono salvati') : s.useCases.length > 1 ? `${t('Lavoro {i} di {n}: «{title}»', { i: s.useCases.findIndex((u) => u.key === uc.key) + 1, n: s.useCases.length, title: uc.title })}${card.sameAs ? t(' — rispondi per questo lavoro') : ''}` : null
            }
            secondary={
              card.sameAs && changeCard === card.id && !correcting ? (
                <button type="button" className="btn btn--ghost" onClick={() => { answer.reset(); setChangeCard(null); }}>
                  {t('← Torna a «vale lo stesso?»')}
                </button>
              ) : correcting ? (
                <button type="button" className="btn" onClick={() => { setEditing(null); answer.reset(); }}>
                  {t('Annulla la correzione')}
                </button>
              ) : lastAnswered && state === 'card' ? (
                <button type="button" className="btn btn--ghost" onClick={() => { answer.reset(); setEditing(lastAnswered.id); }}>
                  {t('← Torna alla domanda precedente')}
                </button>
              ) : null
            }
          />
        ) : null}
        {card && answer.isPending && card.rows.some((r) => r.input === 'lines') && s.assistant.mode === 'model' && <ReadingState what="lines" />}
        {card ? null : reopen.isError ? (
          <ErrorState error={reopen.error} title={t('Non riesco a riaprire questa scheda.')} onRetry={() => void reopen.refetch()} />
        ) : (
          <Loading label={t('Preparo la scheda…')} lines={4} />
        )}
      </>
    );
  } else if (state === 'prohibited') {
    main = <StopView s={s} onAck={() => nav('/wizard', { state: { ack: s.title } })} />;
  } else if (state === 'proposal' || (state === 'returned' && !card)) {
    const toSend = editable && s.screen.primaryAction?.key === 'submit';
    main = (
      <>
        {returnedBanner}
        {toSend && (
          <div className={`wz-todo wz-todo--send${submitInView ? ' is-past' : ''}`} role="note">
            <div className="wz-todo__text">
              <strong>{t('Ti resta una cosa da fare: mandare la proposta a Compliance.')}</strong>
              <span>{t('Qui sotto leggi che cosa risulta e perché. Se una risposta non torna, correggila; poi premi «Vai all’invio».')}</span>
            </div>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                const el = document.getElementById('wz-submit');
                el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                el?.focus({ preventScroll: true });
              }}
            >
              {t('Vai all’invio ↓')}
            </button>
          </div>
        )}
        {s.screen.lines && s.screen.lines.length > 1 && (
          <ul className="wz-lines-result" aria-label={t('Esito per ciascun lavoro')}>
            {s.screen.lines.map((l) => (
              <li key={l.useCase}>{l.text}</li>
            ))}
          </ul>
        )}
        <ToReview s={s} onReview={(id) => { answer.reset(); setEditing(id); }} />
        <UseCasePager s={s} current={uc.key} onChange={setUcKey} />
        {uc.proposal && <ProposalView p={uc.proposal} toClarify={uc.understood.toClarify.items} title={s.useCases.length > 1 ? uc.title : undefined} systemId={uc.systemId ?? s.systemId} fold={toSend} draft={toSend ? <DraftPreview s={s} uc={uc} onCorrect={lockedByReturn ? undefined : (id) => { answer.reset(); setEditing(id); }} /> : null} />}
        {/* M19: l'invio subito dopo la proposta (prima era in fondo, dopo le risposte) */}
        {toSend && <SubmitPanel s={s} onSubmitted={() => { setAnnounce(t('Proposta mandata a Compliance.')); setJustSent(true); }} />}
        {editable && !lockedByReturn && <AnswersList uc={uc} onCorrect={(id) => { answer.reset(); setEditing(id); }} />}
      </>
    );
  } else if (!s.isAuthor && ['story', 'card', 'proposal', 'returned'].includes(state)) {
    // chi non è l'autore guarda una sessione non ancora inviata: niente schede da compilare, niente «inviata»
    main = (
      <section className="wz-panel" aria-labelledby="wz-wip-h">
        <h2 id="wz-wip-h" className="wz-panel__title">{t('Non ancora inviata')}</h2>
        <p>
          {state === 'returned' ? t('{name} deve rivedere una risposta che Compliance ha chiesto di rivedere', { name: s.author.name }) : t('{name} sta ancora raccontando il progetto e rispondendo alle domande', { name: s.author.name })}. {t('Tu non devi fare niente finché non la manda a Compliance: ti arriva un’attività quando c’è da esaminare.')}
        </p>
        <p className="small muted">{t('Qui sotto e a lato vedi quello che ha scritto finora, in sola lettura.')}</p>
      </section>
    );
  } else {
    main = (
      <>
        <DoneView s={s} />
        {uc.proposal && <ProposalView p={uc.proposal} toClarify={uc.understood.toClarify.items} title={s.title ?? undefined} headingLevel={2} compact systemId={uc.systemId ?? s.systemId} />}
      </>
    );
  }

  return (
    <div className="wz" ref={rootRef} style={{ scrollMarginTop: 16 }}>
      <WizardTop s={s} uc={uc} savedAt={savedAt} saveFailed={notSaved(answer.error) || notSaved(saveStory.error)} />
      {viola && <WizardStepsViola step={wizardStepOf(state, !!card)} />}
      {s.rulesCheck && (s.rulesCheck.rulesChanged || s.rulesCheck.bankChanged) && (
        <div className="notice" role="note">
          {t('Questa sessione è nata con una versione precedente delle regole del Wizard. Non devi fare nulla.')}{' '}
          <details style={{ display: 'inline' }}>
            <summary>{t('Che cosa cambia')}</summary>
            {s.rulesCheck.notice ?? t('Regole della sessione {old}, in uso {now}.', { old: s.rulesCheck.session.rules, now: s.rulesCheck.current.rules })}
          </details>
        </div>
      )}
      {reviewerView && (
        <div className="notice" role="note">
          {t('Questa sessione l’ha compilata {name}: la vedi in sola lettura.', { name: s.author.name })}
          {['compliance', 'caio'].includes(role ?? '') && EXAMINABLE.includes(s.status) && (
            <>
              {' '}
              <Link to={`/wizard/${s.id}/esame`}>{t('Apri l’esame')}</Link>
            </>
          )}
        </div>
      )}
      <div className={`wz-layout${state === 'story' && !viola ? ' wz-layout--single' : ''}`}>
        <div className="wz-main" ref={mainRef}>
          {state !== 'story' && uc.understood.gist && <p className="wz-gist wz-gist-mobile">{uc.understood.gist}</p>}
          {state !== 'story' && (
          <details className="wz-understood-mobile">
            <summary>
              {known === 0 && fromStory.length ? tp('Dal racconto ho capito {count} cosa|Dal racconto ho capito {count} cose', fromStory.length) : tp('Ho capito {count} cosa|Ho capito {count} cose', known)}
              {toClarify ? ` · ${t('{n} da chiarire', { n: toClarify })}` : ''}
            </summary>
            <UnderstoodPanel understood={uc.understood} canCorrect={editable && !lockedByReturn} correctable={correctable} onCorrect={(id) => { answer.reset(); setEditing(id); }} fromStory={fromStory} compact />
          </details>
          )}
          {state !== 'story' && <AssistantNotice s={s} />}
          {state === 'card' && <AssistantAlerts s={s} />}
          {main}
          {state !== 'story' && (editable || s.assistant.messages.some((m) => m.kind !== 'story')) && <AssistantChat s={s} folded={!editable} collapsed={state === 'proposal'} />}
          {editable && !s.submittedAt && <CloseSession s={s} />}
          {canCloseOther && <CloseSession s={s} byOther />}
          {s.story.text && state !== 'story' && (
            <details className="wz-story-view">
              <summary>{!s.isAuthor ? t('Il racconto di {name}', { name: s.author.name }) : s.screen.state === 'closed' && !s.submittedAt ? t('Il tuo racconto') : t('Il tuo racconto (lo legge Compliance)')}</summary>
              <p className="wz-story-view__text">{s.story.text}</p>
            </details>
          )}
        </div>
        {(state !== 'story' || viola) && (
          <aside className="wz-aside" aria-label={t('Riepilogo')}>
            {viola && <WizardTipViola step={wizardStepOf(state, !!card)} sent={!!s.submittedAt} />}
            {state !== 'story' && <UnderstoodPanel understood={uc.understood} canCorrect={editable && !lockedByReturn} correctable={correctable} onCorrect={(id) => { answer.reset(); setEditing(id); }} fromStory={fromStory} />}
          </aside>
        )}
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
    </div>
  );
}

function UseCasePager({ s, current, onChange }: { s: WizardSession; current: string; onChange: (k: string) => void }) {
  if (s.useCases.length < 2) return null;
  return (
    <nav className="wz-pager" aria-label={t('Lavori del progetto')}>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Il progetto contiene {n} lavori: ognuno ha la sua proposta e nel registro diventerà un impiego a sé. Guardali uno per volta; si mandano a Compliance insieme.', { n: s.useCases.length })}
      </p>
      <ul>
        {s.useCases.map((u, i) => (
          <li key={u.key}>
            <button type="button" className={`wz-chip${u.key === current ? ' is-on' : ''}`} aria-current={u.key === current ? 'true' : undefined} onClick={() => onChange(u.key)}>
              {i + 1}. {u.title}
              {u.complete ? (u.proposal ? ` — ${u.proposal.categoryText}` : '') : t(' (da completare)')}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function AnswersList({ uc, onCorrect }: { uc: WizardUseCase; onCorrect: (cardId: string) => void }) {
  if (!uc.answeredCards.length) return null;
  return (
    <details className="wz-panel wz-answers">
      <summary>{t('Rivedi le tue risposte ({n} schede)', { n: uc.answeredCards.length })}</summary>
      <p className="small muted">{t('Puoi correggere una scheda: ricalcolo le domande che seguono e la proposta.')}</p>
      <ul>
        {uc.answeredCards.map((c) => (
          <li key={c.id}>
            <span>{c.title}</span>
            <button type="button" className="link-btn" aria-label={t('Correggi: {label}', { label: c.title })} onClick={() => onCorrect(c.id)}>
              {t('Correggi')}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
