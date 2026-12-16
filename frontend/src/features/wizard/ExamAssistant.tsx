import type { WizardExam } from '../../api/wizard';
import { t, tp } from '../../i18n';

const STATUS: Record<string, string> = {
  pending: t('scheda non ancora risposta'),
  confirmed: t('confermata dalla risposta'),
  corrected: t('la risposta dice altro'),
  dismissed: t('scartata dall’autore («non è così»)'),
};

/**
 * Le chiavi interne (`osservabile.p1`) e i codici delle risposte (`clienti`) non si mostrano mai:
 * si traducono con le etichette che l'esame già contiene (schede risposte e «quello che ho capito»).
 */
function lexicon(exam: WizardExam) {
  const keyLabel = new Map<string, string>();
  const cardTitle = new Map<string, string>();
  const valueLabel = new Map<string, string>();
  for (const uc of exam.useCases ?? []) {
    for (const g of uc.understood?.groups ?? []) {
      for (const it of g.items) {
        keyLabel.set(it.key, it.label);
        // un solo valore: la sua etichetta è il testo della risposta
        const codes = Array.isArray(it.value) ? it.value : [it.value];
        if (codes.length === 1 && typeof codes[0] === 'string' && it.valueText) valueLabel.set(codes[0], it.valueText);
      }
    }
    for (const a of uc.answers ?? []) {
      cardTitle.set(a.cardId, a.title);
      for (const r of a.rows) r.keys.forEach((k, i) => r.labels[i] && valueLabel.set(k, r.labels[i]));
    }
  }
  const valueText = (v: unknown): string => {
    if (Array.isArray(v)) return v.map(valueText).join(', ');
    if (v === true) return t('sì');
    if (v === false) return t('no');
    if (v === null || v === undefined || v === '') return '—';
    const s = String(v);
    return valueLabel.get(s) ?? s.replace(/_/g, ' ');
  };
  const topic = (p: { key: string; cardId: string | null }): string => {
    const l = keyLabel.get(p.key) ?? (p.cardId ? cardTitle.get(p.cardId) : undefined);
    return l ? l.charAt(0).toUpperCase() + l.slice(1) : t('Una risposta');
  };
  return { valueText, topic };
}

/**
 * Per Compliance (0.8.0): che cosa ha letto e proposto l'assistente, e come ha risposto l'autore.
 * Le proposte non sono fatti: i fatti per le regole sono solo le risposte alle schede.
 */
export function ExamAssistant({ exam }: { exam: WizardExam }) {
  const a = exam.assistant;
  if (!a?.used) return null;
  const differs = a.proposals.filter((p) => p.status === 'corrected' || p.status === 'dismissed');
  const chat = a.messages.filter((m) => m.text);
  const { valueText, topic } = lexicon(exam);
  return (
    <details className="wz-panel wz-fold">
      <summary>
        {chat.some((m) => m.role === 'user') ? t('L’assistente ha letto il racconto e i messaggi') : t('L’assistente ha letto il racconto')}: {tp('{count} proposte|{count} proposte', a.proposals.length)}
        {differs.length ? tp(', {count} non confermate dalle risposte|, {count} non confermate dalle risposte', differs.length) : t(', tutte confermate o ancora aperte')}
      </summary>
      <p className="small muted">
        {t('Le proposte non sono fatti: i fatti per le regole sono solo le risposte dell’autore. Qui vedi dove la risposta è diversa da ciò che l’assistente ha letto.')}{' '}
        {a.model ? tp('Modello: {model}, {count} lettura.|Modello: {model}, {count} letture.', a.calls, { model: a.model }) : ''}
      </p>
      <ul className="wz-list">
        {[...differs, ...a.proposals.filter((p) => !differs.includes(p))].map((p) => (
          <li key={p.id} className={differs.includes(p) ? 'is-critical' : undefined}>
            <strong>{topic(p)}</strong>: {t('l’assistente ha proposto «{value}»', { value: valueText(p.value) })}
            {p.status === 'corrected' ? t(', l’autore ha risposto «{value}»', { value: valueText(p.answeredValue) }) : ''} — {STATUS[p.status] ?? t('stato non indicato')}
            <div className="small">
              {t('Dal testo:')} <q>{p.quote}</q>
            </div>
          </li>
        ))}
      </ul>
      {(() => {
        // 0.8.3: il testo di ogni versione del racconto letta dall'assistente, per confrontarle
        const versions = a.storyMessages.filter((m) => m.text);
        if (versions.length < 2) return null;
        return (
          <>
            <h3 className="wz-block__title">{t('Le versioni del racconto lette dall’assistente')}</h3>
            <div className="wz-versions">
              {versions.map((m) => (
                <div key={m.id}>
                  <strong>{t('Versione {n}', { n: m.storyVersion })}</strong>
                  {m.current ? ` ${t('(quella inviata)')}` : ''}
                  <blockquote>{m.text}</blockquote>
                </div>
              ))}
            </div>
          </>
        );
      })()}
      {chat.length > 0 && (
        <>
          <h3 className="wz-block__title">{t('Conversazione')}</h3>
          <ol className="wz-chat__list">
            {chat.map((m) => (
              <li key={m.id} className={`wz-msg wz-msg--${m.role === 'user' ? 'you' : 'bot'}`}>
                <span className="wz-msg__who">{m.role === 'user' ? exam.author.name : t('Assistente')}</span>
                <span className="wz-msg__text">{m.text}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}
