import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage } from '../../api/client';
import { useImportKinds, useResolveImport, useUploadImport, type ImportBatch } from '../../api/people';
import { StatusHeader } from '../../components/StatusHeader';
import { RationaleDialog } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { peopleError } from './PeopleDialogs';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

function uploadError(err: unknown): ReactNode {
  if (err instanceof ApiError) {
    const cols = Array.isArray(err.details.columns) ? (err.details.columns as unknown[]) : [];
    if (err.code === 'FORBIDDEN_FIELDS')
      return (
        <>
          <strong>{t('Il file non è stato caricato: contiene dati che la piattaforma non raccoglie.')}</strong> {t('Togli queste colonne e riprova: {list}. Non è stato scritto nulla.', { list: cols.map(String).join(', ') })}
        </>
      );
    if (err.code === 'MISSING_COLUMNS')
      return (
        <>
          <strong>{t('Mancano colonne obbligatorie:')}</strong>{' '}
          {cols.map((c) => (typeof c === 'object' && c ? `${(c as { label?: string }).label ?? ''} ${t('(va bene anche: {list})', { list: ((c as { aliases?: string[] }).aliases ?? []).join(', ') })}` : String(c))).join('; ')}.
        </>
      );
    if (err.code === 'UNSUPPORTED_FILE_TYPE') return t('Serve un file CSV. Da Excel: «Salva con nome» → «CSV UTF-8».');
    if (err.code === 'MALFORMED_FILE') return t('Il file non si legge: controlla che le virgolette siano chiuse e che non superi 5.000 righe.');
    if (err.code === 'FILE_TOO_LARGE') return t('Il file supera 2 MB: dividilo in più parti.');
  }
  return peopleError(err);
}

