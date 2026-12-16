import { ApiError, assignmentErrorText, errorMessage } from '../../api/client';
import type { AuditAction, AuditNextStep } from '../../api/assurance';
import type { NextTone } from '../../components/NextStepBox';

import { t } from '../../i18n';
/** Dove porta l'azione principale; null = si fa qui (pulsante o modulo nella pagina). */
export function auditHref(a: AuditAction | null): string | null {
  if (!a) return null;
  switch (a.kind) {
    case 'open_plan':
    case 'set_resources':
    case 'propose_plan':
    case 'start_engagement':
    case 'refresh_perimeter':
      return a.planId ? `/verifiche/piano/${a.planId}` : null;
    case 'open_decision':
    case 'open_task':
      return a.taskId ? `/attivita/${a.taskId}` : null;
    case 'open_engagement':
    case 'open_step':
    case 'assess_independence':
    case 'exclude_member':
    // audit-0.5.0: l'annullamento si decide nella pagina della verifica (con conferma e motivazione)
    case 'cancel_engagement':
      return a.engagementId ? `/verifiche/incarichi/${a.engagementId}` : null;
    case 'open_finding':
    case 'decide_finding':
    case 'review_pertinence':
      return a.findingId ? `/verifiche/rilievi/${a.findingId}` : null;
    case 'open_action':
      return a.actionId ? `/azioni/${a.actionId}` : null;
    case 'open_involvement':
      return a.involvementId ? `/verifiche/coinvolgimenti?coinvolgimento=${encodeURIComponent(a.involvementId)}` : '/verifiche/coinvolgimenti';
    default:
      return null;
  }
}

export function toneOf(ns: AuditNextStep): NextTone {
  if (ns.primaryAction) return 'you';
  if (/oltre il termine|Non puoi|Manca chi|^Sospesa|past the deadline|You cannot|nobody to lead|^Suspended/i.test(ns.heading)) return 'fix';
  if (/^(Verifica annullata|Audit cancelled)/.test(ns.heading)) return 'calm';
  if (/^(Verifica chiusa|Chiuso|Piano .* approvato|Niente da fare|Non pertinente|Rischio accettato|Ogni rilievo|Audit closed|Closed|Plan .* approved|Nothing to do|Not relevant|Risk accepted|Every finding)/.test(ns.heading)) return 'calm';
  return 'waiting';
}

export const GRADE_OPTIONS = [
  { value: 'major_nc', label: t('Non conformità grave'), note: t('azione entro 30 giorni') },
  { value: 'nc', label: t('Non conformità'), note: t('entro 60 giorni') },
  { value: 'observation', label: t('Osservazione'), note: t('entro 180 giorni') },
  { value: 'improvement', label: t('Opportunità di miglioramento'), note: t('azione entro 365 giorni') },
] as const;
export const OUTCOME_OPTIONS = [
  { value: 'met', label: t('Soddisfatto') },
  { value: 'not_met', label: t('Non soddisfatto') },
  { value: 'not_assessable', label: t('Non valutabile') },
] as const;
export const JUDGEMENT_OPTIONS = [
  { value: 'effective', label: t('Effettiva') },
  { value: 'effective_with_findings', label: t('Effettiva, con rilievi') },
  { value: 'not_effective', label: t('Non effettiva'), note: t('il punto torna da riesaminare') },
] as const;
export const STRATA = [
  { key: 'ordinary', label: t('Casi ordinari'), rule: t('Estratti a caso dal periodo') },
  { key: 'edge', label: t('Casi vicini alla soglia'), rule: t('I più vicini alla soglia di decisione') },
  { key: 'complaint', label: t('Casi con un reclamo'), rule: t('Tutti i casi con un reclamo nel periodo') },
] as const;
export const TECHNIQUES = [
  { key: 'document_review', label: t('Esame dei documenti') },
  { key: 'interview', label: t('Colloqui') },
  { key: 'real_case_test', label: t('Prova su casi reali') },
  { key: 'observation', label: t('Osservazione sul campo') },
] as const;
export const QUARTERS = ['q1', 'q2', 'q3', 'q4'] as const;
export const quarterText = (q: string | null) => (q ? t('{n}° trimestre', { n: q.slice(1) }) : t('da collocare'));

