import type { ActionDetail, PostponementRecord } from '../../api/incidents';
import { mediumDate } from '../../lib/format';
import { AFTER_LAPSE } from '../../lib/pendingReduction';
import { t, tp } from '../../i18n';

/** Rinvii approvati prima che il successivo diventi un riesame (contratto: al terzo si apre il riesame). */
export const POSTPONEMENTS_BEFORE_REVIEW = 2;

const STATUS_TEXT: Record<string, string> = {
  pending: t('in attesa di decisione'),
  approved: t('approvato'),
  rejected: t('non approvato'),
  lapsed: t('decaduto: nessuno poteva deciderlo'),
  superseded: t('superato: nel frattempo l’azione è stata dichiarata eseguita'),
};

function outcome(p: PostponementRecord): string {
  const st = STATUS_TEXT[p.status] ?? t('esito registrato');
  if (p.status === 'approved') return `${st}${p.approvedByName ? t(' da {name}', { name: p.approvedByName }) : ''}${p.approvedAt ? t(' il {date}', { date: mediumDate(p.approvedAt) }) : ''}`;
  if (p.status === 'rejected' && p.approvedByName) return `${st}${t(' da {name}', { name: p.approvedByName })}`;
  return st;
}

/** Chi decide il riesame, detto in parole (regola del contratto; il nome arriva dal server solo a riesame aperto). */
function reviewDecider(a: ActionDetail): string {
  if (a.status === 'under_review' && a.nextStep?.actorName) return a.nextStep.actorName;
  if (a.dutyKind === 'early_verification') return t('chi governa la verifica anticipata');
  return t('il CAIO, se non ha legami con l’azione (altrimenti il vertice)');
}

/**
 * Storia dei rinvii di un'azione, piegata sotto il dettaglio: quante volte, chi l'ha chiesto, perché, chi l'ha
 * approvato. Quando il prossimo rinvio è il terzo (o lo è stato), spiega che si apre un riesame e chi lo decide.
 */
export function PostponementHistory({ a }: { a: ActionDetail }) {
  const list = [...a.postponementsHistory].sort((x, y) => (x.fromDate ?? '').localeCompare(y.fromDate ?? ''));
  if (list.length === 0 && a.postponements === 0 && a.status !== 'under_review') return null;
  const approved = a.postponements;
  const last = list[list.length - 1];
  const reviewNext = a.status === 'open' && approved >= POSTPONEMENTS_BEFORE_REVIEW;
  const inReview = a.status === 'under_review';

  return (
    <details className="collapsible">
      <summary>
        {approved === 0 ? t('Rinvii: nessuno approvato') : tp('Rinvii: uno approvato|Rinvii: {count} approvati', approved)}
        {list.length > approved ? t(' su {n} chiesti', { n: list.length }) : ''}
      </summary>
      {last?.status === 'lapsed' && (
        <p className="small notice notice--warn" role="note">
          {t('L’ultimo rinvio non è stato deciso perché non c’era nessuno che potesse deciderlo:')} {AFTER_LAPSE.action_postponement}
        </p>
      )}
      {(reviewNext || inReview) && (
        <p className="small">
          {inReview
            ? t('È stato chiesto un terzo rinvio: non si approva come gli altri, è in corso un riesame. Lo decide {who}, che sceglie se darle più tempo, riformularla o ritirarla.', { who: reviewDecider(a) })
            : t('Ha già avuto {n} rinvii: un altro non si approva come gli altri, apre un riesame. Lo decide {who}, che sceglie se darle più tempo, riformularla o ritirarla. Nel frattempo vale la scadenza attuale.', { n: approved, who: reviewDecider(a) })}
        </p>
      )}
      {list.length > 0 ? (
        <ol className="timeline">
          {list.map((p, i) => (
            <li key={`${p.fromDate}-${p.toDate}-${i}`}>
              <span className="timeline__when">
                {t('Dal {from} al {to}', { from: mediumDate(p.fromDate), to: mediumDate(p.toDate) })}
              </span>{' '}
              {t('· chiesto da {name} ·', { name: p.requestedByName ?? t('il responsabile') })} {outcome(p)}
              {p.rationale && <div className="small muted">{t('Perché: «{text}»', { text: p.rationale })}</div>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="small muted">{t('Il dettaglio dei rinvii non è disponibile.')}</p>
      )}
    </details>
  );
}