/** Importazione da file (CC, §1.5): niente si applica al caricamento; righe dubbie in quarantena con il motivo. */
export function ImportPage() {
  const kinds = useImportKinds();
  const upload = useUploadImport();
  const resolve = useResolveImport();
  const ids = { k: useId(), f: useId() };
  const [kind, setKind] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<ImportBatch | null>(null);
  const [confirm, setConfirm] = useState<'apply' | 'discard' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  if (kinds.isPending) return <Loading lines={3} label={t('Caricamento dei tipi di file…')} />;
  if (kinds.isError)
    return (
      <div className="inc-page">
        <StatusHeader title={t('Importa da file')} status={t('Non riesco a sapere quali file si possono importare.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: tx('usa il pulsante qui sotto, oppure torna a <link>Persone e competenze</link>.', { link: (c) => <Link to="/persone">{c}</Link> }) }} />
        <ErrorState error={kinds.error} onRetry={() => void kinds.refetch()} />
      </div>
    );
  const chosen = kinds.data.find((k) => k.kind === (kind || kinds.data[0]?.kind));

  function send(e: FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    if (!file) return setErr(t('Scegli il file CSV da caricare.'));
    setErr(null);
    setResult(null);
    upload.mutate({ kind: chosen.kind, file }, { onSuccess: setBatch });
  }

  const resolved = batch && batch.state !== 'staged';
  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={<nav aria-label={t('Percorso')} className="small muted"><Link to="/persone">{t('Persone e competenze')}</Link> / <span aria-current="page">{t('Importa da file')}</span></nav>}
        title={t('Importa da file')}
        status={
          !batch
            ? <><strong>{t('Carica un file: nulla viene applicato finché non confermi.')}</strong> {t('La piattaforma legge il file, scarta le colonne che non servono e mette da parte le righe dubbie spiegando perché.')}</>
            : resolved
              ? <><strong>{batch.state === 'applied' ? t('Righe applicate.') : t('Caricamento scartato.')}</strong> {result ?? ''}</>
              : <><strong>{tp('{count} riga pronta, {quarantined} in quarantena.|{count} righe pronte, {quarantined} in quarantena.', batch.counts.valid, { quarantined: batch.counts.quarantined })}</strong> {batch.counts.valid ? t('Controlla le righe in quarantena qui sotto; le persone nuove entrano da confermare.') : t('Nessuna riga si può applicare: correggi il file e caricalo di nuovo.')}</>
        }
        actor={
          !batch
            ? { who: 'you', does: t('scegliere il tipo di file e caricarlo qui sotto') }
            : resolved
              ? { who: 'none', label: t('Niente da fare'), meanwhile: tx('torna a <link>Persone e competenze</link>.', { link: (c) => <Link to="/persone">{c}</Link> }) }
              : batch.counts.valid > 0
                ? { who: 'you', does: tp('applicare {count} riga dopo aver controllato la quarantena|applicare {count} righe dopo aver controllato la quarantena', batch.counts.valid) }
                : { who: 'you', does: t('correggere il file e caricarlo di nuovo') }
        }
        action={
          batch && !resolved && batch.counts.valid > 0 ? (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setConfirm('apply')}>
              {tp('Applica {count} riga|Applica {count} righe', batch.counts.valid)}
            </button>
          ) : undefined
        }
      >
        {!batch && <p className="small">{t('Non caricare stipendi, codici fiscali, dati sulla salute o valutazioni: il file verrebbe rifiutato senza scrivere nulla.')}</p>}
      </StatusHeader>

      {batch && (
        <section className="card" aria-labelledby="q-h">
          <h2 id="q-h" className="card__title">{t('Che cosa è successo al file')}</h2>
          <p>
            {t('Righe lette: {rows} · pronte: {valid} · in quarantena: {quarantined}', { rows: batch.counts.rows, valid: batch.counts.valid, quarantined: batch.counts.quarantined })}
            {batch.counts.applied ? t(' · applicate: {count}', { count: batch.counts.applied }) : ''}.
          </p>
          {batch.discardedFields.length > 0 && <p className="small">{t('Colonne ignorate perché non servono (non sono state salvate): {list}.', { list: batch.discardedFields.join(', ') })}</p>}
          {batch.quarantine.length > 0 && (
            <>
              <h3 className="conds__title">{t('In quarantena: non verranno applicate')}</h3>
              <ul className="plain-list">
                {batch.quarantine.map((q) => (
                  <li key={q.rowNo}>
                    {t('Riga {n}: {reason}', { n: q.rowNo, reason: q.reason })}
                  </li>
                ))}
              </ul>
              <p className="small muted">{t('Il motivo non riporta i valori della riga. Correggi le righe nel file e caricalo di nuovo.')}</p>
            </>
          )}
          {!resolved && (
            <button type="button" className="btn" onClick={() => setConfirm('discard')}>
              {t('Scarta il caricamento')}
            </button>
          )}
          {resolved && (
            <button type="button" className="btn" onClick={() => { setBatch(null); setFile(null); upload.reset(); }}>
              {t('Carica un altro file')}
            </button>
          )}
        </section>
      )}

      {!batch && (
        <form className="measure-form" onSubmit={send} noValidate aria-label={t('Carica un file')}>
          <div className="field">
            <label htmlFor={ids.k} className="field__label">{t('Che cosa contiene il file')}</label>
            <select id={ids.k} className="select" value={chosen?.kind ?? ''} onChange={(e) => setKind(e.target.value)}>
              {kinds.data.map((k) => (
                <option key={k.kind} value={k.kind}>{k.label}</option>
              ))}
            </select>
            {chosen?.note && <span className="field__hint">{chosen.note}</span>}
          </div>
          {chosen && (
            <p className="small">
              {t('Colonne: {list}. File CSV, separatore «,» o «;», al massimo 2 MB.', { list: chosen.columns.map((c) => `${c.label}${c.required ? t(' (obbligatoria)') : ''}`).join(' · ') })}
            </p>
          )}
          <div className="field">
            <label htmlFor={ids.f} className="field__label">{t('File CSV')}</label>
            <input id={ids.f} className="input" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          {(err || upload.isError) && <div className="notice notice--warn" role="alert">{err ?? uploadError(upload.error)}</div>}
          <div>
            <button type="submit" className="btn btn--primary" disabled={upload.isPending}>{upload.isPending ? t('Lettura del file…') : t('Carica e controlla')}</button>
          </div>
        </form>
      )}

      {confirm && batch && (
        <RationaleDialog
          title={confirm === 'apply' ? t('Applica le righe pronte') : t('Scarta il caricamento')}
          description={confirm === 'apply' ? t('Ogni riga passa le stesse regole dell’inserimento a mano: se una non va, finisce in quarantena.') : t('Le righe non verranno applicate e i loro valori vengono cancellati.')}
          confirmLabel={confirm === 'apply' ? t('Applica') : t('Scarta')}
          danger={confirm === 'discard'}
          pending={resolve.isPending}
          serverError={resolve.isError ? (resolve.error instanceof ApiError && resolve.error.status === 403 ? t('Chi ha caricato il file non può confermarlo: lo conferma un’altra persona di HR.') : errorMessage(resolve.error)) : undefined}
          onClose={() => setConfirm(null)}
          onSubmit={(rationale) =>
            resolve.mutate(
              { batchId: batch.batchId, how: confirm, rationale },
              {
                onSuccess: (b) => {
                  setBatch(b);
                  setResult(confirm === 'apply' ? t('Applicate {applied} righe; {quarantined} restano in quarantena.', { applied: b.counts.applied, quarantined: b.counts.quarantined }) : t('Il caricamento è stato scartato.'));
                  setConfirm(null);
                },
              },
            )
          }
        />
      )}
    </div>
  );
}
