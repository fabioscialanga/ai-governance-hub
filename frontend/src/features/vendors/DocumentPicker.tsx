import { useId, useState } from 'react';
import { useUploadAssessmentDocument, useUploadVendorDocument, useVendorDocuments, type VendorDocument } from '../../api/vendors';
import { DOC_KIND_TEXT, PROVENANCE_TEXT, vendorError } from './vendorText';
import { t } from '../../i18n';

interface Props {
  vendorId: string;
  /** Scopo del documento (0.9.2): filtra l'elenco proposto e accompagna i nuovi caricamenti. */
  purpose: string;
  /** Tipo assegnato ai nuovi caricamenti (es. `dpa`, `contract`, `test_report`). */
  kind: string;
  provenance?: string;
  label: string;
  hint?: string;
  value: string[];
  onChange: (ids: string[]) => void;
  /** 1 = un solo documento; altrimenti al massimo `max`. */
  max?: number;
  /** Carica nella verifica (`POST /vendor-assessments/:id/documents`) invece che nel fornitore. */
  assessmentId?: string;
  canUpload?: boolean;
  error?: string;
}

const docLabel = (d: Pick<VendorDocument, 'title' | 'kind' | 'provenance'>) =>
  `${d.title}${d.kind ? ` · ${DOC_KIND_TEXT[d.kind] ?? d.kind}` : ''}${d.provenance ? ` · fonte ${PROVENANCE_TEXT[d.provenance] ?? d.provenance}` : ''}`;

/**
 * Scelta di documenti del fornitore (`GET /vendors/:id/documents`) con caricamento di un file nuovo. Prima si propongono
 * quelli con lo stesso scopo; «Mostra tutti» apre l'elenco completo del fornitore.
 */
export function DocumentPicker({ vendorId, purpose, kind, provenance = 'vendor', label, hint, value, onChange, max = 1, assessmentId, canUpload = true, error }: Props) {
  const [all, setAll] = useState(false);
  const docs = useVendorDocuments(vendorId, all ? {} : { purpose });
  const every = useVendorDocuments(vendorId, {}, value.length > 0);
  const upV = useUploadVendorDocument(vendorId);
  const upA = useUploadAssessmentDocument(assessmentId ?? '');
  const up = assessmentId ? upA : upV;
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [extra, setExtra] = useState<VendorDocument[]>([]);
  const ids = { sel: useId(), file: useId(), title: useId() };
  const known = [...(docs.data ?? []), ...(every.data ?? []), ...extra];
  const byId = (id: string) => known.find((d) => d.id === id);
  const options = (docs.data ?? []).filter((d) => !value.includes(d.id));
  const full = value.length >= max;

  function add(id: string) {
    if (!id) return;
    onChange(max === 1 ? [id] : value.includes(id) ? value : [...value, id].slice(0, max));
  }

  return (
    <div className="field">
      <span className="field__label" id={`${ids.sel}-l`}>{label}</span>
      {hint && <span className="field__hint">{hint}</span>}
      {value.length > 0 && (
        <ul className="plain-list" aria-label={t('Documenti scelti')}>
          {value.map((id) => {
            const d = byId(id);
            return (
              <li key={id} className="small">
                {d ? docLabel(d) : t('Documento scelto')}{' '}
                <button type="button" className="link-btn small" onClick={() => onChange(value.filter((x) => x !== id))} aria-label={`Togli ${d?.title ?? t('il documento')}`}>
                  togli
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!full && (
        <>
          {docs.isError ? (
            <span className="small muted">{t('Non riesco a leggere i documenti già caricati: {error}', { error: vendorError(docs.error) })}</span>
          ) : options.length > 0 ? (
            <select id={ids.sel} aria-labelledby={`${ids.sel}-l`} className="select" value="" onChange={(e) => add(e.target.value)}>
              <option value="">{max === 1 ? t('— scegli un documento già caricato —') : t('— aggiungi un documento già caricato —')}</option>
              {options.map((d) => (
                <option key={d.id} value={d.id}>{docLabel(d)}</option>
              ))}
            </select>
          ) : (
            !docs.isPending && <span className="small muted">{all ? t('Nessun documento caricato per questo fornitore.') : t('Nessun documento già caricato per questo scopo.')}</span>
          )}
          {!all && (
            <button type="button" className="link-btn small" onClick={() => setAll(true)}>
              {t('Mostra tutti i documenti del fornitore')}
            </button>
          )}
          {canUpload && (
            <details className="hint-more">
              <summary>{t('Carica un file nuovo')}</summary>
              <div className="field">
                <label htmlFor={ids.file} className="field__label">{t('File')}</label>
                <input id={ids.file} type="file" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name); }} />
              </div>
              <div className="field">
                <label htmlFor={ids.title} className="field__label">{t('Titolo del documento')}</label>
                <input id={ids.title} className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <button
                type="button"
                className="btn btn--sm"
                disabled={!file || !title.trim() || up.isPending}
                onClick={() =>
                  file &&
                  up.mutate(
                    { file, title: title.trim(), kind, provenance, purpose },
                    {
                      onSuccess: (r) => {
                        setExtra((x) => [...x, { id: r.documentId, title: r.title, kind: r.kind, provenance: r.provenance, purpose, ownerId: null, filename: file.name, uploadedByName: null, uploadedAt: null }]);
                        add(r.documentId);
                        setFile(null);
                        setTitle('');
                      },
                    },
                  )
                }
              >
                {up.isPending ? t('Caricamento…') : t('Carica e usa')}
              </button>
              {up.isError && <span className="field__error" role="alert">{vendorError(up.error)}</span>}
            </details>
          )}
        </>
      )}
      {full && max > 1 && <span className="field__hint">{t('Hai scelto il massimo di {max} documenti.', { max })}</span>}
      {error && <span className="field__error" role="alert">{error}</span>}
    </div>
  );
}
