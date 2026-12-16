import { Link } from 'react-router';
import type { ReactNode } from 'react';
import { ApiError, errorMessage } from '../api/client';
import { t } from '../i18n';
import { tx } from '../i18n/rich';

export function Loading({ label = t('Caricamento in corso…'), lines = 3 }: { label?: string; lines?: number }) {
  return (
    <div role="status" aria-live="polite" className="state" style={{ gap: 12 }}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className="skeleton"
          style={{ height: i === 0 ? 22 : 14, width: `${i === 0 ? 55 : 90 - i * 12}%` }}
        />
      ))}
    </div>
  );
}

export function ErrorState({
  error,
  title = t('Non riesco a mostrare questa parte.'),
  onRetry,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
}) {
  const status = error instanceof ApiError ? error.status : null;
  return (
    <div role="alert" className="state state--error">
      <div className="state__title">{status === 404 ? t('Non trovato: forse è stato tolto, o il collegamento è vecchio.') : title}</div>
      <div>{errorMessage(error)}</div>
      {onRetry && status !== 404 && (
        <button type="button" className="btn" onClick={onRetry}>
          {t('Riprova')}
        </button>
      )}
      {status === 404 && (
        <div>
          {tx('<tasks>Vai a «Le mie attività»</tasks> oppure <home>alla Dashboard</home>.', { tasks: (c) => <Link to="/attivita">{c}</Link>, home: (c) => <Link to="/">{c}</Link> })}
        </div>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state state--empty">
      <div className="state__title">{title}</div>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}
