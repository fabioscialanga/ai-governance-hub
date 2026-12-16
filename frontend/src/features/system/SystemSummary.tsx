import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useComplianceChain, useShortNameOf, useSystemWorkflow } from '../../api/hooks';
import type { SystemDetail } from '../../api/types';
import type { SystemOversight as OversightData } from '../../api/oversight';
import type { SystemAssurance as AssuranceData } from '../../api/assurance';
import { Stepper } from '../../components/Stepper';
import { WhyItMatters } from '../../components/WhyItMatters';
import { mediumDate, riskLabel, STEP_PURPOSE, WORKFLOW_PURPOSE, workflowLabel } from '../../lib/format';
import { CATEGORY_VS_RISK } from '../../lib/vocabulary';
import { useVocabulary } from '../../lib/useVocabulary';
import { groupOf, RISK_GROUPS } from '../risk/riskModel';
import { SystemIncidents } from '../incidents/SystemIncidents';
import { SystemVendors } from '../vendors/VendorLinks';
import { missingItems } from './MissingList';
import { currentStepOf, dueText, nextDeadline } from './NextStep';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Etichette dei passi dal server: «evidenze» diventa «prove», parola di tutti. */
function plainLabel(s: string): string {
  return s.replace(/\bed evidenze\b/gi, 'e prove').replace(/\bevidenze\b/gi, 'prove').replace(/\bevidenza\b/gi, 'prova');
}

function Item({ title, children, link }: { title: string; children: ReactNode; link?: ReactNode }) {
  return (
    <li className="sum-item">
      <h3 className="sum-item__title">{title}</h3>
      <div className="sum-item__body">{children}</div>
      {link && <div className="sum-item__link">{link}</div>}
    </li>
  );
}

/** Livello di rischio in parole semplici; la legge solo dentro «Perché conta». */
function RiskItem({ s }: { s: SystemDetail }) {
  const voc = useVocabulary();
  const cls = s.classification;
  const cat = cls.aiActCategory ?? s.aiActCategory;
  const status = cls.aiActClassStatus ?? s.aiActClassStatus;
  const g = RISK_GROUPS.find((x) => x.key === groupOf(cat));
  const label = voc.aiActCategoryLabel(cat, status);
  const route =
    cat === 'high_risk' && cls.highRiskRoute
      ? cls.highRiskRoute === 'annex_iii'
        ? cls.annexIIIPoint
          ? t('AI Act, Allegato III, punto {point} (usi ad alto rischio)', { point: cls.annexIIIPoint })
          : t('AI Act, Allegato III (usi ad alto rischio)')
        : t('AI Act, Allegato I (prodotti regolati)')
      : null;
  const pendingClass = (s.pendingDeclaration?.changes ?? []).filter((c) =>
    ['aiActCategory', 'highRiskRoute', 'annexIIIPoint', 'art25RoleShift'].includes(c.field.replace(/^(system|classification)\./, '')),
  );
  return (
    <Item title={t('Quanto è rischioso')}>
      <p className="sum-item__main">
        {tx('Per la legge: <b1>{label}</b1>. Per l’organizzazione: <b2>{risk}</b2>.', {
          b1: (c) => <strong>{c}</strong>,
          b2: (c) => <strong>{c}</strong>,
          label,
          risk: s.riskLevel ? t('rischio {level}', { level: riskLabel(s.riskLevel) }) : t('rischio da valutare'),
        })}
      </p>
      {g && <p className="small">{g.hint}</p>}
      {pendingClass.length > 0 && (
        <p className="small">
          {t('Indicata alla registrazione, in attesa di conferma')}{s.pendingDeclaration?.confirmerName ? t(' di {name}', { name: s.pendingDeclaration.confirmerName }) : ''}:{' '}
          {pendingClass.map((c) => `${c.label ?? c.question ?? c.field} ${c.afterText ?? String(c.after)}`).join('; ')}.
        </p>
      )}
      <p className="small muted">
        {t('Il nostro ruolo: {roles}', { roles: voc.rolesLabel(s.aiActRoles) })}
        {s.aiActRoles && s.roleVerifiedAt ? t(' (verificato il {date})', { date: mediumDate(s.roleVerifiedAt) }) : ''}.
      </p>
      <WhyItMatters
        why={CATEGORY_VS_RISK}
        example={t('un assistente che riassume riunioni interne è a rischio minimo per la legge, ma se riassume trattative riservate può essere critico per noi.')}
        law={route ?? undefined}
        checkWithLawyer={!!route}
      />
    </Item>
  );
}

interface Props {
  s: SystemDetail;
  oversight: OversightData | null;
  assurance: AssuranceData | null;
  onShowMissing: () => void;
  onShowControls: () => void;
  onShowProofs: () => void;
  /** contenuti in fondo (proposta del Navigator, ultime modifiche) */
  children?: ReactNode;
}

/**
 * Riepilogo: la pagina di atterraggio della scheda. Le poche cose che contano, ciascuna con il suo collegamento:
 * rischio, che cosa manca, scadenze, percorso in corso, presidi collegati.
 */
