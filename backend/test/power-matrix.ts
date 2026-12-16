/**
 * Giri 26, 27 e 28 — tabella «chi dà potere a chi» (T-233…T-239 e atti mancanti). Unica fonte delle attese: la stampa in markdown
 * (`docs/sicurezza/09-chi-da-potere-a-chi.md`, rigenerabile con `npx tsx test/power-matrix-print.ts`) e il test
 * parametrico `test/giro26-matrix.test.ts` leggono le stesse celle.
 */

/** Come sono arrivate le credenziali della persona toccata. */
export const CRED = {
  R: 'collegamento tornato a un altro',
  EU: 'e-mail a indirizzo scelto da un altro',
  EC: 'e-mail a indirizzo confermato dalla persona',
  H: 'collegamento di consegna',
} as const;
export type Cred = keyof typeof CRED;
/** Credenziali «pulite»: nessun altro conosce la password (eccezione all'azzeramento). */
export const CLEAN: readonly Cred[] = ['EC', 'H'];

/** Chi è disponibile a confermare (amministratori attivi o membri del vertice, oltre a chi propone e alla persona). */
export const AVAIL = {
  N: 'nessuno',
  LP: 'solo persone legate a chi propone',
  LT: 'solo persone legate alla persona toccata',
  F: 'almeno una libera',
  W: 'qualcuno in attesa del collegamento',
  // giro 27: chi non è più attivo ma conta ancora (`recentSecondPerson`)
  R: 'nessuna attiva; una disattivata da meno di 90 giorni',
  RX: 'nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni)',
} as const;
export type Avail = keyof typeof AVAIL;

export type Outcome = 'applica' | 'in attesa' | 'rifiuta' | 'n/a';
/**
 * `code`: chi tiene il codice di attivazione (giro 27, consegna a conoscenza divisa); `alone`: che cosa ottiene UNA
 * persona sola in quella cella (la prova chiesta: mai proposta + conferma, mai l'account di un'altra persona).
 */
export type Cell = { outcome: Outcome; link: string; origins: string; note?: string; code?: string; alone?: string };

export const ACTS = {
  createOrdinary: 'creazione con ruolo ordinario',
  createGovernance: 'creazione con ruolo di governo',
  invite: 'invito (persona senza password)',
  reset: 'reimpostazione (persona con password)',
  promoteRole: 'promozione a ruolo di governo',
  adminFlag: 'flag di amministratore',
  reactivate: 'riattivazione di chi governa o amministra',
  qualifier: 'qualifica (DPO, legale, proprietà industriale)',
  handover: 'consegna delle credenziali azzerate (nuovo collegamento)',
  deciderMissing: 'completamento di «manca una persona ammessa»',
  // giro 27: atti che mancavano
  demoteRole: 'ritiro di un ruolo di governo',
  revokeAdmin: 'ritiro del flag di amministratore',
  disable: 'disattivazione di chi governa o amministra',
  mfaReset: 'azzeramento del secondo fattore di chi governa o amministra',
  emailChange: 'cambio dell’indirizzo e-mail',
  // giro 28
  inviteGovernance: 'nuovo collegamento per chi governa o amministra (con o senza password)',
  disableUnactivated: 'disattivazione di un seggio di governo mai attivato (persona creata che non ha mai impostato la password)',
  completeHandoverTask: 'completamento a mano dell’attività «Consegnare le credenziali»',
  proposerGone: 'conferma di una proposta fatta da chi è poi disattivato',
  // giro 30 (R28-3)
  proposerDisablePending: 'conferma di una proposta fatta da chi ha una richiesta di disattivazione in attesa',
} as const;
export type Act = keyof typeof ACTS;

