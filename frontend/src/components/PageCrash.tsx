import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { StatusHeader } from './StatusHeader';
import { t } from '../i18n';
import { tx } from '../i18n/rich';

/**
 * Rete di sicurezza: se una pagina non si riesce a disegnare (dati inattesi dal server), al posto della pagina bianca
 * si dice che cosa è successo e dove andare. Si azzera quando si cambia pagina (`resetKey`).
 */
export class PageCrash extends Component<{ resetKey: string; children: ReactNode }, { failed: boolean; key: string }> {
  state = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: { resetKey: string }, state: { failed: boolean; key: string }) {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // resta nella console per chi sviluppa; a schermo solo parole semplici
    console.error('Pagina non disegnata', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="inc-page">
        <StatusHeader
          title={t('Questa pagina non si è potuta mostrare')}
          status={t('Sono arrivati dati che la pagina non sa leggere. Non è cambiato nulla.')}
          actor={{ who: 'none', label: t('Ricarica la pagina o torna indietro'), meanwhile: tx('trovi le tue cose da fare in <tasks>Le mie attività</tasks>. Se succede di nuovo, avvisa chi gestisce la piattaforma.', { tasks: (c) => <Link to="/attivita">{c}</Link> }) }}
          action={
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
              {t('Ricarica la pagina')}
            </button>
          }
        />
      </div>
    );
  }
}
