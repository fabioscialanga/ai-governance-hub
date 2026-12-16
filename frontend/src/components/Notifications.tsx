import { useState } from 'react';
import { useNavigate } from 'react-router';
import { notificationHref, useMarkRead, useNotifications } from '../api/notifications';
import { useMe } from '../api/hooks';
import { useSession } from '../session/SessionContext';
import { Modal } from './Modal';
import { clock } from '../lib/countdown';
import { mediumDate } from '../lib/format';
import { t, tp } from '../i18n';

/** Campanella delle notifiche in app: quante non lette, elenco, «segna tutte come lette». */
export function Notifications({ compact = false }: { compact?: boolean } = {}) {
  // auth-0.1.21: gli avvisi sugli accessi arrivano anche a Compliance e auditor, che «Utenti e accessi» non la vedono
  // (con l'accesso dimostrativo resta com'era: la pagina lo dice da sé)
  const { isAdmin, account } = useSession();
  const me = useMe();
  const canSeeUsers = account ? isAdmin || me.data?.role === 'board' : undefined;
  const q = useNotifications();
  const mark = useMarkRead();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const unread = q.data?.unreadCount ?? 0;
  const items = q.data?.items ?? [];
  return (
    <>
      <button
        type="button"
        className={compact ? 'notif-btn notif-btn--compact' : 'btn btn--sm notif-btn'}
        onClick={() => setOpen(true)}
        aria-label={unread ? tp('Notifiche: {count} da leggere|Notifiche: {count} da leggere', unread) : t('Notifiche')}
        title={t('Notifiche')}
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15l1.5-2ZM10 20.5h4" />
        </svg>
        {!compact && ` ${t('Notifiche')}`}
        {unread > 0 && <span className="badge badge--count" aria-hidden="true">{unread}</span>}
      </button>
      {open && (
        <Modal title={t('Notifiche')} description={unread ? tp('Una da leggere: le più urgenti sono segnate.|{count} da leggere: le più urgenti sono segnate.', unread) : t('Hai letto tutto.')} onClose={() => setOpen(false)}>
          {items.length === 0 ? (
            <p className="muted">{t('Nessuna notifica.')}</p>
          ) : (
            <ul className="notif-list">
              {items.map((n) => {
                const href = notificationHref(n, canSeeUsers);
                return (
                  <li key={n.id} className={`notif${n.readAt ? '' : ' is-unread'}${n.urgent ? ' is-urgent' : ''}`}>
                    <button
                      type="button"
                      className="notif__btn"
                      onClick={() => {
                        if (!n.readAt) mark.mutate(n.id);
                        setOpen(false);
                        if (href) navigate(href);
                      }}
                    >
                      <span className="notif__title">
                        {n.urgent && <span className="badge badge--warn">{t('urgente')}</span>} {n.title}
                        {n.times && n.times > 1 ? <span className="badge"> {tp('{count} volta|{count} volte', n.times)}</span> : null}
                      </span>
                      {n.body && <span className="notif__body">{n.body}</span>}
                      <span className="notif__when">
                        {n.createdAt ? `${mediumDate(n.createdAt)}, ${clock(n.createdAt)}` : ''}
                        {n.readAt ? '' : t(' · da leggere')}
                        {n.emailed ? t(' · mandato anche per e-mail') : ''}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="dialog__actions">
            {unread > 0 && (
              <button type="button" className="btn" onClick={() => mark.mutate('all')} disabled={mark.isPending}>
                {t('Segna tutte come lette')}
              </button>
            )}
            <button type="button" className="btn btn--primary" onClick={() => setOpen(false)}>
              {t('Chiudi')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
