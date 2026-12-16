import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useComplianceChain, useMe, useSystemControls, useSystemWorkflow, useTask, useTasks } from '../../api/hooks';
import type { ChainRow, ComplianceChain, SystemDetail, SystemWorkflow, TaskListItem } from '../../api/types';
import type { Actor } from '../../components/StatusHeader';
import { useVocabulary } from '../../lib/useVocabulary';
import { explainDpiaInTitle } from '../../lib/glossary';
import { daysUntil, lowerFirst, mediumDate, onDate, STEP_PURPOSE } from '../../lib/format';
import { canUpload } from '../risk/RiskShared';
import { samePerson } from '../risk/riskModel';
import { UploadEvidenceDialog } from './UploadEvidenceDialog';
import { t, tc, tp } from '../../i18n';

export type Tone = 'you' | 'waiting' | 'fix' | 'calm';

/** Situazione delle prove (dagli obblighi calcolati), in parole semplici. */
export function proofSentence(c: ComplianceChain | undefined): string | null {
  if (!c) return null;
  const { total, notDue, undetermined, broken, inReview } = c.summary;
  const inForce = total - notDue;
  if (total === 0) return t('Obblighi: non ancora individuati per questo impiego.');
  const missing = broken - undetermined;
  const parts: string[] = [];
  if (missing > 0) parts.push(tp('mancano per {count} obbligo su {total} in vigore|mancano per {count} obblighi su {total} in vigore', missing, { total: inForce }));
  else if (inReview > 0) parts.push(tp('ci sono per tutti gli obblighi in vigore; {count} aspetta l’approvazione|ci sono per tutti gli obblighi in vigore; {count} aspettano l’approvazione', inReview));
  else parts.push(undetermined > 0 ? t('ci sono e sono approvate per tutti gli obblighi in vigore finora accertati') : t('ci sono e sono approvate per tutti gli obblighi in vigore'));
  if (undetermined > 0) parts.push(tp('{count} obbligo è da chiarire|{count} obblighi sono da chiarire', undetermined));
  if (notDue > 0) parts.push(tp('{count} varrà più avanti|{count} varranno più avanti', notDue));
  return t('Prove: {parts}.', { parts: parts.join('; ') });
}
export function currentStepOf(wf: SystemWorkflow) {
  const n = wf.currentStep ?? wf.steps.find((s) => s.state === 'current' || s.state === 'blocked')?.n ?? null;
  return { n, step: wf.steps.find((s) => s.n === n) ?? null, next: wf.steps.find((s) => n !== null && s.n === n + 1) ?? null };
}

/** Situazione del percorso, coerente con quella delle prove (la pagina non deve contraddirsi). */
export function workflowSentence(wf: SystemWorkflow | null | undefined, chain: ComplianceChain | undefined): string | null {
  if (wf === undefined) return null;
  if (wf === null) return t('Percorso: nessuno aperto in questo momento.');
  const { n, step } = currentStepOf(wf);
  const total = wf.totalSteps ?? wf.steps.length;
  const name = wf.name ?? t('in corso');
  const where = `${t('Percorso «{name}»: passo {n} di {total}', { name, n: n ?? '?', total })}${step ? `, ${lowerFirst(step.label)}` : ''}`;
  const stuck = wf.steps.some((s) => s.state === 'blocked') || wf.blockers.length > 0;
  if (!stuck) return `${where}.`;
  const what = wf.blockers.map((b) => lowerFirst(b.title)).join(t(' e '));
  const allProofs = chain && chain.summary.broken === 0 && chain.summary.total > 0;
  if (allProofs && what) {
    return `${where}. ${t('È fermo per un’attività del percorso stesso ({what}), non per una prova mancante.', { what })}`;
  }
  return `${where}${what ? t(': è fermo finché non si provvede a {what}', { what }) : t(': è fermo')}.`;
}

