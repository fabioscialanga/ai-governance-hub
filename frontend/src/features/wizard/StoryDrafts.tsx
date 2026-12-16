import type { WizardExam } from '../../api/wizard';
import { mediumDate } from '../../lib/format';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

type Version = NonNullable<WizardExam['story']['versions']>[number];

/** Confronto parola per parola (LCS): quello che c'era e non c'è più, quello che è stato aggiunto. */
export function wordDiff(before: string, after: string): { kind: 'same' | 'removed' | 'added'; text: string }[] {
  // parole e punteggiatura separate: «riunione,» e «riunione» condividono la parola
  const tok = (s: string) => s.split(/(\s+|[.,;:!?«»"()])/).filter(Boolean);
  const a = tok(before);
  const b = tok(after);
  const n = a.length;
  const m = b.length;
  if (n * m > 400_000) return [{ kind: 'removed', text: before }, { kind: 'added', text: after }];
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { kind: 'same' | 'removed' | 'added'; text: string }[] = [];
  const push = (kind: 'same' | 'removed' | 'added', text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push('same', a[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) push('removed', a[i++]);
    else push('added', b[j++]);
  }
  while (i < n) push('removed', a[i++]);
  while (j < m) push('added', b[j++]);
  return out;
}

/**
 * 0.8.4: tutte le stesure del racconto, anche quelle riscritte prima dell'invio, con un confronto leggibile
 * tra ogni stesura e la successiva (tolto barrato, aggiunto evidenziato).
 */
export function StoryDrafts({ versions }: { versions: Version[] }) {
  const withDrafts = versions.filter((v) => (v.drafts ?? []).length > 0);
  if (!withDrafts.length) return null;
  return (
    <section className="wz-drafts" aria-label={t('Stesure precedenti del racconto')}>
      <h3 className="wz-block__title">{t('Il racconto è stato riscritto prima dell’invio')}</h3>
      <p className="small muted" style={{ margin: 0 }}>
        {tx('Ogni stesura è confrontata con la successiva: <del>barrato</del> = tolto, <ins>evidenziato</ins> = aggiunto. Guarda soprattutto che cosa è stato tolto su persone, decisioni e dati.', { del: (c) => <del>{c}</del>, ins: (c) => <ins>{c}</ins> })}
      </p>
      {withDrafts.map((v) => {
        const chain = [...(v.drafts ?? []).map((d) => ({ text: d.text, at: d.at })), { text: v.text, at: v.at }];
        return (
          <details key={v.version} className="wz-drafts__v" open>
            <summary>
              {t('Versione {n}:', { n: v.version })} {tp('{count} stesura precedente|{count} stesure precedenti', chain.length - 1)}
            </summary>
            <ol className="wz-drafts__list">
              {chain.slice(1).map((cur, k) => (
                <li key={k}>
                  <div className="small muted">
                    {t('Stesura {n}', { n: k + 1 })} ({mediumDate(chain[k].at)}) → {k + 1 === chain.length - 1 ? t('versione inviata') : t('stesura {n}', { n: k + 2 })} ({mediumDate(cur.at)})
                  </div>
                  <p className="wz-drafts__diff">
                    {wordDiff(chain[k].text, cur.text).map((p, i) =>
                      p.kind === 'same' ? <span key={i}>{p.text}</span> : p.kind === 'removed' ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>,
                    )}
                  </p>
                </li>
              ))}
            </ol>
          </details>
        );
      })}
    </section>
  );
}