const dirty = (c: Cred) => !CLEAN.includes(c);
const ALONE_TWO = 'nulla da sola: servono chi propone e una seconda persona diversa e non legata';
const ALONE_BLOCKED = 'nulla: la proposta resta ferma finché una seconda persona libera può confermare';
const ALONE_WAIT = 'sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro';
const ALONE_SPLIT = 'nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona)';
const blocked: Cell = { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: 'avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa', alone: ALONE_BLOCKED };
const recentBlocked = (a: Avail): Cell => ({
  ...blocked,
  note: a === 'R'
    ? 'la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone)'
    : 'chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console',
});
/** Celle «in attesa» per le colonne in cui nessuno può confermare. */
const notFree = (a: Avail): Cell => (a === 'R' || a === 'RX' ? recentBlocked(a) : blocked);

/** Esito atteso di una cella. `c` è ignorato dagli atti in cui le credenziali precedenti non contano (`credMatters`). */
export function expected(act: Act, c: Cred, a: Avail): Cell {
  switch (act) {
    case 'createOrdinary':
      return { outcome: 'applica', link: 'chi crea (con l’invio spento) o l’indirizzo scelto da chi crea', origins: 'create + invite di chi crea (con l’invio acceso: invite «email_unconfirmed»)', alone: 'crea una persona ORDINARIA di cui è origine: se poi la propone a un ruolo di governo, alla conferma le credenziali si azzerano' };
    case 'createGovernance':
    case 'invite':
    case 'reset': {
      const governance = act === 'createGovernance';
      if (!governance) return { outcome: 'applica', link: 'chi lo chiede (con l’invio spento) o l’indirizzo', origins: act === 'invite' ? 'invite di chi lo chiede' : 'credential_reset di chi lo chiede', note: 'persona con ruolo ordinario e senza credenziali azzerate; per chi governa vale la riga «creazione con ruolo di governo» (richiesta a due persone), per chi aspetta il collegamento la riga «consegna»', alone: 'ottiene l’account di una persona ORDINARIA (ne diventa origine per 12 mesi): nessun potere di governo' };
      if (a === 'LT') return { outcome: 'n/a', link: '—', origins: '—', note: 'la persona non esiste ancora: nessuno può esserle legato' };
      if (a === 'N') return { outcome: 'applica', link: 'chi propone, solo dopo l’attesa di 72 ore e se la persona non annulla', origins: 'create + appointment + recovery_after_wait di chi propone', note: 'periodo di attesa: davvero nessun’altra persona con titolo nell’organizzazione', alone: ALONE_WAIT };
      if (a === 'F') return { outcome: 'in attesa', link: 'chi conferma (lo consegna di persona)', code: 'chi propone (lo legge una volta); con indirizzo confermato e invio acceso, la casella della persona', origins: 'create di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone', note: 'giro 28 (T-236): stessa consegna a conoscenza divisa delle promozioni; se chi propone non è più attivo alla conferma, nessun collegamento e attività «Consegnare le credenziali»', alone: `${ALONE_TWO}; ${ALONE_SPLIT}` };
      return notFree(a);
    }
    case 'promoteRole':
    case 'adminFlag': {
      const kind = act === 'promoteRole' ? 'appointment' : 'admin_grant';
      if (a === 'N')
        return dirty(c)
          ? { outcome: 'applica', link: 'nessuno: credenziali azzerate, attività «Consegnare le credenziali»', origins: `${kind} di chi propone`, note: 'periodo di attesa', alone: ALONE_WAIT }
          : { outcome: 'applica', link: 'nessuno (credenziali invariate)', origins: `${kind} di chi propone`, note: 'periodo di attesa', alone: ALONE_WAIT };
      if (a === 'F')
        return dirty(c)
          ? { outcome: 'in attesa', link: 'chi conferma (credenziali azzerate alla conferma)', code: 'chi propone (lo legge una volta) o, con indirizzo confermato e invio acceso, la casella della persona', origins: `${kind} di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone`, alone: `${ALONE_TWO}; ${ALONE_SPLIT}` }
          : { outcome: 'in attesa', link: 'nessuno (credenziali invariate)', origins: `${kind} di chi propone`, alone: ALONE_TWO };
      return notFree(a);
    }
    case 'reactivate': {
      // giro 28 (T-237): proposta «enable» con le stesse regole di chi conferma della disattivazione (202)
      const creds = dirty(c) ? 'alla conferma credenziali azzerate e attività «Consegnare le credenziali» (poi riga «consegna»: due persone)' : 'nessuno (rientra con le SUE credenziali)';
      if (a === 'N') return { outcome: 'in attesa', link: creds, origins: 'nessuna nuova', note: 'attesa di 72 ore senza nessun’altra persona con titolo, poi la libera chi propone; avviso urgente ai ruoli di governo', alone: ALONE_WAIT };
      if (a === 'F') return { outcome: 'in attesa', link: creds, origins: 'nessuna nuova', note: 'si applica alla conferma della persona libera; una disattivazione decisa in due non la annulla più una persona sola', alone: ALONE_TWO };
      return notFree(a);
    }
    case 'qualifier':
      if (a !== 'F') return { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: '«manca una persona ammessa a decidere» (nessun vertice o CAIO libero)', alone: ALONE_BLOCKED };
      return dirty(c)
        ? { outcome: 'in attesa', link: 'nessuno: alla conferma credenziali azzerate, attività «Consegnare le credenziali» (poi riga «consegna»: due persone)', origins: 'nessuna nuova', note: 'decide la persona libera', alone: ALONE_TWO }
        : { outcome: 'in attesa', link: 'nessuno (credenziali invariate)', origins: 'nessuna nuova', note: 'decide la persona libera', alone: ALONE_TWO };
    case 'handover':
      if (a === 'F') return { outcome: 'in attesa', link: 'chi conferma la richiesta (seconda persona)', code: 'l’amministratore libero che l’ha chiesta (lo legge una volta)', origins: 'link_delivered (consegna) di chi conferma; link_delivered (codice) di chi chiede', note: 'giro 27: anche la consegna è in due persone (proposta «nuovo collegamento»); senza nessun’altra persona con titolo, attesa di 72 ore', alone: ALONE_SPLIT };
      // giro 28 (T-239): chi è legato riceve 409 SOLO se esiste un amministratore libero (la risposta lo nomina); se non
      // esiste, la richiesta in due persone la può fare anche chi è legato (tiene solo il codice): la persona non resta
      // mai senza strada
      if (a === 'W') return { outcome: 'n/a', link: 'nessuno', origins: 'nessuna', note: 'chi aspetta il collegamento non entra: non può chiedere nulla' };
      if (a === 'R' || a === 'RX') return { outcome: 'n/a', link: '—', origins: '—', note: 'la colonna riguarda chi conferma una nomina: per la consegna conta chi la chiede (righe sopra)' };
      if (a === 'N') return { outcome: 'in attesa', link: 'chi chiede, solo dopo l’attesa di 72 ore (nessun’altra persona con titolo nell’organizzazione), senza codice', origins: 'recovery_after_wait di chi chiede', note: 'chi chiede è legato, ma non c’è nessun amministratore libero: richiesta in due persone; con nessun’altra persona con titolo vale la liberazione dopo l’attesa (dichiarata)', alone: ALONE_WAIT };
      return { ...notFree(a), note: 'chi chiede è legato e non c’è un amministratore libero: richiesta in due persone (codice a chi chiede); resta in attesa finché una seconda persona libera può confermare. Se un amministratore libero c’è: 409 HANDOVER_LINK_NOT_YOURS con il suo nome' };
    case 'deciderMissing':
      if (a === 'F') return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: 'la decisione va alla persona libera; chi completa diventa parte', alone: 'completa l’attività, ma non decide: decide la persona libera' };
      if (a === 'R' || a === 'RX') return { outcome: 'n/a', link: '—', origins: '—', note: 'decide un CAIO o il vertice attivo: chi è disattivato non decide' };
      return { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: '200 e attività «manca» nuova, mai a chi completa', alone: 'completa l’attività, ma non decide' };
    case 'demoteRole':
    case 'revokeAdmin': {
      // la persona toccata nella prova: Compliance (ritiro del ruolo) oppure amministratrice (ritiro del flag)
      if (a === 'N')
        return act === 'demoteRole'
          ? { outcome: 'applica', link: 'nessuno', origins: 'nessuna (il ritiro non dà potere)', note: 'periodo di attesa; se la persona è lei stessa una seconda persona (vertice, amministratrice) resta in attesa', alone: ALONE_WAIT }
          : { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: 'la persona toccata è l’unica altra amministratrice: non conferma ciò che la riguarda e non si toglie da sola (T-217)', alone: ALONE_BLOCKED };
      if (a === 'F') return { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: 'si applica alla conferma della persona libera', alone: ALONE_TWO };
      return notFree(a);
    }
    case 'disable':
      if (a === 'N') return { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: 'sessioni della persona chiuse SUBITO (emergenza); disattivazione dopo 72 ore se la persona non annulla, liberata da chi propone; chi l’ha fatta non riapre più la modalità senza seconda persona (colonna «disattivata da chi propone»)', alone: 'chiude solo le sessioni (la persona rientra con le sue credenziali); la disattivazione dopo l’attesa, annullabile dalla persona' };
      if (a === 'F') return { outcome: 'in attesa', link: 'nessuno', origins: 'nessuna', note: 'sessioni chiuse subito (solo alla prima richiesta delle 24 ore per quella persona; tetto: 5 richieste non confermate per persona e 10 per chi chiede in 24 ore, poi 429 DISABLE_REQUEST_LIMIT); disattivazione alla conferma della persona libera', alone: 'chiude solo le sessioni, una volta ogni 24 ore per persona' };
      return { ...notFree(a), note: `sessioni chiuse subito; ${notFree(a).note}`, alone: 'chiude solo le sessioni' };
    case 'mfaReset':
      if (a === 'N') return { outcome: 'in attesa', link: 'nessuno', origins: 'mfa_reset di chi propone (alla liberazione)', note: 'attesa di 72 ore, la persona può annullare; poi la libera chi propone', alone: 'azzera il secondo fattore dopo l’attesa, ma la password resta della persona: nessun accesso' };
      if (a === 'F') return { outcome: 'in attesa', link: 'nessuno', origins: 'mfa_reset di chi propone', note: 'alla conferma della persona libera', alone: ALONE_TWO };
      return notFree(a);
    case 'inviteGovernance': {
      if (a === 'F') return { outcome: 'in attesa', link: 'chi conferma (lo consegna di persona)', code: 'chi chiede (lo legge una volta); con indirizzo confermato e invio acceso, la casella della persona', origins: 'link_delivered (consegna) di chi conferma; link_delivered (codice) di chi chiede', note: 'giro 28 (T-236): prima il collegamento andava a chi conferma senza codice', alone: ALONE_SPLIT };
      if (a === 'N') return { outcome: 'in attesa', link: 'chi chiede, solo dopo l’attesa di 72 ore e se la persona non annulla, senza codice', origins: 'recovery_after_wait di chi chiede', note: 'unica persona con titolo nell’organizzazione; nel registro', alone: ALONE_WAIT };
      return notFree(a);
    }
    case 'disableUnactivated':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: 'subito (204), anche da una persona sola: il seggio non ha sessioni né decisioni da proteggere, deve sempre restare qualcuno che lo toglie (chi ne ha avuto il collegamento è legato). Riattivarlo richiede due persone (riga «riattivazione»). Nel registro: «seggio mai attivato»', alone: 'toglie un seggio che nessuno ha mai usato; non può rimetterlo da sola' };
    case 'completeHandoverTask':
      return { outcome: 'rifiuta', link: 'nessuno', origins: 'nessuna', note: '409 COMPLETE_FROM_OBJECT: l’attività si chiude da sola quando la persona imposta la password con collegamento e codice (o è sostituita da una consegna nuova); il testo dice come chiedere il collegamento', alone: 'nulla' };
    case 'proposerGone':
      return { outcome: 'rifiuta', link: 'nessuno', origins: 'nessuna', note: 'la proposta DECADE alla disattivazione di chi l’ha fatta (stato «cancelled», evento role.proposal_lapsed); una conferma arrivata comunque riceve 409 ROLE_PROPOSER_GONE', alone: 'nulla' };
    case 'proposerDisablePending':
      return { outcome: 'rifiuta', link: 'nessuno', origins: 'nessuna', note: 'giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso', alone: 'nulla' };
    case 'emailChange':
      return { outcome: 'n/a', link: '—', origins: '—', note: 'NESSUNA ROTTA: l’indirizzo di accesso non si cambia dall’applicazione (si crea un accesso nuovo); la conferma dell’indirizzo è POST /me/email/confirm (giro 26)' };
  }
}

