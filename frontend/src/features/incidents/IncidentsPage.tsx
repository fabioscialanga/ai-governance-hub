import { useState } from 'react';
import { isMyTurn } from '../../lib/myTurn';
import { Link } from 'react-router';
import { useIncidents, type IncidentListItem } from '../../api/incidents';
import { useMe, useShortNameOf } from '../../api/hooks';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { Term } from '../../components/Term';
import { StatusHeader } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { countdown, durationText, useNow } from '../../lib/countdown';
import { mediumDate, afterText } from '../../lib/format';
import { SeverityBadge } from './IncidentPage';
import { INCIDENT_STATUS_TEXT } from './incidentText';
import { ReportDialog } from './ReportDialog';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Che cosa fai tu, per stato dell'incidente. «after» è solo la riserva: dal 0.10.0 il «dopo» lo dà il server (`whatHappensNext`). */
export const INCIDENT_MY_STEP: Record<string, { what: string; after: string; verb: string }> = {
  reported: { what: t('classificare la gravità'), after: t('dalla gravità dipendono i tempi e chi va avvisato'), verb: t('Classifica') },
  triage: { what: t('classificare la gravità'), after: t('dalla gravità dipendono i tempi e chi va avvisato'), verb: t('Classifica') },
  containing: { what: t('mettere il danno sotto controllo'), after: t('confermato il contenimento, si cercano le cause'), verb: t('Contieni') },
  contained: { what: t('decidere le comunicazioni dovute'), after: t('poi si cercano le cause'), verb: t('Apri') },
  analysis: { what: t('scrivere o validare l’analisi delle cause'), after: t('dalle cause nascono le azioni correttive'), verb: t('Apri l’analisi') },
  reopened: { what: t('rivedere l’analisi delle cause'), after: t('dalle cause nascono le azioni correttive'), verb: t('Apri l’analisi') },
  actions: { what: t('far eseguire le azioni correttive'), after: t('quando sono verificate l’incidente si può chiudere'), verb: t('Apri le azioni') },
  closure_check: { what: t('controllare che si possa chiudere'), after: t('l’incidente si chiude e resta nel registro'), verb: t('Controlla') },
};

/** Il passo che manca, scaduto: «Classificazione scaduta da 10 giorni» (UX-11). Il ritardo non dice nulla sulla gravità. */
const OVERDUE_STEP: Record<string, (left: string) => string> = {
  triage: (left) => t('Classificazione scaduta da {left}', { left }),
  reported: (left) => t('Classificazione scaduta da {left}', { left }),
  containing: (left) => t('Contenimento scaduto da {left}', { left }),
};

function Row({ i, now, mine }: { i: IncidentListItem; now: Date; mine: boolean }) {
  const sn = useShortNameOf();
  const cd = countdown(i.nextStep?.dueAt, now);
  const step = INCIDENT_MY_STEP[i.status];
  const toClassify = i.status === 'triage' || i.status === 'reported';
  const overdueLine = cd?.overdue ? (OVERDUE_STEP[i.status]?.(cd.left) ?? t('Termine scaduto da {left}', { left: cd.left })) : null;
  return (
    <li className="inc-row">
      <Link to={`/incidenti/${i.id}`} className="inc-row__link">
        <span className="inc-row__top">
          <span className="inc-row__code">{sn(i.systemId, i.systemName, i.systemShortName)}</span>
          {toClassify && <span className="badge badge--warn inc-row__status">{i.statusLabel ?? INCIDENT_STATUS_TEXT[i.status] ?? t('Da classificare')}</span>}
          <SeverityBadge value={i.severity} label={i.severityLabel} />
        </span>
        <span className="inc-row__title">{i.title}</span>
        <span className="inc-row__state">
          {mine ? (
            <>
              <strong>{t('Tocca a te: {what}.', { what: step?.what ?? t('il prossimo passo') })}</strong>
              {(() => { const a = afterText(i.whatHappensNext, step?.after); return a ? ` ${a}` : ''; })()}
            </>
          ) : i.nextStep?.actorName ? (
            // chi deve intervenire, in parole; che tu non debba fare niente lo dice una volta l'intestazione
            t('Assegnato a {name}: {what}.', { name: i.nextStep.actorName, what: step?.what ?? t('il prossimo passo') })
          ) : (
            i.nextStep?.label || (i.statusLabel ?? INCIDENT_STATUS_TEXT[i.status] ?? i.status)
          )}
        </span>
        {overdueLine && <span className="inc-row__late">{overdueLine}</span>}
        <span className="inc-row__go" aria-hidden="true">{mine ? `${step?.verb ?? t('Apri')} →` : t('Vedi →')}</span>
      </Link>
      {cd && !cd.overdue && (
        <span className={`inc-row__due${cd.urgent ? ' is-urgent' : ''}`}>
          {cd.minutes < 48 * 60 ? cd.text : t('entro il {date}', { date: mediumDate(i.nextStep?.dueAt) })}
        </span>
      )}
    </li>
  );
}