/** La prossima scadenza: la prova che scade per prima. */
export function nextDeadline(c: ComplianceChain | undefined): string {
  const today = new Date().toISOString().slice(0, 10);
  const due = (c?.rows ?? [])
    .map((r) => (r.evidence?.validUntil ? { date: r.evidence.validUntil, title: r.evidence.title } : null))
    .filter((x): x is { date: string; title: string } => !!x && x.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  return due
    ? t('Prossima scadenza: il documento «{title}» va rinnovato entro il {date}.', { title: due.title, date: mediumDate(due.date) })
    : t('Nessuna scadenza in vista per le prove di questo impiego.');
}

/** «entro il 4 dic 2026», oppure «scaduta il 15 mag 2026» se la data è passata. */
export function dueText(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = daysUntil(iso);
  return d !== null && d < 0 ? ` ${t('(scaduta {date})', { date: onDate(iso) })}` : ` ${t('entro {date}', { date: onDate(iso) })}`;
}

/** Toglie i codici interni in testa (AZ-2026-0003 ·, VER-2026-002 ·) e il gergo «evidenza». */
export function plainTask(s: string | null | undefined): string {
  return explainDpiaInTitle(s ?? '')
    .replace(/^[A-Z]{2,5}-\d{4}-\d+\s*[·—–:-]\s*/, '')
    .replace(/\bl['’]evidenza\b/gi, 'il documento')
    .replace(/\bevidenza\b/gi, 'documento')
    .replace(/^eseguire l’azione:\s*/i, '')
    .replace(/^carry out the action:\s*/i, '') // i18n-ok: lo stesso titolo nella versione inglese dei dati dimostrativi
    .replace(/^criterio:\s*/i, 'Si considera fatta quando: ') // i18n-ok: ripulisce testo italiano del server
    .trim();
}

/** Che cosa manca per una riga degli obblighi (null = niente da fare). */
export type MissingKind = 'upload' | 'renew' | 'measure' | 'question' | 'review' | 'expiring';
export function missingKind(r: ChainRow): MissingKind | null {
  if (r.applicability === 'undetermined') return 'question';
  const ev = r.evidence;
  if (r.status === 'broken') {
    if (!r.control) return 'measure';
    if (ev && (ev.validity === 'expired' || ev.status === 'rejected')) return 'renew';
    return 'upload';
  }
  if (r.status === 'in_review') return 'review';
  if (r.status === 'complete' && ev?.validity === 'expiring') return 'expiring';
  return null;
}

export interface SystemPlan {
  loading: boolean;
  tone: Tone;
  actor: Actor;
  /** frasi brevi sotto «chi agisce»: la situazione, la conseguenza, la scadenza */
  lines: string[];
  /** il solo pulsante principale (null quando tocca a un altro) */
  action: ReactNode;
  proofs: string | null;
  path: string | null;
  /** righe degli obblighi che chiedono qualcosa a chi guarda (documento da caricare, domanda) */
  mine: ChainRow[];
}

interface Args {
  system: SystemDetail;
  /** chi guarda può rispondere alle domande sull'impiego */
  canAnswer: boolean;
  onAnswer: () => void;
  onShowMissing: () => void;
}

/**
 * Il prossimo passo dell'impiego: in una frase come stanno le cose, chi deve muoversi e che cosa può fare
 * adesso chi guarda (con un solo pulsante principale). Se tocca a un altro, dice a chi e che cosa si può fare intanto.
 */
export function useSystemPlan({ system, canAnswer, onAnswer, onShowMissing }: Args): SystemPlan {
  const systemId = system.id;
  const voc = useVocabulary();
  const me = useMe();
  const openFacts = system.profile.openFacts;
  const wf = useSystemWorkflow(systemId);
  const chain = useComplianceChain(systemId);
  const todo = useTasks('todo');
  const myTasks: TaskListItem[] = (todo.data ?? []).filter((x) => x.systemId === systemId);
  const primary = myTasks.find((x) => x.kind === 'decision') ?? myTasks.find((x) => x.kind === 'action') ?? myTasks.find((x) => x.kind === 'review');
  const detail = useTask(primary?.id);
  const controls = useSystemControls(systemId, !!detail.data?.controlId);
  const [uploadOpen, setUploadOpen] = useState(false);

  const c = chain.data;
  const uploader = canUpload(me.data?.role);
  const mineRows = (c?.rows ?? []).filter((r) => {
    const k = missingKind(r);
    if (k === 'question') return canAnswer;
    if (k === 'upload' || k === 'renew') return uploader && samePerson(r.control?.ownerName, me.data?.name);
    return false;
  });

  const base: SystemPlan = { loading: false, tone: 'calm', actor: { who: 'none', label: t('Niente da fare adesso') }, lines: [], action: null, proofs: null, path: null, mine: mineRows };
  if (wf.isPending || chain.isPending || todo.isPending) {
    return { ...base, loading: true, actor: { who: 'none', label: t('Calcolo del prossimo passo…') } };
  }

  const workflow = wf.data;
  const myTaskIds = new Set(myTasks.map((x) => x.id));
  const othersBlockers = (workflow?.blockers ?? []).filter((b) => !b.taskId || !myTaskIds.has(b.taskId));
  const next = workflow ? currentStepOf(workflow).next : null;
  const afterThat = next
    ? t('Quando sarà fatto, il percorso potrà passare a «{label}»: {purpose}.', { label: next.label, purpose: STEP_PURPOSE[next.key ?? ''] ?? t('il passo successivo') })
    : workflow
      ? t('Quando sarà fatto, il percorso potrà chiudersi.')
      : null;
  // «che cosa succede dopo» del percorso vale solo per le attività che lo tengono fermo
  const blocksPath = (taskId: string | undefined) => !!taskId && (workflow?.blockers ?? []).some((b) => b.taskId === taskId);

  let tone: Tone;
  let actor: Actor;
  const lines: string[] = [];
  let action: ReactNode = null;

  // Solo i fatti a cui si risponde dalle domande sull'impiego; quelli di classificazione li stabilisce Compliance.
  const answerable = openFacts.filter((k) => system.profile.facts.some((f) => f.key === k && (f.editable || k === 'system.aiActRoles')));
  const classificationOpen = openFacts.some((k) => k.startsWith('classification.'));
  const firstQ = answerable.length ? voc.factText(answerable[0]) : null;
  const answerFirst = !!firstQ && canAnswer && primary?.kind !== 'decision';

  if (answerFirst && firstQ) {
    tone = 'you';
    const n = answerable.length;
    actor = { who: 'you', does: tp('rispondere a una domanda sull’impiego|rispondere a {count} domande sull’impiego', n) };
    lines.push(`${firstQ.question}${n === 2 ? t(' (e un’altra)') : n > 2 ? t(' (e altre {n})', { n: n - 1 }) : ''}`);
    let why = (c?.summary.undetermined ?? 0) === 1
      ? t('Senza questa risposta non sappiamo se vale un obbligo. Chi lo sa di solito: {who}. Se non lo sai ancora, puoi lasciarlo in sospeso.', { who: firstQ.askWho })
      : t('Senza questa risposta non sappiamo se valgono {n} obblighi. Chi lo sa di solito: {who}. Se non lo sai ancora, puoi lasciarlo in sospeso.', { n: c?.summary.undetermined ?? t('alcuni'), who: firstQ.askWho });
    if (primary) why += ` ${t('È collegata all’attività «{title}».', { title: plainTask(primary.title) })}`;
    lines.push(why);
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={onAnswer}>
        {t('Rispondi alle domande')}
      </button>
    );
  } else if (primary) {
    tone = 'you';
    const d = detail.data;
    const due = dueText(primary.dueDate);
    if (primary.kind === 'decision' && primary.category === 'profile_declaration') {
      actor = { who: 'you', does: t('confermare o respingere una dichiarazione') };
      lines.push(`${t('{name} ha dichiarato qualcosa che riduce o rinvia degli obblighi', { name: primary.requestedByName ?? t('Un collega') })}${due}.`);
      lines.push(t('Finché non decidi valgono le risposte e gli obblighi di prima. Puoi confermarla o respingerla, motivando.'));
      action = (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${primary.id}`}>
          {tc('revisione', 'Apri la verifica')}
        </Link>
      );
    } else if (primary.kind === 'decision' && primary.category === 'pilot_expired') {
      actor = { who: 'you', does: t('decidere se metterlo in uso o ritirarlo, perché la sperimentazione è finita') };
      lines.push(t('Per metterlo in uso si segue il percorso completo di attivazione. Intanto l’impiego è sospeso.'));
      action = (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${primary.id}`}>
          {t('Apri la decisione')}
        </Link>
      );
    } else if (primary.kind === 'decision') {
      actor = { who: 'you', does: `${lowerFirst(plainTask(d?.summaryTitle ?? primary.summaryTitle ?? primary.title))}${due}` };
      const unmet = d?.conditions.filter((x) => !x.satisfied) ?? [];
      const hard = unmet.filter((x) => !x.waivable);
      if (hard.length) lines.push(t('Prima di poter approvare serve: {list}.', { list: hard.map((x) => lowerFirst(x.label)).join(', ') }));
      else if (unmet.length) lines.push(t('Manca ancora: {list}. Puoi decidere subito approvando con condizioni, oppure aspettare.', { list: unmet.map((x) => lowerFirst(x.label)).join(', ') }));
      const waitingOn = othersBlockers.find((b) => b.ownerName);
      if (waitingOn) lines.push(`${t('Intanto {name} deve {what}', { name: waitingOn.ownerName, what: lowerFirst(waitingOn.title) })}${dueText(waitingOn.dueDate)}.`);
      action = (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${primary.id}`}>
          {t('Apri la decisione')}
        </Link>
      );
    } else if (primary.kind === 'review') {
      actor = { who: 'you', does: `${lowerFirst(plainTask(primary.title))}${due}` };
      lines.push(t('Controlla il documento e approvalo o respingilo: finché non lo fai la prova resta «in verifica».'));
      action = (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${primary.id}`}>
          {tc('revisione', 'Apri la verifica')}
        </Link>
      );
    } else {
      const control = d?.controlId ? controls.data?.find((x) => x.id === d.controlId) : undefined;
      actor = { who: 'you', does: `${lowerFirst(plainTask(primary.title)).replace(/:\s+/g, ' — ')}${due}` };
      const summary = plainTask(primary.summary);
      if (control) lines.push(t('Serve il documento per «{title}».', { title: control.title }));
      else if (summary.length > 30) lines.push(`${summary.replace(/\.$/, '')}.`);
      if (control) lines.push(t('Dopo il caricamento una seconda persona lo approva; poi il percorso può proseguire.'));
      else if (blocksPath(primary.id) && afterThat) lines.push(afterThat);
      action = control ? (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => setUploadOpen(true)}>
          {t('Carica il documento')}
        </button>
      ) : (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${primary.id}`}>
          {t('Apri l’attività')}
        </Link>
      );
      if (uploadOpen && control) {
        action = (
          <>
            {action}
            <UploadEvidenceDialog systemId={systemId} control={control} onClose={() => setUploadOpen(false)} />
          </>
        );
      }
    }
  } else if (system.pendingDeclaration) {
    const pd = system.pendingDeclaration;
    tone = 'waiting';
    const declaredByMe = !!me.data && pd.declaredBy === me.data.id;
    actor = {
      who: 'other',
      name: pd.confirmerName ?? 'Compliance',
      does: declaredByMe ? t('confermare la tua dichiarazione') : t('confermare la dichiarazione di {name}', { name: pd.declaredByName ?? t('un collega') }),
      meanwhile: t('niente da fare per te. Finché non conferma valgono le risposte e gli obblighi di prima; i dettagli sono qui sotto.'),
    };
    lines.push(declaredByMe ? t('Hai dichiarato qualcosa che riduce o rinvia degli obblighi: vale solo dopo la conferma.') : t('{name} ha dichiarato qualcosa che riduce o rinvia degli obblighi: vale solo dopo la conferma.', { name: pd.declaredByName ?? t('Un collega') }));
  } else if (othersBlockers.length > 0) {
    tone = 'waiting';
    const b = othersBlockers[0];
    const due = dueText(b.dueDate);
    actor = b.ownerName
      ? { who: 'other', name: b.ownerName, does: `${lowerFirst(b.title)}${due}`, meanwhile: t('niente da fare per te: quando avrà finito, il percorso va avanti da solo.') }
      : { who: 'none', label: t('In attesa: nessuno è ancora incaricato'), meanwhile: t('qualcuno deve {what}: l’attività la assegna il CAIO o Compliance.', { what: `${lowerFirst(b.title)}${due}` }) };
    if (othersBlockers.length === 2) lines.push(t('C’è anche un’altra cosa in sospeso: la trovi nel riepilogo.'));
    else if (othersBlockers.length > 2) lines.push(t('Ci sono anche altre {n} cose in sospeso: le trovi nel riepilogo.', { n: othersBlockers.length - 1 }));
    if (afterThat) lines.push(afterThat);
  } else if (firstQ) {
    tone = 'waiting';
    actor = {
      who: 'other',
      name: system.ownerName ? t('{name} (responsabile dell’impiego) o Compliance', { name: system.ownerName }) : t('il responsabile dell’impiego o Compliance'),
      does: t('rispondere a una domanda sull’impiego'),
      meanwhile: t('niente da fare per te.'),
    };
    lines.push(t('Serve sapere: {question} Chi lo sa di solito: {who}. Finché manca, alcuni obblighi restano da chiarire.', { question: lowerFirst(firstQ.question), who: firstQ.askWho }));
  } else if (classificationOpen) {
    tone = 'waiting';
    actor = { who: 'other', name: 'Compliance', does: t('stabilire quanto è rischioso l’impiego per la legge (categoria AI Act)'), meanwhile: t('niente da fare per te. Intanto valgono gli obblighi del caso più prudente.') };
    lines.push(t('Finché la categoria manca, molti obblighi restano da chiarire.'));
  } else if (c && c.summary.broken > 0) {
    tone = 'fix';
    const n = c.summary.broken;
    const what = tp('mancano i documenti per {count} obbligo|mancano i documenti per {count} obblighi', n);
    const uploads = mineRows.filter((r) => missingKind(r) === 'upload' || missingKind(r) === 'renew');
    if (uploads.length > 0) {
      actor = { who: 'you', does: tp('caricare un documento|caricare {count} documenti', uploads.length) };
      lines.push(t('Su questo impiego {what}. Dopo il caricamento una seconda persona li approva.', { what }));
    } else {
      const owners = [...new Set((c.rows ?? []).filter((r) => r.status === 'broken' && r.control?.ownerName).map((r) => r.control!.ownerName!))];
      actor = owners.length
        ? { who: 'other', name: owners.length === 1 ? owners[0] : t('{name} e altri', { name: owners[0] }), does: t('caricare i documenti che mancano'), meanwhile: t('niente da fare per te. Nell’elenco «Che cosa manca» vedi chi prepara ciascun documento.') }
        : { who: 'other', name: 'Compliance', does: t('stabilire chi prepara i documenti che mancano'), meanwhile: t('niente da fare per te.') };
      lines.push(t('Su questo impiego {what}.', { what }));
    }
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={onShowMissing}>
        {t('Vedi che cosa manca')}
      </button>
    );
  } else {
    tone = 'calm';
    actor = { who: 'none', label: t('Tutto in regola: niente da fare adesso') };
    lines.push(nextDeadline(c));
  }

  return { ...base, tone, actor, lines, action, proofs: proofSentence(c), path: workflowSentence(workflow, c) };
}