/**
 * Giro 29 — MODALITÀ SPENTA (predefinita: «Governo rigoroso degli accessi» non acceso, `tenants.strict_access_governance
 * = false`). Un amministratore degli accessi agisce con effetto immediato; restano sempre: secondo fattore e
 * autenticazione recente, mai sul proprio account, almeno un amministratore attivo, separazione dei compiti nelle
 * decisioni di governo (policy.ts), isolamento fra organizzazioni, limiti di frequenza, registro e avvisi.
 * Le origini restano scritte (storia) ma non limitano chi decide né chi conferma; nessun azzeramento delle credenziali.
 * Una cella per atto: le credenziali precedenti e chi è disponibile a confermare non contano.
 */
export function expectedOff(act: Act): Cell {
  const IMMEDIATE = 'un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati';
  switch (act) {
    case 'createOrdinary':
      return { outcome: 'applica', link: 'chi crea (o per e-mail alla persona, se la posta è configurata)', origins: 'scritte come storia, non contano', note: '201 come oggi', alone: IMMEDIATE };
    case 'createGovernance':
      return { outcome: 'applica', link: 'chi crea (o per e-mail alla persona, se la posta è configurata), senza codice di attivazione', origins: 'scritte come storia, non contano', note: '201, persona attiva subito; nomina registrata (`via: direct`); avviso urgente agli altri amministratori e ai ruoli di governo', alone: IMMEDIATE };
    case 'invite':
    case 'reset':
      return { outcome: 'applica', link: 'chi lo chiede (o per e-mail alla persona)', origins: 'scritte come storia, non contano', note: '200 come oggi', alone: IMMEDIATE };
    case 'inviteGovernance':
      return { outcome: 'applica', link: 'chi lo chiede (o per e-mail alla persona), senza codice di attivazione', origins: 'scritte come storia, non contano', note: '200 con `link` (come per un ruolo ordinario); se la persona aspettava una consegna del governo rigoroso, la consegna si chiude quando imposta la password', alone: IMMEDIATE };
    case 'promoteRole':
      return { outcome: 'applica', link: 'nessuno (credenziali invariate: nessun azzeramento)', origins: 'scritte come storia, non contano', note: '200 `status: applied`; sessioni della persona chiuse (al rientro vale il nuovo ruolo); avviso urgente', alone: IMMEDIATE };
    case 'adminFlag':
      return { outcome: 'applica', link: 'nessuno (credenziali invariate)', origins: 'scritte come storia, non contano', note: '200 `status: applied`; avviso urgente agli altri amministratori e ai ruoli di governo', alone: IMMEDIATE };
    case 'reactivate':
      return { outcome: 'applica', link: 'nessuno (rientra con le sue credenziali)', origins: 'nessuna nuova', note: '204; mai sul proprio account; avviso urgente', alone: IMMEDIATE };
    case 'qualifier':
      return { outcome: 'in attesa', link: 'nessuno (credenziali invariate)', origins: 'nessuna nuova', note: 'è una DECISIONE di governo: separazione dei compiti invariata (decide un CAIO o il vertice diverso da chi chiede); le origini non escludono nessuno', alone: 'non decide la propria richiesta' };
    case 'handover':
      return { outcome: 'n/a', link: '—', origins: '—', note: 'nessun azzeramento, quindi nessuna consegna; chi aspettava una consegna del governo rigoroso riceve un collegamento normale (riga «nuovo collegamento»)' };
    case 'deciderMissing':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: 'resta per le DECISIONI di governo (nessun CAIO o vertice ammesso dalla separazione dei compiti); le origini non tolgono più nessuno, quindi capita meno; non nasce mai per gli atti sugli accessi', alone: 'completa l’attività, ma non decide' };
    case 'demoteRole':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: '200; resta l’avviso «ultimo membro del vertice / ultimo auditor» (409 LAST_OF_ROLE_WARNING senza `acknowledgeUncovered`) e il divieto di togliere l’ultimo CAIO', alone: IMMEDIATE };
    case 'revokeAdmin':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: '200; 409 LAST_ADMIN se è l’ultimo amministratore attivo; mai sul proprio account', alone: IMMEDIATE };
    case 'disable':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: '204: sessioni, dispositivi e collegamenti chiusi, incarichi riassegnati; nessun tetto del T-238; mai sul proprio account; avviso «ultimo del ruolo» come oggi', alone: IMMEDIATE };
    case 'mfaReset':
      return { outcome: 'applica', link: 'nessuno', origins: 'mfa_reset (storia)', note: '204; mai sul proprio account; avviso alla persona', alone: IMMEDIATE };
    case 'disableUnactivated':
      return { outcome: 'applica', link: 'nessuno', origins: 'nessuna', note: '204 (come ogni disattivazione in questa modalità)', alone: IMMEDIATE };
    case 'completeHandoverTask':
      return { outcome: 'n/a', link: '—', origins: '—', note: 'l’attività non nasce; quelle aperte quando si spegne il governo rigoroso si annullano (esito `strict_off`) e la persona riceve un collegamento normale' };
    case 'proposerGone':
    case 'proposerDisablePending':
      return { outcome: 'n/a', link: '—', origins: '—', note: 'nessuna proposta sugli accessi; quelle in attesa quando si spegne decadono (riga «spegnere»)' };
    case 'emailChange':
      return expected('emailChange', 'R', 'N');
  }
}