function ClosedList() {
  const sn = useShortNameOf();
  const q = useIncidents('closed');
  const doubtfulQ = useIncidents('doubtful');
  if (q.isPending) return <Loading lines={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const ninety = Date.now() - 90 * 86_400_000;
  const closed = q.data.filter((i) => i.status === 'closed' && (!i.closedAt || new Date(i.closedAt).getTime() >= ninety));
  const doubtful = doubtfulQ.data ?? [];
  const older = q.data.filter((i) => i.status === 'closed' && i.closedAt && new Date(i.closedAt).getTime() < ninety);
  const containMed = (() => {
    const xs = q.data.filter((i) => i.containedAt && i.detectedAt).map((i) => (new Date(i.containedAt!).getTime() - new Date(i.detectedAt!).getTime()) / 60_000).sort((a, b) => a - b);
    return xs.length ? xs[Math.floor(xs.length / 2)] : null;
  })();
  return (
    <>
      <ul className="inc-list">
        {[...closed, ...older].map((i) => (
          <li key={i.id} className="inc-row">
            <Link to={`/incidenti/${i.id}`} className="inc-row__link">
              <span className="inc-row__code">{sn(i.systemId, i.systemName, i.systemShortName)}</span>
              <span className="inc-row__title">{i.title}</span>
              <span className="inc-row__state">{t('Chiuso il {date}', { date: mediumDate(i.closedAt) })}</span>
            </Link>
          </li>
        ))}
        {closed.length + older.length === 0 && <li className="muted">{t('Nessun incidente chiuso.')}</li>}
      </ul>
      {doubtful.length > 0 && (
        <p className="small">{t('Casi dubbi (non incidenti): {list}.', { list: doubtful.map((i) => `${i.title} (${sn(i.systemId, i.systemName, i.systemShortName)})`).join('; ') })}</p>
      )}
      {containMed !== null && <p className="small muted">{t('Tempo mediano di contenimento degli incidenti chiusi: {time}.', { time: durationText(containMed) })}</p>}
    </>
  );
}

/** Elenco «Incidenti» (§7.1): prima ciò che tocca a me, poi gli aperti; chiusi e casi dubbi ripiegati. */
export function IncidentsPage() {
  const q = useIncidents('open');
  const me = useMe();
  // 0.9.9: chi non governa vede solo gli incidenti dei propri impieghi o in cui è coinvolto (elenco = dettaglio)
  const scoped = !!me.data && !['caio', 'compliance', 'security', 'auditor'].includes(me.data.role);
  const none = scoped ? t('Nessun incidente aperto sui tuoi impieghi o in cui sei coinvolto.') : t('Nessun incidente aperto.');
  const now = useNow();
  // «Da fare per te»: lo dice il server (myTurn, modifica 11)
  const myIncidents = new Set((q.data ?? []).filter((i) => isMyTurn(i)).map((i) => i.id));
  const [report, setReport] = useState(false);
  const [closedOpen, setClosedOpen] = useState(false);
  const mine = (q.data ?? []).filter((i) => myIncidents.has(i.id)).slice(0, 3);
  const others = (q.data ?? []).filter((i) => !mine.includes(i));
  const open = q.data?.length ?? 0;
  // UX-10: niente da fare per te, detto una volta sola e con chi deve intervenire
  const single = open === 1 ? q.data![0] : null;
  const nobodyMine = single?.nextStep?.actorName
    ? t('Nessuna azione richiesta a te. {name} deve {what}.', { name: single.nextStep.actorName, what: INCIDENT_MY_STEP[single.status]?.what ?? t('fare il prossimo passo') })
    : open > 0
      ? t('Nessuna azione richiesta a te: in ogni riga c’è chi deve intervenire.')
      : t('Nessuna azione richiesta a te');

  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Incidenti')}
        status={
          q.isPending
            ? t('Sto leggendo gli incidenti…')
            : mine.length
              ? mine.length === 1
                ? tx('Un <term>incidente</term> aspetta un tuo passo: ogni riga dice che cosa fare e che cosa succede dopo.', { term: (c) => <Term k="incidente">{c}</Term> })
                : tx('{count} <term>incidenti</term> aspettano un tuo passo: ogni riga dice che cosa fare e che cosa succede dopo.', { count: mine.length, term: (c) => <Term k="incidente">{c}</Term> })
              : open > 0
                ? scoped
                  ? tp('Un incidente aperto riguarda un tuo impiego AI.|{count} incidenti aperti riguardano i tuoi impieghi AI.|Nessun incidente aperto riguarda i tuoi impieghi AI.', open)
                  : tp('C’è un incidente aperto.|Ci sono {count} incidenti aperti.|Nessun incidente aperto.', open)
                : `${none} ${t('Se un sistema AI sbaglia o fa danni, segnalalo: bastano due minuti.')}`
        }
        actor={
          // il compito si dice una volta sola, in «Da fare per te» qui sotto: l'intestazione dà solo il riassunto
          mine.length
            ? { who: 'none', label: tp('Un passo aspetta te: è in «Da fare per te» qui sotto|{count} passi aspettano te: sono in «Da fare per te» qui sotto', mine.length) }
            : open > 0
              ? { who: 'none', label: nobodyMine }
              : { who: 'none', label: t('Niente da fare per te sugli incidenti'), meanwhile: t('se noti un problema su un sistema AI, segnalalo.') }
        }
        action={
          <button type="button" className={`btn ${mine.length ? '' : 'btn--primary btn--cta'}`.trim()} onClick={() => setReport(true)}>
            {t('Segnala un problema')}
          </button>
        }
      />
      <WhyItMatters
        why={t('Quando un sistema AI sbaglia o fa danni, bisogna fermare il danno in fretta, capire perché è successo e correggere: alcune comunicazioni alle autorità hanno tempi stretti (anche ore).')}
        example={t('Il chatbot dà ai clienti date di consegna sbagliate: si limita l’uso, si avvisa chi serve, si corregge l’archivio da cui prende le informazioni.')}
        law={t('AI Act (segnalazione di incidenti gravi per i sistemi ad alto rischio), GDPR (violazioni di dati personali), NIS2 dove applicabile')}
        checkWithLawyer
      />

      {q.isPending ? (
        <Loading label={t('Caricamento degli incidenti…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={none}>{t('Se noti un problema su un sistema AI, segnalalo: ci vogliono due minuti.')}</EmptyState>
      ) : (
        <>
          {/* UX-10: il riquadro vuoto non serve, l'intestazione dice già che non c'è niente per te */}
          {mine.length > 0 && (
            <section className="inc-todo has-items" aria-labelledby="todo-h">
              <h2 id="todo-h" className="card__title">{t('Da fare per te')}</h2>
              <ul className="inc-list">
                {mine.map((i) => (
                  <Row key={i.id} i={i} now={now} mine={myIncidents.has(i.id)} />
                ))}
              </ul>
            </section>
          )}
          {others.length > 0 && (
            <section aria-labelledby="open-h">
              <h2 id="open-h" className="eyebrow">{t('Aperti, dal più grave')}</h2>
              <ul className="inc-list">
                {others.map((i) => (
                  <Row key={i.id} i={i} now={now} mine={myIncidents.has(i.id)} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <details className="collapsible" open={closedOpen} onToggle={(e) => setClosedOpen((e.target as HTMLDetailsElement).open)}>
        <summary>{t('Chiusi e casi dubbi')}</summary>
        {closedOpen && <ClosedList />}
      </details>

      {report && <ReportDialog onClose={() => setReport(false)} />}
    </div>
  );
}
