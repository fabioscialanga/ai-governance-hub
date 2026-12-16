import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { useActiveModules, useMe, useModules } from '../api/hooks';
import { Loading } from '../components/States';
import { MODULE_TEXT } from '../lib/vocabulary';
import { StatusHeader } from '../components/StatusHeader';
import { t } from '../i18n';
import { tx } from '../i18n/rich';
import { useTheme } from '../theme';
import { LeoSofi } from '../components/ShellViola';

interface Props {
  title: string;
  module?: string;
  release?: string;
}

/** Pagina che non c'è ancora o non è attiva: dice che cosa manca e dove andare intanto. Mai una pagina bianca. */
function Unavailable({ title, status, meanwhile, children, code, lead }: { title: string; status: ReactNode; meanwhile: ReactNode; children?: ReactNode; code?: string; lead?: string }) {
  const viola = useTheme() === 'viola';
  return (
    <div className={`coming${viola ? ' coming--viola' : ''}`}>
      <StatusHeader title={title} status={status} actor={{ who: 'none', label: t('Niente da fare qui per ora'), meanwhile }}>
        {children}
      </StatusHeader>
      {viola && (
        // aspetto «viola» (tavole p100–p102): un riquadro con Leo e Sofi e una sola azione
        <section className="v-empty" aria-label={t('Dove andare')}>
          <div className="v-empty__text">
            <span className="pill v-empty__pill">{code ?? t('In arrivo')}</span>
            {lead && <p className="v-empty__lead">{lead}</p>}
            <Link className="btn btn--primary btn--cta" to="/">
              {t('Torna alla Dashboard')}
            </Link>
          </div>
          <LeoSofi className="v-empty__art" />
        </section>
      )}
    </div>
  );
}

const ELSEWHERE = tx('trovi le tue cose da fare in <tasks>Le mie attività</tasks> e gli impieghi dell’AI nel <reg>registro</reg>.', {
  tasks: (c) => <Link to="/attivita">{c}</Link>,
  reg: (c) => <Link to="/sistemi">{c}</Link>,
});

export function ComingSoonPage({ title }: Props) {
  return <Unavailable title={title} lead={t('Questa sezione è in arrivo. Intanto puoi riprendere il lavoro dalla dashboard.')} status={t('In arrivo. Questa sezione non è ancora stata costruita.')} meanwhile={ELSEWHERE} />;
}

/**
 * Il server non ha ancora questa funzione: 501, oppure 404 su una rotta d'ELENCO (senza id; il backend risponde
 * NOT_FOUND alle rotte che non conosce). Da usare solo per le letture d'ingresso di una pagina, mai per un dettaglio:
 * lì 404 vuol dire «questa cosa non c'è».
 */
export function serverNotReady(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 501 || error.status === 404);
}

/** «In arrivo» per una pagina il cui server non risponde ancora: niente errore, niente «riprova». */
export function NotReadyYet({ title, meanwhile }: { title: string; meanwhile?: ReactNode }) {
  return <Unavailable title={title} status={t('In arrivo: non è ancora disponibile su questa installazione, non c’è niente da fare per ora.')} meanwhile={meanwhile ?? ELSEWHERE} />;
}

export function NotFoundPage() {
  return (
    <Unavailable
      code="404"
      lead={t('La pagina richiesta non è disponibile. Torna alla dashboard per riprendere il lavoro.')}
      title={t('Pagina non trovata')}
      status={t('L’indirizzo non corrisponde a nessuna pagina: forse il collegamento è vecchio o incompleto.')}
      meanwhile={tx('torna alla <home>Dashboard</home>, oppure {elsewhere}', { home: (c) => <Link to="/">{c}</Link>, elsewhere: ELSEWHERE })}
    />
  );
}

/**
 * Mostra la pagina solo se il presidio è attivo per l'organizzazione.
 * Se il server non conosce il presidio (GET /modules non lo elenca, es. un backend che non l'ha ancora) non lo si può
 * attivare: per tutti i ruoli si dice solo «in arrivo», senza «non è attivo» né rimandi a Presidi attivi.
 */
export function ModuleGate({ module, title, feature, children }: { module: string; title: string; feature?: string; children: ReactNode }) {
  const active = useActiveModules();
  const me = useMe();
  const modules = useModules();
  if (!active) return <Loading lines={2} />;
  // Presidio noto ma senza la funzione dichiarata (report-0.1.0, campo `features`): il backend non ha ancora le rotte.
  // Si aspetta l'elenco dei presidi e, se la funzione manca, non si monta la pagina: nessuna chiamata.
  if (feature) {
    if (modules.isPending) return <Loading lines={2} />;
    const declared = !!modules.data?.some((m) => m.key === module && m.features.includes(feature));
    if (!declared) {
      return <Unavailable title={title} status={t('In arrivo: non è ancora disponibile su questa installazione, non c’è niente da fare per ora.')} meanwhile={ELSEWHERE} />;
    }
  }
  if (active.has(module)) return <>{children}</>;
  // finché l'elenco non arriva (o se non si legge) vale il caso consueto: presidio noto ma spento
  const unknown = !!modules.data && !modules.data.some((m) => m.key === module);
  if (unknown) {
    return <Unavailable title={title} status={t('In arrivo: non è ancora disponibile su questa installazione, non c’è niente da fare per ora.')} meanwhile={ELSEWHERE} />;
  }
  const text = MODULE_TEXT[module];
  return (
    <Unavailable
      title={title}
      status={<><strong>{t('Questo presidio non è attivo per la tua organizzazione.')}</strong>{text ? ` ${text.purpose}` : ''}</>}
      meanwhile={me.data?.role === 'caio' ? tx('puoi attivarlo da <mods>Presidi attivi</mods>.', { mods: (c) => <Link to="/presidi">{c}</Link> }) : t('se vi serve, chiedi al CAIO di attivarlo.')}
    />
  );
}
