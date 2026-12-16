import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { ChainRow, SystemListItem } from '../../api/types';
import type { PortfolioScope } from '../../api/compliance';
import { UploadEvidenceDialog } from '../system/UploadEvidenceDialog';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { CELL_LABEL, requirementSource, type CellState, type Counts, type SourceKind } from './riskModel';

/** Ruoli che il server lascia caricare evidenze (permesso evidence.upload). */
const UPLOAD_ROLES = new Set(['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr']);
export const canUpload = (role: string | null | undefined) => !!role && UPLOAD_ROLES.has(role);

/** Fonte di un obbligo in parole semplici; i riferimenti di legge con l'avviso per il legale. */
/** Il rimando di legge sta dentro «Perché conta», ripiegato, sempre con «da verificare con un legale». */
export function LawRef({ label }: { label: string }) {
  return (
    <details className="why why--inline">
      <summary className="why__summary">{t('Perché conta')}</summary>
      <span className="small">{t('È un obbligo di legge. Riferimento: {label} — da verificare con un legale.', { label })}</span>
    </details>
  );
}

export function SourceText({ source }: { source: { kind: SourceKind; label: string } }) {
  if (source.kind === 'law') return <LawRef label={source.label} />;
  if (source.kind === 'internal') return <span className="small muted">{t('{label} (regola della vostra organizzazione)', { label: source.label })}</span>;
  return <span className="small muted">{t('regola di base del governo dell’AI')}</span>;
}

/** Obbligo: titolo e fonte (mai i riferimenti ai documenti di progetto del catalogo). */
export function Obligation({ req, strong = true }: { req: ChainRow['requirement']; strong?: boolean }) {
  return (
    <>
      {strong ? <strong>{req.title}</strong> : req.title} <SourceText source={requirementSource(req)} />
    </>
  );
}

export interface UploadTarget {
  systemId: string;
  systemName: string;
  control: { id: string; title: string };
  /** che cosa si sta provando, per il titolo della finestra */
  what: string;
}

/**
 * Caricamento dalla riga: apre la stessa finestra della scheda dell'impiego (POST /systems/:id/evidence) per QUEL
 * controllo. Dopo il caricamento le catene si rileggono e la riga dice che cosa succede dopo.
 */
export function useRowUpload() {
  const [target, setTarget] = useState<UploadTarget | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const dialog = target ? (
    <UploadEvidenceDialog
      systemId={target.systemId}
      control={target.control}
      requirement={target.what}
      onUploaded={(ev) => setDone(t('«{title}» caricato per {system}: ora aspetta l’approvazione di una seconda persona. Finché non arriva, il documento risulta «Da approvare».', { title: ev.title, system: target.systemName }))}
      onClose={() => setTarget(null)}
    />
  ) : null;
  const notice = done ? (
    <div className="notice" role="status">
      <strong>{t('Fatto.')}</strong> {done}
    </div>
  ) : null;
  return { open: (t: UploadTarget) => setTarget(t), dialog, notice };
}

const timeFmt = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Ogni numero dichiara da dove viene e quando è stato letto. */
export function SourceNote({ readAt, catalogVersion, rulesVersion, children }: { readAt: Date; catalogVersion?: string | null; rulesVersion?: string | null; children?: ReactNode }) {
  return (
    <p className="small muted risk-source">
      {t('Fonte:')} {children ?? t('gli obblighi calcolati dal server per ogni impiego (catena obbligo → controllo → prova → decisione)')}
      {catalogVersion ? t(', catalogo {version}', { version: catalogVersion }) : ''}
      {rulesVersion ? t(', regole v{version}', { version: rulesVersion }) : ''}. {t('Dati letti il {date}.', { date: timeFmt.format(readAt) })}
    </p>
  );
}

/** I riferimenti di legge li calcola il catalogo: vanno confermati da un legale prima di usarli fuori di qui. */
export function LegalNote() {
  return (
    <p className="small muted risk-source">
      {tx('I riferimenti normativi (articoli, date di entrata in vigore) vengono dal catalogo della piattaforma: <b>da verificare con un legale</b> prima di citarli in documenti ufficiali.', { b: (c) => <strong>{c}</strong> })}
    </p>
  );
}

