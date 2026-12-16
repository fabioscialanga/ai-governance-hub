import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useId } from 'react';
import { useState } from 'react';
import type { LaterItem, StageItem, ToClarifyItem, WizardProposal } from '../../api/wizard';
import { plainServerText } from './wizardText';
import { WhyItMatters } from '../../components/WhyItMatters';
import { getLang, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

function Later({ items, applicable, undetermined }: { items: LaterItem[]; applicable: number; undetermined: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 5);
  return (
    <>
      <p className="small" style={{ margin: '0 0 6px' }}>
        {t('Non serve prepararli adesso: arrivano con il tempo. In tutto valgono {n} obblighi', { n: applicable })}
        {undetermined > 0 ? t(', più {n} che dipendono da cose da chiarire', { n: undetermined }) : ''}.
      </p>
      <ul className="wz-later">
        {shown.map((l) => (
          <li key={l.code}>
            <span>
              {l.title}
              {l.toConfirm ? t(' (da confermare)') : ''}
              <span className="wz-later__ref"> · {l.reference}</span>
            </span>
            <span className="wz-later__when">{l.inForce ? l.phaseText : l.appliesFromText ? t('dal {date}', { date: l.appliesFromText }) : l.phaseText}</span>
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t('Mostra meno') : t('Mostra tutti ({n})', { n: items.length })}
        </button>
      )}
    </>
  );
}

/** Riga «Primo passo» del server (prima della 0.10.0 «Domani»), senza l'etichetta (la mostra il riquadro). */
export function tomorrowText(text: string): string {
  // 0.6.4: il server manda già un'azione con il tempo indicativo; togliamo solo l'etichetta, che mostra il riquadro
  const s = text.replace(/^(?:Domani|Primo passo|First step):\s*/i, '').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Il ruolo AI Act detto con un verbo; il nome tecnico resta tra parentesi, perché è quello dei documenti. */
const ROLE_WORDS: Record<string, string> = {
  utilizzatore: t('lo usate voi (utilizzatore)'),
  fornitore: t('lo fornite ad altri (fornitore)'),
  importatore: t('lo portate in Europa da fuori (importatore)'),
  distributore: t('lo rivendete (distributore)'),
  'fabbricante del prodotto': t('è parte di un vostro prodotto (fabbricante)'), // i18n-ok: chiave del testo del server
  // i nomi inglesi del regolamento (dati finti in inglese)
  deployer: t('lo usate voi (utilizzatore)'),
  provider: t('lo fornite ad altri (fornitore)'),
  importer: t('lo portate in Europa da fuori (importatore)'),
  distributor: t('lo rivendete (distributore)'),
  'product manufacturer': t('è parte di un vostro prodotto (fabbricante)'),
};
function roleWords(text: string): string {
  return ROLE_WORDS[text.trim().toLowerCase()] ?? text;
}

/** Ruoli in una frase: «lo usate voi (utilizzatore)» (+ quelli da confermare). */
export function rolesSentence(p: WizardProposal): string | null {
  const certain = p.roles.certain.map((r) => roleWords(r.text));
  const toConfirm = p.roles.toConfirm.map((r) => roleWords(r.text));
  if (!certain.length && !toConfirm.length) return null;
  const join = (a: string[]) => (a.length > 1 ? t('{list} e {last}', { list: a.slice(0, -1).join(', '), last: a[a.length - 1] }) : a[0]);
  return `${certain.length ? join(certain) : ''}${toConfirm.length ? `${certain.length ? '; ' : ''}${t('da confermare: {list}', { list: join(toConfirm) })}` : ''}`;
}

/** Sigle e parole da addetti nei testi dei documenti: spiegate la prima volta. */
export function plainDocText(text: string): string {
  if (getLang() !== 'it') return text.replace(/\b(the|The) DPO\b/, '$1 data protection officer (DPO)').replace(/^DPO$/, 'data protection officer (DPO)');
  return text
    .replace(/\bil DPO\b/, 'il responsabile della protezione dei dati (DPO)') // i18n-ok: testo del server in italiano
    .replace(/^DPO$/, 'responsabile della protezione dei dati (DPO)') // i18n-ok: testo del server in italiano
    .replace(/\bcon il DPO\b/, 'con il responsabile della protezione dei dati (DPO)'); // i18n-ok: testo del server in italiano
}

function Stage({ items, title, sub }: { items: StageItem[]; title: string; sub?: string }) {
  if (!items.length) return null;
  return (
    <div className="wz-stage">
      <h4 className="wz-stage__title">{title}</h4>
      {sub && <p className="small muted" style={{ margin: '0 0 8px' }}>{sub}</p>}
      <ul className="wz-docs">
        {items.map((d) => (
          <li key={d.id} className={`wz-doc${d.forUser ? ' wz-doc--you' : ''}`}>
            <span className="wz-doc__label">
              {d.label}
              {d.why && <span className="wz-doc__why">{plainDocText(d.why)}</span>}
            </span>
            <span className={`wz-doc__who${d.forUser ? ' is-you' : ''}`}>{d.forUser ? (d.who && d.who !== 'tu' && d.who !== 'you' ? t('tocca a te ({who}): rileggi e completa', { who: d.who }) : t('tocca a te: rileggi e completa')) : plainDocText(d.who ?? '')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * L'esito del Wizard: una proposta, mai un esito definitivo. Che cosa risulta, perché, che cosa resta da chiarire,
 * che cosa serve adesso e che cosa più avanti.
 */
export const UNDETERMINED_TITLE = t('Non ancora inquadrabile: valgono gli obblighi più prudenti');
/** Categoria non proponibile (risposta decisiva «non so»): il server la chiama «da determinare». */
export const isUndetermined = (p: { category?: string | null }) => !p.category || p.category === 'da_determinare';

export function ProposalView({
  p,
  toClarify,
  title,
  headingLevel = 2,
  compact = false,
  systemId = null,
  draft = null,
  fold = false,
}: {
  p: WizardProposal;
  toClarify: ToClarifyItem[];
  title?: string;
  headingLevel?: 2 | 3;
  compact?: boolean;
  /** La scheda del progetto esiste solo dopo l’invio: da qui la si apre direttamente. */
  systemId?: string | null;
  /** Anteprima della scheda, da leggere sul posto prima dell’invio. */
  draft?: ReactNode;
  /**
   * M19: prima dell'invio restano in vista esito, perché e la cosa da fare; documenti, cose da chiarire, note e
   * «che cosa succede dopo l’invio» stanno dietro «Mostra di più», chiuso (sul telefono la proposta occupava dodici schermate).
   */
  fold?: boolean;
}) {
  const h = useId();
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const roles = rolesSentence(p);
  const prohibited = p.category === 'prohibited' || p.stop === 'prohibited';
  // un «non so» decisivo: nessuna categoria (il server dice «da determinare»). Mai un esito basso in evidenza.
  const undetermined = isUndetermined(p);
  const categoryShown = undetermined ? UNDETERMINED_TITLE : p.categoryText;
  const prevailing = p.prevailingAlert
    ? (p.alerts ?? []).find((x) => x.severity === 'critical') ?? { kind: 'possible_prohibited_practice', severity: 'critical', text: p.prevailingAlert, quotes: [] }
    : null;
  const warnings = (p.alerts ?? []).filter((x) => x.severity !== 'critical');
  const provisional = p.provisional.filter((x) => x.code !== 'P.guided_mode');
  const route = p.route === 'annex_iii' && p.points.length ? t('Allegato III, punto {points}', { points: p.points.join(', ') }) : p.route === 'annex_i' ? t('prodotti regolati (Allegato I)') : null;

  const why = p.explanation.why.length > 0 && (
    <div className="wz-block">
      <h4 className="wz-block__title">{t('Perché, con le tue risposte')}</h4>
      <ul className="wz-list">
        {p.explanation.why.slice(0, 3).map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
      {(p.explanation.references?.length ?? 0) > 0 && (
        <WhyItMatters
          why={t('La proposta si basa su queste norme. Il testo esatto e come si applica al vostro caso li conferma Compliance.')}
          law={p.explanation.references!.join(' · ')}
        />
      )}
    </div>
  );

  const clarify = (toClarify.length > 0 || p.explanation.whatWouldChange.length > 0) && (
    <div className="wz-block">
      {toClarify.length > 0 && (
        <>
          <h4 className="wz-block__title">{t('Che cosa resta da chiarire')}</h4>
          <ul className="wz-list">
            {toClarify.map((c) => (
              <li key={c.key}>
                {c.question} <span className="muted">— {c.askWhoText ?? t('lo chiediamo a {who}', { who: c.askWho })}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {p.explanation.whatWouldChange.length > 0 && (
        <>
          <h4 className="wz-block__title">{t('Che cosa potrebbe cambiarla')}</h4>
          <ul className="wz-list">
            {p.explanation.whatWouldChange.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );

  // prima dell'invio il pulsante principale è uno solo («Vai all'invio»): il dopo resta ripiegato, la bozza è un collegamento
  const afterSend = p.explanation.tomorrow && !systemId && (
    <details className="wz-tomorrow wz-tomorrow--folded">
      <summary>{t('Che cosa succede dopo l’invio')}</summary>
      <p className="wz-tomorrow__text">{tomorrowText(p.explanation.tomorrow)}</p>
      {draft ? (
        <div className="wz-tomorrow__where">{draft}</div>
      ) : (
        <p className="wz-tomorrow__where">
          {t('La bozza della scheda nasce nel momento in cui mandi la proposta. Non dovrai cercarla: appena inviata, proprio qui compare il pulsante «Apri la bozza della scheda».')}
        </p>
      )}
    </details>
  );

  const gdpr = p.gdprRoleText && p.gdprRole !== 'none' && (
    <p className="small muted" style={{ margin: 0 }}>
      {t('Per la privacy: {text}.', { text: p.gdprRoleText.replace(/^titolare \(/, 'siete voi i responsabili dei dati («titolare»: ' /* i18n-ok: solo sul testo italiano del server */).replace(/^responsabile \(/, 'trattate i dati per conto di altri («responsabile»: ' /* i18n-ok */) })}
    </p>
  );

  const needed = !prohibited && (p.firstStage.documents.length > 0 || p.firstStage.activities.length > 0) && (
    <div className="wz-block">
      <h4 className="wz-block__title">{t('Che cosa serve adesso')}</h4>
      <Stage items={p.firstStage.documents} title={t('Documenti della prima tappa')} sub={t('Le bozze le prepara la piattaforma: si rileggono e si completano.')} />
      <Stage items={p.firstStage.activities} title={t('Verifiche')} />
      {p.firstStage.later?.length ? (
        <details className="wz-later-fold">
          <summary className="wz-block__title">{t('Più avanti: {n} obblighi in tutto, non serve prepararli adesso', { n: p.obligations.applicable })}</summary>
          <Later items={p.firstStage.later} applicable={p.obligations.applicable} undetermined={p.obligations.undetermined} />
        </details>
      ) : (
        <p className="small" style={{ margin: 0 }}>
          {t('In tutto valgono {n} obblighi', { n: p.obligations.applicable })}
          {p.obligations.undetermined > 0 ? t(', più {n} che dipendono da cose da chiarire', { n: p.obligations.undetermined }) : ''}. {t('Li trovi nella scheda del progetto dopo l’invio, ciascuno con chi se ne occupa e quando: non serve prepararli adesso.')}
        </p>
      )}
    </div>
  );

  const notes = (provisional.length > 0 || p.warnings.length > 0 || p.fastTrack) && (
    <div className="wz-notes">
      {provisional.length > 0 && (
        <details>
          <summary>{t('Perché la proposta è ancora provvisoria ({n})', { n: provisional.length })}</summary>
          {provisional.map((x) => (
            <p key={x.code}>{x.text.charAt(0).toUpperCase() + x.text.slice(1)}.</p>
          ))}
        </details>
      )}
      {(p.warningDetails?.length ? p.warningDetails : p.warnings.map((w) => ({ code: w, text: w, reference: '' }))).map((w) => (
        <p key={w.code}>
          <strong>{t('Da verificare con Compliance:')}</strong> {w.text.replace(/.$/, '')}.
          {w.reference && <span className="wz-later__ref"> ({w.reference})</span>}
        </p>
      ))}
      {p.fastTrack && !prohibited && (
        <details>
          <summary>{t('Percorso rapido (meno passaggi): {text}', { text: p.fastTrack.text.replace(/^(percorso rapido|fast track)\s*/i, '') })}</summary>
          <ul className="wz-list">
            {p.fastTrack.reasons.map((r, i) => (
              <li key={`${r.code}-${i}`}>{plainServerText(r.text)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );

  const foot = (
    <p className="wz-proposal__foot">
      {p.storyReadNotice}
      {p.assisted ? t(' Il racconto l’ha letto anche l’assistente: ha proposto, le risposte le hai date tu.') : ''} {t('Le proposte del Wizard non sono mai definitive.')}
    </p>
  );

  const counted = [
    needed && t('{n} documenti e verifiche', { n: p.firstStage.documents.length + p.firstStage.activities.length }),
    toClarify.length > 0 && tp('{count} cosa da chiarire|{count} cose da chiarire', toClarify.length),
    afterSend && t('che cosa succede dopo l’invio'),
  ].filter(Boolean) as string[];

  return (
    <section className={`wz-proposal${compact ? ' wz-proposal--compact' : ''}`} aria-labelledby={h}>
      <div className="wz-proposal__label">{t('Proposta del Wizard · non è una decisione: la conferma Compliance')}</div>
      {/* 0.8.0: l'avviso critico prevale sull'esito: viene prima e l'esito non compare mai da solo in evidenza */}
      {prevailing && (
        <div className="wz-alert" role="alert">
          <p>
            <strong>{prevailing.text}</strong>
          </p>
          {prevailing.quotes.length > 0 && (
            <ul className="wz-alert__quotes">
              {prevailing.quotes.map((q) => (
                <li key={q.text}>
                  {t('Dal racconto:')} <q>{q.text}</q>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <H id={h} className="wz-proposal__title">
        {title && <span className="wz-proposal__project">{title}</span>}
        <span className="wz-proposal__what">{prevailing ? t('Che cosa risulta dalle risposte, da verificare') : t('Che cosa risulta')}</span>
      </H>
      {prevailing ? (
        <p className="wz-proposal__category wz-proposal__category--muted">
          {categoryShown} <span className="small">— {t('vale solo se Compliance esclude l’uso vietato')}</span>
        </p>
      ) : (
        <p className="wz-proposal__category">
          <span className="grad-text">{categoryShown}</span>
        </p>
      )}
      {undetermined && !prevailing && (
        <p className="wz-callout">
          {t('Manca una risposta che decide la categoria. Finché Compliance non la chiarisce, valgono gli obblighi del caso più prudente, come per l’alto rischio: meglio prepararsi a quelli.')}
        </p>
      )}
      {warnings.map((w) => (
        <div key={w.text} className="wz-callout">
          {w.text}
          {w.quotes[0] && (
            <span className="small">
              {' '}
              {t('Dal racconto:')} <q>{w.quotes[0].text}</q>
            </span>
          )}
        </div>
      ))}
      {(roles || route) && (
        <p className="wz-proposal__roles">
          {roles}
          {roles && route ? ' · ' : ''}
          {route}
        </p>
      )}
      {p.explanation.tomorrow && systemId && (
        <div className="wz-tomorrow">
          <span className="wz-tomorrow__label" aria-hidden="true">{t('Adesso puoi')}</span>
          <p className="wz-tomorrow__text">
            <span className="sr-only">{t('Adesso puoi: ')}</span>
            {/* già inviata: la frase sull'invio non serve più (la data della risposta è nella testata) */}
            {tomorrowText(p.explanation.tomorrow).replace(/\s*(Dopo l’invio|After sending)[^.]*\./i, '')}
          </p>
          <Link className="btn btn--primary wz-tomorrow__open" to={`/sistemi/${systemId}`}>
            {t('Apri la bozza della scheda →')}
          </Link>
        </div>
      )}
      {p.examRequired && !prohibited && (
        <div className="wz-callout">
          {tx('<b>Compliance la esaminerà con attenzione</b>, perché {why}. È una verifica normale, non un problema.', { why: p.examRequired.text, b: (c) => <strong>{c}</strong> })}
        </div>
      )}

      {fold ? (
        <>
          {why}
          <details className="wz-more">
            <summary>{t('Mostra di più')}{counted.length ? `: ${counted.join(', ')}` : ''}</summary>
            {clarify}
            {needed}
            {notes}
            {gdpr}
            {afterSend}
            {foot}
          </details>
        </>
      ) : (
        <>
          {afterSend}
          {gdpr}
          <div className="wz-proposal__grid">
            {why}
            {clarify}
          </div>
          {needed}
          {notes}
          {foot}
        </>
      )}
    </section>
  );
}
