import { plainValue } from '../../lib/format';
import { useId, useState } from 'react';
import type { WizardSession, WizardUseCase } from '../../api/wizard';
import { rolesSentence } from './ProposalView';
import { t } from '../../i18n';

/**
 * Anteprima della scheda del progetto, prima dell'invio: la bozza vera nasce sul server con l'invio,
 * ma i suoi contenuti sono già tutti qui (racconto, risposte, proposta). Si legge sul posto, senza cambiare pagina.
 */
export function DraftPreview({ s, uc, onCorrect }: { s: WizardSession; uc: WizardUseCase; onCorrect?: (cardId: string) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const p = uc.proposal;
  const groups = uc.understood.groups.filter((g) => g.items.length > 0);
  const roles = p ? rolesSentence(p) : null;
  return (
    <div className="wz-draft">
      <button type="button" className="link-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        {open ? t('Chiudi la bozza') : t('Leggi la bozza adesso')}
      </button>
      {!open && <span className="wz-draft__hint">{t('Si apre qui sotto, senza cambiare pagina. Puoi leggerla anche adesso, prima di mandare la proposta.')}</span>}
      {open && (
        <div id={id} className="wz-draft__sheet">
          <p className="wz-draft__note">
            {t('Anteprima della scheda del progetto: è quello che entra nel registro quando mandi la proposta, preso dal tuo racconto e dalle tue risposte.')}
          </p>
          <dl className="wz-draft__list">
            <div>
              <dt>{t('Nome del progetto')}</dt>
              <dd>{uc.title || s.title || '—'}</dd>
            </div>
            <div>
              <dt>{t('Descrizione (il tuo racconto)')}</dt>
              <dd className="wz-draft__story">{s.story.text || '—'}</dd>
            </div>
            {p && (
              <div>
                <dt>{t('Inquadramento proposto')}</dt>
                <dd>
                  {p.categoryText}
                  {roles ? ` · ${roles}` : ''} <span className="small muted">— {t('da confermare da Compliance')}</span>
                </dd>
              </div>
            )}
          </dl>
          {groups.map((g) => (
            <section key={g.key} className="wz-draft__group">
              <h4>{g.title}</h4>
              <dl className="wz-draft__list wz-draft__list--facts">
                {g.items.map((i) => (
                  <div key={i.key} className={i.status === 'unknown' ? 'is-unknown' : undefined}>
                    <dt>{i.label}</dt>
                    <dd>
                      {i.status === 'unknown' ? t('da chiarire') : plainValue(i.valueText)}
                      {onCorrect && i.cardId && (
                        <button type="button" className="link-btn" aria-label={t('Correggi: {label}', { label: i.label })} onClick={() => onCorrect(i.cardId!)}>
                          {t('Correggi')}
                        </button>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {p && p.firstStage.documents.length > 0 && (
            <section className="wz-draft__group">
              <h4>{t('Documenti che serviranno subito')}</h4>
              <ul>
                {p.firstStage.documents.map((d) => (
                  <li key={d.id}>
                    {d.label} <span className="small muted">— {d.who}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              const el = document.getElementById('wz-submit');
              el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
              el?.focus({ preventScroll: true });
            }}
          >
            {t('Va bene così: vai all’invio ↓')}
          </button>
        </div>
      )}
    </div>
  );
}
