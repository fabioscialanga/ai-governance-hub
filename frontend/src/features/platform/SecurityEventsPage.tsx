import { useId, useState } from 'react';
import { Link } from 'react-router';
import { serverNotReady } from '../ComingSoonPage';
import { useMe } from '../../api/hooks';
import {
  canSeeSecurityEvents, SECURITY_GROUP_LABEL, SECURITY_GROUPS, SECURITY_PERIODS, useSecurityEvents,
  type SecurityEvent, type SecurityGroup, type SecurityPeriod,
} from '../../api/securityEvents';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { useSession } from '../../session/SessionContext';
import { Icon } from '../../components/Shell';
import { shortDate } from '../../lib/format';
import { when } from './platformText';

import { getLang, locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
const TITLE = t('Sicurezza degli accessi');

const GROUP_ICON: Record<SecurityGroup, string> = { access: 'login', segregation: 'scale', roles: 'people', credentials: 'key', chain: 'chain', jobs: 'repeat' };

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** Quanti giorni fa (0 = oggi, 1 = ieri) rispetto a adesso. */
const daysAgo = (d: Date) => Math.round((dayStart(new Date()) - dayStart(d)) / 86_400_000);

/** «Quando», in breve: «oggi alle 12:59», «ieri alle 09:10», altrimenti «il 3 dic alle 12:59». */
function shortWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = hhmm(d);
  const n = daysAgo(d);
  if (n === 0) return t('oggi alle {time}', { time });
  if (n === 1) return t('ieri alle {time}', { time });
  return t('il {date} alle {time}', { date: shortDate(iso), time });
}

/** Titolo di un giorno: «Oggi», «Ieri», oppure «giovedì 3 dicembre». */
function dayHeading(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const n = daysAgo(d);
  if (n === 0) return t('Oggi');
  if (n === 1) return t('Ieri');
  const s = new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** «Quando» per esteso, solo se l'evento si è ripetuto: «21 volte · da … a …». */
function repeatText(e: SecurityEvent): string {
  const bare = (iso: string | null | undefined) => (getLang() === 'en' ? when(iso).replace(/^on /, '') : when(iso));
  const parts: string[] = [];
  if (e.count > 1) parts.push(t('{count} volte', { count: e.count }));
  if (e.firstAt && e.firstAt !== e.lastAt) {
    const f = new Date(e.firstAt);
    const l = new Date(e.lastAt);
    if (!Number.isNaN(f.getTime()) && !Number.isNaN(l.getTime()) && dayStart(f) === dayStart(l)) parts.push(t('dalle {from} alle {to}', { from: hhmm(f), to: hhmm(l) }));
    else parts.push(t('Da {from} a {to}', { from: bare(e.firstAt), to: bare(e.lastAt) }));
  }
  return parts.join(' · ');
}

/** «Niente» da solo (con o senza punto) = non c'è nulla da fare; «Niente, se…» resta com'è. */
const isNothing = (todo: string) => /^\s*(niente|nothing)\s*\.?\s*$/i.test(todo) || todo.trim() === '';

function Check() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" className="sec-check">
      <circle cx="10" cy="10" r="9" fill="currentColor" opacity="0.14" />
      <path d="M6 10.5l2.5 2.5L14 7.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Warn() {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 4 21.5 20h-19L12 4ZM12 10v4.5M12 17.4v.2" />
    </svg>
  );
}

