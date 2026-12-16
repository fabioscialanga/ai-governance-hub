import { useId, useState, type FormEvent } from 'react';
import { useSystemControls, useUploadEvidence } from '../../api/hooks';
import { errorMessage } from '../../api/client';
import type { Evidence } from '../../api/types';
import { Modal } from '../../components/Modal';
import { evidenceKindLabel } from '../../lib/vocabulary';
import { EVIDENCE_STATUS_LABEL, mediumDate, VALIDITY_LABEL } from '../../lib/format';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

interface Props {
  systemId: string;
  /** Controllo già scelto (dalla catena). Se assente si sceglie tra i controlli del sistema. */
  control?: { id: string; title: string };
  requirement?: string;
  onClose: () => void;
  /** dopo un caricamento riuscito (le viste trasversali lo annunciano sulla riga) */
  onUploaded?: (ev: Evidence) => void;
}

const MAX_MB = 25;
const ACCEPT = '.pdf,.docx,.xlsx,.png,.jpg,.jpeg,.txt,.csv';

export function UploadEvidenceDialog({ systemId, control, requirement, onClose, onUploaded }: Props) {
  const upload = useUploadEvidence(systemId);
  const controls = useSystemControls(systemId, !control);
  const ids = {
    title: useId(), file: useId(), titleErr: useId(), fileErr: useId(), fileHint: useId(),
    control: useId(), controlErr: useId(), valid: useId(),
  };
  const [controlId, setControlId] = useState(control?.id ?? '');
  const [title, setTitle] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ title?: string; file?: string; control?: string }>({});
  const [result, setResult] = useState<Evidence | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!controlId) next.control = t('Scegli la misura a cui si riferisce il documento.');
    if (!title.trim()) next.title = t('Dai un titolo al documento.');
    if (!file) next.file = t('Scegli il file da caricare.');
    else if (file.size > MAX_MB * 1024 * 1024) next.file = t('Il file supera {mb} MB.', { mb: MAX_MB });
    setErrors(next);
    if (next.control || next.title || next.file || !file) {
      document.getElementById(next.control ? ids.control : next.title ? ids.title : ids.file)?.focus();
      return;
    }
    upload.mutate(
      { controlId, title: title.trim(), file, validUntil: validUntil || undefined },
      {
        onSuccess: (ev) => {
          setResult(ev);
          onUploaded?.(ev);
        },
      },
    );
  }

  if (result) {
    return (
      <Modal key="result" title={t('Documento caricato')} onClose={onClose}>
        <div role="status" className="notice">
          {tx("<b1>«{title}»</b1> è stato registrato come <b2>{status}</b2>: vale come prova solo dopo l'approvazione di una persona diversa da chi l'ha caricato.", {
            b1: (c) => <strong>{c}</strong>,
            b2: (c) => <strong>{c}</strong>,
            title: result.title || title,
            status: EVIDENCE_STATUS_LABEL[result.status] ?? result.status,
          })}
        </div>
        <dl className="kv">
          {result.version !== null && (
            <div><dt>{t('Versione')}</dt><dd>{String(result.version)}</dd></div>
          )}
          {evidenceKindLabel(result.kind) && (
            <div><dt>{t('Tipo di documento')}</dt><dd>{evidenceKindLabel(result.kind)}</dd></div>
          )}
          {result.validity && (
            <div>
              <dt>{t('Validità')}</dt>
              <dd>
                {VALIDITY_LABEL[result.validity] ?? result.validity}
                {result.validUntil ? ` ${t('fino al {date}', { date: mediumDate(result.validUntil) })}` : ''}
              </dd>
            </div>
          )}
        </dl>
        {result.sha256 && (
          <details className="small">
            <summary>{t('Dettagli tecnici')}</summary>
            <p className="kv__hash">{t('Impronta digitale del file (SHA-256, garantisce che non cambi): {hash}', { hash: result.sha256 })}</p>
          </details>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>
            {t('Chiudi')}
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={t('Carica un documento')}
      description={control ? <>{t('Prova per «{title}»', { title: control.title })}{requirement ? ` · ${t('obbligo {req}', { req: requirement })}` : ''}</> : undefined}
      onClose={onClose}
      busy={upload.isPending}
    >
      <form onSubmit={submit} noValidate className="form-grid">
        {!control && (
          <div className="field">
            <label htmlFor={ids.control} className="field__label">{t('Per quale misura (obbligatorio)')}</label>
            <select
              id={ids.control}
              className="select"
              value={controlId}
              onChange={(e) => setControlId(e.target.value)}
              aria-invalid={errors.control ? 'true' : 'false'}
              aria-describedby={errors.control ? ids.controlErr : undefined}
              disabled={controls.isPending}
            >
              <option value="">{controls.isPending ? t('Caricamento delle misure…') : t('Scegli la misura a cui si riferisce')}</option>
              {(controls.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.requirementReference ? `${c.requirementReference} · ` : ''}
                  {c.title}
                  {evidenceKindLabel(c.evidenceKind) ? ` ${t('(serve: {kind})', { kind: evidenceKindLabel(c.evidenceKind) })}` : ''}
                </option>
              ))}
            </select>
            {controls.isError && <span className="field__error" role="alert">{errorMessage(controls.error)}</span>}
            {errors.control && <span id={ids.controlErr} className="field__error" role="alert">{errors.control}</span>}
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.title} className="field__label">{t('Titolo del documento (obbligatorio)')}</label>
          <input
            id={ids.title}
            className="input"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={errors.title ? 'true' : 'false'}
            aria-describedby={errors.title ? ids.titleErr : undefined}
            placeholder={t('Es. DPIA SmartHub Assist v1.0')}
          />
          {errors.title && <span id={ids.titleErr} className="field__error" role="alert">{errors.title}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.file} className="field__label">{t('File (obbligatorio)')}</label>
          <span id={ids.fileHint} className="field__hint">
            {t('PDF, DOCX, XLSX, PNG, JPEG, TXT o CSV, massimo {mb} MB. La piattaforma ne registra l’impronta digitale e la versione.', { mb: MAX_MB })}
          </span>
          <input
            id={ids.file}
            className="input"
            type="file"
            accept={ACCEPT}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            aria-invalid={errors.file ? 'true' : 'false'}
            aria-describedby={`${ids.fileHint}${errors.file ? ` ${ids.fileErr}` : ''}`}
          />
          {errors.file && <span id={ids.fileErr} className="field__error" role="alert">{errors.file}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.valid} className="field__label">{t('Vale fino al (facoltativo)')}</label>
          <input id={ids.valid} className="input" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </div>
        {upload.isError && (
          <div className="notice notice--warn" role="alert">
            {t('Caricamento non riuscito: {error}', { error: errorMessage(upload.error) })}
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={upload.isPending}>
            {t('Annulla')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={upload.isPending}>
            {upload.isPending ? t('Caricamento…') : t('Carica il documento')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