export function SystemSummary({ s, oversight, assurance, onShowMissing, onShowControls, onShowProofs, children }: Props) {
  const sn = useShortNameOf();
  const chain = useComplianceChain(s.id);
  const wf = useSystemWorkflow(s.id);
  const items = chain.data ? missingItems(chain.data.rows) : [];
  const count = (k: string[]) => items.filter((x) => k.includes(x.k)).length;
  const toDo = count(['upload', 'renew', 'measure']);
  const questions = count(['question']);
  const review = count(['review']);
  const workflow = wf.data ?? null;
  const cur = workflow ? currentStepOf(workflow) : null;
  const blockers = workflow?.blockers ?? [];

  return (
    <div className="chain">
      <h2 className="card__title">{t('Riepilogo')}</h2>
      <ul className="sum-list">
        <RiskItem s={s} />

        {(s.replacesSystem || s.replacedBy || s.pendingReplacement) && (
          <Item title={t('Sostituzioni')}>
            {s.replacesSystem && (
              <p>
                {t('Sostituisce:')} <Link to={`/sistemi/${s.replacesSystem.id}`}>{t('impiego {code} · {name}', { code: s.replacesSystem.code, name: sn(s.replacesSystem.id, s.replacesSystem.name) })}</Link>
              </p>
            )}
            {s.replacedBy && (
              <p>
                {t('Sostituito da:')} <Link to={`/sistemi/${s.replacedBy.id}`}>{t('impiego {code} · {name}', { code: s.replacedBy.code, name: sn(s.replacedBy.id, s.replacedBy.name) })}</Link>
              </p>
            )}
            {s.pendingReplacement && (
              <p>
                {s.pendingReplacement.role === 'replaces' ? t('Sostituirà') : t('Sarà sostituito da')}{' '}
                <span>{t('impiego {code} · {name}', { code: s.pendingReplacement.other.code, name: sn(s.pendingReplacement.other.id, s.pendingReplacement.other.name) })}</span>{t(': aspetta la conferma di Compliance.')}
              </p>
            )}
          </Item>
        )}

        <Item
          title={t('Che cosa manca')}
          link={
            items.length > 0 ? (
              <button type="button" className="btn btn--sm btn--outline-blue" onClick={onShowMissing}>
                {t('Vedi che cosa manca ({n})', { n: items.length })}
              </button>
            ) : null
          }
        >
          {chain.isPending ? (
            <p className="small muted">{t('Calcolo in corso…')}</p>
          ) : items.length === 0 ? (
            <p className="sum-item__main">{t('Niente: per ogni obbligo in vigore c’è un documento approvato e non ci sono domande aperte.')}</p>
          ) : (
            <p className="sum-item__main">
              {[
                toDo ? tp('{count} documento o misura da sistemare|{count} documenti o misure da sistemare', toDo) : null,
                questions ? tp('{count} domanda a cui rispondere|{count} domande a cui rispondere', questions) : null,
                review ? tp('{count} documento da approvare|{count} documenti da approvare', review) : null,
                items.length - toDo - questions - review > 0 ? t('{n} da rinnovare presto', { n: items.length - toDo - questions - review }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              .
            </p>
          )}
        </Item>

        <Item
          title={t('Scadenze vicine')}
          link={
            <button type="button" className="link-btn" onClick={onShowProofs}>
              {t('Vedi tutte le prove e i documenti')}
            </button>
          }
        >
          <p className="sum-item__main">{nextDeadline(chain.data)}</p>
          {s.status === 'pilot' && s.pilotEndsOn && <p className="small">{t('La sperimentazione finisce il {date}.', { date: mediumDate(s.pilotEndsOn) })}</p>}
        </Item>

        {workflow && cur && (
          <Item title={t('Percorso in corso: {name}', { name: workflow.name ?? workflowLabel(workflow.type) })}>
            <p className="sum-item__main">
              {t('Passo {n} di {total}', { n: cur.n, total: workflow.totalSteps ?? workflow.steps.length })}
              {cur.step ? ` — ${plainLabel(cur.step.label)}` : ''}
              {cur.step && STEP_PURPOSE[cur.step.key ?? ''] ? `: ${STEP_PURPOSE[cur.step.key ?? '']}.` : '.'}
            </p>
            {WORKFLOW_PURPOSE[workflow.type] && <p className="small muted">{WORKFLOW_PURPOSE[workflow.type]}</p>}
            {blockers.length > 0 && (
              <>
                <p className="small" style={{ margin: '6px 0 0' }}>
                  <strong>{t('Per andare avanti serve:')}</strong>
                </p>
                <ul className="blockers">
                  {blockers.map((b) => (
                    <li key={b.taskId ?? b.title}>
                      <div className="blockers__title">{b.taskId ? <Link to={`/attivita/${b.taskId}`}>{b.title}</Link> : b.title}</div>
                      <div className="small muted">
                        {b.ownerName ? t('Se ne occupa {name}', { name: b.ownerName }) : t('Non ancora assegnata a nessuno')}
                        {dueText(b.dueDate)}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <details className="collapsible sum-steps">
              <summary>{t('Mostra tutti i passi del percorso')}</summary>
              <Stepper steps={workflow.steps} currentStep={cur.n} label={t('Passi del percorso {name}', { name: workflow.name ?? '' })} />
            </details>
          </Item>
        )}

        <Item title={t('Presidi collegati')}>
          <SystemIncidents systemId={s.id} systemName={s.shortName} />
          <SystemVendors vendors={s.vendors} />
          {oversight && (
            <p className="small sum-presidio">
              {t('Sorveglianza umana: {text}.', { text: oversight.nextStep?.heading ?? t('definita') })}{' '}
              <button type="button" className="link-btn" onClick={onShowControls}>
                {t('Apri controlli umani e verifiche')}
              </button>
            </p>
          )}
          {assurance && (
            <p className="small sum-presidio">
              {t('Verifiche indipendenti: {text}', { text: assurance.sentence })}{' '}
              {!oversight && (
                <button type="button" className="link-btn" onClick={onShowControls}>
                  {t('Apri controlli umani e verifiche')}
                </button>
              )}
            </p>
          )}
        </Item>
      </ul>
      {children}
    </div>
  );
}
