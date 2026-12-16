/**
 * «Sicurezza degli accessi» (GET /security-events): voci leggibili costruite dal server ALLA FONTE, sola lettura.
 *
 * Fonti, sempre filtrate per organizzazione (nessuna riga senza organizzazione, nessuna di un'altra):
 * - `security_events` (solo il gruppo «accessi»: tentativi non riusciti, rallentamenti, richieste respinte), con
 *   indirizzo di rete e programma usato — che escono SOLO nel blocco tecnico; mai `subject_hash`, `agg_key`, impronte;
 * - `audit_events`: blocchi dell'account, tentativi respinti per separazione dei compiti, nomine e ruoli, password,
 *   secondo fattore e collegamenti (il testo memorizzato esce identico in `technical.summary`; `before`/`after` no);
 * - `event_chain_checks` (verifica della catena) e `job_item_failures` (giro automatico).
 * I tipi di `security_events` che hanno già una voce più completa nel registro (nomine, inviti, disattivazioni) non si
 * ripetono. Le frasi (`sentence`, `meaning`, `todo`) sono scritte qui e passano dal glossario (`presentText`).
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { presentText } from '../text/glossary.js';
import { jobLabel } from '../jobs/failures.js';
import { publicJobMessage } from '../email/tenant-mail.js';
import { romeDay } from '../util/clock.js';
import { ROLE_TEXT } from '../domain/role-change.js';
import { SEED_LOADED_ACTION } from '../seed/seed-mark.js';

export const SECURITY_GROUPS = ['access', 'segregation', 'roles', 'credentials', 'chain', 'jobs'] as const;
export type SecurityGroup = (typeof SECURITY_GROUPS)[number];
export const SECURITY_PERIOD_MS = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000 } as const;
export type SecurityPeriod = keyof typeof SECURITY_PERIOD_MS;

/** Limiti dichiarati della lettura. */
export const SECURITY_VIEW_LIMITS = {
  /** righe lette al più per ciascuna fonte nel periodo (le più recenti); oltre, `truncated: true` */
  rowsPerSource: 5000,
  pageMax: 100,
  pageDefault: 50,
  /** soglie della regola «da guardare adesso» */
  failedLoginsPerQuarter: 5,
  segregationPerDay: 3,
  jobRoundsStuck: 3,
};

export type SecurityItem = {
  id: string;
  group: SecurityGroup;
  firstAt: string;
  lastAt: string;
  count: number;
  attention: boolean;
  sentence: string;
  meaning: string;
  todo: string;
  link: { label: string; href: string } | null;
  personName: string | null;
  technical: { kind: string; source: string; sourceIp: string | null; userAgent: string | null; summary: string | null; detail: string | null };
};

/* ------------------------------------------------------------------ che cosa si legge */

/** security_events → gruppo «accessi» (gli altri tipi stanno già, più completi, nel registro). */
export const ACCESS_KINDS = [
  'auth.login_failed', 'auth.login_failed_unknown', 'auth.login_throttled', 'auth.login_throttled_unknown', 'auth.login_slowed',
  'auth.login_slowdown_busy', 'auth.login_denied_disabled', 'auth.mfa_failed', 'auth.mfa_throttled', 'auth.reauth_failed',
  'auth.csrf_rejected', 'auth.token_invalid', 'auth.password_forgot_throttled', 'auth.activation_code_invalid',
  'auth.disable_request_throttled',
] as const;

/** audit_events → gruppo. */
export const AUDIT_GROUP: Record<string, SecurityGroup> = {
  'auth.login_locked': 'access',
  'auth.mfa_locked': 'access',
  'security.segregation_denied': 'segregation',
  'role.proposed': 'roles',
  'role.appointed': 'roles',
  'role.revoked': 'roles',
  'role.invite_confirmed': 'roles',
  'role.proposal_rejected': 'roles',
  'role.proposal_cancelled': 'roles',
  'role.proposal_cancelled_by_target': 'roles',
  'role.proposal_expired': 'roles',
  'role.ping_pong': 'roles',
  'user.role_changed': 'roles',
  'db.role_or_admin_changed': 'roles',
  'db.access_state_changed': 'roles',
  'auth.admin_bootstrapped': 'roles',
  'user.created': 'roles',
  'auth.user_disabled': 'roles',
  'auth.user_enabled': 'roles',
  'user.last_of_role_disabled': 'roles',
  'user.deactivation_conflict_of_interest': 'roles',
  'auth.mfa_reset': 'credentials',
  'role.mfa_reset_confirmed': 'credentials',
  'role.credential_released': 'credentials',
  'auth.invite_released_after_wait': 'credentials',
  'auth.invite_shown_to_confirmer': 'credentials',
  'auth.password_reset_requested': 'credentials',
  'auth.reset_link_issued': 'credentials',
  'auth.reset_link_self_service': 'credentials', // giro 34
  'auth.invite_issued': 'credentials',
  'auth.password_reset': 'credentials',
  'auth.invite_accepted': 'credentials',
  'auth.password_changed': 'credentials',
  'auth.mfa_enabled': 'credentials',
  'auth.mfa_disabled': 'credentials',
  'auth.recovery_code_used': 'credentials',
  'auth.logout_everywhere': 'credentials',
  // giro 27 (T-235 e disattivazione in due persone)
  'auth.activation_code_locked': 'credentials',
  'auth.activation_code_shown': 'credentials',
  'auth.handover_not_delivered': 'credentials',
  'auth.sessions_suspended': 'roles',
  'role.disable_confirmed': 'roles',
  'role.enable_confirmed': 'roles',
  'role.proposal_lapsed': 'roles',
  // giro 29: opzione «Governo rigoroso degli accessi»
  'access.strict_enabled': 'roles',
  'access.strict_disabled': 'roles',
  'access.strict_off_proposed': 'roles',
  'access.strict_off_rejected': 'roles',
  'access.strict_off_cancelled': 'roles',
  'access.strict_off_expired': 'roles',
  'access.strict_off_lapsed': 'roles',
  'access.handover_tasks_cancelled': 'roles',
  // giro 37 (R35-2): posta in uscita dell'organizzazione (da lì possono partire i collegamenti d'accesso)
  'mail.settings_set': 'credentials',
  'mail.settings_removed': 'credentials',
  'db.mail_settings_changed': 'credentials',
  // giro 38: dati dimostrativi caricati dal comando di seme (seed/seed-mark.ts)
  'seed.demo_loaded': 'roles',
};

/**
 * Giro 32 (R31-1): eventi scritti dal database → eventi della piattaforma che, nella STESSA transazione e sulla stessa
 * persona, li rendono un doppione (e quindi si nascondono). Tutti hanno una voce propria in questa vista: chi volesse
 * nascondere un cambio scrivendo a mano l'evento della piattaforma lascia comunque una voce visibile.
 */
// giro 36: `auth.admin_bootstrapped` non è più qui. Copre un cambio solo se scritto dal proprietario dello schema (regola
// «comando da riga di comando» in loadSecurityItems): scritto da agh_app non nasconde niente.
// giro 37 (R35-1): l'evento della piattaforma copre il `db.*` solo se è COERENTE con il cambio registrato dal database
// (stessa persona, stessa direzione o valore finale: `PAIR_COHERENT`) e uno a uno (`matchOneToOne`).
// giro 38 (R37-1): `role.revoked` non copre più una persona resa attiva (la piattaforma non lo scrive mai insieme)
export const DB_EVENT_PAIRS: Record<string, readonly string[]> = {
  'db.access_state_changed': ['auth.user_disabled', 'auth.user_enabled', 'role.appointed'],
  'db.role_or_admin_changed': ['user.role_changed', 'role.appointed', 'role.revoked'],
  // giro 37 (R35-2)
  'db.mail_settings_changed': ['mail.settings_set', 'mail.settings_removed'],
};

/**
 * Giro 38 (R37-1): TIPO della voce della piattaforma ↔ DIREZIONE del cambio registrato dal database. Una voce copre un
 * `db.*` solo se la coppia (valore cambiato, tipo) è qui e la direzione è quella scritta; tutto il resto non copre niente.
 * «concede» = ruolo di governo nuovo (CAIO, vertice, Compliance, auditor, diverso da quello di prima), amministrazione
 * data, persona resa attiva; «toglie» = il contrario. È la stessa regola con cui la piattaforma sceglie fra
 * `role.appointed` e `role.revoked` (`applyChange`, `gains`). Documentazione: la regola vera è `coherent()` qui sotto.
 */
export const COVER_DIRECTION: Record<string, Record<string, Record<string, string>>> = {
  'db.access_state_changed': {
    active: { 'auth.user_disabled': 'persona resa non attiva', 'auth.user_enabled': 'persona resa attiva', 'role.appointed': 'persona resa attiva alla conferma della creazione (ruolo di governo, nessun ruolo prima)' },
    disabled: { 'auth.user_disabled': 'account disattivato', 'auth.user_enabled': 'account riattivato (mai un account creato già disattivato)' },
  },
  'db.role_or_admin_changed': {
    role: { 'user.role_changed': 'qualunque direzione, stessi ruoli prima e dopo', 'role.appointed': 'concede (ruolo di governo nuovo), stessi ruoli', 'role.revoked': 'non concede, stessi ruoli' },
    isAdmin: { 'role.appointed': 'amministrazione data (false → true)', 'role.revoked': 'amministrazione tolta (true → false)' },
  },
  'db.mail_settings_changed': {
    mail: { 'mail.settings_set': 'posta accesa con gli stessi valori', 'mail.settings_removed': 'posta spenta' },
  },
};

const GOV_SQL = `('caio', 'board', 'compliance', 'auditor')`;
/** Il cambio di ruolo registrato in `x` concede potere? (ruolo di governo nuovo) */
const grantsRole = (x: string) => `(${x}.after->>'role' in ${GOV_SQL} and ${x}.after->>'role' is distinct from ${x}.before->>'role')`;
/**
 * Giro 38 (R35-1, caso residuo): l'autore della copertura deve essere la persona dichiarata nel `db.*`, oppure nessuna da
 * entrambe le parti. Per le righe scritte prima della 0069 (la piattaforma allora non dichiarava la persona nei cambi di
 * ruolo) resta la regola di prima: si confronta solo se entrambi ci sono.
 */