function Technical({ e }: { e: SecurityEvent }) {
  const rows: { label: string; value: string; code: boolean }[] = [
    { label: t('Tipo di evento'), value: e.technical.kind, code: true },
    ...(e.technical.source ? [{ label: t('Fonte'), value: e.technical.source, code: true }] : []),
    ...(e.technical.summary ? [{ label: t('Testo nel registro'), value: e.technical.summary, code: false }] : []),
    ...(e.technical.detail ? [{ label: t('Dettaglio'), value: e.technical.detail, code: true }] : []),
    ...(e.technical.sourceIp ? [{ label: t('Indirizzo di rete'), value: e.technical.sourceIp, code: true }] : []),
    ...(e.technical.userAgent ? [{ label: t('Programma usato'), value: e.technical.userAgent, code: true }] : []),
  ];
  return (
    <details className="sec-details">
      <summary>{t('Dettagli tecnici')}</summary>
      <dl className="sec-tech">
        {rows.map((r) => (
          <div key={r.label} className="sec-tech__row">
            <dt>{r.label}</dt>
            <dd>{r.code ? <code>{r.value}</code> : r.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function EventRow({ e, grouped }: { e: SecurityEvent; grouped: boolean }) {
  const titleId = useId();
  const repeat = repeatText(e);
  const nothing = isNothing(e.todo);
  const time = grouped ? hhmm(new Date(e.lastAt)) : shortWhen(e.lastAt);
  return (
    <li className={`sec-event${e.attention ? ' sec-event--attention' : ''}`} aria-labelledby={titleId}>
      <span className="sec-event__icon" aria-hidden="true">{e.attention ? <Warn /> : <Icon name={GROUP_ICON[e.group]} size={18} />}</span>
      <div className="sec-event__body">
        <div className="sec-event__head">
          <p id={titleId} className="sec-event__title">
            {e.attention && <span className="sh__badge sh__badge--warn">{t('Da guardare')}</span>}
            {e.sentence}
          </p>
          <time className="sec-event__time" dateTime={e.lastAt}>{time}</time>
        </div>
        <p className="sec-event__meta">{SECURITY_GROUP_LABEL[e.group]}{repeat ? ` · ${repeat}` : ''}</p>
        <dl className="sec-says">
          <div className="sec-says__row">
            <dt>{t('Che cosa significa')}</dt>
            <dd>{e.meaning}</dd>
          </div>
          <div className={`sec-says__row${nothing ? ' sec-says__row--nothing' : ' sec-says__row--todo'}`}>
            <dt>{t('Che cosa fare')}</dt>
            <dd>
              {nothing ? <span className="sec-nothing"><Check />{t('Niente da fare')}</span> : <span>{e.todo}</span>}
              {e.link && <Link className={`btn btn--sm sec-event__link${e.attention ? ' btn--primary' : ''}`} to={e.link.href}>{e.link.label}</Link>}
            </dd>
          </div>
        </dl>
        <Technical e={e} />
      </div>
    </li>
  );
}

/** Le voci del «resto», un gruppo per giorno (le più recenti per prime, come arrivano dal server). */
function byDay(items: SecurityEvent[]): { key: string; heading: string; items: SecurityEvent[] }[] {
  const out: { key: string; heading: string; items: SecurityEvent[] }[] = [];
  for (const e of items) {
    const d = new Date(e.lastAt);
    const key = Number.isNaN(d.getTime()) ? 'x' : String(dayStart(d));
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(e);
    else out.push({ key, heading: dayHeading(e.lastAt), items: [e] });
  }
  return out;
}

/**
 * PROPOSTA M14 — «Sicurezza degli accessi»: che cosa è successo che riguarda la sicurezza degli accessi e delle regole.
 * In cima «c'è qualcosa da guardare adesso oppure no»; sotto l'elenco in parole, con filtro per periodo e per tipo.
 * Per CAIO, Security e chi amministra gli accessi (gli indirizzi di rete sono dati personali: pochi li vedono).
 */
export function SecurityEventsPage() {
  const me = useMe();
  const { isAdmin } = useSession();
  const allowed = canSeeSecurityEvents(me.data?.role, isAdmin);
  const [period, setPeriod] = useState<SecurityPeriod>('7d');
  const [group, setGroup] = useState<SecurityGroup | 'all'>('all');
  const q = useSecurityEvents(period, group, allowed);
  const ids = { p: useId(), g: useId() };

  if (me.isPending) return <Loading label={t('Caricamento…')} />;
  if (!allowed) {
    return (
      <StatusHeader
        title={TITLE}
        status={t('Questa pagina la vedono il CAIO, Security e chi amministra gli accessi.')}
        actor={{ who: 'none', label: t('Niente da fare qui'), meanwhile: tx('torna alla <link>Dashboard</link>.', { link: (c) => <Link to="/">{c}</Link> }) }}
      />
    );
  }
  // il server non ha ancora la rotta (404 o 501): la funzione è in arrivo
  if (q.isError && serverNotReady(q.error)) {
    return (
      <StatusHeader
        title={TITLE}
        status={t('In arrivo: non è ancora disponibile su questa installazione.')}
        actor={{ who: 'none', label: t('Niente da fare qui'), meanwhile: tx('gli accessi e le nomine si seguono da <users>Utenti e accessi</users>; il registro da <log>Registro non alterabile</log>.', { users: (c) => <Link to="/utenti">{c}</Link>, log: (c) => <Link to="/registro">{c}</Link> }) }}
      />
    );
  }

  const d = q.data;
  const attention = d?.items.filter((e) => e.attention) ?? [];
  const attentionCount = d?.attention.count ?? 0;
  const rest = d?.items.filter((e) => !e.attention) ?? [];
  return (
    <div className="inc-page">
      <StatusHeader
        title={TITLE}
        tone={d && d.attention.count > 0 ? 'warn' : d ? 'done' : 'default'}
        status={q.isPending ? t('Sto leggendo gli eventi…') : q.isError ? t('Non riesco a leggere gli eventi adesso.') : `${d!.attention.heading}. ${d!.attention.sentence}`}
        actor={
          d && d.attention.count > 0
            ? { who: 'you', does: d.attention.count === 1 ? t('guardare la voce «Da guardare adesso» qui sotto: dice che cosa fare') : t('guardare le voci «Da guardare adesso» qui sotto: ognuna dice che cosa fare') }
            : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('ti avvisiamo se succede qualcosa di insolito (molti accessi falliti, registro alterato, giro automatico bloccato).') }
        }
      >
        <p className="small muted">{t('Accessi non riusciti, tentativi respinti, nomine, password e secondo fattore, registro e giro automatico: in parole, con che cosa fare.')}</p>
      </StatusHeader>

      <form className="sec-filters" aria-label={t('Filtra gli eventi')} onSubmit={(ev) => ev.preventDefault()} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', margin: '12px 0' }}>
        <div className="field">
          <label htmlFor={ids.p} className="field__label">{t('Periodo')}</label>
          <select id={ids.p} className="input" value={period} onChange={(ev) => setPeriod(ev.target.value as SecurityPeriod)}>
            {/* 0.21.0: la conservazione viene dal server; «tutto ciò che si conserva» solo se vale davvero 90 giorni */}
            {SECURITY_PERIODS.map((p) => <option key={p.key} value={p.key}>{p.key === '90d' && d?.retentionDays && d.retentionDays !== 90 ? t('Ultimi 90 giorni') : p.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.g} className="field__label">{t('Tipo')}</label>
          <select id={ids.g} className="input" value={group} onChange={(ev) => setGroup(ev.target.value as SecurityGroup | 'all')}>
            <option value="all">{t('Tutti i tipi')}</option>
            {SECURITY_GROUPS.map((g) => (
              <option key={g} value={g}>{SECURITY_GROUP_LABEL[g]}{d?.counts[g] ? ` (${d.counts[g]})` : ''}</option>
            ))}
          </select>
        </div>
      </form>

      {q.isPending ? (
        <Loading label={t('Sto leggendo gli eventi…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <p className="sec-summary">
            <span className={`sec-summary__pill${attentionCount ? ' sec-summary__pill--warn' : ' sec-summary__pill--ok'}`}>
              {attentionCount ? <Warn /> : <Check />}
              {attentionCount ? tp('{count} cosa da guardare|{count} cose da guardare', attentionCount) : t('Niente da guardare')}
            </span>
            <span className="muted">
              {tp('{count} evento|{count} eventi', d!.items.length)}{q.hasNextPage ? '+' : ''} · {SECURITY_PERIODS.find((p) => p.key === period)?.label}
            </span>
          </p>
          {attentionCount === 0 && (
            <div className="sec-empty">
              <Check />
              <div>
                <p className="sec-empty__title">{t('Tutto tranquillo')}</p>
                <p className="small muted">{t('Nessun accesso sospetto e nessuna regola aggirata in questo periodo. Se succede qualcosa di insolito, lo trovi qui.')}</p>
              </div>
            </div>
          )}
          {attention.length > 0 && (
            <section aria-labelledby="sec-att-h" className="sec-attention">
              <h2 id="sec-att-h" className="eyebrow sec-eyebrow--warn">{t('Da guardare adesso')}</h2>
              <ul className="sec-list sec-list--attention">{attention.map((e) => <EventRow key={e.id} e={e} grouped={false} />)}</ul>
            </section>
          )}
          <section aria-labelledby="sec-all-h">
            <h2 id="sec-all-h" className="eyebrow">{attention.length ? t('Il resto, dal più recente') : t('Che cosa è successo, dal più recente')}</h2>
            {rest.length ? byDay(rest).map((g) => (
              <section key={g.key} className="sec-day" aria-labelledby={`sec-day-${g.key}`}>
                <h3 id={`sec-day-${g.key}`} className="sec-day__title">{g.heading}</h3>
                <ul className="sec-list">{g.items.map((e) => <EventRow key={e.id} e={e} grouped />)}</ul>
              </section>
            )) : (
              <p className="muted">
                {t('Nessun evento di questo tipo nel periodo scelto.')}{' '}
                {period !== '90d' || group !== 'all' ? (
                  <button type="button" className="btn btn--sm" onClick={() => { setPeriod('90d'); setGroup('all'); }}>{t('Guarda tutti i tipi negli ultimi 90 giorni')}</button>
                ) : (
                  tx('Le nomine si seguono anche da <link>Utenti e accessi</link>.', { link: (c) => <Link to="/utenti">{c}</Link> })
                )}
              </p>
            )}
          </section>
          {q.hasNextPage && (
            <p>
              <button type="button" className="btn btn--sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {q.isFetchingNextPage ? t('Sto leggendo…') : t('Mostra gli eventi più vecchi')}
              </button>
            </p>
          )}
          {d!.truncated && <p className="small muted">{t('Nel periodo ci sono moltissimi eventi: qui vedi i più recenti. Scegli un periodo più breve per vederli tutti.')}</p>}
          <p className="small muted">{t('Gli eventi si conservano {days} giorni; quelli ripetuti nello stesso quarto d’ora sono contati in una riga sola.', { days: d!.retentionDays ?? 90 })}</p>
        </>
      )}

      <WhyItMatters
        why={t('Accorgersi presto di un accesso sospetto o di un tentativo di aggirare le regole permette di fermarlo prima che faccia danni, e di dimostrare che l’organizzazione controlla chi entra e che cosa fa.')}
        example={t('Molti tentativi falliti sullo stesso account in pochi minuti possono voler dire che qualcuno sta provando a indovinare la password.')}
        law={t('Misure di sicurezza adeguate e tracciabilità degli accessi (GDPR art. 32; per chi vi rientra, NIS2).')}
        checkWithLawyer
      />
    </div>
  );
}