/** Giro 29: chi cambia l'opzione «Governo rigoroso degli accessi» (le due direzioni). */
export const SWITCH = {
  on: { outcome: 'applica' as Outcome, text: 'ACCENDERE: un amministratore degli accessi, con autenticazione recente; effetto immediato (200). Giro 30 (R28-2): alla riaccensione si REVOCANO i collegamenti aperti (invito, reimpostazione) di chi governa o amministra: chi non ha ancora impostato la password riparte da una consegna regolare (nuovo collegamento in due persone, con codice). L’evento `access.strict_enabled`, con il numero dei collegamenti revocati, lo scrive la funzione del database `agh_set_strict_access`; avviso agli altri amministratori e a tutti i ruoli di governo' },
  off: {
    outcome: 'in attesa' as Outcome,
    text: 'SPEGNERE: proposta (202) che conferma una seconda persona con le regole della modalità rigorosa (amministratore o vertice, libero, mai chi propone). Senza nessuno che possa confermare: attesa di 72 ore, poi la libera chi l’ha proposta (avviso urgente al gruppo di governo); se esiste una seconda persona ma è legata, resta in attesa. Giro 30 (R28-1): la riga di proposta nasce solo «in attesa» (il database rifiuta ogni altro stato e i campi di esito) e chi ha le credenziali dell’applicazione non può più aggiornarla: conferma, liberazione, respinta, annullo e scadenza passano dalla funzione del database `agh_access_mode_close`, che controlla chi decide (persona diversa da chi propone, attiva, amministratore o vertice della stessa organizzazione; la liberazione solo se chi propone è l’unica persona con titolo e l’attesa è stata fissata) e scrive l’evento nel registro; lo spegnimento vero lo fa la stessa funzione. Alla conferma: le proposte sugli accessi in attesa DECADONO (stato `cancelled`, motivo «Decaduta: governo rigoroso degli accessi spento», evento `role.proposal_lapsed`), le attività «Consegnare le credenziali» aperte si annullano (esito `strict_off`); nessuna proposta viene applicata',
  },
} as const;