const UNMET_TEXT: Record<string, string> = {
  resources: t('indica le giornate disponibili'),
  overrides_motivated: t('motiva ogni spostamento rispetto all’ordine calcolato'),
  declarations: t('manca una dichiarazione di indipendenza'),
  data_title: t('il titolo di accesso ai dati deve essere anteriore al lavoro sul campo'),
  criteria_communicated: t('comunica i criteri al responsabile'),
  sample: t('definisci il campione'),
  techniques: t('scegli almeno una tecnica oltre l’esame dei documenti'),
  criteria_assessed: t('ogni criterio deve avere un esito con le prove'),
  findings_complete: t('completa ogni rilievo (fatto, prova, grado, criterio di chiusura)'),
  unmet_have_findings: t('ogni criterio non soddisfatto ha bisogno di un rilievo'),
  judgement: t('scegli il giudizio sull’effettività'),
  findings_decided: t('ogni rilievo deve avere una decisione'),
};

export const RELOADED = t('Ho ricaricato i dati: controlla e, se serve, riprova.');

/** Codici con cui il server dice «qualcun altro ha appena scritto»: dopo l'errore si rileggono i dati (T-187). */
export function isStaleConflict(err: unknown) {
  return err instanceof ApiError && err.status === 409;
}

const ROLE_WORD: Record<string, string> = { board: t('organo di vertice'), caio: 'CAIO' };
function acceptorsText(v: unknown): string {
  const list = (Array.isArray(v) ? v : []).filter((x): x is { name?: unknown; role?: unknown } => typeof x === 'object' && x !== null);
  const names = list.map((x) => (typeof x.name === 'string' ? x.name : '')).filter(Boolean);
  if (!names.length) return '';
  const role = typeof list[0].role === 'string' ? ROLE_WORD[list[0].role] : undefined;
  return `${names.join(', ')}${role ? ` (${role})` : ''}`;
}