const actorRule = (a: string, b: string) => `(case when ${a}.db_tx_started_at >= coalesce((select m.applied_at from agh_release_marks m where m.name = 'giro38'), 'infinity'::timestamptz)
    then (${a}.after->>'declaredActorId') is not distinct from (${b}.actor_id::text)
    else (${a}.after->>'declaredActorId' is null or ${b}.actor_id is null or ${b}.actor_id::text = ${a}.after->>'declaredActorId') end)`;

/**
 * Giro 37 (R35-1), giro 38 (R37-1): quando l'evento della piattaforma `b` racconta lo STESSO cambio del `db.*` `a`:
 * stessa persona (chi chiama lo garantisce), stessi valori, TIPO coerente con la DIREZIONE (`COVER_DIRECTION`), stesso
 * autore dichiarato (`actorRule`). Posta: accesa con lo stesso server, porta, sicurezza, utente, mittente, risposte e
 * password sì/no, oppure spenta ↔ `mail.settings_removed`.
 */
const coherent = (a: string, b: string) => `(${actorRule(a, b)} and ${sameFact(a, b)})`;
/** Solo valori, tipo e direzione (senza l'autore): una voce che qui non torna CONTRADDICE il cambio del database. */
const sameFact = (a: string, b: string) => `(case
    when ${a}.action = 'db.access_state_changed' and ${a}.after->'active' is not null then
         (${b}.action = 'auth.user_disabled' and ${a}.after->>'active' = 'false')
      or (${b}.action = 'auth.user_enabled' and ${a}.after->>'active' = 'true')
      or (${b}.action = 'role.appointed' and ${a}.after->>'active' = 'true' and ${b}.before @> '{"role": null}'::jsonb and ${b}.after->>'role' in ${GOV_SQL})
    when ${a}.action = 'db.access_state_changed' and ${a}.after->'disabled' is not null then
         coalesce(${a}.after->>'accountCreated', 'false') <> 'true'
      and ((${b}.action = 'auth.user_disabled' and ${a}.after->>'disabled' = 'true') or (${b}.action = 'auth.user_enabled' and ${a}.after->>'disabled' = 'false'))
    when ${a}.action = 'db.role_or_admin_changed' and ${a}.after->'role' is not null then
         ${b}.after->>'role' is not distinct from ${a}.after->>'role' and ${b}.before->>'role' is not distinct from ${a}.before->>'role'
      and (${b}.action = 'user.role_changed' or (${b}.action = 'role.appointed' and ${grantsRole(a)}) or (${b}.action = 'role.revoked' and not ${grantsRole(a)}))
    when ${a}.action = 'db.role_or_admin_changed' and ${a}.after->'isAdmin' is not null then
         ${b}.after->>'isAdmin' is not distinct from ${a}.after->>'isAdmin' and ${b}.before->>'isAdmin' is not distinct from ${a}.before->>'isAdmin'
      and ((${b}.action = 'role.appointed' and ${a}.after->>'isAdmin' = 'true') or (${b}.action = 'role.revoked' and ${a}.after->>'isAdmin' = 'false'))
    when ${a}.action = 'db.mail_settings_changed' then
         (${b}.action = 'mail.settings_removed' and ${a}.after->>'enabled' = 'false')
      or (${b}.action = 'mail.settings_set' and ${a}.after->>'enabled' = 'true'
          and ${b}.after->>'host' is not distinct from ${a}.after->>'host' and ${b}.after->>'port' is not distinct from ${a}.after->>'port'
          and ${b}.after->>'security' is not distinct from ${a}.after->>'security' and ${b}.after->>'username' is not distinct from ${a}.after->>'username'
          and ${b}.after->>'from' is not distinct from ${a}.after->>'from' and ${b}.after->>'replyTo' is not distinct from ${a}.after->>'replyTo'
          and ${b}.after->>'passwordSet' is not distinct from ${a}.after->>'passwordSet')
    else false end)`;
const PAIR_COHERENT = sql.raw(coherent('a', 'b'));

/**
 * Giro 37 (R35-1, anche per il giro 36): stessa regola per il comando di primo avvio e di recupero
 * (`auth.admin_bootstrapped`, alias `b`). Il comando crea la persona (ruolo nuovo, mai un cambio di ruolo), dà
 * l'amministrazione (mai la toglie: solo se la voce dice `accessAdmin`) e riattiva l'account; nient'altro.
 */
const CONSOLE_COHERENT = sql.raw(`(case
    when a.action = 'db.role_or_admin_changed' and a.after->'role' is not null then a.before->>'role' is null
    when a.action = 'db.role_or_admin_changed' and a.after->'isAdmin' is not null then
         a.after->>'isAdmin' = 'true' and coalesce(b.after->>'accessAdmin', 'true') <> 'false'
    when a.action = 'db.access_state_changed' and a.after->'disabled' is not null then
         a.after->>'disabled' = 'false' and coalesce(a.after->>'accountCreated', 'false') <> 'true'
    else false end)`);

/** Quale valore cambia il `db.*`: un evento della piattaforma copre al più UN cambio per ciascun valore. */
const SLOT_SQL = sql.raw(`case when a.after->'active' is not null then 'active' when a.after->'disabled' is not null then 'disabled'
  when a.after->'role' is not null then 'role' when a.after->'isAdmin' is not null then 'isAdmin'
  when a.action = 'db.mail_settings_changed' then 'mail' else 'other' end`);

/**
 * Giro 37 (R35-1): abbinamento UNO A UNO (cammini aumentanti, Kuhn) fra i cambi `db.*` e gli eventi che li possono
 * coprire. Una «risorsa» è l'evento di copertura per UN valore (`<id>|<valore>`): una disattivazione della piattaforma
 * copre il cambio dell'account E quello della persona (li fa entrambi), ma non due cambi della persona. Restituisce, per
 * ogni `db.*` coperto, la risorsa usata.
 */
export function matchOneToOne(rows: { id: string; cands: string[] }[]): Map<string, string> {
  const owner = new Map<string, string>();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const tryRow = (r: { id: string; cands: string[] }, seen: Set<string>): boolean => {
    for (const c of r.cands) {
      if (seen.has(c)) continue;
      seen.add(c);
      const cur = owner.get(c);
      if (cur === undefined || tryRow(byId.get(cur)!, seen)) {
        owner.set(c, r.id);
        return true;
      }
    }
    return false;
  };
  for (const r of rows) if (r.cands.length) tryRow(r, new Set());
  const out = new Map<string, string>();
  for (const [c, id] of owner) out.set(id, c);
  return out;
}

/* ------------------------------------------------------------------ frasi */

type Ctx = {
  count: number;
  person: string | null;
  actor: string | null;
  minutes: number;
  attention: boolean;
  viaRoleChange?: boolean;
  declaredOnly?: boolean;
  /** giro 36, solo `auth.admin_bootstrapped`: primo avvio, recupero, voce scritta da agh_app, o voce di prima della 0062 */
  console?: 'setup' | 'recovery' | 'forged' | 'legacy';
  accessAdmin?: boolean;
  /** giro 38, solo `seed.demo_loaded`: scritta dal proprietario (comando di seme) o con le credenziali dell'applicazione */
  seed?: 'owner' | 'forged';
};

/** Giro 38: un cambio registrato dal database (prima e dopo scritti dal trigger, mai dall'applicazione). */
type Fact = { action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
const roleName = (r: unknown) => (typeof r === 'string' ? ROLE_TEXT[r] ?? r : null);

/**
 * Giro 38 (R37-1): che cosa è cambiato davvero, detto con i valori del `db.*` (non con il nome della voce che lo copre).
 * `created`: la persona è resa attiva alla conferma della sua creazione («attivato», non «riattivato»).
 */
export function factClauses(facts: Fact[], created = false): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  for (const f of facts) {
    const a = f.after ?? {};
    const b = f.before ?? {};
    if (f.action === 'db.access_state_changed') {
      const on = a.active !== undefined ? a.active === true : a.disabled === false;
      add(on ? (created ? 'accesso attivato' : 'accesso riattivato') : 'accesso disattivato');
    } else if (f.action === 'db.role_or_admin_changed') {
      if (a.role !== undefined) {
        const to = roleName(a.role) ?? String(a.role);
        const prep = /^[Aa]/.test(to) ? 'ad' : 'a';
        add(b.role ? `ruolo da ${roleName(b.role)} ${prep} ${to}` : `ruolo ${to}`);
      }
      else if (a.isAdmin !== undefined) add(a.isAdmin === true ? 'amministrazione degli accessi data' : 'amministrazione degli accessi tolta');
    } else if (f.action === 'db.mail_settings_changed') {
      // solo server e porta: niente indirizzi e-mail nella vista
      add(a.enabled === true ? `server ${String(a.host)}:${String(a.port)}` : 'posta tolta');
    }
  }
  return out;
}

/** Giro 38 (R37-1): la frase di una voce della piattaforma che copre cambi del database, costruita dai cambi stessi. */
function coverSentence(action: string, c: Ctx, facts: Fact[], created: boolean): string | null {
  const cl = factClauses(facts, created);
  if (!cl.length) return null;
  const onlyAccess = facts.every((f) => f.action === 'db.access_state_changed');
  if (onlyAccess && cl.length === 1 && (action === 'auth.user_disabled' || action === 'auth.user_enabled' || action === 'role.appointed')) {
    return `Accesso di ${who(c)} ${cl[0].replace('accesso ', '')}.`;
  }
  const list = cl.join('; ');
  switch (action) {
    case 'role.appointed':
      return `Nomina registrata per ${who(c)}: ${list}.`;
    case 'role.revoked':
      return `Revoca registrata per ${who(c)}: ${list}.`;
    case 'user.role_changed':
      return `Ruolo di ${who(c)} cambiato: ${list}.`;
    case 'mail.settings_set':
      return `${by(c)} ha impostato o cambiato la posta in uscita dell’organizzazione: ${list}.`;
    case 'mail.settings_removed':
      return `${by(c)} ha tolto la posta in uscita dell’organizzazione.`;
    default:
      return null;
  }
}