/** Atti in cui conta come sono arrivate le credenziali della persona toccata. */
export const credMatters = (act: Act) => ['promoteRole', 'adminFlag', 'reactivate', 'qualifier'].includes(act);
/** Atti in cui conta chi è disponibile a confermare. */
export const availMatters = (act: Act) => !['createOrdinary', 'invite', 'reset', 'emailChange', 'disableUnactivated', 'completeHandoverTask', 'proposerGone'].includes(act);

export function markdown(): string {
  const out: string[] = [];
  const C = Object.keys(CRED) as Cred[];
  const A = Object.keys(AVAIL) as Avail[];
  for (const act of Object.keys(ACTS) as Act[]) {
    out.push(`### ${ACTS[act]}`, '');
    const off = expectedOff(act);
    out.push(`**Modalità spenta (predefinita):** **${off.outcome}** · collegamento: ${off.link} · origini: ${off.origins}${off.note ? ` · ${off.note}` : ''}${off.alone ? ` · *una persona sola:* ${off.alone}` : ''}`, '', '**Governo rigoroso acceso:**', '');
    const cs = credMatters(act) ? C : [C[0]];
    const as = availMatters(act) ? A : [A[0]];
    if (!credMatters(act)) out.push('Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).', '');
    if (!availMatters(act)) out.push('Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).', '');
    out.push(`| credenziali \\ chi conferma | ${as.map((a) => AVAIL[a]).join(' | ')} |`, `|---|${as.map(() => '---').join('|')}|`);
    for (const c of cs) {
      const cells = as.map((a) => {
        const e = expected(act, c, a);
        return `**${e.outcome}** · collegamento: ${e.link}${e.code ? ` · codice: ${e.code}` : ''} · origini: ${e.origins}${e.note ? ` · ${e.note}` : ''}${e.alone ? ` · *una persona sola:* ${e.alone}` : ''}`;
      });
      out.push(`| ${credMatters(act) ? CRED[c] : 'qualunque'} | ${cells.join(' | ')} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

/**
 * Giro 33 — impostazioni dall'area amministrativa (chiave dell'assistente del Wizard, posta in uscita). Non danno poteri
 * su persone: non sono celle della tabella sopra, ma la stessa fonte delle attese per il test per ruolo
 * (`test/giro33-admin-settings.test.ts`) e per la sezione «Giro 33» di docs/sicurezza/09-chi-da-potere-a-chi.md.
 * Scelta del proprietario: le vede e le cambia SOLO l'amministratore di sistema (chi installa e chi nomina), con
 * qualunque ruolo; nessuna seconda persona, con il governo rigoroso acceso o spento.
 */
export const SETTINGS_WHO = {
  accessAdmin: { role: 'access_admin', admin: true, label: 'amministratore di sistema senza ruolo di governo (chi installa)' },
  caioAdmin: { role: 'caio', admin: true, label: 'CAIO che è anche amministratore di sistema' },
  caio: { role: 'caio', admin: false, label: 'CAIO' },
  compliance: { role: 'compliance', admin: false, label: 'Compliance' },
  board: { role: 'board', admin: false, label: 'vertice' },
  auditor: { role: 'auditor', admin: false, label: 'auditor' },
  systemOwner: { role: 'system_owner', admin: false, label: 'system owner (ruolo ordinario)' },
} as const;
export type SettingsWho = keyof typeof SETTINGS_WHO;
/** Esito atteso (stato HTTP) di lettura e modifica, con sessione vera e autenticazione recente. */
export const settingsExpected = (w: SettingsWho): { read: number; change: number } => (SETTINGS_WHO[w].admin ? { read: 200, change: 200 } : { read: 403, change: 403 });
