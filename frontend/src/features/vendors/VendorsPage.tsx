import { useState } from 'react';
import { isMyTurn } from '../../lib/myTurn';
import { Link } from 'react-router';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useVendorIndicators, useVendors, useVendorSuggestions, type VendorListItem } from '../../api/vendors';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { StatusHeader } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { dayCountdown } from '../../lib/countdown';
import { mediumDate, afterText } from '../../lib/format';
import { NewVendorDialog } from './NewVendorDialog';
import { BADGE_TEXT, CRITICALITY_TEXT, STATUS_TEXT } from './vendorText';
import { formatNumber, t, tp } from '../../i18n';

/** La frase di stato arriva pronta dal server («Altavela AI · …»): il nome sta già nel titolo della riga. */
function stateOf(v: VendorListItem) {
  const prefix = `${v.name} · `;
  return v.statusSentence.startsWith(prefix) ? v.statusSentence.slice(prefix.length) : v.statusSentence;
}

/** Riserva del «dopo» per segnale: dal 0.10.0 lo dà il server (`whatHappensNext`). */
const AFTER_BADGE: Record<string, string> = {
  breach_to_contest: t('il fornitore riceve la contestazione e ha un termine per rispondere'),
  renewal_due: t('si decide se rinnovare, rinegoziare o uscire, prima della scadenza del contratto'),
  assessment_missing: t('con la verifica fatta il fornitore si può usare (o si sa che cosa manca)'),
  dpa_missing: t('con l’accordo sui dati firmato il fornitore può trattare dati personali'),
  right_never_exercised: t('si sa se il diritto previsto dal contratto funziona davvero'),
};

function lowerFirst(x: string) {
  return x ? `${x.charAt(0).toLowerCase()}${x.slice(1)}` : x;
}

/** Il verbo per segnale, quando l'etichetta del server descrive una situazione («Da verificare per Selezione CV»). */
const VERB_BADGE: Record<string, string> = {
  breach_to_contest: t('contestare il livello di servizio non rispettato'),
  renewal_due: t('preparare il rinnovo del contratto'),
  assessment_missing: t('fare la verifica del fornitore'),
  dpa_missing: t('ottenere l’accordo sul trattamento dei dati'),
  right_never_exercised: t('esercitare un diritto del contratto mai usato'),
};

/** «Tocca a te: <che cosa>»: l'etichetta del server se è già un'azione (comincia con un verbo all'infinito), altrimenti il verbo del segnale. */
function myDoes(v: VendorListItem): string {
  const label = v.nextStep?.label || stateOf(v);
  const first = label.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  // dal 0.9.9 l'etichetta del server comincia già con un verbo («Verifica l’uso per X»): si usa com'è
  if (v.nextStep?.label || /(are|ere|ire)$/.test(first)) return lowerFirst(label);
  // 0.10.0: solo i segnali che toccano davvero a chi guarda (`myBadges`); il vertice non legge «preparare il rinnovo»
  const b = (v.myBadges ?? v.badges).find((x) => VERB_BADGE[x]);
  return b ? `${VERB_BADGE[b]} (${lowerFirst(label)})` : t('occuparti di questo: {what}', { what: lowerFirst(label) });
}