/** Giro 38 (R37-1): voce della piattaforma che, nella stessa operazione, contraddice il cambio registrato dal database. */
const INCOHERENT = (c: Ctx): Text => ({
  sentence: `Voce del registro per ${who(c)} che non corrisponde al cambio registrato dal database nella stessa operazione.`,
  meaning: 'Il database registra da solo ogni cambio di ruoli, amministrazione, accessi e posta in uscita. Questa voce racconta un cambio diverso da quello che il database ha registrato: non viene dalla piattaforma, l’ha scritta chi ha accesso diretto al database.',
  todo: 'Guarda qui accanto il cambio registrato dal database: è quello vero. Chiedi subito a chi gestisce il server chi ha accesso alle credenziali dell’applicazione.',
  link: USERS,
});

/** Giro 32: cambio dichiarato «dalla piattaforma» senza l'operazione della piattaforma nella stessa transazione. */
const DECLARED_ONLY = ' Chi l’ha fatto ha dichiarato di passare dalla piattaforma, ma nella stessa operazione la piattaforma non ha registrato nessun atto.';
type Text = { sentence: string; meaning: string; todo: string; link?: { label: string; href: string } | null };

const USERS = { label: 'Apri Utenti e accessi', href: '/utenti' };
const MAIL = { label: 'Apri Posta in uscita', href: '/configurazione/posta' };
const acc = (c: Ctx) => (c.person ? `sull’account di ${c.person}` : 'su un account');
const times = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('{n}', String(n)));
const span = (c: Ctx) => (c.count > 1 && c.minutes > 0 ? ` in ${c.minutes} ${c.minutes === 1 ? 'minuto' : 'minuti'}` : '');
const who = (c: Ctx) => c.person ?? 'la persona';
const by = (c: Ctx) => c.actor ?? 'Una persona';

const NOTHING_IF_EXPECTED = (what: string) => `Niente, se ${what} era atteso. Altrimenti guarda in «Utenti e accessi» chi l’ha fatto e perché.`;

const SEC_TEXT: Record<string, (c: Ctx) => Text> = {
  'auth.login_failed': (c) => ({
    sentence: `${times(c.count, 'Un tentativo di accesso non riuscito', '{n} tentativi di accesso non riusciti')} ${acc(c)}${span(c)}, dallo stesso indirizzo di rete.`,
    meaning: 'Qualcuno ha sbagliato la password. Può essere la persona stessa che non la ricorda, oppure qualcuno che prova a indovinarla: dopo alcuni errori la piattaforma rallenta e blocca per qualche minuto.',
    todo: c.attention
      ? `Chiedi a ${who(c)} se era lei o lui. Se non era, fai reimpostare la password da «Utenti e accessi».`
      : 'Niente, se non si ripete.',
    link: c.person ? USERS : null,
  }),
  'auth.login_failed_unknown': (c) => ({
    sentence: `${times(c.count, 'Un tentativo di accesso', '{n} tentativi di accesso')} con indirizzi e-mail che non esistono, dallo stesso indirizzo di rete.`,
    meaning: 'Nessun account esiste con quegli indirizzi, quindi nessuno è entrato. La piattaforma rallenta chi insiste.',
    todo: 'Niente, se non si ripete. Se diventa frequente, avvisa chi gestisce la rete.',
  }),
  'auth.login_throttled': (c) => ({
    sentence: `Accessi fermati per qualche minuto ${acc(c)} dopo troppi errori${c.count > 1 ? ` (${c.count} richieste)` : ''}.`,
    meaning: 'Dopo troppi errori di fila la piattaforma non accetta altri tentativi per un po’: chi prova a indovinare la password perde tempo.',
    todo: `Se succede spesso, chiedi a ${who(c)} se ha problemi con la password.`,
    link: c.person ? USERS : null,
  }),
  'auth.login_throttled_unknown': (c) => ({
    sentence: `Tentativi di accesso fermati per qualche minuto da un indirizzo di rete${c.count > 1 ? ` (${c.count} richieste)` : ''}.`,
    meaning: 'Da quell’indirizzo arrivavano troppi tentativi con e-mail che non esistono: la piattaforma li ha fermati.',
    todo: 'Niente, se non si ripete. Se diventa frequente, avvisa chi gestisce la rete.',
  }),
  'auth.login_slowed': (c) => ({
    sentence: `Accessi rallentati da un indirizzo di rete${c.count > 1 ? ` (${c.count} richieste)` : ''}.`,
    meaning: 'Da quell’indirizzo arrivavano molti tentativi sbagliati: la piattaforma risponde più lentamente per renderli inutili.',
    todo: 'Niente, se non si ripete.',
  }),
  'auth.login_slowdown_busy': (c) => ({
    sentence: `Richieste di accesso respinte perché troppe nello stesso momento${c.count > 1 ? ` (${c.count})` : ''}.`,
    meaning: 'Molti tentativi insieme dallo stesso indirizzo: la piattaforma ne ha respinti alcuni per non rallentare tutti.',
    todo: 'Se si ripete, avvisa chi gestisce la rete.',
  }),
  'auth.login_denied_disabled': (c) => ({
    sentence: `${times(c.count, 'Un tentativo di accesso', '{n} tentativi di accesso')} con l’account disattivato di ${who(c)}.`,
    meaning: 'L’account è disattivato, quindi nessuno è entrato. Può essere la persona che non sa di essere stata disattivata, oppure qualcuno che usa le sue vecchie credenziali.',
    todo: 'Se la persona ha lasciato l’organizzazione, controlla che non usi più le sue credenziali.',
    link: USERS,
  }),
  'auth.mfa_failed': (c) => ({
    sentence: `${times(c.count, 'Un codice del secondo fattore sbagliato', '{n} codici del secondo fattore sbagliati')} ${acc(c)}${span(c)}.`,
    meaning: 'La password era giusta ma il codice no. Se non era la persona stessa, qualcuno conosce la sua password.',
    todo: `Chiedi a ${who(c)} se era lei o lui. Se non era, fai cambiare subito la password.`,
    link: c.person ? USERS : null,
  }),
  'auth.mfa_throttled': (c) => ({
    sentence: `Codici del secondo fattore fermati per qualche minuto ${acc(c)}.`,
    meaning: 'Dopo troppi codici sbagliati la piattaforma non ne accetta altri per un po’. La password usata era giusta.',
    todo: `Chiedi a ${who(c)} se era lei o lui. Se non era, fai cambiare subito la password.`,
    link: c.person ? USERS : null,
  }),
  'auth.reauth_failed': (c) => ({
    sentence: `Conferma dell’identità non riuscita per ${who(c)} prima di un’operazione protetta${c.count > 1 ? ` (${c.count} volte)` : ''}.`,
    meaning: 'Per le operazioni delicate la piattaforma chiede di nuovo la password o il codice. Il tentativo non è andato a buon fine e l’operazione non è stata fatta.',
    todo: 'Niente, se non si ripete.',
    link: c.person ? USERS : null,
  }),
  'auth.csrf_rejected': (c) => ({
    sentence: `${times(c.count, 'Una richiesta arrivata', '{n} richieste arrivate')} da una pagina esterna ${c.count === 1 ? 'è stata respinta' : 'sono state respinte'}.`,
    meaning: 'Una pagina diversa dalla piattaforma ha provato a far compiere un’operazione al browser di una persona collegata. La richiesta non è passata.',
    todo: 'Niente, se è un caso isolato. Se si ripete, avvisa chi gestisce la rete.',
  }),
  'auth.token_invalid': (c) => ({
    sentence: `${times(c.count, 'Un collegamento di accesso', '{n} collegamenti di accesso')} non valido o scaduto.`,
    meaning: 'Qualcuno ha aperto un collegamento di invito o di nuova password che non vale più. Nessuno è entrato.',
    todo: 'Niente, se è isolato.',
  }),
  'auth.activation_code_invalid': (c) => ({
    sentence: `${times(c.count, 'Un codice di attivazione sbagliato', '{n} codici di attivazione sbagliati')} con il collegamento di consegna ${acc(c)}${span(c)}.`,
    meaning: 'Chi ha usato il collegamento non aveva il codice giusto. Il collegamento da solo non apre l’account: servono il collegamento (lo ha chi ha confermato la nomina) e il codice (lo ha chi l’ha proposta). Al quinto errore il collegamento si annulla.',
    todo: `Chiedi a ${who(c)} se era lei o lui. Se non era, chiedi a chi ha confermato la nomina a chi ha dato il collegamento.`,
    link: c.person ? USERS : null,
  }),
  'auth.disable_request_throttled': (c) => ({
    sentence: `Richieste di disattivazione fermate dal tetto${c.count > 1 ? ` (${c.count} volte)` : ''}${c.person ? `: le aveva fatte ${c.person}` : ''}${span(c)}.`,
    meaning: 'Chiedere la disattivazione di chi governa chiude le sue sessioni; per non tenere fuori una persona a ripetizione, in 24 ore si accettano al più 5 richieste non confermate per la stessa persona e 10 per chi le fa.',
    todo: `Se non era previsto, chiedi a ${who(c)} perché insisteva e guarda le proposte di disattivazione in «Utenti e accessi».`,
    link: USERS,
  }),
  'auth.password_forgot_throttled': (c) => ({
    sentence: `Troppe richieste di «password dimenticata» dallo stesso indirizzo${c.count > 1 ? ` (${c.count})` : ''}: la piattaforma le ha fermate.`,
    meaning: 'Le richieste ripetute vengono fermate per non disturbare le persone con messaggi inutili.',
    todo: 'Niente, se non si ripete.',
  }),
};

