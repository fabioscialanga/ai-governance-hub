import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Navigate, useNavigate } from 'react-router';
import { useMe } from '../../api/hooks';
import { useSession } from '../../session/SessionContext';
import { DashboardPage } from '../dashboard/DashboardPage';
import { t } from '../../i18n';
import { useTheme } from '../../theme';
import { LeoSofi } from '../../components/ShellViola';
import { BrandMarkViola } from '../auth/parts';
import { LanguageSwitch } from '../../components/LanguageSwitch';

const KEY = 'agh.demoWelcome';
/** Persone dei dati inventati usate per i tre percorsi (vedi mocks/data.ts). */
const PATHS = [
  {
    key: 'wizard',
    user: '20000000-0000-4000-8000-000000000005', // Sara Vitale, responsabile d'impiego
    to: '/wizard',
    title: t('Ho un’idea di progetto: prova il Wizard'),
    time: t('2 minuti'),
    text: t('Racconti un progetto con l’AI in due frasi, rispondi a poche domande e ricevi una proposta: che cosa serve e chi decide.'),
    who: t('Entri come Sara, responsabile di un impiego.'),
  },
  {
    key: 'caio',
    user: '20000000-0000-4000-8000-000000000001', // Franco, CAIO
    to: '/',
    title: t('La giornata di chi governa l’AI'),
    time: t('3 minuti'),
    text: t('Che cosa aspetta una decisione, quali impieghi hanno qualcosa da sistemare, che cosa arriva al vertice.'),
    who: t('Entri come il CAIO, chi guida il governo dell’AI.'),
  },
  {
    key: 'compliance',
    user: '20000000-0000-4000-8000-000000000103', // Marta Gallo, Compliance (organizzazione Beta)
    to: '/',
    title: t('Un esame di Compliance'),
    time: t('3 minuti'),
    text: t('Leggi il racconto di un progetto mandato dal Wizard, rispondi a tre domande e confermi o rimandi la proposta.'),
    who: t('Entri come Marta, di Compliance.'),
  },
] as const;

function readFlag(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function writeFlag(v: string) {
  try {
    window.localStorage.setItem(KEY, v);
  } catch {
    /* niente archiviazione: la scelta vale per questa visita */
  }
}

/** Solo con i dati inventati (VITE_API_MOCK) e alla prima apertura; poi la Dashboard. */
export function HomeEntry() {
  const role = useMe().data?.role ?? null;
  const [show, setShow] = useState(() => {
    const flag = readFlag();
    return flag === 'show' || (import.meta.env.VITE_API_MOCK === 'true' && flag === null);
  });
  // auth-0.1.20: per l'amministratore degli accessi senza ruolo di governo la pagina iniziale è «Primi passi»
  if (role === 'access_admin') return <Navigate to="/primi-passi" replace />;
  if (!show) return <DashboardPage />;
  return <DemoWelcome onDone={() => setShow(false)} />;
}

/**
 * Ingresso dimostrativo (M18): chi arriva da fuori sceglie che cosa vedere invece di entrare come CAIO con sette urgenze.
 * Tre percorsi, ciascuno con la persona giusta; si può cambiare persona quando si vuole dal menu, in basso.
 */
export function DemoWelcome({ onDone }: { onDone: () => void }) {
  const { selectUser } = useSession();
  const navigate = useNavigate();
  const go = (p: (typeof PATHS)[number]) => {
    writeFlag('seen');
    selectUser(p.user);
    onDone();
    navigate(p.to);
  };
  const viola = useTheme() === 'viola';
  const body = (
    <>
      <p className="eyebrow">{t('Prova con dati inventati')}</p>
      <h1 id="demo-welcome-h">{t('Che cosa vuoi vedere?')}</h1>
      <p className="demo-welcome__lead">
        {t('Tocca a te: scegli un percorso. Le organizzazioni, le persone e i progetti sono inventati; nulla di quello che fai esce da questa pagina.')}
      </p>
      <ul className="demo-welcome__list">
        {PATHS.map((p, i) => (
          <li key={p.key}>
            <button type="button" className={`demo-welcome__choice${i === 0 ? ' is-main' : ''}`} onClick={() => go(p)}>
              <span className="demo-welcome__title">{p.title}</span>
              <span className="demo-welcome__time">{p.time}</span>
              <span className="demo-welcome__text">{p.text}</span>
              <span className="demo-welcome__who">{p.who}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="small muted">
        {t('Puoi cambiare persona quando vuoi dal menu, in basso. Ricaricando la pagina i dati inventati ripartono da capo.')}{' '}
        <button type="button" className="link-btn" onClick={() => { writeFlag('seen'); onDone(); }}>
          {t('Entra senza scegliere')}
        </button>
      </p>
    </>
  );
  if (viola) return <DemoEntryViola body={body} />;
  return (
    <section className="demo-welcome" aria-labelledby="demo-welcome-h">
      <p className="eyebrow">{t('Prova con dati inventati')}</p>
      <h1 id="demo-welcome-h">{t('Che cosa vuoi vedere?')}</h1>
      <p className="demo-welcome__lead">
        {t('Tocca a te: scegli un percorso. Le organizzazioni, le persone e i progetti sono inventati; nulla di quello che fai esce da questa pagina.')}
      </p>
      <ul className="demo-welcome__list">
        {PATHS.map((p, i) => (
          <li key={p.key}>
            <button type="button" className={`demo-welcome__choice${i === 0 ? ' is-main' : ''}`} onClick={() => go(p)}>
              <span className="demo-welcome__title">{p.title}</span>
              <span className="demo-welcome__time">{p.time}</span>
              <span className="demo-welcome__text">{p.text}</span>
              <span className="demo-welcome__who">{p.who}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="small muted">
        {t('Puoi cambiare persona quando vuoi dal menu, in basso. Ricaricando la pagina i dati inventati ripartono da capo.')}{' '}
        <button type="button" className="link-btn" onClick={() => { writeFlag('seen'); onDone(); }}>
          {t('Entra senza scegliere')}
        </button>
      </p>
    </section>
  );
}

/**
 * Aspetto «viola» (tavola p06): l'ingresso della dimostrazione è una pagina intera, senza menu laterale né barra in
 * alto (chi arriva non ha ancora scelto niente). Il guscio resta sotto ma inerte finché non si sceglie.
 */
function DemoEntryViola({ body }: { body: ReactNode }) {
  useEffect(() => {
    const shell = document.querySelector<HTMLElement>('.shell');
    shell?.setAttribute('inert', '');
    document.documentElement.classList.add('has-demo-entry');
    return () => {
      shell?.removeAttribute('inert');
      document.documentElement.classList.remove('has-demo-entry');
    };
  }, []);
  return createPortal(
    <div className="auth demo-entry">
      <aside className="auth__panel auth-v__panel" aria-label="AI Governance Hub">
        <div className="auth__brand">
          <BrandMarkViola />
          <span>AI Governance Hub</span>
        </div>
        <p className="auth-v__claim">
          {t('Governare l’AI,')} <span>{t('insieme.')}</span>
        </p>
        <LeoSofi className="auth-v__art" />
      </aside>
      <div className="auth__main demo-entry__main">
        <LanguageSwitch className="auth__lang" />
        <section className="auth__card demo-welcome demo-welcome--v" aria-labelledby="demo-welcome-h">
          {body}
        </section>
      </div>
    </div>,
    document.body,
  );
}