/** Errori del server in parole semplici, con il motivo vero quando c'è. */
export function auditError(err: unknown): string {
  const assign = assignmentErrorText(err);
  if (assign) return assign;
  if (err instanceof ApiError) {
    // audit-0.5.0 (T-193): annullamento solo per decisione, di chi non è parte verificata
    if (err.code === 'SEGREGATION_OF_DUTIES' && err.details.rule === 'SoD-AUD-8') {
      const who = acceptorsText(err.details.cancellers);
      return `${t('Non puoi annullare tu questa verifica: sei parte verificata o ne fai parte.')} ${who ? t('La può annullare {who}.', { who }) : t('Oggi non c’è nessuno che possa annullarla: resta sospesa finché non c’è un verificatore.')}`;
    }
    // audit-0.6.0 (T-198): invito alla squadra e rimozione motivata
    if (err.code === 'NO_INVITATION') return `${t('Non hai più un invito in sospeso in questa verifica: forse hai già risposto, o chi conduce ti ha tolto dalla squadra.')} ${RELOADED}`;
    if (err.code === 'INVITATION_EXPIRED') return t('Il lavoro sul campo è già partito: l’invito non si rifiuta più. Se non puoi far parte della squadra, chiedi al CAIO (o al vertice) di toglierti, con una motivazione.');
    if (err.code === 'SEGREGATION_OF_DUTIES' && err.details.rule === 'SoD-AUD-9') {
      const who = acceptorsText(err.details.deciders ?? err.details.cancellers);
      return `${t('Non puoi togliere tu persone dalla squadra: lo fa un CAIO senza legami con la verifica, altrimenti il vertice.')}${who ? ` ${t('Oggi può farlo {who}.', { who })}` : ''}`;
    }
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'rationale' && /squadra/i.test(err.message)) return t('Scrivi perché togli la persona dalla squadra, in almeno 20 caratteri: la motivazione resta nella storia.');
    if (err.code === 'ENGAGEMENT_CLOSED') return `${t('La verifica è già chiusa o annullata: non c’è più niente da annullare.')} ${RELOADED}`;
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'rationale' && /annullament/i.test(err.message)) return t('Scrivi perché la verifica non serve più, in almeno 20 caratteri: la motivazione resta nella storia.');
    // audit-0.5.0 (T-192): contestazione di un conflitto
    if (err.code === 'ALREADY_CONTESTED') return `${t('Hai già contestato questo conflitto: la contestazione è una sola e non si riscrive.')} ${RELOADED}`;
    if (err.code === 'NOT_CONTESTABLE') return t('Il ruolo di CAIO è una regola, non un fatto da correggere: non si contesta.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'conflictKey') return `${t('Questo conflitto non risulta più a tuo carico: forse è cambiato nel frattempo.')} ${RELOADED}`;
    if (err.code === 'GATE_NOT_SATISFIED' && Array.isArray(err.details.unmet)) {
      const parts = (err.details.unmet as { key?: string; label?: string; detail?: string | null }[]).map((u) => (u.detail ? `${UNMET_TEXT[u.key ?? ''] ?? u.label} (${u.detail})` : UNMET_TEXT[u.key ?? ''] ?? u.label ?? ''));
      return t('Non ancora: {list}.', { list: parts.join('; ') });
    }
    if (err.code === 'INDEPENDENCE_CONFLICT') return err.message || t('Questa persona non è indipendente da questo impiego.');
    // audit-0.3.0: accettazione del rischio riservata a chi non ne risponde (T-185, SoD-AUD-4)
    if (err.details.rule === 'SoD-AUD-4' && (err.code === 'SEGREGATION_OF_DUTIES' || err.code === 'FORBIDDEN')) {
      const who = acceptorsText(err.details.acceptors);
      return who
        ? t('Non puoi accettare tu il rischio su questo rilievo: lo può fare {who}. Tu puoi decidere la correzione o proporre la non pertinenza.', { who })
        : err.message || t('Non puoi accettare tu il rischio su questo rilievo.');
    }
    if (err.code === 'RISK_ACCEPTANCE_UNAVAILABLE') return t('Su questo rilievo nessuno può accettare il rischio (chi governa il programma ne risponde o ha deciso, e non c’è un organo di vertice). Restano due strade: decidere la correzione oppure proporre la non pertinenza.');
    // audit-0.4.0 (T-189): coinvolgimenti a due persone
    if (err.code === 'SEGREGATION_OF_DUTIES' && err.details.rule === 'SoD-AUD-5') {
      const who = acceptorsText(err.details.confirmers);
      if (/^Chi risponde dell/.test(err.message)) return who ? t('Non puoi farlo tu su questo impiego: ne rispondi, o sei tra le persone verificate in una verifica aperta o pianificata, e chi è verificato non sceglie chi lo verifica. Chiedi al CAIO o a Compliance; decide poi {who}.', { who }) : t('Non puoi farlo tu su questo impiego: ne rispondi, o sei tra le persone verificate in una verifica aperta o pianificata, e chi è verificato non sceglie chi lo verifica. Chiedi al CAIO o a Compliance.');
      if (who) return t('Non decidi tu su questo coinvolgimento: lo conferma o lo respinge {who}. Tu non devi fare nulla.', { who });
      return err.message ? `${err.message.replace(/\.$/, '')}.` : t('Non puoi farlo tu: decide una seconda persona.');
    }
    if (err.code === 'INVOLVEMENT_PENDING_LIMIT') return `${(err.message || t('Ci sono già 10 proposte o revoche in attesa di conferma')).replace(/\.$/, '')}. ${t('Quando una seconda persona avrà deciso potrai proporne altre.')}`;
    if (err.code === 'REVOCATION_PENDING') return `${t('La revoca di questo coinvolgimento è già chiesta: aspetta che una seconda persona la confermi o la respinga.')} ${RELOADED}`;
    if (err.code === 'INVOLVEMENT_NOT_CONFIRMED') return `${t('Questo coinvolgimento è solo proposto e non conta ancora: non si revoca, si conferma o si respinge.')} ${RELOADED}`;
    if (err.code === 'INVOLVEMENT_REJECTED') return `${t('Questo coinvolgimento è stato respinto e non conta: non c’è niente da revocare.')} ${RELOADED}`;
    if (err.code === 'NOTHING_TO_DECIDE') return `${t('Su questo coinvolgimento non c’è più niente da decidere: qualcun altro ha già deciso.')} ${RELOADED}`;
    if (err.code === 'ALREADY_NOTED') return `${t('Hai già registrato la tua osservazione su questo coinvolgimento: se ne aggiunge una sola.')} ${RELOADED}`;
    if (err.code === 'SEGREGATION_OF_DUTIES' && err.details.rule === 'SoD-AUD-1') return err.message ? `${err.message.replace(/\.$/, '')}.` : t('Non puoi farlo tu: riguarda te o una verifica in cui sei coinvolto.');
    if (err.code === 'SEGREGATION_OF_DUTIES') {
      if (err.details.rule === 'SoD-AUD-3') return t('Non puoi decidere tu su questo rilievo: chi verifica (un auditor o chi è nella squadra della verifica) non decide sui propri rilievi. Decide il responsabile dell’impiego, oppure il CAIO.');
      if (err.details.rule === 'SoD-AUD-2') return t('Non puoi approvare il piano che hai proposto: lo approva il vertice, oppure il CAIO se non c’è un vertice.');
      return err.message || t('Non puoi farlo tu: separazione dei compiti.');
    }
    if (err.code === 'LEGAL_BREACH_NOT_ACCEPTABLE') return t('Si può accettare un rischio, non un inadempimento: questo rilievo riguarda un obbligo di legge. Puoi correggerlo o spiegare perché non è pertinente.');
    if (err.code === 'CRITERIA_COMMUNICATED') return t('I criteri sono già stati comunicati: non si cambiano più. La pagina è stata aggiornata.');
    if (err.code === 'CRITERION_NOT_DECLARED') return t('Un rilievo si apre solo su un criterio dichiarato.');
    if (err.code === 'FINDING_STATE_CHANGED') return t('Il rilievo è cambiato nel frattempo: la pagina è stata aggiornata.');
    if (err.code === 'FINDING_ISSUED') return t('Il rapporto è già emesso: un suo rilievo non si ritira più, si decide. La pagina è stata aggiornata.');
    if (err.code === 'ALREADY_DECLARED') return t('Hai già dichiarato la tua indipendenza per questa verifica: la pagina è stata aggiornata.');
    if (err.code === 'STEP_LOCKED') return t('Nel frattempo la verifica è passata a un altro passo: la pagina è stata aggiornata.');
    if (err.code === 'MODULE_INACTIVE') return t('Il presidio Verifiche indipendenti non è attivo per la tua organizzazione.');
    // audit-0.2.0 (V.14): limiti, origini chiuse, persone mancanti, file
    if (err.code === 'TEAM_LIMIT') return t('La squadra è al completo: al massimo 10 persone oltre a chi conduce. Per aggiungerne una nuova serve una verifica separata.');
    if (err.code === 'REQUEST_LIMIT') return t('Ci sono già 50 richieste di prove aperte su questa verifica: aspetta che qualcuna sia evasa prima di chiederne altre.');
    if (err.code === 'FINDING_LIMIT') return t('Questa verifica ha già 100 rilievi, il massimo: raggruppa i fatti simili in un rilievo solo.');
    if (err.code === 'ORIGIN_CLOSED') return t('La verifica anticipata chiesta dalla sorveglianza non è più da fare (è già stata eseguita o chiusa): non serve avviarla. La pagina è stata aggiornata.');
    if (err.code === 'NO_APPROVER') return t('Non c’è nessuno che possa approvare il piano: serve un componente del vertice o un CAIO diverso da chi propone. Chiedi all’amministratore di aggiungerlo, poi riprova.');
    if (err.code === 'NO_REVIEWER') return t('Non c’è un auditor attivo che possa valutare la non pertinenza. Chiedi all’amministratore di aggiungerne uno, oppure decidi un’azione o lascia decidere al CAIO.');
    if (err.code === 'NO_SYSTEM_OWNER') return err.message || t('L’impiego non ha un responsabile attivo: indicane uno nella scheda dell’impiego, poi riprova.');
    if (err.code === 'DECIDE_FROM_FINDING') return t('Questa azione nasce da un rilievo di una verifica indipendente: il rischio si accetta dalla pagina del rilievo, con la decisione sul rilievo.');
    if (err.code === 'UPLOAD_QUOTA_EXCEEDED') {
      return err.details.scope === 'tenant'
        ? t('L’organizzazione ha esaurito lo spazio per i documenti delle verifiche: il documento non è stato caricato. Chiedi all’amministratore della piattaforma.')
        : t('Hai caricato troppi documenti nelle ultime 24 ore (al massimo 30 file e 200 MB): questo non è stato caricato. Riprova domani, oppure chiedi a un collega della squadra di caricarlo.');
    }
    if (err.code === 'UNSUPPORTED_FILE_TYPE' || err.status === 415) return t('Questo tipo di file non è ammesso: carica un PDF, DOCX, XLSX, PNG, JPEG, TXT o CSV.');
    if (err.code === 'FILE_TOO_LARGE' || err.status === 413) return t('Il file è troppo grande: dividilo o comprimilo, poi riprova.');
    // audit-0.3.0: valutazione dei legami, coinvolgimenti, perimetro, prove nuove, scritture concorrenti
    if (err.code === 'ALREADY_ASSESSED') return `${t('Qualcun altro ha appena valutato questa dichiarazione: la valutazione non si riscrive.')} ${RELOADED}`;
    if (err.code === 'NOT_ADMISSIBLE') return t('Questa persona non si può ammettere: ha un conflitto nel registro dei coinvolgimenti, che non si supera. Si può solo escluderla dalla squadra.');
    if (err.code === 'ALREADY_REVOKED') return `${t('Questo coinvolgimento è già stato revocato.')} ${RELOADED}`;
    if (err.code === 'PLAN_NOT_DRAFT') return `${t('Il piano non è più in bozza: il perimetro non si aggiorna più. Gli impieghi nuovi entrano nel piano dell’anno dopo o in una verifica su richiesta.')} ${RELOADED}`;
    if (err.code === 'POLICY_CHANGED') return t('I pesi della priorità sono cambiati da quando il piano è stato generato: il perimetro non si può aggiornare, il piano va generato di nuovo.');
    if (err.code === 'PROOF_REQUIRED') return err.message ? `${err.message.replace(/\.$/, '')}.` : t('Allega una prova di quello che hai fatto, poi dichiara eseguita l’azione.');
    if (err.code === 'REPORT_ISSUED') return `${t('Qualcun altro ha appena emesso il rapporto: da qui la verifica non cambia più.')} ${RELOADED}`;
    if (err.code === 'CONFLICT' || err.code === 'ACTION_STATE_CHANGED') return `${t('Qualcun altro ha appena modificato questi dati.')} ${RELOADED}`;
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'otherLinks') return t('Descrivi gli altri legami in almeno 10 caratteri (che cosa, con chi, quando). Se non ne hai, rispondi «No».');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'safeguards') return t('Per ammettere la persona indica le salvaguardie (almeno 10 caratteri): per esempio che cosa non farà nella verifica.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'until') return t('Fino a quando: scegli una data da domani a 12 mesi da oggi.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'ownerId' && /fatto parte della verifica/i.test(err.message)) return t('Chi ha fatto parte della verifica non esegue la correzione del rilievo: scegli un’altra persona.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'ownerId') return t('Chi esegue l’azione non può essere un auditor né un componente del vertice: scegli il responsabile dell’impiego o un’altra persona.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'windowTo') return err.message ? `${err.message}.`.replace(/\.\.$/, '.') : t('Controlla la fine della finestra: al più un anno dopo l’inizio.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'year') return t('Il piano si prepara per l’anno in corso o per uno successivo.');
    if (err.code === 'FORBIDDEN' || err.code === 'VALIDATION_ERROR' || err.code === 'PLAN_EXISTS' || err.code === 'ENGAGEMENT_EXISTS' || err.code === 'PLAN_NOT_APPROVED') return err.message;
  }
  return errorMessage(err);
}

/** Massima durata della finestra del lavoro sul campo (V.14, punto 6): al più 366 giorni dopo l'inizio. */
export const MAX_WINDOW_DAYS = 366;

export const todayIso = () => new Date().toISOString().slice(0, 10);
export function plusDays(d: string, n: number) {
  return new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