/** Conteggi di un impiego o di un gruppo, in parole e con una forma oltre al colore. */
export function CountChips({ c, compact = false }: { c: Counts; compact?: boolean }) {
  if (c.total === 0) return <span className="small muted">{t('Obblighi non ancora calcolati')}</span>;
  return (
    <span className={`risk-chips${compact ? ' risk-chips--compact' : ''}`}>
      <span className="risk-chip risk-chip--ok">{tp('{count} soddisfatti|{count} soddisfatti', c.satisfied)}</span>
      <span className="risk-chip risk-chip--review">{tp('{count} in corso|{count} in corso', c.inProgress)}</span>
      <span className={`risk-chip ${c.uncovered > 0 ? 'risk-chip--missing' : 'risk-chip--zero'}`}>{tp('{count} scoperti|{count} scoperti', c.uncovered)}</span>
      {c.toClarify > 0 && <span className="risk-chip risk-chip--ask">{tp('{count} da chiarire|{count} da chiarire', c.toClarify)}</span>}
      {!compact && c.notDue > 0 && <span className="risk-chip risk-chip--later">{tp('{count} non ancora in vigore|{count} non ancora in vigore', c.notDue)}</span>}
    </span>
  );
}

export function CellTag({ state }: { state: CellState }) {
  return <span className={`risk-cell risk-cell--${state}`}>{CELL_LABEL[state]}</span>;
}

/** Perimetro della vista: chi vede che cosa. */
export function ScopeNote({ scope, count }: { scope: PortfolioScope; count: number }) {
  if (scope.ownerId) {
    return (
      <p className="small muted risk-scope">
        {tp('Vedi l’impiego di cui sei responsabile. Gli altri li seguono i loro responsabili, il CAIO e Compliance.|Vedi i {count} impieghi di cui sei responsabile. Gli altri li seguono i loro responsabili, il CAIO e Compliance.', count)}
      </p>
    );
  }
  return null;
}

/** Alcune catene non si sono potute leggere: la vista resta usabile e lo dice. */
export function PartialNotice({ failed, onRetry }: { failed: SystemListItem[]; onRetry: () => void }) {
  if (failed.length === 0) return null;
  return (
    <div className="notice notice--warn" role="status">
      <strong>{t('Dati incompleti:')}</strong> {tp('non si sono potuti leggere gli obblighi di un impiego ({names}).|non si sono potuti leggere gli obblighi di {count} impieghi ({names}).', failed.length, { names: failed.map((s) => s.name).join(', ') })}
      {tp('Per questo i numeri vengono dal riepilogo del registro.|Per questi i numeri vengono dal riepilogo del registro.', failed.length)}{' '}
      <button type="button" className="link-btn" onClick={onRetry}>{t('Riprova')}</button>
    </div>
  );
}

/** Il board ha il quadro sintetico in «Rischio e conformità»: il dettaglio per controllo o documento non è per il vertice. */
export function SummaryOnlyPage({ title }: { title: string }) {
  return (
    <div className="inc-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <div className="page-subtitle">{t('Questa vista entra nel dettaglio di controlli e documenti: la seguono CAIO, Compliance e i responsabili.')}</div>
        </div>
      </header>
      <div className="state">
        <div className="state__title">{t('Per il vertice c’è il quadro d’insieme.')}</div>
        <div>
          {tx('Lo trovi in <link>Rischio e conformità</link>: quanti impieghi per livello di rischio e quanti obblighi sono ancora scoperti.', { link: (c) => <Link to="/rischio">{c}</Link> })}
        </div>
      </div>
    </div>
  );
}

export function SystemLink({ s, section }: { s: SystemListItem; section?: string }) {
  return (
    <Link to={`/sistemi/${s.id}${section ? `?sezione=${section}` : ''}`} className="risk-sys__name" title={s.shortName !== s.name ? s.name : undefined}>
      {s.shortName}
    </Link>
  );
}

/**
 * Chi aspetta un documento non deve fare niente; se è urgente può sollecitare (0.10.0) dall'attività aperta, se c'è.
 * Non tutti i documenti hanno un'attività: in quel caso resta scrivere alla persona.
 */
export function NudgeHint({ who }: { who: string | null }) {
  return tx('Se è urgente: se c’è un’attività aperta per questo documento la trovi in <link>«In attesa di altri»</link>, con «Sollecita»; altrimenti scrivi direttamente a {who}.', {
    who: who ?? 'Compliance',
    link: (c) => <Link to="/attivita?filtro=waiting">{c}</Link>,
  });
}