const AUDIT_TEXT: Record<string, (c: Ctx) => Text> = {
  'auth.login_locked': (c) => ({
    sentence: `Account di ${who(c)} bloccato per qualche minuto dopo troppi tentativi sbagliati.`,
    meaning: 'Il blocco ferma chi prova a indovinare la password. I dispositivi già riconosciuti della persona possono ancora entrare.',
    todo: `Chiedi a ${who(c)} se era lei o lui. Se non era, fai reimpostare la password da «Utenti e accessi».`,
    link: USERS,
  }),
  'auth.mfa_locked': (c) => ({
    sentence: `Secondo fattore di ${who(c)} bloccato per qualche minuto dopo troppi codici sbagliati.`,
    meaning: 'Chi ha provato conosceva la password: senza il codice non è entrato.',
    todo: `Chiedi subito a ${who(c)} se era lei o lui. Se non era, fai cambiare la password.`,
    link: USERS,
  }),
  'security.segregation_denied': (c) => ({
    sentence: `${by(c)} ha provato un’operazione che la separazione dei compiti non permette: la piattaforma l’ha impedita.`,
    meaning: 'Chi è parte in causa non può anche decidere, approvare o verificare: serve un’altra persona. Il tentativo è stato respinto e non è cambiato niente.',
    todo: c.attention
      ? `Succede spesso: spiega a ${c.actor ?? 'questa persona'} chi deve fare quel passo, oppure controlla se i ruoli sono assegnati bene.`
      : 'Niente: il passo tocca a un’altra persona.',
  }),
  'role.proposed': (c) => ({
    sentence: `${by(c)} ha proposto un cambio per ${who(c)}: serve la conferma di una seconda persona.`,
    meaning: 'Ruoli di governo, flag di amministratore e credenziali di chi governa cambiano solo con una seconda persona, oppure dopo un periodo di attesa se nessuno può confermare.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: USERS,
  }),
  'role.appointed': (c) => ({
    sentence: `Nomina registrata per ${who(c)}.`,
    meaning: 'La nomina è valida: confermata da una seconda persona oppure decisa senza, con un periodo di attesa in cui la persona non decide le riduzioni della tutela.',
    todo: NOTHING_IF_EXPECTED('la nomina'),
    link: USERS,
  }),
  'role.revoked': (c) => ({
    sentence: `Ruolo tolto a ${who(c)}.`,
    meaning: 'Le sue attività aperte passano ad altre persone ammesse.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: USERS,
  }),
  'role.invite_confirmed': (c) => ({
    sentence: `Una seconda persona ha confermato l’invito di ${who(c)}.`,
    meaning: 'Per chi governa l’invito parte solo dopo la conferma di una seconda persona.',
    todo: 'Niente.',
    link: USERS,
  }),
  'role.proposal_rejected': (c) => ({
    sentence: `Proposta di cambio per ${who(c)} respinta.`,
    meaning: 'La seconda persona non ha confermato: non è cambiato niente.',
    todo: 'Niente.',
    link: USERS,
  }),
  'role.proposal_cancelled': (c) => ({
    sentence: `Proposta di cambio per ${who(c)} ritirata da chi l’aveva fatta.`,
    meaning: 'Non è cambiato niente.',
    todo: 'Niente.',
    link: USERS,
  }),
  'role.proposal_cancelled_by_target': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha annullato una richiesta che la riguardava.`,
    meaning: 'La persona interessata può annullare un cambio deciso senza seconda persona: se lo fa, di solito non lo aveva chiesto.',
    todo: `Chiedi a ${who(c)} perché l’ha annullata e chi l’aveva proposta.`,
    link: USERS,
  }),
  'role.proposal_expired': (c) => ({
    sentence: `Una proposta di cambio per ${who(c)} è scaduta senza decisione.`,
    meaning: 'Nessuno l’ha confermata o respinta in tempo: non è cambiato niente.',
    todo: 'Niente, se non serviva più. Altrimenti va proposta di nuovo.',
    link: USERS,
  }),
  'role.ping_pong': (c) => ({
    sentence: `Ritorno alla situazione di prima per ${who(c)}, poco dopo un cambio di ruolo.`,
    meaning: 'Un ruolo dato e tolto (o tolto e ridato) in pochi giorni può servire a far passare una decisione nel frattempo.',
    todo: 'Guarda nella storia che cosa ha deciso la persona tra i due cambi, e chiedi il motivo a chi li ha proposti.',
    link: USERS,
  }),
  'user.role_changed': (c) => ({
    sentence: `Ruolo di ${who(c)} cambiato.`,
    meaning: 'Il cambio è passato dalla piattaforma, con le sue regole.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: USERS,
  }),
  'db.role_or_admin_changed': (c) => ({
    sentence: `Ruolo o amministrazione di ${who(c)} cambiati direttamente nel database, fuori dalla piattaforma.`,
    meaning: `Il cambio non è passato dalle regole della piattaforma (proposta e conferma di una seconda persona): l’ha fatto chi ha accesso diretto al database.${c.declaredOnly ? DECLARED_ONLY : ''}`,
    todo: 'Chiedi subito a chi gestisce il database chi l’ha fatto e perché; se non era previsto, riporta il ruolo com’era.',
    link: USERS,
  }),
  'db.access_state_changed': (c) => ({
    sentence: `Accesso di ${who(c)} attivato o disattivato direttamente nel database, fuori dalla piattaforma.`,
    meaning: `Il cambio non è passato dalla disattivazione o riattivazione della piattaforma (con le sue regole e i suoi avvisi): l’ha fatto chi ha accesso diretto al database.${c.declaredOnly ? DECLARED_ONLY : ''}`,
    todo: 'Chiedi subito a chi gestisce il database chi l’ha fatto e perché; se non era previsto, riporta l’accesso com’era.',
    link: USERS,
  }),
  // giro 37 (R35-2): posta in uscita dell'organizzazione
  'db.mail_settings_changed': (c) => ({
    // giro 38: dal punto unico del database (funzione) ma senza l'atto della piattaforma che lo racconta
    sentence: c.declaredOnly
      ? 'Posta in uscita cambiata con la funzione del database, ma senza l’atto della piattaforma che la racconta.'
      : 'Posta in uscita cambiata direttamente nel database, fuori dalla piattaforma.',
    meaning: `Il server di posta dell’organizzazione (o il mittente) è stato cambiato da chi ha accesso diretto al database, senza passare da «Posta in uscita». Da quel server possono partire gli inviti e i collegamenti per una nuova password: quelli ancora in coda sono stati scartati e vanno rigenerati.${c.declaredOnly ? DECLARED_ONLY : ''}`,
    todo: 'Chiedi subito a chi gestisce il database chi l’ha fatto e perché. Poi apri «Posta in uscita», controlla server e mittente e, se non sono quelli giusti, salvali di nuovo.',
    link: MAIL,
  }),
  'mail.settings_set': (c) => ({
    sentence: `${by(c)} ha impostato o cambiato la posta in uscita dell’organizzazione.`,
    meaning: 'Gli avvisi per e-mail partono da quel server. Con il governo rigoroso degli accessi spento partono da lì anche gli inviti e i collegamenti per una nuova password: chi ha scelto il server ne risulta origine. I collegamenti ancora in coda per il server di prima sono stati scartati.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: MAIL,
  }),
  'mail.settings_removed': (c) => ({
    sentence: `${by(c)} ha tolto la posta in uscita dell’organizzazione.`,
    meaning: 'Gli avvisi per e-mail usano la posta del server, se c’è; altrimenti restano solo nella piattaforma. I collegamenti ancora in coda per quella posta sono stati scartati.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: MAIL,
  }),
  'auth.admin_bootstrapped': (c) => {
    // giro 36: tre casi riconosciuti dal database (vedi loadSecurityItems), più le voci scritte prima della 0062
    if (c.console === 'setup') {
      return c.accessAdmin === false
        ? {
            sentence: `Membro del vertice creato durante l’installazione, dal terminale del server: ${who(c)}.`,
            meaning: 'Chi ha installato la piattaforma ha creato anche il primo membro del vertice, con il comando di primo avvio. Questa persona non amministra gli accessi.',
            todo: 'Niente, se l’installazione l’hai fatta tu o era prevista. Altrimenti chiedi a chi gestisce il server chi l’ha fatta.',
            link: USERS,
          }
        : {
            sentence: `Primo amministratore degli accessi creato durante l’installazione, dal terminale del server: ${who(c)}.`,
            meaning: 'Chi ha installato la piattaforma ha creato il primo amministratore dal terminale del server, con il comando di primo avvio. Succede una volta sola, all’inizio.',
            todo: 'Niente, se l’installazione l’hai fatta tu o era prevista. Altrimenti chiedi a chi gestisce il server chi l’ha fatta.',
            link: USERS,
          };
    }
    if (c.console === 'recovery') {
      return {
        sentence:
          c.accessAdmin === false
            ? `Persona impostata dal terminale del server con il comando di recupero: ${who(c)}.`
            : `Amministratore degli accessi ripristinato dal terminale del server con il comando di recupero: ${who(c)}.`,
        meaning:
          'Il comando di recupero serve quando nessun amministratore riesce più a entrare. Lo può usare solo chi gestisce il server e ha le credenziali del proprietario del database: non passa dalle regole della piattaforma e non chiede una seconda persona. Le sessioni della persona sono state chiuse e le è stato dato un collegamento nuovo.',
        todo: `Chiedi a chi gestisce il server se il recupero era previsto e chi l’ha chiesto. Se nessuno lo sa, disattiva l’accesso di ${who(c)} da «Utenti e accessi» e avvisa il vertice.`,
        link: USERS,
      };
    }
    if (c.console === 'forged') {
      return {
        sentence: `Voce del registro che dice di venire dal terminale del server, per ${who(c)}, ma scritta con le credenziali dell’applicazione.`,
        meaning: 'Il comando di primo avvio e quello di recupero funzionano solo con le credenziali del proprietario del database. Questa voce è stata scritta con quelle del server dell’applicazione: non viene da quei comandi.',
        todo: 'Chiedi subito a chi gestisce il server e il database chi ha accesso alle credenziali dell’applicazione; controlla in «Utenti e accessi» i ruoli e gli accessi di questa persona.',
        link: USERS,
      };
    }
    return {
      sentence: 'Creato dalla riga di comando il primo amministratore degli accessi.',
      meaning: 'Succede all’installazione, o per rientrare quando nessun amministratore può più accedere.',
      todo: 'Niente, se era un’installazione o un recupero previsto.',
      link: USERS,
    };
  },
  // giro 38: comando di seme (solo installazioni dimostrative e di prova)
  'seed.demo_loaded': (c) =>
    c.seed === 'forged'
      ? {
          sentence: 'Voce del registro che dice di venire dal comando dei dati dimostrativi, ma scritta con le credenziali dell’applicazione.',
          meaning: 'Il comando che carica i dati dimostrativi funziona solo con le credenziali del proprietario del database. Questa voce è stata scritta con quelle del server dell’applicazione: non viene da quel comando e non nasconde niente.',
          todo: 'Chiedi subito a chi gestisce il server chi ha accesso alle credenziali dell’applicazione; controlla in «Utenti e accessi» ruoli e accessi delle persone.',
          link: USERS,
        }
      : {
          sentence: 'Dati dimostrativi caricati con il comando del terminale del server: persone, ruoli e accessi di prova.',
          meaning: 'Il comando dei dati dimostrativi crea organizzazioni, persone, ruoli e accessi di esempio direttamente nel database, con le credenziali del proprietario. I cambi che ha fatto in quella stessa operazione non si ripetono qui uno per uno.',
          todo: 'Niente, se questa è un’installazione dimostrativa o di prova. Se qui ci sono dati veri, chiedi subito a chi gestisce il server perché è stato usato quel comando.',
          link: USERS,
        },
  'user.created': (c) => ({
    sentence: `Aggiunta una persona: ${who(c)}.`,
    meaning: 'La persona riceve un invito per accedere; per i ruoli di governo serve la conferma di una seconda persona.',
    todo: NOTHING_IF_EXPECTED('l’ingresso'),
    link: USERS,
  }),
  'auth.user_disabled': (c) => ({
    sentence: `Accesso di ${who(c)} disattivato.`,
    meaning: 'La persona non entra più e le sue sessioni sono state chiuse; le sue attività passano ad altre persone.',
    todo: NOTHING_IF_EXPECTED('la disattivazione'),
    link: USERS,
  }),
  'auth.user_enabled': (c) => ({
    sentence: `Accesso di ${who(c)} riattivato.`,
    meaning: 'La persona può di nuovo entrare con le sue credenziali.',
    todo: NOTHING_IF_EXPECTED('la riattivazione'),
    link: USERS,
  }),
  'user.last_of_role_disabled': (c) => ({
    sentence: `Disattivata l’ultima persona con un ruolo di controllo: ${who(c)}.`,
    meaning: 'Finché nessuno prende quel ruolo, alcune decisioni non hanno chi le conferma.',
    todo: 'Nomina al più presto una persona in quel ruolo.',
    link: USERS,
  }),
  'user.deactivation_conflict_of_interest': (c) => ({
    sentence: `Disattivazione di ${who(c)} fatta da chi era parte in causa.`,
    meaning: 'Chi ha disattivato la persona aveva un interesse nelle attività che lei seguiva.',
    todo: 'Controlla a chi sono passate le sue attività e se la disattivazione era giustificata.',
    link: USERS,
  }),
  'auth.mfa_reset': (c) => ({
    sentence: `Secondo fattore di ${who(c)} azzerato.`,
    meaning: 'Senza secondo fattore si entra con la sola password finché la persona non lo riattiva. Per chi governa serve la conferma di una seconda persona.',
    todo: `Niente, se ${who(c)} aveva perso il telefono. Se non lo sapeva, avvisa la persona e fai cambiare la password.`,
    link: USERS,
  }),
  'auth.activation_code_locked': (c) => ({
    sentence: `Collegamento di consegna per ${who(c)} annullato dopo troppi codici di attivazione sbagliati.`,
    meaning: 'Qualcuno aveva il collegamento ma non il codice. Nessuno è entrato. La persona non può entrare finché non riceve una nuova consegna.',
    todo: 'Chiedi a chi aveva il collegamento se l’ha dato alla persona. Poi chiedi un nuovo collegamento da «Utenti e accessi»: lo conferma una seconda persona.',
    link: USERS,
  }),
  'auth.activation_code_shown': (c) => ({
    sentence: `${by(c)} ha letto il codice di attivazione per ${who(c)}.`,
    meaning: 'Il codice è l’altra metà del collegamento di consegna: si mostra una sola volta a chi ha proposto la nomina, che lo dà di persona alla persona interessata.',
    todo: NOTHING_IF_EXPECTED('la nomina'),
    link: USERS,
  }),
  'auth.handover_not_delivered': (c) => ({
    sentence: `Collegamento nuovo per ${who(c)} non consegnato: il codice di attivazione non aveva a chi andare.`,
    meaning: 'Chi aveva proposto la nomina non è più attivo. Nessuno ha ricevuto metà della consegna: la persona non entra finché due persone non le danno collegamento e codice.',
    todo: 'Apri l’attività «Consegnare le credenziali» e chiedi un nuovo collegamento da «Utenti e accessi».',
    link: USERS,
  }),
  'auth.sessions_suspended': (c) => ({
    sentence: `${by(c)} ha chiuso le sessioni di ${who(c)} chiedendone la disattivazione.`,
    meaning: 'Chi governa o amministra non si disattiva da una persona sola: la richiesta chiude subito le sessioni e la disattivazione vale con la conferma di una seconda persona.',
    todo: `Se puoi confermare, guarda la proposta in «Utenti e accessi». Se non te lo aspettavi, chiedi a ${by(c)} perché.`,
    link: USERS,
  }),
  'role.disable_confirmed': (c) => ({
    sentence: `Una seconda persona ha confermato la disattivazione di ${who(c)}.`,
    meaning: 'Per chi governa o amministra la disattivazione vale solo con questa conferma (o dopo un’attesa se nessun altro può confermare).',
    todo: NOTHING_IF_EXPECTED('la disattivazione'),
    link: USERS,
  }),
  'role.enable_confirmed': (c) => ({
    sentence: `Una seconda persona ha confermato la riattivazione di ${who(c)}.`,
    meaning: 'Per chi governa o amministra la riattivazione vale solo con questa conferma (giro 28): una disattivazione decisa in due non la annulla una persona sola.',
    todo: NOTHING_IF_EXPECTED('la riattivazione'),
    link: USERS,
  }),
  'role.proposal_lapsed': (c) => ({
    sentence: `Una proposta che riguardava ${who(c)} è decaduta: chi l’aveva fatta non è più attivo.`,
    meaning: 'Le proposte di una persona disattivata non si confermano più.',
    todo: 'Se serve ancora, la rifà un amministratore attivo.',
    link: USERS,
  }),
  'role.mfa_reset_confirmed': (c) => ({
    sentence: `Una seconda persona ha confermato l’azzeramento del secondo fattore di ${who(c)}.`,
    meaning: 'L’azzeramento per chi governa vale solo con questa conferma.',
    todo: 'Niente.',
    link: USERS,
  }),
  'role.credential_released': (c) => ({
    sentence: `Credenziali di ${who(c)} consegnate dopo l’attesa, senza una seconda persona.`,
    meaning: 'Nessuno poteva confermare: dopo il periodo di attesa il collegamento è stato consegnato comunque. È il caso in cui conviene guardare con più attenzione.',
    todo: `Chiedi a ${who(c)} se aveva chiesto lei o lui il collegamento. Se non l’aveva chiesto, disattiva l’accesso e avvisa il vertice.`,
    link: USERS,
  }),
  'auth.invite_released_after_wait': (c) => ({
    sentence: `Invito di ${who(c)} consegnato dopo l’attesa, senza una seconda persona.`,
    meaning: 'Nessuno poteva confermare l’invito: dopo il periodo di attesa è stato consegnato a chi l’aveva chiesto.',
    todo: `Controlla che ${who(c)} sia davvero una persona dell’organizzazione e che abbia ricevuto lei o lui l’accesso.`,
    link: USERS,
  }),
  'access.strict_enabled': (c) => ({
    sentence: `${by(c)} ha acceso il governo rigoroso degli accessi.`,
    meaning: 'Da ora nomine ai ruoli di governo, amministrazione degli accessi, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona.',
    todo: NOTHING_IF_EXPECTED('il cambio'),
    link: USERS,
  }),
  'access.strict_disabled': (c) => ({
    sentence: 'Il governo rigoroso degli accessi è stato spento.',
    meaning: 'Da ora chi amministra gli accessi crea persone, assegna ruoli e gestisce gli accessi da solo, con effetto immediato. Le proposte sugli accessi in attesa sono decadute.',
    todo: 'Se non era atteso, avvisa subito il vertice e riaccendilo da «Persone e accessi».',
    link: USERS,
  }),
  'access.strict_off_proposed': (c) => ({
    sentence: `${by(c)} propone di spegnere il governo rigoroso degli accessi.`,
    meaning: 'Spento, una persona sola con l’amministrazione degli accessi può dare ruoli di governo con effetto immediato: per questo spegnerlo vuole la conferma di una seconda persona.',
    todo: 'Se non era atteso, respingi la proposta da «Persone e accessi».',
    link: USERS,
  }),
  'access.strict_off_rejected': (c) => ({
    sentence: `${by(c)} ha respinto la proposta di spegnere il governo rigoroso degli accessi.`,
    meaning: 'Il governo rigoroso degli accessi resta acceso.',
    todo: 'Niente.',
    link: USERS,
  }),
  'access.strict_off_cancelled': (c) => ({
    sentence: `${by(c)} ha annullato la proposta di spegnere il governo rigoroso degli accessi.`,
    meaning: 'Il governo rigoroso degli accessi resta acceso.',
    todo: 'Niente.',
    link: USERS,
  }),
  'access.strict_off_lapsed': () => ({
    sentence: 'Una proposta di spegnere il governo rigoroso degli accessi è decaduta: chi l’aveva fatta non è più un amministratore attivo.',
    meaning: 'Il governo rigoroso degli accessi resta acceso; la proposta non blocca più quelle nuove.',
    todo: 'Niente.',
    link: USERS,
  }),
  'access.strict_off_expired': () => ({
    sentence: 'Una proposta di spegnere il governo rigoroso degli accessi è scaduta senza conferma.',
    meaning: 'Il governo rigoroso degli accessi resta acceso.',
    todo: 'Niente.',
    link: USERS,
  }),
  'access.handover_tasks_cancelled': () => ({
    sentence: 'Allo spegnimento del governo rigoroso degli accessi sono stati annullati i compiti di passaggio delle credenziali ancora aperti.',
    meaning: 'Con il governo rigoroso spento le credenziali non passano più di mano in due persone.',
    todo: 'Niente.',
    link: USERS,
  }),
  'auth.invite_shown_to_confirmer': (c) => ({
    sentence: `Il collegamento di accesso di ${who(c)} è stato mostrato a chi doveva confermarlo.`,
    meaning: 'Per chi governa il collegamento va alla seconda persona, che lo consegna; a chi ha proposto va solo il codice di attivazione (o parte per e-mail all’indirizzo confermato): servono entrambi.',
    todo: 'Niente.',
    link: USERS,
  }),
  'auth.password_reset_requested': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha chiesto una nuova password.`,
    meaning: 'Chi amministra gli accessi può generare il collegamento per scegliere una nuova password.',
    todo: 'Se non l’ha chiesta la persona, non generare il collegamento e avvisala.',
    link: USERS,
  }),
  'auth.reset_link_self_service': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha chiesto una nuova password e ha ricevuto per e-mail il collegamento.`,
    meaning: 'Con il governo rigoroso degli accessi spento e la posta attiva, «Password dimenticata?» spedisce direttamente alla persona un collegamento che vale una volta sola e per poco tempo; il secondo fattore resta richiesto.',
    todo: 'Se non l’ha chiesta la persona, avvisala: la sua password non cambia finché non apre il collegamento.',
    link: USERS,
  }),
  'auth.reset_link_issued': (c) => ({
    sentence: `Generato un collegamento per una nuova password di ${who(c)}.`,
    meaning: 'Con il collegamento si sceglie una nuova password; vale per poco tempo e una volta sola.',
    todo: NOTHING_IF_EXPECTED('il collegamento'),
    link: USERS,
  }),
  'auth.invite_issued': (c) => ({
    sentence: `Generato un invito di accesso per ${who(c)}.`,
    meaning: 'Con l’invito la persona sceglie la sua password; vale per poco tempo e una volta sola.',
    todo: NOTHING_IF_EXPECTED('l’invito'),
    link: USERS,
  }),
  'auth.password_reset': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha scelto una nuova password con il collegamento ricevuto.`,
    meaning: 'Le altre sessioni della persona sono state chiuse.',
    todo: 'Niente.',
    link: USERS,
  }),
  'auth.invite_accepted': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha accettato l’invito e scelto la sua password.`,
    meaning: 'Da ora la persona accede con le sue credenziali.',
    todo: 'Niente.',
    link: USERS,
  }),
  'auth.password_changed': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha cambiato la sua password.`,
    meaning: 'Un cambio fatto dalla persona stessa, con la password di prima: le altre sue sessioni sono state chiuse.',
    todo: 'Niente.',
  }),
  'auth.mfa_enabled': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha attivato il secondo fattore.`,
    meaning: 'Da ora per entrare servono la password e il codice dell’app.',
    todo: 'Niente.',
  }),
  'auth.mfa_disabled': (c) => ({
    sentence: `${who(c).charAt(0).toUpperCase() + who(c).slice(1)} ha disattivato il secondo fattore.`,
    meaning: 'Da ora la persona entra con la sola password. Per alcuni ruoli il secondo fattore è obbligatorio e verrà chiesto di nuovo.',
    todo: `Se ${who(c)} ha un ruolo di governo, chiedi di riattivarlo.`,
    link: USERS,
  }),
  'auth.recovery_code_used': (c) => ({
    sentence: `Accesso di ${who(c)} con un codice di recupero.`,
    meaning: 'I codici di recupero servono quando non si ha il telefono con l’app. Ognuno vale una volta sola.',
    todo: `Niente, se ${who(c)} aveva perso il telefono. Altrimenti chiedi subito se era lei o lui.`,
    link: USERS,
  }),
  'auth.logout_everywhere': (c) => ({
    sentence: `Uscita da tutti i dispositivi per ${who(c)}.`,
    meaning: 'Tutte le sessioni aperte della persona sono state chiuse: di solito si fa dopo aver perso un dispositivo.',
    todo: 'Niente.',
  }),
};

const SEGREGATION_LINK: Record<string, { label: string; href: string }> = {
  action: { label: 'Apri le azioni', href: '/azioni' },
  incident: { label: 'Apri gli incidenti', href: '/incidenti' },
  vendor: { label: 'Apri i fornitori', href: '/fornitori' },
  task: { label: 'Apri le attività', href: '/attivita' },
  evidence: { label: 'Apri gli impieghi', href: '/sistemi' },
  system: { label: 'Apri gli impieghi', href: '/sistemi' },
  engagement: { label: 'Apri le verifiche', href: '/verifiche' },
  oversight: { label: 'Apri la sorveglianza', href: '/sorveglianza' },
};

/** Le frasi escono dal glossario (alla fonte): niente codici interni né termini ritirati. */
function finish(t: Text): Pick<SecurityItem, 'sentence' | 'meaning' | 'todo' | 'link'> {
  return { sentence: presentText(t.sentence).text, meaning: presentText(t.meaning).text, todo: presentText(t.todo).text, link: t.link ?? null };
}

/* ------------------------------------------------------------------ lettura */

const rowsOf = <T>(r: unknown) => (r as { rows: T[] }).rows;
const iso = (d: Date | string) => new Date(d).toISOString();
/** Giro 35 (R32-2): scarto ammesso fra l'istante dichiarato della copertura e l'inizio della transazione. */
export const PAIR_SKEW = '2 minutes';

export type SecurityLoad = { items: SecurityItem[]; truncated: boolean };

/**
 * Tutte le voci del periodo per l'organizzazione (ordinate dalla più recente). Le regole «da guardare» si calcolano
 * sull'insieme del periodo, prima del filtro per gruppo e della paginazione.
 */
export async function loadSecurityItems(db: Executor, tenantId: string, from: Date): Promise<SecurityLoad> {
  const L = SECURITY_VIEW_LIMITS;
  const fromIso = from.toISOString();
  let truncated = false;
  const items: SecurityItem[] = [];

  // 1. eventi di sicurezza (accessi) — SOLO quelli dell'organizzazione: mai le righe senza organizzazione
  const sec = rowsOf<{ id: string; kind: string; user_id: string | null; source_ip: string | null; user_agent: string | null; count: number; first_at: Date; last_at: Date; bucket_start: Date; name: string | null }>(
    await db.execute(sql`
      select s.id, s.kind, s.user_id, s.source_ip, s.user_agent, s.count, s.first_at, s.last_at, s.bucket_start, u.name
      from security_events s left join users u on u.id = s.user_id and u.tenant_id = s.tenant_id
      where s.tenant_id = ${tenantId} and s.last_at >= ${fromIso}::timestamptz and s.kind in (${sql.join(ACCESS_KINDS.map((k) => sql`${k}`), sql`, `)})
      order by s.last_at desc, s.id desc limit ${L.rowsPerSource + 1}`),
  );
  if (sec.length > L.rowsPerSource) truncated = true;
  const failedPerQuarter = new Map<string, number>();
  for (const r of sec.slice(0, L.rowsPerSource)) {
    if (r.kind === 'auth.login_failed' && r.user_id) {
      const k = `${r.user_id}|${iso(r.bucket_start)}`;
      failedPerQuarter.set(k, (failedPerQuarter.get(k) ?? 0) + Number(r.count));
    }
  }
  for (const r of sec.slice(0, L.rowsPerSource)) {
    const count = Number(r.count);
    const attention = r.kind === 'auth.login_failed' && !!r.user_id && (failedPerQuarter.get(`${r.user_id}|${iso(r.bucket_start)}`) ?? 0) >= L.failedLoginsPerQuarter;
    const minutes = Math.round((new Date(r.last_at).getTime() - new Date(r.first_at).getTime()) / 60_000);
    const tpl = SEC_TEXT[r.kind];
    if (!tpl) continue;
    items.push({
      id: `se:${r.id}`,
      group: 'access',
      firstAt: iso(r.first_at),
      lastAt: iso(r.last_at),
      count,
      attention,
      ...finish(tpl({ count, person: r.name, actor: null, minutes, attention })),
      personName: r.name,
      technical: { kind: r.kind, source: 'security_events', sourceIp: r.source_ip, userAgent: r.user_agent, summary: null, detail: null },
    });
  }

  // 2. voci del registro (testo memorizzato identico, solo nel blocco tecnico)
  const actions = Object.keys(AUDIT_GROUP);
  // giro 32 (R31-1): per gli eventi scritti dal database si guarda se nella STESSA transazione (scritta dal database,
  // non dichiarata) c'è l'evento della piattaforma corrispondente sulla stessa persona
  // giro 35 (R32-2): l'istante dell'evento della piattaforma (`occurred_at`) lo può scrivere chi inserisce la riga; per
  // abbinare conta solo quello che scrive il database. L'evento «di copertura» vale solo se il suo `occurred_at` cade
  // entro PAIR_SKEW dall'inizio della transazione stampato dal trigger (`db_tx_started_at`): una copertura retrodatata
  // (o messa nel futuro) non nasconde più il `db.*`, che resta «da guardare». Gli eventi veri della piattaforma hanno
  // `occurred_at` = inizio della transazione (valore predefinito del database).
  // giro 37 (R35-1): non basta «c'è un evento»: si leggono gli eventi COERENTI (PAIR_COHERENT) che possono coprire il
  // `db.*`, e l'abbinamento uno a uno si fa qui sotto (matchOneToOne)
  const pairCands = sql.join(
    Object.entries(DB_EVENT_PAIRS).map(([dbAction, appActions]) => sql`when a.action = ${dbAction} then array(
      select b.id::text from audit_events b
      where b.tenant_id = a.tenant_id and b.db_txid = a.db_txid and b.db_tx_started_at = a.db_tx_started_at
        and b.entity_type = a.entity_type and b.entity_id = a.entity_id
        and b.occurred_at between b.db_tx_started_at - ${PAIR_SKEW}::interval and b.db_tx_started_at + ${PAIR_SKEW}::interval
        and b.action in (${sql.join(appActions.map((k) => sql`${k}`), sql`, `)})
        and ${PAIR_COHERENT}
      order by b.id)`),
    sql` `,
  );
  // giro 36: comando di primo avvio e di recupero (girano SOLO come proprietario dello schema). Chi ha scritto una riga
  // lo dice il database: `db_session_user` (0067) sulle righe nuove; sulle righe `db.*` di prima della 0067 il trigger
  // aveva già scritto `after.dbUser` = session_user. Una riga `db.*` falsa scritta a mano da agh_app non conta: se dice
  // «proprietario» nasconde al più sé stessa, mentre il cambio vero di agh_app ha la sua riga con agh_app.
  const OWNERS = sql`array(select r.rolname::text from pg_roles r where r.rolsuper
    or r.oid = (select c.relowner from pg_class c where c.oid = to_regclass('public.auth_accounts')))`;
  const sameTx = (x: string, y: string) =>
    sql.raw(`${y}.tenant_id = ${x}.tenant_id and ${y}.db_txid = ${x}.db_txid and ${y}.db_tx_started_at = ${x}.db_tx_started_at`);
  // un cambio scritto dal database COPERTO dal comando da riga di comando: scritto dal proprietario e, nella stessa
  // transazione, sulla stessa persona, l'evento `auth.admin_bootstrapped` (anch'esso del proprietario, se timbrato)
  // giro 37 (R35-1): anche qui solo voci coerenti con il cambio (CONSOLE_COHERENT) e uno a uno (matchOneToOne)
  const consoleCands = sql`case when a.action like 'db.%' and a.db_txid is not null and a.entity_type = 'user'
    and coalesce(a.db_session_user, a.after->>'dbUser') = any(${OWNERS})
    then array(select b.id::text from audit_events b where ${sameTx('a', 'b')}
      and b.entity_type = 'user' and b.entity_id = a.entity_id and b.action = 'auth.admin_bootstrapped'
      and b.occurred_at between b.db_tx_started_at - ${PAIR_SKEW}::interval and b.db_tx_started_at + ${PAIR_SKEW}::interval
      and (b.db_session_user is null or b.db_session_user = any(${OWNERS}))
      and ${CONSOLE_COHERENT}
      order by b.id) end`;
  // per `auth.admin_bootstrapped`: scritta da chi non è il proprietario (righe dalla 0067 in poi) → non viene dal comando
  const writerNotOwner = sql`(a.db_session_user is not null and not (a.db_session_user = any(${OWNERS})))`;
  // scritta dal proprietario? righe dalla 0067: lo dice `db_session_user`; righe di prima: nella stessa transazione c'è un
  // cambio `db.*` registrato dal database per il proprietario (il primo avvio dà sempre l'amministrazione: c'è sempre)
  const writerOwner = sql`(case when a.db_session_user is not null then a.db_session_user = any(${OWNERS})
    else exists (select 1 from audit_events d where ${sameTx('a', 'd')} and d.action like 'db.%' and d.after->>'dbUser' = any(${OWNERS})) end)`;
  // ed è il primo avvio? nella stessa transazione è nata l'organizzazione (`tenant.created`)
  const setupTx = sql`exists (select 1 from audit_events t where ${sameTx('a', 't')}
    and t.action = 'tenant.created' and t.entity_type = 'tenant' and t.entity_id = a.tenant_id)`;
  // giro 38: comando di seme. Un cambio di ruoli o accessi scritto dal PROPRIETARIO (lo dice il database) nella stessa
  // transazione della voce `seed.demo_loaded` scritta anch'essa dal proprietario: dati dimostrativi, non si ripete
  const seedTx = sql`(a.action in ('db.role_or_admin_changed', 'db.access_state_changed') and a.db_txid is not null
    and coalesce(a.db_session_user, a.after->>'dbUser') = any(${OWNERS})
    and exists (select 1 from audit_events s where ${sameTx('a', 's')} and s.action = ${SEED_LOADED_ACTION}
      and s.entity_type = 'tenant' and s.entity_id = a.tenant_id and s.db_session_user = any(${OWNERS})))`;
  // giro 38 (R37-1): voce della piattaforma che, nella stessa transazione e sulla stessa persona, ha accanto un cambio del
  // database e NON ne racconta nessuno (valori, tipo, direzione): contraddice il fatto vero
  const coverActions = [...new Set(Object.values(DB_EVENT_PAIRS).flat())];
  const inDb = sql.join(Object.keys(DB_EVENT_PAIRS).map((x) => sql`${x}`), sql`, `);
  const incoherentSql = sql`(a.action in (${sql.join(coverActions.map((x) => sql`${x}`), sql`, `)}) and a.db_txid is not null
    and exists (select 1 from audit_events d where ${sameTx('a', 'd')} and d.entity_type = a.entity_type and d.entity_id = a.entity_id and d.action in (${inDb}))
    and not exists (select 1 from audit_events d where ${sameTx('a', 'd')} and d.entity_type = a.entity_type and d.entity_id = a.entity_id
      and d.action in (${inDb}) and ${sql.raw(sameFact('d', 'a'))}))`;
  // giro 38 (R37-1): i cambi del database che la voce della piattaforma racconta davvero (la sua frase viene da loro,
  // anche quando a coprire il cambio è un'altra voce della stessa operazione)
  const toldSql = sql`case when a.action in (${sql.join(coverActions.map((x) => sql`${x}`), sql`, `)}) and a.db_txid is not null then
    (select coalesce(jsonb_agg(jsonb_build_object('action', d.action, 'before', d.before, 'after', d.after) order by d.chain_seq), '[]'::jsonb)
       from audit_events d where ${sameTx('a', 'd')} and d.entity_type = a.entity_type and d.entity_id = a.entity_id
        and d.action in (${inDb}) and ${sql.raw(sameFact('d', 'a'))}) end`;
  const aud = rowsOf<{ id: string; action: string; actor_id: string | null; actor_name: string | null; entity_type: string; summary: string; occurred_at: Date; via_role_change: boolean | null; stamped: boolean; pair_cands: string[] | null; console_cands: string[] | null; slot: string; console_kind: Ctx['console'] | null; access_admin: string | null; target_name: string | null; seed_tx: boolean; seed_kind: Ctx['seed'] | null; incoherent: boolean; created_cover: boolean; told_facts: Fact[] | null }>(
    await db.execute(sql`
      select a.id, a.action, a.actor_id, a.actor_name, a.entity_type, a.summary, a.occurred_at,
             ${seedTx} as seed_tx,
             case when a.action <> ${SEED_LOADED_ACTION} then null
                  when a.db_session_user is not null and a.db_session_user = any(${OWNERS}) then 'owner' else 'forged' end as seed_kind,
             ${incoherentSql} as incoherent,
             ${toldSql} as told_facts,
             (a.action = 'role.appointed' and coalesce(a.before @> '{"role": null}'::jsonb, false)) as created_cover,
             coalesce((a.after->>'viaRoleChange')::boolean, (a.after->>'viaAccessPoint')::boolean, (a.after->>'viaMailPoint')::boolean) as via_role_change,
             (a.db_txid is not null) as stamped,
             case when a.db_txid is null then null ${pairCands} end as pair_cands,
             ${consoleCands} as console_cands,
             ${SLOT_SQL} as slot,
             case when a.action <> 'auth.admin_bootstrapped' then null
                  when a.db_txid is null then 'legacy'
                  when ${writerNotOwner} then 'forged'
                  when ${writerOwner} and ${setupTx} then 'setup'
                  else 'recovery' end as console_kind,
             case when a.action = 'auth.admin_bootstrapped' then a.after->>'accessAdmin' end as access_admin,
             u.name as target_name
      from audit_events a left join users u on a.entity_type = 'user' and u.id = a.entity_id and u.tenant_id = a.tenant_id
      where a.tenant_id = ${tenantId} and a.occurred_at >= ${fromIso}::timestamptz and a.action in (${sql.join(actions.map((k) => sql`${k}`), sql`, `)})
      order by a.occurred_at desc, a.id desc limit ${L.rowsPerSource + 1}`),
  );
  if (aud.length > L.rowsPerSource) truncated = true;
  const segPerDay = new Map<string, number>();
  const segKey = (r: { actor_id: string | null; actor_name: string | null; occurred_at: Date }) => `${r.actor_id ?? r.actor_name ?? '-'}|${romeDay(new Date(r.occurred_at))}`;
  for (const r of aud.slice(0, L.rowsPerSource)) if (r.action === 'security.segregation_denied') segPerDay.set(segKey(r), (segPerDay.get(segKey(r)) ?? 0) + 1);
  const ALWAYS = new Set(['auth.login_locked', 'auth.mfa_locked', 'role.credential_released', 'auth.invite_released_after_wait', 'role.ping_pong']);
  // giro 37 (R35-1): abbinamento uno a uno fra i cambi `db.*` e le voci coerenti che li coprono. Una voce del comando da
  // riga di comando copre a qualunque condizione (giro 36); una voce della piattaforma solo i cambi dichiarati dal punto
  // unico (gli altri restano «da guardare» comunque, e non consumano coperture).
  const shown = aud.slice(0, L.rowsPerSource);
  const matched = matchOneToOne(
    shown
      .filter((r) => Object.hasOwn(DB_EVENT_PAIRS, r.action) && r.stamped && !r.seed_tx)
      .map((r) => ({
        id: r.id,
        cands: [
          ...(r.console_cands ?? []).map((c) => `c:${c}|${r.slot}`),
          ...(r.via_role_change === true ? (r.pair_cands ?? []).map((c) => `p:${c}|${r.slot}`) : []),
        ],
      })),
  );
  for (const r of shown) {
    const isDb = Object.hasOwn(DB_EVENT_PAIRS, r.action);
    // giro 38: i cambi dei dati dimostrativi (comando di seme, proprietario, stessa transazione) non si ripetono
    if (isDb && r.seed_tx) continue;
    const cover = matched.get(r.id);
    // giro 36: il cambio fatto dal comando di primo avvio o di recupero non si ripete: lo racconta la sua voce
    // (`auth.admin_bootstrapped`), con le parole giuste e, per il recupero, «da guardare»
    if (isDb && cover?.startsWith('c:')) continue;
    // i cambi scritti dal database che duplicano l'evento della piattaforma non si ripetono: si mostrano solo quelli fatti
    // FUORI dalla piattaforma. Giro 32 (R31-1): la dichiarazione del punto unico non basta, serve l'evento della
    // piattaforma nella stessa transazione; gli eventi scritti prima della 0062 (senza transazione) seguono la regola di prima.
    // Giro 37 (R35-1): l'evento deve raccontare lo stesso cambio, e copre un solo cambio.
    const declaredOnly = isDb && r.via_role_change === true && r.stamped && !cover?.startsWith('p:');
    if (isDb && r.via_role_change === true && !declaredOnly) continue;
    const group = AUDIT_GROUP[r.action];
    const tpl = AUDIT_TEXT[r.action];
    if (!group || !tpl) continue;
    const consoleKind = r.console_kind ?? undefined;
    const seedKind = r.seed_kind ?? undefined;
    // giro 38 (R37-1): una voce della piattaforma che contraddice il cambio registrato dal database è da guardare
    const incoherent = !isDb && r.incoherent === true;
    const attention =
      ALWAYS.has(r.action) ||
      isDb ||
      incoherent ||
      consoleKind === 'recovery' ||
      consoleKind === 'forged' ||
      seedKind === 'forged' ||
      (r.action === 'security.segregation_denied' && (segPerDay.get(segKey(r)) ?? 0) >= L.segregationPerDay);
    const person = group === 'segregation' ? r.actor_name : r.target_name;
    const ctx: Ctx = { count: 1, person, actor: r.actor_name, minutes: 0, attention, declaredOnly, console: consoleKind, seed: seedKind, accessAdmin: r.access_admin === null ? undefined : r.access_admin !== 'false' };
    const t = incoherent ? INCOHERENT(ctx) : tpl(ctx);
    // giro 38 (R37-1): la voce che copre cambi del database li racconta con i loro valori (prima e dopo scritti dal
    // trigger), non con il proprio nome
    const facts = r.told_facts;
    if (!incoherent && facts?.length) {
      const s = coverSentence(r.action, ctx, facts, r.created_cover === true);
      if (s) t.sentence = s;
    }
    if (group === 'segregation') t.link = SEGREGATION_LINK[r.entity_type] ?? null;
    items.push({
      id: `ae:${r.id}`,
      group,
      firstAt: iso(r.occurred_at),
      lastAt: iso(r.occurred_at),
      count: 1,
      attention,
      ...finish(t),
      personName: person,
      technical: { kind: r.action, source: 'audit_events', sourceIp: null, userAgent: null, summary: r.summary, detail: null },
    });
  }

  // 3. verifica della catena: tutte quelle non riuscite; di quelle riuscite solo l'ultima per catena nel periodo
  const checks = rowsOf<{ id: string; chain_table: string; checked_at: Date; ok: boolean; rows_checked: string; broken_at_seq: string | null; detail: string | null }>(
    await db.execute(sql`
      select id, chain_table, checked_at, ok, rows_checked::text, broken_at_seq::text, detail from event_chain_checks
      where tenant_id = ${tenantId} and checked_at >= ${fromIso}::timestamptz order by checked_at desc, id desc limit ${L.rowsPerSource + 1}`),
  );
  if (checks.length > L.rowsPerSource) truncated = true;
  // l'ultima verifica di ogni catena (anche prima del periodo): «da guardare» solo se la più recente non è riuscita
  const latest = rowsOf<{ id: string }>(
    await db.execute(sql`select distinct on (chain_table) id from event_chain_checks where tenant_id = ${tenantId} order by chain_table, checked_at desc, id desc`),
  ).map((r) => r.id);
  const okShown = new Set<string>();
  for (const c of checks.slice(0, L.rowsPerSource)) {
    if (c.ok && okShown.has(c.chain_table)) continue;
    if (c.ok) okShown.add(c.chain_table);
    const what = c.chain_table === 'audit_events' ? 'del registro dell’organizzazione' : 'degli eventi di sicurezza';
    const attention = !c.ok && latest.includes(c.id);
    const t: Text = c.ok
      ? {
          sentence: `La verifica della catena ${what} è andata bene: nessuna voce è stata modificata (${Number(c.rows_checked)} voci controllate).`,
          meaning: 'Ogni giorno la piattaforma ricalcola le impronte del registro: se qualcuno cambiasse o togliesse una voce, lo vedresti qui.',
          todo: 'Niente.',
          link: { label: 'Apri il registro non alterabile', href: '/registro' },
        }
      : {
          sentence: `La verifica della catena ${what} non torna dalla voce ${c.broken_at_seq ?? '?'} in poi.`,
          meaning: 'Una voce del registro è stata cambiata, tolta o inserita dopo la scrittura, fuori dalle regole della piattaforma.',
          todo: attention
            ? 'Confronta subito con l’impronta di testa conservata fuori dal sistema e avvisa chi gestisce il database.'
            : 'Una verifica successiva è andata bene: controlla comunque che cosa era successo.',
          link: { label: 'Apri il registro non alterabile', href: '/registro' },
        };
    items.push({
      id: `ck:${c.id}`,
      group: 'chain',
      firstAt: iso(c.checked_at),
      lastAt: iso(c.checked_at),
      count: 1,
      attention,
      ...finish(t),
      personName: null,
      technical: { kind: c.ok ? 'event_chain_check.ok' : 'event_chain_check.broken', source: 'event_chain_checks', sourceIp: null, userAgent: null, summary: null, detail: c.detail },
    });
  }

  // 4. giro automatico
  const jobs = rowsOf<{ id: string; job: string; message: string; consecutive: number; first_failed_at: Date; last_failed_at: Date; resolved_at: Date | null }>(
    await db.execute(sql`
      select id, job, message, consecutive, first_failed_at, last_failed_at, resolved_at from job_item_failures
      where tenant_id = ${tenantId} and last_failed_at >= ${fromIso}::timestamptz order by last_failed_at desc, id desc limit ${L.rowsPerSource + 1}`),
  );
  if (jobs.length > L.rowsPerSource) truncated = true;
  for (const f of jobs.slice(0, L.rowsPerSource)) {
    const open = !f.resolved_at;
    const n = Number(f.consecutive);
    const attention = open && n >= L.jobRoundsStuck;
    const t: Text = {
      sentence: open
        ? `Il giro automatico non riesce a fare un lavoro (${jobLabel(f.job)})${n > 1 ? ` da ${n} giri` : ''}.`
        : `Il giro automatico aveva saltato un lavoro (${jobLabel(f.job)}); poi è andato a posto.`,
      meaning: 'Ogni pochi minuti la piattaforma fa scattare scadenze e solleciti; un oggetto con un dato sbagliato viene saltato e gli altri proseguono.',
      todo: attention ? 'Il problema non si risolve da solo: apri il giro automatico e correggi il dato indicato.' : open ? 'Niente per ora: se resta per più giri, diventa da guardare.' : 'Niente: si è risolto.',
      link: { label: 'Apri il giro automatico', href: '/giro-automatico' },
    };
    items.push({
      id: `jf:${f.id}`,
      group: 'jobs',
      firstAt: iso(f.first_failed_at),
      lastAt: iso(f.last_failed_at),
      count: n,
      attention,
      ...finish(t),
      personName: null,
      // giro 37 (R35-3): per l'invio delle e-mail solo l'esito generico, anche sulle righe scritte prima
      technical: { kind: 'job.item_failed', source: 'job_item_failures', sourceIp: null, userAgent: null, summary: null, detail: publicJobMessage(f.job, f.message) },
    });
  }

  items.sort(compareItems);
  return { items, truncated };
}

/** Ordine stabile: ultimo istante più recente prima, poi identificativo (serve alla paginazione). */
export function compareItems(a: Pick<SecurityItem, 'lastAt' | 'id'>, b: Pick<SecurityItem, 'lastAt' | 'id'>): number {
  const d = Date.parse(b.lastAt) - Date.parse(a.lastAt);
  return d !== 0 ? d : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export const cursorOf = (i: Pick<SecurityItem, 'lastAt' | 'id'>) => `${Date.parse(i.lastAt)}.${i.id}`;
export const CURSOR_RE = /^(\d{1,16})\.((?:se|ae|ck|jf):[0-9a-f-]{36})$/;
/** La voce viene dopo il cursore nell'ordine della lista? */
export function afterCursor(i: Pick<SecurityItem, 'lastAt' | 'id'>, cursor: string): boolean {
  const m = CURSOR_RE.exec(cursor);
  if (!m) return true;
  return compareItems({ lastAt: new Date(Number(m[1])).toISOString(), id: m[2] }, i) < 0;
}

export function attentionSummary(items: SecurityItem[]): { count: number; heading: string; sentence: string } {
  const att = items.filter((i) => i.attention);
  if (!att.length) return { count: 0, heading: 'Niente da guardare adesso', sentence: 'Nel periodo scelto non c’è niente di insolito: le voci qui sotto sono normali attività.' };
  return { count: att.length, heading: att.length === 1 ? 'C’è una cosa da guardare adesso' : `Ci sono ${att.length} cose da guardare adesso`, sentence: att[0].sentence };
}

export function countsByGroup(items: SecurityItem[], only?: (i: SecurityItem) => boolean): Record<SecurityGroup, number> {
  const c = Object.fromEntries(SECURITY_GROUPS.map((g) => [g, 0])) as Record<SecurityGroup, number>;
  for (const i of items) if (!only || only(i)) c[i.group]++;
  return c;
}
