import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useActiveModules, useMe, useModuleFeatures, useTasks } from '../api/hooks';
import { errorMessage } from '../api/client';
import { DEMO_AUTH, ROLE_LABELS, useSession } from '../session/SessionContext';
import { isVisible, NAV_GROUPS, splitNav, WIZARD_ITEM, type NavGroup, type NavItem } from '../routes';
import type { DemoUser } from '../api/types';
import { ReportDialog } from '../features/incidents/ReportDialog';
import { Notifications } from './Notifications';
import { PageCrash } from './PageCrash';
import { StatusHeader } from './StatusHeader';
import { SessionTimeout } from '../features/auth/RequireAccess';
import { CredentialRequestsBanner } from '../features/auth/CredentialRequests';
import { EmailConfirmBanner } from '../features/auth/EmailConfirm';
import { t, tp } from '../i18n';
import { tx } from '../i18n/rich';
import { LanguageSwitch, ServerTextNote } from './LanguageSwitch';
import { useTheme } from '../theme';
import { AllPresidiView, AppearanceChoice, PersonMenu, PopMenu, TopBar } from './ShellViola';
import { usePageTitle } from './pageTitle';

function Logo() {
  const theme = useTheme();
  if (theme === 'viola')
    return (
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="none" className="logo-viola">
        <rect width="28" height="28" rx="8" fill="#6229CF" />
        <circle cx="14" cy="14" r="7.5" stroke="#fff" strokeWidth="1.8" />
        <circle cx="14" cy="14" r="2.6" fill="#fff" />
        <circle cx="21.5" cy="6.5" r="2.6" fill="#FFC53D" />
      </svg>
    );
  return (
    <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="none">
      <defs>
        <linearGradient id="agh-logo" x1="0" y1="0" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#0FA896" />
          <stop offset="1" stopColor="#1D5FD0" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="8" fill="url(#agh-logo)" />
      <circle cx="14" cy="14" r="8" stroke="#fff" strokeWidth="1.6" />
      <circle cx="14" cy="14" r="2.6" fill="#fff" />
    </svg>
  );
}

