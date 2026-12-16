import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useMe } from '../api/hooks';
import { DEMO_AUTH, ROLE_LABELS, useSession } from '../session/SessionContext';
import type { NavGroup } from '../routes';
import { t } from '../i18n';
import { setMotionOff, setTheme, useMotionOff, useTheme } from '../theme';
import leoSofi from '../assets/leo-sofi.webp';

/**
 * Pezzi del guscio che esistono solo nel nuovo aspetto (M21, tavole p12 e p27–p36): barra in alto, vista
 * «Tutti i presidi» a schede, illustrazione di Leo e Sofi. I dati sono gli stessi del guscio classico (Shell.tsx):
 * qui cambia solo come si mostrano.
 */

/** Leo e Sofi (materiale del titolare): decorativi, il testo accanto dice già tutto. */
export function LeoSofi({ className = '' }: { className?: string }) {
  return <img src={leoSofi} alt="" className={`leo-sofi ${className}`} width={720} height={572} decoding="async" />;
}

/** Iniziali per l'avatar. */
export function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** Scelta dell'aspetto e del movimento: voci del menu «⋯» (anche nell'aspetto classico, per poter tornare indietro). */
export function AppearanceChoice() {
  const theme = useTheme();
  const motionOff = useMotionOff();
  return (
    <>
      <div className="foot-menu__group" role="group" aria-label={t('Aspetto')}>
        <span className="foot-menu__label" aria-hidden="true">{t('Aspetto')}</span>
        <button type="button" className="foot-menu__item foot-menu__choice" aria-pressed={theme === 'viola'} onClick={() => setTheme('viola')}>
          {t('Nuovo')}
        </button>
        <button type="button" className="foot-menu__item foot-menu__choice" aria-pressed={theme === 'classico'} onClick={() => setTheme('classico')}>
          {t('Classico')}
        </button>
      </div>
      <button type="button" className="foot-menu__item" aria-pressed={motionOff} onClick={() => setMotionOff(!motionOff)}>
        {motionOff ? t('Riaccendi le animazioni') : t('Ferma le animazioni')}
      </button>
    </>
  );
}

/** Menu che si apre sotto (barra in alto) o sopra (fondo del menu): Esc, tocco fuori e cambio pagina lo chiudono. */
export function PopMenu({ trigger, label, className = '', children }: { trigger: ReactNode; label: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDetailsElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  return (
    <details
      ref={ref}
      className={`foot-menu ${className}`}
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpen(false);
          ref.current?.querySelector('summary')?.focus();
        }
      }}
    >
      <summary className="foot-menu__trigger" aria-label={label}>
        {trigger}
      </summary>
      {open && <div className="foot-menu__panel">{children}</div>}
    </details>
  );
}

/** Persona nella barra in alto (e in fondo al menu sul telefono): iniziali, nome e ruolo; il menu porta il resto. */
export function PersonMenu({ demoPicker, place }: { demoPicker: ReactNode; place: 'top' | 'foot' }) {
  const { account, signOut, mode } = useSession();
  const me = useMe();
  const name = account?.user.name ?? me.data?.name ?? '';
  const roleKey = me.data?.role ?? account?.user.roles[0] ?? '';
  const role = ROLE_LABELS[roleKey] ?? roleKey;
  if (!name) return null;
  return (
    <PopMenu
      className={`person-menu person-menu--${place}`}
      label={t('{name}, {role}: apri il menu personale', { name, role })}
      trigger={
        <>
          <span className="person-menu__avatar" aria-hidden="true">{initialsOf(name)}</span>
          <span className="person-menu__text">
            <span className="person-menu__name user-card__name">{name}</span>
            <span className="person-menu__role">{role}</span>
          </span>
        </>
      }
    >
      {account ? (
        <>
          <Link to="/il-mio-accesso" className="foot-menu__item">{t('Il mio accesso')}</Link>
          <Link to="/parole" className="foot-menu__item">{t('Parole usate: che cosa vuol dire')}</Link>
          <button type="button" className="foot-menu__item" onClick={() => void signOut()}>
            {t('Esci')}
          </button>
        </>
      ) : (
        <>
          <div className="person-menu__picker">{demoPicker}</div>
          {mode === 'auth' && DEMO_AUTH && <Link to="/accedi" className="foot-menu__item">{t('Accedi con il tuo account')}</Link>}
        </>
      )}
    </PopMenu>
  );
}

