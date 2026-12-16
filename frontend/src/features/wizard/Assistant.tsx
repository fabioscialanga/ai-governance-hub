import { useEffect, useId, useState, type FormEvent } from 'react';
import { useDismissProposal, useSendMessage, type WizardSession } from '../../api/wizard';
import { wizardError } from './wizardText';
import { t, tp } from '../../i18n';

/** Chi decide che cosa: va detto ogni volta che l'assistente compare. */
export const ASSISTANT_ROLE_TEXT = t('L’assistente propone, tu decidi: ogni risposta la confermi tu sulla scheda, e l’esito lo conferma Compliance.');

/**
 * Attesa della lettura del modello (5–30 secondi, fino a 90): la frase cambia col tempo perché non sembri bloccata,
 * e dice sempre che il testo è al sicuro e che, se l'assistente non risponde, si prosegue con le domande guidate.
 */
export function ReadingState({ what }: { what: 'story' | 'message' | 'lines' | 'submit' }) {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSec((x) => x + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const line =
    sec < 12
      ? what === 'submit'
        ? t('Rileggo il racconto prima dell’invio…')
        : what === 'story'
          ? t('Sto leggendo il tuo racconto…')
          : what === 'lines'
            ? t('Sto leggendo le righe…')
            : t('Sto leggendo il tuo messaggio…')
      : sec < 30
        ? what === 'submit'
          ? t('Ci vuole ancora qualche secondo: guardo anche le stesure precedenti del racconto.')
          : what === 'story'
            ? t('Ci vuole ancora qualche secondo: sto collegando le tue frasi alle domande.')
            : t('Ci vuole ancora qualche secondo: sto collegando quello che hai scritto alle domande.')
        : sec < 60
          ? t('Ci sto mettendo più del solito. Il testo è salvato: non serve riscriverlo.')
          : t('Ancora un momento. Se l’assistente non risponde, continuiamo con le domande guidate: non perdi nulla.');
  return (
    <div className="wz-reading" role="status" aria-live="polite">
      <span className="wz-reading__dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="wz-reading__text">
        <strong>{line}</strong>
        <span className="wz-reading__sub">
          {sec < 12 ? t('Di solito ci vogliono da 5 a 30 secondi.') : t('Da {n} secondi.', { n: sec })} {what === 'story' ? t('Poi ti propongo le risposte, e scegli tu.') : ''}
        </span>
      </span>
    </div>
  );
}

/** Frase del server quando il modello non c'è (spento, tetto superato, non risponde…): una sola frase, mai un errore tecnico. */
const REASON_NOTICE: Record<string, string> = {
  // 0.8.2: la quota è della persona, non dell'organizzazione: i colleghi possono ancora usarlo
  budget_person: t('Per oggi hai usato tutta la tua quota dell’assistente: continuiamo con le domande guidate. Domani torna disponibile; le tue risposte sono salvate.'),
  budget_tenant: t('Oggi l’assistente non è più disponibile per la tua organizzazione: continuiamo con le domande guidate. Le tue risposte sono salvate.'),
};

export function AssistantNotice({ s }: { s: WizardSession }) {
  const text = s.assistant.notice ?? (s.assistant.reason ? REASON_NOTICE[s.assistant.reason] : null);
  if (!text) return null;
  return (
    <p className="wz-assist-notice" role="note">
      {text}
    </p>
  );
}

/** Avviso critico letto nel racconto (possibile uso vietato): sopra le schede, prima di tutto il resto. */
export function AssistantAlerts({ s }: { s: WizardSession }) {
  const alerts = s.assistant.alerts.filter((a) => a.kind === 'possible_prohibited_practice');
  if (!alerts.length) return null;
  return (
    <div className="wz-alert" role="alert">
      {alerts.map((a) => (
        <p key={a.text}>
          <strong>{t('Attenzione.')}</strong> {a.text.replace(/^(Attenzione|Warning):\s*/i, '')}
        </p>
      ))}
    </div>
  );
}

/** Proposte arrivate dopo che la scheda era già risposta, in contrasto: «Rivedi» o «La mia risposta resta». */
export function ToReview({ s, onReview }: { s: WizardSession; onReview: (cardId: string) => void }) {
  const dismiss = useDismissProposal(s.id);
  const items = s.assistant.toReview.filter((r) => r.useCase === s.currentUseCase || s.useCases.length < 2);
  if (!items.length || !s.isAuthor) return null;
  // più proposte sulla stessa scheda: una sola domanda per scheda
  const byCard = new Map<string, typeof items>();
  for (const r of items) byCard.set(r.cardId, [...(byCard.get(r.cardId) ?? []), r]);
  return (
    <section className="wz-toreview" aria-label={t('Da rivedere')}>
      {[...byCard.entries()].map(([cardId, list]) => {
        const title = list[0].cardTitle;
        return (
        <div key={cardId} className="wz-toreview__item">
          <p>
            {title
              ? t('Nel tuo messaggio hai scritto «{quote}», diverso dalla risposta che hai dato alla scheda «{title}»: vuoi rivederla?', { quote: list[0].quote, title })
              : t('Nel tuo messaggio hai scritto «{quote}», diverso dalla risposta che hai dato a una scheda: vuoi rivederla?', { quote: list[0].quote })}
          </p>
          <div className="wz-toreview__actions">
            <button type="button" className="btn btn--primary btn--sm" onClick={() => onReview(cardId)}>
              {t('Rivedi')}
            </button>
            <button
              type="button"
              className="btn btn--sm"
              disabled={dismiss.isPending}
              onClick={() => {
                for (const r of list) dismiss.mutate({ proposalId: r.proposalId });
              }}
            >
              {t('La mia risposta resta')}
            </button>
          </div>
        </div>
        );
      })}
      {dismiss.isError && <p className="small" role="alert">{wizardError(dismiss.error)}</p>}
    </section>
  );
}

/**
 * Conversazione con l'assistente: le sue risposte e il campo per una precisazione o una domanda.
 * Il testo scritto resta nel campo finché il server non lo ha salvato.
 */
/**
 * `folded`: dopo l'invio, solo la storia. `collapsed` (M19): sulla proposta da mandare la conversazione sta dietro
 * un «mostra di più» chiuso, per non allungare la pagina sul telefono.
 */
export function AssistantChat({ s, folded = false, collapsed = false }: { s: WizardSession; folded?: boolean; collapsed?: boolean }) {
  const send = useSendMessage(s.id);
  const ids = { t: useId(), h: useId() };
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const a = s.assistant;
  const model = a.mode === 'model';
  const visible = a.messages.filter((m) => m.kind !== 'story' && m.text);
  const [all, setAll] = useState(false);
  const shown = all ? visible : visible.slice(-2);
  // l'assistente ha già letto, ma ora non risponde (spento, tetto, errore): la conversazione resta, si scrive a Compliance
  const spoke = visible.some((m) => m.role !== 'user');
  if (!a.canWrite && visible.length === 0) return null;
  // dopo l'invio la conversazione è solo storia: ripiegata, senza campo per scrivere
  if (folded) {
    if (visible.length === 0) return null;
    return (
      <details className="wz-history wz-chat-past">
        <summary>{tp('La conversazione con l’assistente ({count} messaggio)|La conversazione con l’assistente ({count} messaggi)', visible.length)}</summary>
        <ol className="wz-chat__list">
          {visible.map((m) => (
            <li key={m.id} className={`wz-msg wz-msg--${m.role === 'user' ? 'you' : 'bot'}`}>
              <span className="wz-msg__who">{m.role === 'user' ? t('Tu') : t('Assistente')}</span>
              <span className="wz-msg__text">{m.text}</span>
            </li>
          ))}
        </ol>
      </details>
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const msg = text.trim();
    if (!msg) return setErr(t('Scrivi qualcosa: una precisazione sul progetto o una domanda.'));
    if (msg.length > 2000) return setErr(t('Al massimo 2.000 caratteri.'));
    setErr(null);
    send.mutate(msg, { onSuccess: () => setText('') });
  }

  const chat = (
    <section className="wz-chat" aria-labelledby={ids.h}>
      <h2 id={ids.h} className="wz-chat__title">
        {model ? t('L’assistente') : spoke ? t('L’assistente e le tue precisazioni') : t('Una precisazione per Compliance')}
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        {model
          ? ASSISTANT_ROLE_TEXT
          : spoke
            ? t('L’assistente ora non risponde: quello che scrivi qui lo legge Compliance insieme al racconto. Le proposte già fatte restano sulle schede, e decidi tu.')
            : t('Puoi aggiungere una precisazione: la legge Compliance insieme al racconto.')}
      </p>
      {visible.length > 2 && (
        <button type="button" className="link-btn small" onClick={() => setAll((v) => !v)}>
          {all ? t('Mostra solo gli ultimi messaggi') : t('Mostra tutta la conversazione ({n})', { n: visible.length })}
        </button>
      )}
      {shown.length > 0 && (
        <ol className="wz-chat__list">
          {shown.map((m) => (
            <li key={m.id} className={`wz-msg wz-msg--${m.role === 'user' ? 'you' : 'bot'}`}>
              <span className="wz-msg__who">{m.role === 'user' ? t('Tu') : t('Assistente')}</span>
              <span className="wz-msg__text">{m.text}</span>
            </li>
          ))}
        </ol>
      )}
      {a.canWrite && (
        <form onSubmit={submit} noValidate className="wz-chat__form">
          <label htmlFor={ids.t} className="field__label">
            {model ? t('Scrivi all’assistente una precisazione o una domanda') : t('La tua precisazione')}
          </label>
          <textarea
            id={ids.t}
            className="textarea"
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            placeholder={model ? t('Es. «In realtà il punteggio lo vede solo la selezionatrice»') : ''}
            aria-invalid={err ? 'true' : 'false'}
          />
          {send.isPending && model && <ReadingState what="message" />}
          {(err || send.isError) && (
            <p className="field__error" role="alert">
              {err ?? wizardError(send.error)}
            </p>
          )}
          <div>
            <button type="submit" className="btn" disabled={send.isPending}>
              {send.isPending ? t('Invio…') : model ? t('Invia all’assistente') : t('Salva la precisazione')}
            </button>
          </div>
          <span className="small muted">{t('Non scrivere dati di persone precise: non servono.')} {model || spoke ? t('Email, telefoni, IBAN e codici fiscali vengono oscurati prima dell’invio all’assistente, ma è una riduzione del rischio, non una garanzia: non scrivere nomi né dati sulla salute.') + ' ' : ''}{t('Le risposte sulle schede restano le tue.')}</span>
        </form>
      )}
    </section>
  );
  if (!collapsed) return chat;
  return (
    <details className="wz-more wz-chat-fold">
      <summary>
        {model ? t('Scrivi all’assistente') : t('Aggiungi una precisazione per Compliance')}
        {visible.length ? ' ' + tp('({count} messaggio)|({count} messaggi)', visible.length) : ''}
      </summary>
      {chat}
    </details>
  );
}