function Row({ v, mine }: { v: VendorListItem; mine: boolean }) {
  const sn = useShortNameOf();
  const due = dayCountdown(v.nextStep?.dueDate);
  return (
    <li className="inc-row ven-row">
      <Link to={`/fornitori/${v.id}`} className="inc-row__link" aria-label={`${v.name}: ${stateOf(v)}`}>
        <span className="inc-row__top">
          <span className="inc-row__title">{v.name}</span>
          {v.criticality && <span className={`badge${v.criticality === 'high' ? ' badge--high' : ''}`}>{CRITICALITY_TEXT[v.criticality] ?? v.criticality}</span>}
        </span>
        <span className="ven-row__sentence">{stateOf(v)}</span>
        <span className="inc-row__state">
          {mine && (
            <>
              <strong>
                {v.myOpenTasks > 1 ? t('Tocca a te ({count} attività): {what}.', { count: v.myOpenTasks, what: myDoes(v) }) : t('Tocca a te: {what}.', { what: myDoes(v) })}
              </strong>
              {(() => { const a = afterText(v.whatHappensNext, AFTER_BADGE[(v.myBadges ?? v.badges).find((b) => AFTER_BADGE[b]) ?? '']); return a ? ` ${a}` : ''; })()}{' '}
            </>
          )}
          {/* Il backend compone statusSentence come «nome · nextStep.label»: la frase non si ripete, qui resta chi agisce. */}
          {[
            v.nextStep && v.nextStep.label !== stateOf(v) && !mine ? v.nextStep.label : null,
            v.nextStep?.actorName && !mine ? t('tocca a {name}: tu non devi fare niente', { name: v.nextStep.actorName }) : null,
            !v.nextStep?.actorName && !mine ? v.kindLabel : null,
            v.servedSystems.length > 0 ? t('serve {systems}', { systems: v.servedSystems.map((s) => sn(s.systemId, s.name)).join(', ') }) : null,
          ].filter(Boolean).join(' · ').replace(/^./, (c) => (mine ? c.toUpperCase() : c))}
        </span>
        {v.badges.length > 0 && (
          <span className="ven-chips" aria-label={t('Segnali')}>
            {v.badges.map((b) => (
              <span key={b} className={`ven-chip${b === 'breach_to_contest' || b === 'renewal_due' ? ' ven-chip--warn' : ''}`}>{BADGE_TEXT[b] ?? b}</span>
            ))}
          </span>
        )}
        <span className="inc-row__go" aria-hidden="true">{mine ? t('Apri →') : t('Vedi →')}</span>
      </Link>
      {v.nextStep?.dueDate && due && (
        <span className={`inc-row__due${due.overdue ? ' is-overdue' : due.urgent ? ' is-urgent' : ''}`}>{due.overdue ? t('scaduto il {date}', { date: mediumDate(v.nextStep.dueDate) }) : t('entro il {date}', { date: mediumDate(v.nextStep.dueDate) })}</span>
      )}
    </li>
  );
}

function Indicators() {
  const q = useVendorIndicators();
  if (q.isPending) return <Loading lines={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <ul className="plain-list">
        {q.data.indicators.map((i) => (
          <li key={i.code}>
            {i.label}:{' '}
            <strong>{i.denominator === null ? i.value ?? '—' : `${formatNumber(Number(i.value ?? 0))}%`}</strong>
            {i.denominator !== null && <span className="small muted"> {t('({n} su {total})', { n: i.numerator ?? 0, total: i.denominator })}</span>}
            {i.note && <div className="small muted">{i.note}</div>}
          </li>
        ))}
      </ul>
      <p className="small muted">{t('Indicatori separati: non entrano nello stato della governance.')}</p>
    </>
  );
}