/** Barra in alto nel contenuto (tavola p12): percorso, «Dati demo», persona, avvisi. */
export function TopBar({ section, item = null, page = null, demo, bell, demoPicker }: { section: string; item?: string | null; page?: string | null; demo: boolean; bell: ReactNode; demoPicker: ReactNode }) {
  const me = useMe();
  return (
    <div className="topbar">
      <nav className="topbar__path" aria-label={t('Dove sei')}>
        <span>{me.data?.tenantName ?? 'AI Governance Hub'}</span>
        <span aria-hidden="true" className="topbar__sep">/</span>
        {item ? (
          <>
            <span>{section}</span>
            <span aria-hidden="true" className="topbar__sep">›</span>
            {page ? (
              <>
                <span>{item}</span>
                <span aria-hidden="true" className="topbar__sep">›</span>
                <span aria-current="location" className="topbar__page">{page}</span>
              </>
            ) : (
              <span aria-current="location">{item}</span>
            )}
          </>
        ) : (
          <span aria-current="location">{section}</span>
        )}
      </nav>
      <div className="topbar__right">
        {demo && <span className="pill pill--lilac topbar__demo">{t('Dati demo')}</span>}
        <PersonMenu place="top" demoPicker={demoPicker} />
        <span className="topbar__bell">
          {bell}
          {/* la parola della tavola accanto alla campanella; il pulsante (con il conteggio) resta quello */}
          <span className="topbar__bell-label" aria-hidden="true" onClick={(e) => e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('button')?.click()}>
            {t('Avvisi')}
          </span>
        </span>
      </div>
    </div>
  );
}

/**
 * «Tutti i presidi» come vista a schede (tavole p27–p34): una scheda per gruppo con le sue voci, nello spazio del
 * contenuto. Gruppi e voci sono quelli del menu (routes.ts, regole di M20): una voce compare una volta sola; ogni scheda
 * ha sempre il titolo del suo gruppo, anche con una voce sola (le schede devono essere tutte uguali).
 */
export function AllPresidiView({ groups, onClose }: { groups: NavGroup[]; onClose: () => void }) {
  const me = useMe();
  const role = me.data?.role ? (ROLE_LABELS[me.data.role] ?? me.data.role) : '';
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  return (
    <section className="all-presidi" aria-labelledby="all-presidi-title">
      <header className="all-presidi__head">
        <div>
          <h1 id="all-presidi-title" ref={head} tabIndex={-1}>{t('Tutti i presidi')}</h1>
          <p className="page-subtitle">
            {role ? t('Le voci che puoi aprire come {role}.', { role }) : t('Le voci che puoi aprire.')}
          </p>
        </div>
        <button type="button" className="btn" onClick={onClose}>
          {t('Chiudi')}
        </button>
      </header>
      {me.data?.role === 'access_admin' && (
        <section className="notice all-presidi__why" aria-labelledby="all-presidi-why">
          <h2 id="all-presidi-why" className="all-presidi__why-title">{t('Qui vedi poco, ed è giusto così')}</h2>
          <p>{t('Tu gestisci persone, accessi e configurazione. Registro, rischio, incidenti e gli altri presidi li usa chi ha un ruolo di governo, a partire dal CAIO, che è anche chi li accende.')}</p>
          <p><strong>{t('Prossimo passo:')}</strong> {t('crea il CAIO in «Utenti e accessi».')}</p>
          <Link className="btn btn--primary btn--sm" to="/utenti" onClick={onClose}>{t('Apri Utenti e accessi')}</Link>
        </section>
      )}
      <ul className="all-presidi__grid" aria-label={t('Tutti i presidi, per lavoro')}>
        {groups.map((g) => (
          <li key={g.label} className="all-presidi__card">
            <h2 className="all-presidi__title">{g.label}</h2>
            <ul className="all-presidi__items" aria-label={g.label}>
              {g.items.map((i) => (
                <li key={i.to}>
                  <NavLink to={i.to} className="all-presidi__link">
                    {i.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