/** Icone del menu: tratto unico, stessa griglia 24×24. */
const ICONS: Record<string, string> = {
  home: 'M4 11.5 12 5l8 6.5M6.5 10v9h11v-9M10 19v-5h4v5',
  check: 'M9 6h11M9 12h11M9 18h11M3.5 6l1.2 1.2L6.8 5M3.5 12l1.2 1.2L6.8 11M3.5 18l1.2 1.2L6.8 17',
  badge: 'M12 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM9 13.2 8 20l4-2 4 2-1-6.8',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  alert: 'M12 4 3 19h18L12 4ZM12 10v4M12 16.6v.4',
  flag: 'M6 21V4M6 5h11l-2 3.5L17 12H6',
  people: 'M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11ZM3.5 19c.4-3 2.6-4.8 5.5-4.8s5.1 1.8 5.5 4.8M16 11.2a2.7 2.7 0 1 0-.8-5.3M17 14.4c2 .5 3.2 2.1 3.5 4.6',
  toggle: 'M8 7h8a5 5 0 0 1 0 10H8A5 5 0 0 1 8 7ZM16 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z',
  clock: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 8v4.3l2.8 1.7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.3 15.3 20 20',
  steps: 'M4 19h5v-5h5V9h5V4M4 15v4',
  spark: 'M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7L4.5 10.9 10.1 9 12 3.5ZM18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z',
  dot: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  chevron: 'M9 6l6 6-6 6',
  megaphone: 'M4 10v4h3l7 4V6l-7 4H4ZM17.5 9.5a3.5 3.5 0 0 1 0 5',
  vendor: 'M3.5 10.5 12 5l8.5 5.5M5 10v9h14v-9M9 19v-5h6v5M3 19h18',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  shield: 'M12 3.5 19 6v5.5c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6l7-2.5ZM9 12l2.2 2.2L15.5 10',
  key: 'M8.5 15.5a4 4 0 1 1 3.2-6.4M11.7 9.1 20 9.1v3M16.5 9.1v2.4M8.5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  report: 'M6 3.5h8.5L18 7v13.5H6V3.5ZM14 3.5V7.5h4M9 16.5v-3M12 16.5v-6M15 16.5v-4.5',
  scale: 'M12 4v16M8 20h8M5 7h14M5 7l-2.5 6a2.5 2.5 0 0 0 5 0L5 7ZM19 7l-2.5 6a2.5 2.5 0 0 0 5 0L19 7Z',
  chain: 'M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1',
  doc: 'M6 3.5h8.5L18 7v13.5H6V3.5ZM14 3.5V7.5h4M9 12h6M9 15.5h6',
  tools: 'M4 7.5h16v11H4v-11ZM9 7.5V5h6v2.5M4 12.5h16M11 12.5v2h2v-2',
  lens: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.3 15.3 20 20M8 10.5h5M10.5 8v5',
  coins: 'M9 10.5c3 0 5.5-1.1 5.5-2.5S12 5.5 9 5.5 3.5 6.6 3.5 8 6 10.5 9 10.5ZM3.5 8v4c0 1.4 2.5 2.5 5.5 2.5M3.5 12v4c0 1.4 2.5 2.5 5.5 2.5M14.5 8v2.2M15 13.5c3 0 5.5-1.1 5.5-2.5S18 8.5 15 8.5 9.5 9.6 9.5 11s2.5 2.5 5.5 2.5ZM9.5 11v4.5c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5V11',
  hand: 'M12 20.5c-3.6 0-6.5-2.9-6.5-6.5v-3a1.5 1.5 0 0 1 3 0V6a1.5 1.5 0 0 1 3 0v4.5V4.5a1.5 1.5 0 0 1 3 0v6V6.5a1.5 1.5 0 0 1 3 0V14c0 3.6-2.9 6.5-6.5 6.5Z',
  // M20: un'icona per voce e una per gruppo, senza doppioni
  bars: 'M3.5 20h17M6 20v-7M10.5 20V6M15 20v-9.5M19.5 20V9',
  quote: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-8l-4.5 3.5V16H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5ZM8 9.5h8M8 12.5h5',
  heart: 'M12 19.5s-7.5-4.4-7.5-10A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7.5 2.5c0 5.6-7.5 10-7.5 10Z',
  lock: 'M6 11h12v9.5H6V11ZM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5',
  login: 'M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M4 12h11M11.5 8.5 15 12l-3.5 3.5',
  plug: 'M9 3.5V8M15 3.5V8M7 8h10v3a5 5 0 0 1-10 0V8ZM12 16v4.5',
  bot: 'M7 8.5h10a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3ZM12 8.5V5M12 4h.01M9.5 13v.5M14.5 13v.5',
  repeat: 'M4.5 11a7.5 7.5 0 0 1 13-4.5l2 2M19.5 4.5v4h-4M19.5 13a7.5 7.5 0 0 1-13 4.5l-2-2M4.5 19.5v-4h4',
  layers: 'M12 4 3.5 8.5 12 13l8.5-4.5L12 4ZM3.5 12.5 12 17l8.5-4.5M3.5 16.5 12 21l8.5-4.5',
  bolt: 'M13 3 5 13.5h6L10 21l8-10.5h-6L13 3Z',
  target: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 12h.01',
  id: 'M3.5 6h17v12h-17V6ZM9 12.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM5.8 15.5c.5-1.4 1.7-2.1 3.2-2.1s2.7.7 3.2 2.1M14.5 10h3.5M14.5 13h3.5',
  sprout: 'M12 20.5V12M12 12c0-3.5-2.5-6-6.5-6 0 3.5 2.5 6 6.5 6ZM12 14c0-3 2.2-5.5 6.5-5.5 0 3-2.2 5.5-6.5 5.5Z',
  archive: 'M3.5 5h17v4h-17V5ZM5 9v10.5h14V9M10 13h4',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 3.5V6M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2 18 18M6 18l1.8-1.8M16.2 7.8 18 6',
};

