import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { normalizeSession, useCreateWizardSession, useWizardReviews, useWizardSessions, type WizardSession, type WizardSessionSummary } from '../../api/wizard';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../session/SessionContext';
import { useMe } from '../../api/hooks';
import type { WizardReviewSummary } from '../../api/wizard';
import { apiRequest } from '../../api/client';
import { ErrorState, Loading } from '../../components/States';
import { mediumDate, onDate } from '../../lib/format';
import { StoryForm } from './StoryForm';
import { WhyItMatters } from '../../components/WhyItMatters';
import { ReadingState } from './Assistant';
import { resumeText, useWizardAccess } from './wizardAccess';
import { readableDates, wizardError } from './wizardText';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { useTheme } from '../../theme';
import { WizardStepsViola } from './WizardViola';

const RESUMABLE = ['in_corso', 'rimandata'];

/** Le sessioni dell'utente: prima quelle da riprendere, poi quelle inviate. */
function SessionList({ items }: { items: WizardSessionSummary[] }) {
  const open = items.filter((x) => RESUMABLE.includes(x.status));
  const sent = items.filter((x) => !RESUMABLE.includes(x.status));
  return (
    <>
      {open.length > 0 && (
        <section className="card wz-sessions" aria-labelledby="wz-open-h">
          <h2 id="wz-open-h" className="card__title">
            {t('Da riprendere')}
          </h2>
          <ul>
            {open.map((x) => (
              <li key={x.id}>
                <div>
                  <div className="wz-sessions__title">{x.title ?? t('Progetto senza nome')}</div>
                  <div className="small muted">
                    {resumeText(x)} · {tp('{count} domanda fatta|{count} domande fatte', x.questions ?? x.answered)} · {t('ultima modifica {date}', { date: mediumDate(x.updatedAt) })}
                    {x.expiresAt ? ` · ${t('senza risposte scade {date}', { date: onDate(x.expiresAt) })}` : ''}
                  </div>
                </div>
                <Link className="btn btn--primary" to={`/wizard/${x.id}`} aria-label={t('Riprendi {title}', { title: x.title ?? t('la sessione') })}>
                  {t('Riprendi')}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sent.length > 0 && (
        <section className="card wz-sessions" aria-labelledby="wz-sent-h">
          <h2 id="wz-sent-h" className="card__title">
            {t('Inviate o concluse')}
          </h2>
          <ul>
            {sent.map((x) => (
              <li key={x.id}>
                <div>
                  <div className="wz-sessions__title">{x.title ?? t('Progetto senza nome')}</div>
                  <div className="small muted">
                    {x.statusText} · {mediumDate(x.updatedAt)}
                  </div>
                </div>
                <Link className="btn" to={`/wizard/${x.id}`} aria-label={t('Apri {title}', { title: x.title ?? t('la sessione') })}>
                  {t('Apri')}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Per il CAIO: le proposte del Wizard che aspettano Compliance. Niente da fare per lui: chi ce l'ha, entro quando,
 * se è in ritardo e quando si è mossa l'ultima volta. La data d'invio non arriva in GET /wizard/reviews: non la mostriamo.
 */
/** «in attesa da 3 giorni» dall'ultimo invio; «inviata oggi» lo stesso giorno. */
export function waitingFor(iso: string, now = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return t('inviata oggi');
  return tp('in attesa da {count} giorno|in attesa da {count} giorni', days);
}

function PendingForCaio({ items }: { items: WizardReviewSummary[] }) {
  if (items.length === 0) return null;
  const late = items.filter((x) => x.dueDate && x.dueDate.slice(0, 10) < today());
  return (
    <section className="card wz-sessions" aria-labelledby="wz-wait-h">
      <h2 id="wz-wait-h" className="card__title">
        {t('Proposte in attesa di Compliance ({count})', { count: items.length })}
      </h2>
      <p className="small" style={{ margin: '0 0 8px' }}>
        <strong>{t('Niente da fare per te:')}</strong> {t('decide Compliance.')}{' '}
        {late.length > 0
          ? `${tp('Una è in ritardo|{count} sono in ritardo', late.length)}: ${t('scrivi a chi la sta esaminando o, se serve, affidala a un’altra persona di Compliance dalla sua attività.')}`
          : t('Nessuna è in ritardo.')}
      </p>
      <ul>
        {items.map((x) => {
          const overdue = !!x.dueDate && x.dueDate.slice(0, 10) < today();
          return (
            <li key={x.sessionId}>
              <div>
                <div className="wz-sessions__title">
                  {x.prohibited && <span className="wz-tag wz-tag--warn">{t('possibile uso vietato')}</span>} {x.title ?? t('Progetto senza nome')}
                </div>
                <div className="small muted">
                  {[
                    t('di {name}', { name: x.author.name }),
                    x.categoryText && t('proposta: {text}', { text: x.categoryText }),
                    x.submissions > 1 && t('{n}° invio', { n: x.submissions }),
                    // 0.9.8: da quanto aspetta, dall'ultimo invio (non dall'ultimo movimento)
                    x.submittedAt ? waitingFor(x.submittedAt) : t('ultimo movimento {date}', { date: onDate(x.updatedAt) }),
                    x.lastOutcomeText && t('ultimo esito: {text}', { text: x.lastOutcomeText }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <div className={`small${overdue ? ' wz-late' : ''}`}>
                  {x.assigneeName ? t('Ce l’ha {name}', { name: x.assigneeName }) : t('Non è ancora assegnata a nessuno')}
                  {x.dueDate ? (overdue ? ` · ${t('scaduta {date}', { date: onDate(x.dueDate) })}` : ` · ${t('da decidere entro {date}', { date: onDate(x.dueDate) })}`) : ''}
                </div>
              </div>
              <Link className="btn" to={`/wizard/${x.sessionId}/esame`} aria-label={t('Apri la proposta {title}', { title: x.title ?? '' }).trim()}>
                {t('Apri')}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** «Esami da fare» per Compliance e CAIO (prima le sessioni ferme per possibile uso vietato); per il CAIO, a parte, quelle che ha Compliance. */
function ReviewList() {
  const q = useWizardReviews('open');
  const me = useMe();
  if (q.isPending) return <Loading lines={2} label={t('Caricamento degli esami…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  // prima i possibili usi vietati, poi gli esami mirati, poi quelli di routine
  const rank = (x: (typeof q.data.items)[number]) => (x.prohibited ? 0 : x.examRequired ? 1 : 2);
  const sorted = [...q.data.items].sort((a, b) => rank(a) - rank(b));
  const caio = me.data?.role === 'caio';
  // il CAIO esamina solo quelle assegnate a lui; le altre le segue
  const items = caio ? sorted.filter((x) => x.assigneeId === me.data?.id) : sorted;
  const others = caio ? sorted.filter((x) => x.assigneeId !== me.data?.id) : [];
  if (items.length === 0) return <PendingForCaio items={others} />;
  return (
    <>
    <PendingForCaio items={others} />
    <section className="card wz-sessions" aria-labelledby="wz-rev-h">
      <h2 id="wz-rev-h" className="card__title">
        {t('Esami da fare ({count})', { count: caio ? items.length : q.data.total })}
      </h2>
      <p className="small muted" style={{ margin: '0 0 8px' }}>
        {t('Tocca a te: per ogni progetto leggi il racconto, rispondi alle domande dell’esame e conferma la proposta o rimandala a chi l’ha scritta.')}
      </p>
      <ul>
        {items.map((x) => (
          <li key={x.sessionId}>
            <div>
              <div className="wz-sessions__title">
                {x.prohibited ? (
                  <span className="wz-tag wz-tag--warn">{t('possibile uso vietato')}</span>
                ) : x.examRequired ? (
                  <span className="wz-tag wz-tag--specific">{t('con domande da controllare')}</span>
                ) : (
                  <span className="wz-tag">{t('controllo semplice')}</span>
                )}{' '}
                {x.title ?? t('Progetto senza nome')}
              </div>
              <div className="small muted">
                {[
                  t('di {name}', { name: x.author.name }),
                  x.categoryText && t('proposta: {text}', { text: x.categoryText }),
                  x.submissions > 1 && t('{n}° invio', { n: x.submissions }),
                  x.lastOutcomeText && t('ultimo esito: {text}', { text: x.lastOutcomeText }),
                  x.assigneeName && t('decide {name}', { name: x.assigneeName }),
                  x.dueDateText && readableDates(t('entro il {date}', { date: x.dueDateText })),
                  x.storyReadByMe ? t('racconto letto') : t('racconto da leggere'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            {x.isAuthor ? (
              <span className="small muted">{t('L’hai compilata tu: la esamina un’altra persona')}</span>
            ) : (
              <Link className="btn btn--primary" to={`/wizard/${x.sessionId}/esame${x.taskId ? `?attivita=${x.taskId}` : ''}`} aria-label={t('Apri l’esame di {title}', { title: x.title ?? t('questa sessione') })}>
                {t('Apri l’esame')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
    </>
  );
}

/**
 * Ingresso del Wizard: che cosa succede, quanto dura, che cosa si ottiene, che nulla è definitivo; poi il racconto.
 */
export function WizardHome() {
  const access = useWizardAccess();
  const viola = useTheme() === 'viola';
  const sessions = useWizardSessions('all', !!access?.allowedRole);
  const create = useCreateWizardSession();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { userId } = useSession();
  const loc = useLocation() as { state?: { ack?: string } | null };
  const [stage, setStage] = useState<string | null>(null);
  const [stageError, setStageError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const reviews = useWizardReviews('open', !!access?.reviewer);
  const me = useMe();

  if (!access) return <Loading lines={5} label={t('Caricamento del Wizard…')} />;

  async function start(v: { title: string; text: string }) {
    setStageError(null);
    setStage(t('Creo la sessione…'));
    try {
      const s = await create.mutateAsync({ title: v.title });
      // 0.8.0: con l'assistente la lettura del racconto dura 5–30 secondi (fino a ~90)
      setReading(s.assistant?.mode === 'model');
      setStage(s.assistant?.mode === 'model' ? t('Sto leggendo…') : t('Salvo il racconto…'));
      const withStory = await apiRequest<WizardSession>(`/wizard/sessions/${encodeURIComponent(s.id)}/story`, { method: 'PUT', body: { text: v.text, title: v.title } });
      qc.setQueryData(['wizard-session', s.id, { user: userId }], normalizeSession(withStory));
      void qc.invalidateQueries({ queryKey: ['wizard-sessions'] });
      nav(`/wizard/${s.id}`);
    } catch (e) {
      setStageError(e);
      setStage(null);
      setReading(false);
    }
  }

  const items = sessions.data ?? [];
  const resumable = items.filter((x) => RESUMABLE.includes(x.status));

  const first = resumable[0];
  // chi deve fare che cosa, in una riga (il CAIO esamina solo quelle affidate a lui)
  const toExamine = (reviews.data?.items ?? []).filter((x) => !x.isAuthor && (me.data?.role !== 'caio' || x.assigneeId === me.data?.id)).length;
  // esito arrivato da poco: Compliance ha confermato e all'autore resta qualcosa (la sessione lo dice aprendola)
  const fresh = items.find((x) => x.status === 'confermata' && Date.now() - Date.parse(x.updatedAt) < 14 * 86_400_000);
  // 0.10.0: coerente con l'avviso «wizard.prohibited_decided» (Compliance ha deciso su un possibile uso vietato: sessione chiusa)
  const decided = items.find((x) => x.status === 'chiusa' && Date.now() - Date.parse(x.updatedAt) < 14 * 86_400_000);
  const actor = stage
    ? null
    : toExamine > 0
      ? { you: true, text: tp('Tocca a te: esaminare una proposta del Wizard, qui sotto|Tocca a te: esaminare {count} proposte del Wizard, qui sotto', toExamine) + (first ? t('; poi riprendere «{title}»', { title: first.title ?? t('il progetto') }) : '') }
      : first?.status === 'rimandata'
        ? { you: true, text: t('Tocca a te: Compliance ti chiede di rivedere una risposta su «{title}»', { title: first.title ?? t('il progetto') }) }
        : first
        ? { you: true, text: t('Tocca a te: riprendere «{title}» da dove l’hai lasciato', { title: first.title ?? t('il progetto') }) }
        : fresh
          ? { you: true, text: t('Tocca a te: Compliance ha confermato «{title}»; apri la sessione per leggere che cosa ti resta da fare', { title: fresh.title ?? t('il progetto') }) }
        : decided
          ? { you: false, text: t('Compliance ha deciso su «{title}»: la sessione è chiusa. Ti abbiamo avvisato; apri la sessione per leggere la decisione e il motivo', { title: decided.title ?? t('il progetto') }) }
        : access.canStart
          ? null // niente fascia «Niente in sospeso»: il racconto qui sotto dice già che cosa fare (e la Dashboard non va contraddetta)
          : { you: false, text: t('Niente da fare per te qui') };
  return (
    <div className="wz-home">
      {/* aspetto «viola»: la sessione da riprendere si dice una volta sola, sotto i passi (tavola p42) */}
      {actor && !(viola && first && !stage && toExamine === 0) && <p className={`wz-actor wz-actor--${actor.you ? 'you' : 'other'} wz-home__actor`}>{actor.text}</p>}
      {/* mentre si salva/legge il racconto appena scritto, la sessione nuova non è «lasciata a metà» */}
      {first && !stage && !viola && (
        <section className="wz-resume" aria-label={t('Sessione da riprendere')}>
          <div>
            <div className="wz-resume__title">
              {t('Hai lasciato a metà «{title}»', { title: first.title ?? t('un progetto') })}
            </div>
            <div className="small">
              {resumeText(first)}
              {first.nextCardTitle && first.status === 'in_corso' ? t('. Riprendi da: «{title}»', { title: first.nextCardTitle }) : ''}
            </div>
          </div>
          <Link className="btn btn--primary btn--cta" to={`/wizard/${first.id}`}>
            {t('Riprendi')}
          </Link>
        </section>
      )}
      {/* per Compliance e CAIO gli esami in attesa vengono prima: sono il lavoro che li aspetta */}
      {access.reviewer && !stage && <ReviewList />}
      {viola && access.canStart && <WizardStepsViola step="story" />}
      {viola && first && !stage && (
        <section className="wz-v-resume" aria-labelledby="wz-v-resume-h">
          <div className="wz-v-resume__text">
            <p className="wz-v-resume__eyebrow">{first.status === 'rimandata' ? t('Compliance ti chiede di rivedere una risposta') : t('Riprendi la sessione')}</p>
            <h2 id="wz-v-resume-h" className="wz-v-resume__title">{first.title ?? t('un progetto')}</h2>
            <p className="wz-v-resume__sub">
              {resumeText(first)}
              {first.nextCardTitle && first.status === 'in_corso' ? t('. Riprendi da: «{title}»', { title: first.nextCardTitle }) : ''}
            </p>
          </div>
          <Link className="btn btn--primary btn--cta" to={`/wizard/${first.id}`}>
            {t('Riprendi')}
          </Link>
        </section>
      )}
      <section className="wz-hero" aria-labelledby="wz-hero-h">
        <div className="wz-hero__text">
          <div className="eyebrow">{t('Wizard · percorso guidato')}</div>
          <h1 id="wz-hero-h" className="wz-hero__title">
            {t('Racconta il progetto.')} <span className="grad-text">{t('Al resto pensiamo con te.')}</span>
          </h1>
          <p className="wz-hero__lead">
            {t('Un percorso guidato per capire come inquadrare un progetto con l’intelligenza artificiale e che cosa serve adesso.')}
          </p>
          <ol className="wz-how">
            <li>
              <span className="wz-how__n" aria-hidden="true">1</span>
              <span>
                {tx('<b>Racconti il progetto</b> in due o tre frasi.', { b: (c) => <strong>{c}</strong> })}
              </span>
            </li>
            <li>
              <span className="wz-how__n" aria-hidden="true">2</span>
              <span>
                {/* 0.8.3: niente intervallo fisso: il numero lo calcola il server dopo il racconto */}
                {tx('<b>Rispondi a domande brevi</b>: quante dipende dal progetto, e te lo diciamo appena abbiamo letto il racconto. «Non so» va sempre bene.', { b: (c) => <strong>{c}</strong> })}
              </span>
            </li>
            <li>
              <span className="wz-how__n" aria-hidden="true">3</span>
              <span>
                {tx('<b>Ricevi una proposta</b>: come si inquadra il progetto, perché, e quali documenti servono subito.', { b: (c) => <strong>{c}</strong> })}
              </span>
            </li>
            <li>
              <span className="wz-how__n" aria-hidden="true">4</span>
              <span>
                {tx('<b>Rileggi e invia a Compliance</b>: finché Compliance non conferma, niente è definitivo.', { b: (c) => <strong>{c}</strong> })}
              </span>
            </li>
          </ol>
          {viola ? (
            <details className="wz-v-more">
              <summary>{t('Mostra di più')}</summary>
          <div className="wz-hero__honest">
            <p style={{ margin: 0 }}>
              <strong>{t('Nulla è definitivo finché Compliance non conferma.')}</strong> {t('Salviamo a ogni risposta: puoi fermarti quando vuoi.')}
            </p>
            <WhyItMatters
              label={t('Chi legge il racconto e chi decide')}
              why={t('Se nella tua organizzazione è acceso, un assistente legge il racconto e ti propone le risposte mostrando la frase da cui le ha prese: non spunta nulla al posto tuo, confermi o correggi tu. Le domande e l’esito li calcolano regole fisse, e il racconto lo legge comunque una persona di Compliance.')}
              example={t('L’assistente ti propone «il risultato riguarda i clienti» citando la tua frase «diamo un punteggio ai reclami dei clienti»: tu confermi o correggi.')}
            />
          </div>
            </details>
          ) : (
          <div className="wz-hero__honest">
            <p style={{ margin: 0 }}>
              <strong>{t('Nulla è definitivo finché Compliance non conferma.')}</strong> {t('Salviamo a ogni risposta: puoi fermarti quando vuoi.')}
            </p>
            <WhyItMatters
              label={t('Chi legge il racconto e chi decide')}
              why={t('Se nella tua organizzazione è acceso, un assistente legge il racconto e ti propone le risposte mostrando la frase da cui le ha prese: non spunta nulla al posto tuo, confermi o correggi tu. Le domande e l’esito li calcolano regole fisse, e il racconto lo legge comunque una persona di Compliance.')}
              example={t('L’assistente ti propone «il risultato riguarda i clienti» citando la tua frase «diamo un punteggio ai reclami dei clienti»: tu confermi o correggi.')}
            />
          </div>
          )}
        </div>
        <div className="wz-hero__form">
          {access.canStart ? (
            <>
            <StoryForm
              submitLabel={stage ?? t('Inizia')}
              pending={!!stage}
              error={stageError ? wizardError(stageError) : null}
              onSubmit={(v) => void start(v)}
              autoFocus={resumable.length === 0}
            />
            {reading && stage && <ReadingState what="story" />}
            </>
          ) : (
            <div className="wz-off" role="note">
              {!access.allowedRole ? (
                <>
                  <strong>{t('Il Wizard lo usano i responsabili dei progetti, Compliance e il CAIO.')}</strong> {t('Con il tuo ruolo puoi vedere i progetti nel registro.')}
                </>
              ) : (
                <>
                  <strong>{t('Il Wizard non è attivo per la tua organizzazione.')}</strong>{' '}
                  {tx('Lo attiva il CAIO da «Presidi attivi». Le sessioni già aperte restano disponibili qui sotto; intanto un progetto nuovo si registra a mano dal <link>registro</link>.', { link: (c) => <Link to="/sistemi">{c}</Link> })}
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {loc.state?.ack && (
        <div className="notice" role="status">
          {t('Ok: «{title}» resta fermo finché Compliance non decide. Ti avvisiamo tra le tue attività.', { title: loc.state.ack })}
        </div>
      )}

      {access.allowedRole &&
        (sessions.isPending ? (
          <Loading lines={2} label={t('Caricamento delle tue sessioni…')} />
        ) : sessions.isError ? (
          <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
        ) : (
          <SessionList items={viola && first && !stage ? items.filter((x) => x.id !== first.id) : items} />
        ))}
    </div>
  );
}
