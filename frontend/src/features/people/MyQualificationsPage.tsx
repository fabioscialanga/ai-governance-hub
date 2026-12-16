import { useShortNameOf } from '../../api/hooks';
import { Link } from 'react-router';
import { useMyQualifications } from '../../api/people';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { longDate } from '../../lib/format';
import { QUAL_STATUS_TEXT, STATE_TEXT } from './peopleText';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const day = (iso: string | null) => (iso ? longDate(iso) : '');

/** «Le mie qualificazioni» (§8.5): ogni persona vede che cosa la riguarda e perché. Nessuna azione richiesta. */
export function MyQualificationsPage() {
  const sn = useShortNameOf();
  const q = useMyQualifications();
  if (q.isPending)
    return (
      <div className="inc-page">
        <StatusHeader title={t('Le mie qualificazioni')} status={t('Sto leggendo che cosa il registro dice di te…')} actor={{ who: 'none', label: t('Un attimo') }} />
        <Loading lines={4} />
      </div>
    );
  if (q.isError)
    return (
      <div className="inc-page">
        <StatusHeader title={t('Le mie qualificazioni')} status={t('Non riesco a leggere le tue qualificazioni.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto; se il problema resta, scrivi a HR.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const d = q.data;
  const live = d.items.filter((i) => !i.endedOn);
  const first = live[0];
  const heading = !d.person || live.length === 0 ? t('Non hai ruoli registrati sugli impieghi dell’AI') : `${t('Sei registrato come {role}', { role: first.roleName })}${first.systemName ? t(' su {system}', { system: sn(null, first.systemName, first.systemShortName) }) : ''}${live.length > 1 ? tp(' e in altri {count} ruoli| e in altri {count} ruoli', live.length - 1) : ''}`;
  const sentence =
    !first
      ? t('Non risulta che tu debba dimostrare una competenza specifica. Se pensi che sia un errore, parlane con HR.')
      : first.qualification && ['valid', 'expiring'].includes(first.qualification.status)
        ? t('La tua qualificazione è valida fino al {date}.', { date: day(first.qualification.validUntil) })
        : first.qualification?.status === 'under_review'
          ? `${first.qualification.reviewReason ?? t('La tua qualificazione è in riesame e per ora non conta.')} ${t('HR ti dirà se serve una nuova verifica, condotta da un’altra persona.')}`
          : t('Non hai ancora una qualificazione valida per questo ruolo: HR organizzerà una verifica.');
  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Le mie qualificazioni')}
        status={<><strong>{heading}.</strong> {sentence}</>}
        actor={{ who: 'none', label: t('Niente da fare per te adesso'), meanwhile: first && !(first.qualification && ['valid', 'expiring'].includes(first.qualification.status)) ? t('HR ti contatterà per la verifica.') : tx('ti avvisiamo se cambia qualcosa. Gli strumenti AI che puoi usare sono in <link>Strumenti che puoi usare</link>.', { link: (c) => <Link to="/strumenti">{c}</Link> }) }}
        tone={first && !(first.qualification && ['valid', 'expiring'].includes(first.qualification.status)) ? 'default' : 'done'}
      >
        {d.person && <p className="small muted">{t('Il tuo codice nel registro: {code}', { code: d.person.pseudonym })}</p>}
      </StatusHeader>
      {d.statement && <p className="notice">{d.statement}</p>}
      {d.items.length > 0 && (
        <ul className="act-list">
          {d.items.map((i) => (
            <li key={i.personRoleId} className="act-row" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <span className="act-row__title">
                {i.roleName}
                {i.systemName ? t(' su {system}', { system: sn(null, i.systemName, i.systemShortName) }) : ''}
              </span>
              <span className="act-row__meta">
                {STATE_TEXT[i.state] ?? i.state}
                {i.qualification ? `${t(' · qualificazione {status}', { status: QUAL_STATUS_TEXT[i.qualification.status] ?? i.qualification.status })}${i.qualification.validUntil ? t(' fino al {date}', { date: day(i.qualification.validUntil) }) : ''}` : ''}
                {i.endedOn ? t(' · ruolo terminato il {date}', { date: day(i.endedOn) }) : ''}
              </span>
              {i.why && <span className="small">{t('Perché sei in questo elenco: {why}', { why: i.why.replace(/^Sei in questo elenco per:\s*/i, '') })}</span>}
              {i.participations.length > 0 && (
                <span className="small muted">
                  {t('Percorsi: {list}. La sola partecipazione non qualifica.', { list: i.participations.map((p) => `${p.learningPath}${p.completedOn ? t(' (completato il {date})', { date: day(p.completedOn) }) : ''}`).join('; ') })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {d.notice && (
        <details className="collapsible">
          <summary>{t('Informativa ({code})', { code: d.notice.code })}</summary>
          <p className="small">
            {d.notice.title}. {d.notice.noticeReference ?? ''}
            {d.notice.noticeGivenOn ? t(', resa il {date}', { date: day(d.notice.noticeGivenOn) }) : ''}. {t('Conservazione: {months} mesi.', { months: d.notice.retentionMonths ?? '—' })}
          </p>
          {d.notice.destinationConstraints && <p className="small">{d.notice.destinationConstraints}</p>}
        </details>
      )}
    </div>
  );
}