/** Le icone che il menu ha davvero: i test controllano che non ci siano doppioni. */
export const NAV_ICON_NAMES = Object.keys(ICONS);

export function Icon({ name, size = 20, className = '' }: { name?: string; size?: number; className?: string }) {
  return (
    <svg className={`nav-icon ${className}`.trim()} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name ?? 'dot'] ?? ICONS.dot} />
    </svg>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** Gli utenti demo arrivano da più tenant: si raggruppano per organizzazione. */
function groupByTenant(users: DemoUser[]): [string, DemoUser[]][] {
  const m = new Map<string, DemoUser[]>();
  for (const u of users) {
    const k = u.tenantName ?? t('Organizzazione');
    m.set(k, [...(m.get(k) ?? []), u]);
  }
  return [...m.entries()];
}

function NoDemoUsers() {
  return <div className="small muted">{t('Accesso con le credenziali aziendali (SSO) in arrivo.')}</div>;
}

/**
 * M20: piccolo menu che si apre in su dal fondo della barra (chi sei, «Il mio accesso», «Parole usate», «Esci»).
 * Si chiude con Esc, toccando fuori o cambiando pagina.
 */
function FootMenu({ trigger, label, className = '', children }: { trigger: ReactNode; label: string; className?: string; children: ReactNode }) {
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

/** Utente con la sessione vera: una riga sola; toccandola si apre il menu con «Il mio accesso», «Parole usate» ed «Esci». */
function AccountCard() {
  const { account, signOut } = useSession();
  const me = useMe();
  if (!account) return null;
  const role = me.data?.role ? (ROLE_LABELS[me.data.role] ?? me.data.role) : (ROLE_LABELS[account.user.roles[0]] ?? '');
  return (
    <FootMenu
      className="user-card user-card--account"
      label={t('{name}, {role}: apri il menu personale', { name: account.user.name, role })}
      trigger={
        <>
          <span className="user-card__avatar" aria-hidden="true">
            {initials(account.user.name)}
          </span>
          <span className="user-card__text">
            <span className="user-card__name">{account.user.name}</span>
            <span className="user-card__role">{role}</span>
          </span>
          <span className="foot-menu__more" aria-hidden="true">⋯</span>
        </>
      }
    >
      <Link to="/il-mio-accesso" className="foot-menu__item">{t('Il mio accesso')}</Link>
      <Link to="/parole" className="foot-menu__item">{t('Parole usate: che cosa vuol dire')}</Link>
      <AppearanceChoice />
      <button type="button" className="foot-menu__item" onClick={() => void signOut()}>
        {t('Esci')}
      </button>
    </FootMenu>
  );
}

/** Nei build di produzione il selettore non entra nel bundle (DEMO_AUTH è una costante del build). */
const DemoUserPicker = DEMO_AUTH ? DemoUserPickerImpl : NoDemoUsers;

function DemoUserPickerImpl() {
  const { users, userId, usersStatus, usersError, selectUser } = useSession();
  const id = useId();
  if (usersStatus === 'pending') {
    return <div className="small muted" role="status">{t('Caricamento utenti demo…')}</div>;
  }
  if (usersStatus === 'error') {
    return (
      <div className="small" role="alert" style={{ color: 'var(--c-warn-text)' }}>
        {t('Utenti demo non disponibili.')} {errorMessage(usersError)}
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={id} className="field__label small">
        {t('Utente demo')}
      </label>
      <select id={id} className="select" value={userId ?? ''} onChange={(e) => selectUser(e.target.value)}>
        {groupByTenant(users).map(([tenant, list]) => (
          <optgroup key={tenant} label={tenant}>
            {list.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} · {ROLE_LABELS[u.role] ?? u.role}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <span className="field__hint">{t('Solo per la demo: cambia persona per vedere che cosa vede ciascuno.')}</span>
    </div>
  );
}

function TaskCount() {
  const { total } = useTasks('todo');
  if (!total) return null;
  return (
    <span className="badge badge--count">
      {total}
      <span className="sr-only"> {tp('attività da fare|attività da fare', total)}</span>
    </span>
  );
}

const NAV_MEMORY_KEY = 'agh.navOpen';
const ALL_KEY = '__all';

function readNavMemory(): Record<string, boolean> {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(NAV_MEMORY_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Stato aperto/chiuso dei gruppi del menu, ricordato nella sessione del browser (non tra una sessione e l'altra). */
function useNavMemory() {
  const [memory, setMemory] = useState<Record<string, boolean>>(readNavMemory);
  useEffect(() => {
    try {
      window.sessionStorage.setItem(NAV_MEMORY_KEY, JSON.stringify(memory));
    } catch {
      /* archivio della sessione non disponibile: si ricorda solo finché la pagina resta aperta */
    }
  }, [memory]);
  return [memory, setMemory] as const;
}

function isHere(item: NavItem, pathname: string) {
  return item.to !== '/' && (item.to === pathname || pathname.startsWith(`${item.to}/`));
}

/**
 * Un gruppo di «Tutti i presidi»: titolo ripiegabile con la sua icona e, sotto, le voci senza icona.
 * Se per questo ruolo il gruppo ha una voce sola, niente titolo: la voce sta da sola, con la sua icona.
 */
function NavGroupRow({ group, listId, open, onToggle }: { group: NavGroup; listId: string; open: boolean; onToggle: (open: boolean) => void }) {
  if (group.items.length === 1) {
    const item = group.items[0]!;
    return (
      <li className="nav-solo">
        <NavLink to={item.to} className="nav-link">
          <Icon name={item.icon} />
          <span className="nav-link__label">{item.label}</span>
        </NavLink>
      </li>
    );
  }
  return (
    <li className={`nav-group${open ? ' is-open' : ''}`}>
      <button type="button" className="nav-group__toggle" aria-expanded={open} aria-controls={listId} onClick={() => onToggle(!open)}>
        <Icon name={group.icon} />
        <span className="nav-group__title">{group.label}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open && (
        <ul id={listId} className="nav-sub" aria-label={group.label}>
          {group.items.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} className="nav-link nav-link--sub">
                <span className="nav-link__label">{item.label}</span>
                {item.to === '/attivita' && <TaskCount />}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Shell() {
  const active = useActiveModules();
  const features = useModuleFeatures();
  const me = useMe();
  const session = useSession();
  const { account, mode, isAdmin, sessionPending } = session;
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  // UX-30: sul telefono Esc richiude il menu e il fuoco torna al pulsante «Menu»
  const menuToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role=dialog]')) return;
      setMenuOpen(false);
      menuToggle.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  const [reportOpen, setReportOpen] = useState(false);
  const menuId = useId();
  const groupId = useId();
  // M21: nuovo aspetto (viola) o classico; cambiano solo la presentazione e l'impianto, non i dati
  const viola = useTheme() === 'viola';
  const [allView, setAllView] = useState(false);
  const role = me.data?.role ?? null;
  // «Segnala un problema» è raggiungibile da ogni pagina quando il presidio Incidenti è attivo.
  // l'amministratore degli accessi senza ruolo di governo non segnala da qui (le rotte di governo gli rispondono 403)
  const canReport = role !== 'access_admin' && !!active?.has('incidents');
  // «Segnala un uso» (Usi non autorizzati) è raggiungibile da tutti quando il presidio è attivo e il server ne dichiara le rotte.
  const canReportUse = role !== 'access_admin' && !!active?.has('shadow_ai') && !!features?.has('shadow_cases');
  const canWizard = isVisible(WIZARD_ITEM, active, role);
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isVisible(i, active, role, isAdmin, features)) })).filter((g) => g.items.length > 0);
  const { primary, rest } = splitNav(groups, role);
  // M20: aperto/chiuso di «Tutti i presidi» e di ogni gruppo si ricorda per la sessione; si apre da solo il gruppo in cui ci si trova
  const [navMemory, setNavMemory] = useNavMemory();
  const groupHere = rest.find((g) => g.items.some((i) => isHere(i, location.pathname)));
  const allOpen = navMemory[ALL_KEY] ?? !!groupHere;
  const hereItem = groupHere?.items.find((i) => isHere(i, location.pathname)) ?? null;
  // percorso della barra in alto (nuovo aspetto): il gruppo della pagina, il Wizard o «Per te»
  const sectionGroup = groupHere ?? groups.find((g) => g.items.some((i) => isHere(i, location.pathname)));
  const section = location.pathname.startsWith('/wizard') ? t('Wizard AI Act') : (sectionGroup?.label ?? t('Per te'));
  // UX-20: anche la voce dentro il gruppo («Controllo / Sorveglianza umana»), se dice qualcosa in più del gruppo
  const sectionItem = location.pathname.startsWith('/wizard') ? null : (sectionGroup?.items.find((i) => isHere(i, location.pathname))?.label ?? null);
  const pageTitle = usePageTitle();
  const sectionNav = location.pathname.startsWith('/wizard') ? null : (sectionGroup?.items.find((i) => isHere(i, location.pathname)) ?? null);

  // Su schermi stretti il menu si richiude dopo ogni navigazione; il gruppo della pagina aperta si apre.
  useEffect(() => {
    setMenuOpen(false);
    setAllView(false);
  }, [location.pathname]);
  // la voce della pagina aperta resta visibile anche quando l'elenco scorre (schermi bassi)
  useEffect(() => {
    const t = window.setTimeout(() => document.querySelector<HTMLElement>('.sidebar__nav [aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' }), 0);
    return () => window.clearTimeout(t);
  }, [location.pathname]);
  useEffect(() => {
    if (groupHere) setNavMemory((m) => (m[ALL_KEY] && m[groupHere.label] ? m : { ...m, [ALL_KEY]: true, [groupHere.label]: true }));
  }, [groupHere?.label, location.pathname, setNavMemory]);

  return (
    <div className="shell">
      <a className="skip-link" href="#contenuto">
        {t('Vai al contenuto')}
      </a>
      <header className="sidebar">
        <div className="sidebar__top">
          <NavLink to="/" className="brand">
            <Logo />
            <span className="brand__text">
              <span className="brand__name">AI Governance Hub</span>
              {me.data?.tenantName && <span className="brand__tenant">{me.data.tenantName}</span>}
            </span>
          </NavLink>
          <div className="sidebar__top-actions">
            <Notifications compact />
            <button
              type="button"
              ref={menuToggle}
              className="btn btn--sm sidebar__toggle"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? t('Chiudi menu') : t('Menu')}
            </button>
          </div>
        </div>
        <div id={menuId} className={`sidebar__body ${menuOpen ? 'is-open' : ''}`}>
          {canWizard && (
            <NavLink to={WIZARD_ITEM.to} end className="wizard-cta">
              <span className="wizard-cta__icon">
                <Icon name="spark" size={22} />
              </span>
              <span className="wizard-cta__text">
                <span className="wizard-cta__title">{WIZARD_ITEM.label}</span>
                <span className="wizard-cta__sub">{t('Raccontalo al Wizard')}</span>
              </span>
            </NavLink>
          )}
          <nav aria-label={t('Navigazione principale')} className="sidebar__nav">
            {/* al massimo cinque voci in vista, quelle del proprio lavoro */}
            <ul className="nav-group nav-primary" aria-label={t('Il tuo lavoro')}>
              {primary.map((item) => (
                <li key={item.to}>
                  <NavLink to={item.to} end={item.to === '/'} className="nav-link">
                    <Icon name={item.icon} />
                    <span className="nav-link__label">{item.label}</span>
                    {item.to === '/attivita' && <TaskCount />}
                  </NavLink>
                </li>
              ))}
            </ul>
            {rest.length > 0 && viola && (
              // M21: «Tutti i presidi» apre la vista a schede nello spazio del contenuto (tavole p27–p34)
              <div className="nav-all-v">
                <button
                  type="button"
                  className="nav-all-v__btn"
                  aria-expanded={allView}
                  aria-controls="contenuto"
                  onClick={() => {
                    setAllView((v) => !v);
                    setMenuOpen(false);
                  }}
                >
                  <span>{t('Tutti i presidi')}</span>
                  <span className="sr-only"> ({tp('{count} voce|{count} voci', rest.reduce((n, g) => n + g.items.length, 0))})</span>
                  <span className="nav-all-v__plus" aria-hidden="true">{allView ? '−' : '+'}</span>
                </button>
                {hereItem && !allView && (
                  // la pagina aperta, che sta tra «Tutti i presidi»: resta in vista e segnata
                  <NavLink to={hereItem.to} className="nav-here">{hereItem.label}</NavLink>
                )}
              </div>
            )}
            {rest.length > 0 && !viola && (
              <details className="nav-all" open={allOpen} onToggle={(e) => {
                const open = (e.currentTarget as HTMLDetailsElement).open;
                if (open !== allOpen) setNavMemory((m) => ({ ...m, [ALL_KEY]: open }));
              }}>
                <summary className="nav-all__summary">
                  <span>{t('Tutti i presidi')}</span>
                  <span className="nav-group__count">{rest.reduce((n, g) => n + g.items.length, 0)}<span className="sr-only"> {tp('voce|voci', rest.reduce((n, g) => n + g.items.length, 0))}</span></span>
                  <Icon name="chevron" size={16} />
                </summary>
                <ul className="nav-groups" aria-label={t('Tutti i presidi, per lavoro')}>
                  {rest.map((group, gi) => (
                    <NavGroupRow
                      key={group.label}
                      group={group}
                      listId={`${groupId}-${gi}`}
                      open={navMemory[group.label] ?? group === groupHere}
                      onToggle={(open) => setNavMemory((m) => ({ ...m, [group.label]: open }))}
                    />
                  ))}
                </ul>
              </details>
            )}
          </nav>
          <div className="sidebar__foot">
            {(canReport || canReportUse) && (
              // M20: le due segnalazioni affiancate, basse; il nome completo resta per il lettore di schermo
              <div className="foot-report" role="group" aria-label={t('Segnala')}>
                <span className="foot-report__title" aria-hidden="true">{t('Segnala')}</span>
                {canReport && (
                  <button type="button" className="report-btn" aria-label={t('Segnala un problema')} title={t('Un errore o un danno causato da un sistema AI')} onClick={() => setReportOpen(true)}>
                    <Icon name="megaphone" />
                    <span>{t('Problema')}</span>
                  </button>
                )}
                {canReportUse && (
                  <NavLink to="/shadow-ai/segnala" className="report-btn report-btn--use" aria-label={t('Segnala un uso')} title={t('Uno strumento AI non autorizzato, o uno strumento che ti servirebbe')}>
                    <Icon name="hand" />
                    <span>{t('Uso')}</span>
                  </NavLink>
                )}
              </div>
            )}
            {viola ? (
              <>
                {/* sul telefono la persona sta qui (sullo schermo grande è nella barra in alto) */}
                <PersonMenu place="foot" demoPicker={<DemoUserPicker />} />
                <div className="foot-tools">
                  <LanguageSwitch />
                  <PopMenu label={t('Altro: aspetto, animazioni, parole usate')} className="foot-menu--icon" trigger={<span className="foot-menu__more" aria-hidden="true">⋯</span>}>
                    <AppearanceChoice />
                    <Link to="/parole" className="foot-menu__item">{t('Parole usate: che cosa vuol dire')}</Link>
                    {!account && mode === 'auth' && DEMO_AUTH && <Link to="/accedi" className="foot-menu__item">{t('Accedi con il tuo account')}</Link>}
                  </PopMenu>
                </div>
              </>
            ) : (
              <>
            {account ? (
              <div className="sidebar__user">
                <AccountCard />
                <LanguageSwitch />
              </div>
            ) : sessionPending ? (
              // Finché non si sa se c'è una sessione vera non si propone l'utente demo (niente cambi di identità a vista).
              <div className="sidebar__user small muted" role="status">
                {t('Verifica dell’accesso…')}
              </div>
            ) : (
              <div className="sidebar__user sidebar__user--demo">
                {/* il nome e il ruolo sono già nel selettore: niente avatar, tutto lo spazio al nome */}
                <div className="sidebar__who">
                  {me.data && (
                    // il nome è già nel selettore: qui resta per chi legge con il lettore di schermo
                    <span className="sr-only user-card__name">{me.data.name}</span>
                  )}
                  <DemoUserPicker />
                  {/* Con l'accesso vero attivo, gli utenti demo sono dichiaratamente una modalità dimostrativa. */}
                  {mode === 'auth' && DEMO_AUTH && <span className="demo-tag">{t('Modalità dimostrativa')}</span>}
                </div>
                <LanguageSwitch />
                <FootMenu label={t('Altro: accedi, parole usate')} className="foot-menu--icon" trigger={<span className="foot-menu__more" aria-hidden="true">⋯</span>}>
                  {mode === 'auth' && DEMO_AUTH && <Link to="/accedi" className="foot-menu__item">{t('Accedi con il tuo account')}</Link>}
                  <Link to="/parole" className="foot-menu__item">{t('Parole usate: che cosa vuol dire')}</Link>
                  <AppearanceChoice />
                </FootMenu>
              </div>
            )}
              </>
            )}
          </div>
        </div>
      </header>
      <main id="contenuto" className="main" tabIndex={-1}>
        {viola && (
          <TopBar section={section} item={sectionItem && sectionItem !== section ? sectionItem : null} page={sectionNav && sectionNav.to !== location.pathname ? pageTitle : null} demo={!account && DEMO_AUTH} bell={<Notifications compact />} demoPicker={<DemoUserPicker />} />
        )}
        {DEMO_AUTH && !account && !sessionPending && session.usersStatus === 'error' ? (
          // senza l'elenco degli utenti demo non si sa chi guarda: mai uno scheletro infinito
          <div className="inc-page">
            <StatusHeader
              title={t('Non riesco a sapere chi sei')}
              status={`${t('La piattaforma non ha risposto mentre leggevo chi può entrare.')} ${errorMessage(session.usersError)}`}
              actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: tx('ricarica la pagina, oppure <link>entra con il tuo account</link>.', { link: (c) => <Link to="/accedi">{c}</Link> }) }}
              action={<button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>{t('Ricarica la pagina')}</button>}
            />
          </div>
        ) : DEMO_AUTH || account ? (
          <PageCrash resetKey={location.pathname}>
            {/* auth-0.1.11: richieste sulle mie credenziali, in cima a ogni pagina subito dopo l'accesso */}
            <ServerTextNote />
            <CredentialRequestsBanner />
            <EmailConfirmBanner />
            {viola && allView ? <AllPresidiView groups={rest} onClose={() => setAllView(false)} /> : <Outlet />}
          </PageCrash>
        ) : (
          <div className="state" role="status">
            <div className="state__title">{t('Accesso non ancora configurato')}</div>
            <div>{t('Questa versione richiede l’accesso con le credenziali aziendali (SSO), previsto nel prossimo rilascio.')}</div>
          </div>
        )}
      </main>
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}
      {account && <SessionTimeout />}
    </div>
  );
}
