import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { ErrorState } from './States';
import { StatusHeader } from './StatusHeader';
import { t } from '../i18n';
import { tx } from '../i18n/rich';

/**
 * Pagina di un oggetto che non si può mostrare (non trovato, non per il tuo ruolo, server in errore): sempre con
 * l'intestazione comune, che cosa è successo e dove andare. Mai una pagina bianca né un codice d'errore.
 */
export function PageError({ title, error, onRetry, back }: { title: string; error: unknown; onRetry?: () => void; back?: { to: string; label: string } }) {
  const status = error instanceof ApiError ? error.status : null;
  const tasks = (c: ReactNode) => <Link to="/attivita">{c}</Link>;
  const where: ReactNode = back
    ? tx('torna a <back>{label}</back> o a <tasks>Le mie attività</tasks>.', { back: (c) => <Link to={back.to}>{c}</Link>, label: back.label, tasks })
    : tx('torna a <tasks>Le mie attività</tasks>.', { tasks });
  const text =
    status === 404
      ? t('Non trovato: forse è stato tolto, o il collegamento è vecchio o incompleto.')
      : status === 403
        ? t('Non è tra le cose che il tuo ruolo può vedere.')
        : t('Non riesco a mostrarlo adesso.');
  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={back ? <nav aria-label={t('Percorso')} className="small muted"><Link to={back.to}>{back.label}</Link></nav> : undefined}
        title={title}
        status={text}
        actor={status === 404 || status === 403 ? { who: 'none', label: t('Niente da fare qui'), meanwhile: where } : { who: 'none', label: t('Riprova tra poco'), meanwhile: where }}
      />
      {status !== 404 && status !== 403 && <ErrorState error={error} onRetry={onRetry} />}
    </div>
  );
}