function Suggestions({ onPick }: { onPick: (name: string) => void }) {
  const q = useVendorSuggestions();
  if (!q.data?.length) return null;
  return (
    <section aria-labelledby="sugg-h" className="card">
      <h2 id="sugg-h" className="card__title">{t('Fornitori dichiarati nei vostri impieghi')}</h2>
      <p className="small muted">{t('Non sono ancora registrati: criticità e responsabile li decide una persona.')}</p>
      <ul className="plain-list">
        {q.data.map((s) => (
          <li key={s.name}>
            <button type="button" className="link-btn" onClick={() => onPick(s.name)}>
              {t('Registra {name}', { name: s.name })}
            </button>
            <span className="small muted"> · {t('dichiarato in {where}', { where: s.sources.map((x) => x.label).join(', ') })}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** «Fornitori» (§7.1): che cosa richiede un'azione e perché; sotto, l'elenco con una frase di stato ciascuno. */
export function VendorsPage() {
  const me = useMe();
  const q = useVendors();
  const [adding, setAdding] = useState<string | null>(null);
  const [restOpen, setRestOpen] = useState(false);
  const role = me.data?.role ?? null;
  const canManage = role === 'caio' || role === 'procurement';
  const list = q.data ?? [];
  // 0.9.2: «tocca a te» lo dice il server (myTurn / nextStep.isMine), senza confrontare nomi.
  const isMine = (v: VendorListItem) => isMyTurn(v) || !!v.nextStep?.isMine;
  const mine = list.filter(isMine);
  // In vista: chi ha lavoro aperto o un segnale (verifica da fare, accordo sui dati mancante…); ripiegati gli altri.
  const followed = (v: VendorListItem) => (v.hasOpenWork || v.badges.length > 0) && !['exited', 'rejected'].includes(v.status);
  const open = list.filter((v) => followed(v) && !isMine(v));
  const rest = list.filter((v) => !followed(v) && !isMine(v));

  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Fornitori')}
        status={
          q.isPending
            ? t('Sto leggendo i fornitori…')
            : mine.length
              ? tp('Un fornitore aspetta un tuo passo: la riga dice che cosa fare e che cosa succede dopo.|{count} fornitori aspettano un tuo passo: la riga dice che cosa fare e che cosa succede dopo.', mine.length)
              : list.length
                ? `${t('Niente da fare per te sui fornitori.')} ${open.length ? tp('Un fornitore da seguire: se ne occupano le persone indicate.|{count} fornitori da seguire: se ne occupano le persone indicate.', open.length) : t('Nessun fornitore ha lavoro aperto.')}`
                : t('Nessun fornitore registrato.')
        }
        actor={
          mine.length
            ? { who: 'you', does: `${myDoes(mine[0])} · ${mine[0].name}` }
            : canManage
              ? { who: 'none', label: t('Niente da fare per te adesso'), meanwhile: t('puoi registrare un fornitore nuovo quando un impiego ne usa uno.') }
              : { who: 'none', label: t('Niente da fare per te adesso'), meanwhile: t('ti avvisiamo se un fornitore dei tuoi impieghi richiede un tuo passo.') }
        }
        action={
          mine.length ? (
            <Link className="btn btn--primary btn--cta" to={`/fornitori/${mine[0].id}`}>{t('Apri {name}', { name: mine[0].name })}</Link>
          ) : canManage ? (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setAdding('')}>
              {t('Aggiungi un fornitore')}
            </button>
          ) : undefined
        }
      >
        {mine.length > 0 && canManage && (
          <p className="small">
            <button type="button" className="link-btn" onClick={() => setAdding('')}>{t('Aggiungi un fornitore')}</button>
          </p>
        )}
      </StatusHeader>
      <WhyItMatters
        why={t('Chi usa un sistema AI comprato resta responsabile di come lo usa: servono un contratto che dia i diritti giusti (informazioni, verifiche, uscita) e qualcuno che li eserciti davvero.')}
        example={t('Il fornitore del chatbot non rispetta il livello di servizio promesso: va contestato entro il termine del contratto, altrimenti il diritto si perde.')}
        law={t('AI Act (obblighi di chi usa sistemi ad alto rischio e informazioni dovute dal fornitore), GDPR art. 28 (accordo sul trattamento dei dati)')}
        checkWithLawyer
      />

      {q.isPending ? (
        <Loading label={t('Caricamento dei fornitori…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : list.length === 0 ? (
        <>
          <EmptyState title={t('Nessun fornitore registrato.')}>
            {canManage
              ? t('Aggiungi chi vi fornisce un sistema o un modello AI: i fornitori dei vostri impieghi sono suggeriti qui sotto.')
              : t('Quando Procurement o il CAIO registreranno i fornitori dei tuoi impieghi, li troverai qui.')}
          </EmptyState>
          {canManage && <Suggestions onPick={(n) => setAdding(n)} />}
        </>
      ) : (
        <>
          <section className={`inc-todo${mine.length ? ' has-items' : ''}`} aria-labelledby="ven-todo-h">
            <h2 id="ven-todo-h" className="card__title">{t('Da fare per te')}</h2>
            {mine.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                {t('Nessun fornitore aspetta un tuo passo.')}
              </p>
            ) : (
              <ul className="inc-list" aria-label={t('Da fare per te')}>
                {mine.map((v) => (
                  <Row key={v.id} v={v} mine />
                ))}
              </ul>
            )}
          </section>
          {open.length > 0 && (
            <section aria-labelledby="ven-open-h">
              <h2 id="ven-open-h" className="eyebrow">{t('Da seguire, per scadenza')}</h2>
              <ul className="inc-list">
                {open.map((v) => (
                  <Row key={v.id} v={v} mine={false} />
                ))}
              </ul>
            </section>
          )}
          {rest.length > 0 && (
            <details className="collapsible" open={restOpen} onToggle={(e) => setRestOpen((e.target as HTMLDetailsElement).open)}>
              <summary>{t('Senza attività aperte, usciti o rifiutati ({count})', { count: rest.length })}</summary>
              <ul className="inc-list">
                {rest.map((v) => (
                  <li key={v.id} className="inc-row">
                    <Link to={`/fornitori/${v.id}`} className="inc-row__link" aria-label={`${v.name}: ${stateOf(v)}`}>
                      <span className="inc-row__title">{v.name}</span>
                      <span className="inc-row__state">
                        {STATUS_TEXT[v.status] ?? v.status} · {stateOf(v)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {role && !['system_owner', 'hr'].includes(role) && list.length > 0 && (
        <details className="collapsible">
          <summary>{t('Come stiamo andando')}</summary>
          <Indicators />
        </details>
      )}

      {adding !== null && <NewVendorDialog initialName={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}
