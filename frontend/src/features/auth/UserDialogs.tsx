import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage, REAUTH_CANCELLED } from '../../api/client';
import {
  changeUserAdmin,
  changeUserRole,
  createUser,
  isGovernanceRole,
  type AdminChangeResult,
  type ManagedUser,
  type NewUserResult,
  type RoleChangeResult,
  type RoleProposal,
} from '../../api/auth';
import { useStrictAccess, useSystems } from '../../api/hooks';
import { Modal } from '../../components/Modal';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { WhyItMatters } from '../../components/WhyItMatters';
import { whenText } from '../../lib/countdown';
import { lowerFirst } from '../../lib/format';
import { ROLE_LABELS } from '../../session/SessionContext';
import { CopyButton } from './parts';
import { ROLE_HELP } from './UsersAdminPage';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Ruoli che si possono dare a una persona (l'amministratore degli accessi è un flag dell'account, non un ruolo). */
export const ASSIGNABLE_ROLES = ['system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board', 'caio', 'access_admin'];

/** auth-0.1.16: azzeramento applicato con il periodo di attesa: nessun collegamento a nessuno, nasce un'attività di consegna. */
function waitHandoverText(name: string, h: { reset: boolean; deliveredTo: string } | null): string {
  if (!h?.reset) return '';
  return h.deliveredTo === 'none'
    ? t('Le credenziali di {name} sono state azzerate: nessun collegamento è partito, chi governa trova un’attività per consegnarlo.', { name })
    : t('Le credenziali di {name} sono state azzerate.', { name });
}
/** Ruoli per cui il server chiede di norma il secondo fattore (AUTH_MFA_REQUIRED_ROLES): dopo la creazione vale `mfaRequired`. */
const MFA_ROLES = ['caio', 'compliance'];
const label = (r: string) => ROLE_LABELS[r] ?? r;
/** «Anna, Bruno o Carla» */
export const orList = (names: string[]) => (names.length <= 1 ? names[0] ?? '' : t('{list} o {last}', { list: names.slice(0, -1).join(', '), last: names[names.length - 1] }));

/** Errori di invito, cambio di ruolo e nomine, in parole. L'indirizzo non disponibile non dice mai perché (il server non lo rivela). */
export function userAdminError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'EMAIL_NOT_AVAILABLE') return t('Questo indirizzo non si può usare per un nuovo accesso. Usa un altro indirizzo, oppure cerca la persona nell’elenco se fa già parte dell’organizzazione.');
    if (err.code === 'CANNOT_CHANGE_OWN_ROLE') return t('Non puoi cambiare il tuo ruolo né la tua amministrazione degli accessi: chiedi a un altro amministratore.');
    if (err.code === 'LAST_CAIO') return t('È l’unico CAIO attivo: prima nomina un altro CAIO, poi cambia il ruolo di questa persona.');
    if (err.code === 'ROLE_UNCHANGED') return t('Ha già questo ruolo: non c’è niente da cambiare.');
    if (err.code === 'USER_DISABLED') return t('La persona è disattivata: riattivala prima.');
    if (err.code === REAUTH_CANCELLED) return t('Azione annullata: non è cambiato nulla. Per farla, riprova e conferma la tua identità con la password.');
    if (err.code === 'ROLE_CHANGE_BLOCKED') return t('Un auditor non può essere responsabile di impieghi: prima vanno affidati a un’altra persona.');
    if (err.code === 'INVITE_RATE_LIMITED') return rateLimitText(err);
    if (err.status === 403 && err.code !== 'REAUTH_REQUIRED') return t('Solo l’amministratore degli accessi può farlo.');
  }
  return errorMessage(err);
}

/** 429 INVITE_RATE_LIMITED (auth-0.1.10): quanti, in quale finestra e quando si potrà riprovare. */
export function rateLimitText(err: ApiError): string {
  const d = err.details;
  const limit = typeof d.limit === 'number' ? d.limit : null;
  if (d.scope === 'tenant')
    return t('L’organizzazione ha già generato {limit} inviti o proposte di persone nuove nelle ultime 24 ore: è un tetto di sicurezza. Potrai riprovare domani; non è cambiato nulla.', { limit: limit ?? t('il massimo di') });
  return t('Hai già generato {limit} inviti o proposte di persone nuove nell’ultima ora: è un tetto di sicurezza. Potrai riprovare entro un’ora; non è cambiato nulla.', { limit: limit ?? t('il massimo di') });
}

/** Periodo di attesa di una nomina fatta senza seconda persona: il ruolo vale subito, ma con un limite (auth-0.1.10). */
export function waitingText(name: string, until: string): string {
  return t('Il ruolo vale da subito, ma fino al{when} {name} non approva e non prende decisioni che riducono una tutela: è il periodo di attesa, perché nessun’altra persona poteva confermare. Il vertice e i CAIO ne sono avvisati.', { when: whenText(until), name });
}

/** Proposta registrata: chi conferma, e che fino ad allora non cambia niente; senza chi conferma, perché si aspetta e che cosa fare. */
export function proposalText(p: RoleProposal): string {
  if (!p.confirmers.length && p.waitingFor)
    return t('Proposta registrata: {summary}. {reason}{todo}', { summary: p.summary, reason: p.waitingFor.reason, todo: p.waitingFor.todo ? ` ${t('Che cosa fare: {todo}', { todo: lowerFirst(p.waitingFor.todo) })}` : '' });
  const who = p.confirmers.length ? orList(p.confirmers.map((c) => c.name)) : t('una seconda persona (un altro amministratore degli accessi o un membro del vertice)');
  return t('Proposta registrata: {summary}. Vale solo quando la conferma {who}; fino ad allora non cambia niente. Ti avvisiamo quando decide.', { summary: p.summary, who });
}

/** Riga apribile «Perché servono due persone», in parole semplici. */
export function WhyTwoPeople() {
  return (
    <WhyItMatters
      label={t('Perché servono due persone')}
      why={t('Chi ha un ruolo di governo o di controllo (CAIO, vertice, Compliance, auditor) o amministra gli accessi può decidere molto: approvare, ridurre tutele, verificare. Per questo nessuno lo dà da solo: una persona propone, una seconda (un altro amministratore degli accessi o un membro del vertice) conferma. Lo stesso vale per un nuovo collegamento di accesso o per l’azzeramento del secondo fattore di queste persone. Chi propone non vede mai il collegamento: lo riceve chi conferma, che lo consegna.')}
      example={t('Se un account di amministratore venisse rubato, chi lo usa non potrebbe da solo nominarsi un complice auditor o CAIO, né prendersi l’accesso di un collega.')}
    >
      <p className="small">
        {tx('<b>Chi mette le mani su un account ne resta legato per 12 mesi.</b> Chi crea un account, lo invita o gli reimposta l’accesso non conferma, non verifica e non decide sulle cose di quella persona, anche a catena (se Anna ha creato l’account di Bruno e Bruno quello di Carla, Anna resta legata anche a Carla). Per questo a volte una persona non compare fra chi può confermare.', { b: (c) => <strong>{c}</strong> })}
      </p>
      <p className="small">
        {t('Se nell’organizzazione non c’è nessuno che possa confermare: un cambio di ruolo vale subito, ma per 72 ore la persona non approva e non decide riduzioni; un nuovo collegamento o un azzeramento resta fermo 72 ore, la persona interessata è avvisata e può annullarlo. Se però negli ultimi 90 giorni c’era qualcuno che poteva confermare, la proposta resta in attesa finché qualcuno può farlo.')}
      </p>
    </WhyItMatters>
  );
}

/** Proposta senza chi possa confermarla ora: perché si aspetta e che cosa fare (testi del server), e quando scade. */
/**
 * T-217: senza chi possa confermare e senza attesa di 72 ore, la proposta resta ferma (non vale subito) per una delle due
 * regole del contratto: il server non dice quale, il testo le nomina entrambe.
 */
export const WAIT_RULE_TEXT =
  t('Non diventa valida da sola dopo un’attesa, perché negli ultimi 90 giorni c’era qualcuno che poteva confermare oppure perché la persona interessata potrebbe confermare lei stessa.');

export function ProposalWaiting({ p }: { p: RoleProposal }) {
  if (p.confirmers.length || !p.waitingFor) return <p>{proposalText(p)}</p>;
  return (
    <div className="notice" role="note">
      <p style={{ marginTop: 0 }}><strong>{t('Proposta registrata: {summary}.', { summary: p.summary })}</strong>{!p.releaseAt && <> <span className="badge badge--warn">{t('In attesa: nessuno può confermare')}</span></>}</p>
      <p><strong>{t('Perché si aspetta:')}</strong> {p.waitingFor.reason}{!p.releaseAt && <> {WAIT_RULE_TEXT}</>}</p>
      {p.waitingFor.todo && <p style={{ marginBottom: 0 }}><strong>{t('Che cosa fare:')}</strong> {p.waitingFor.todo}</p>}
    </div>
  );
}

/* ---------------- Invita una persona nuova ---------------- */

export function NewUserDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const qc = useQueryClient();
  const ids = { name: useId(), email: useId(), role: useId(), job: useId() };
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [job, setJob] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<NewUserResult | null>(null);
  // auth-0.1.20: con la doppia conferma spenta anche un ruolo di governo vale subito e il collegamento è per chi crea
  const strict = useStrictAccess();
  const m = useMutation({
    mutationFn: createUser,
    onSuccess: (r) => {
      setResult(r);
      const warn = r.originWarning ? ` ${r.originWarning}` : '';
      onDone(
        (r.deliveredTo === 'email'
          ? t('{name} è stata aggiunta come {role}: abbiamo mandato l’invito a {email}.', { name: r.user.name, role: label(role), email: r.user.email })
          : r.deliveredTo === 'confirmer'
          ? [r.noSecondPerson && r.waitingUntil ? t('{name} è stata aggiunta come {role}. {waiting}', { name: r.user.name, role: label(role), waiting: waitingText(r.user.name, r.waitingUntil) }) : '', r.proposal ? proposalText(r.proposal) : ''].filter(Boolean).join(' ')
          : t('{name} è stata aggiunta come {role}: manda il collegamento d’invito per farla entrare.', { name: r.user.name, role: label(role) })) + warn,
      );
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['role-proposals'] });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return setErr(t('Scrivi nome e cognome (almeno 2 caratteri).'));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErr(t('Scrivi un indirizzo e-mail valido, per esempio nome.cognome@azienda.it.'));
    if (!role) return setErr(t('Scegli il ruolo.'));
    setErr(null);
    m.mutate({ name: name.trim(), email: email.trim(), role, jobTitle: job.trim() || undefined });
  }

  // ruolo di governo: il collegamento non torna mai a chi invita (auth-0.1.11), nemmeno senza seconda persona
  if (result?.deliveredTo === 'confirmer') {
    const p = result.proposal;
    return (
      <Modal title={result.noSecondPerson ? t('{name} è aggiunta: il collegamento è in attesa', { name: result.user.name }) : t('Proposta registrata per {name}', { name: result.user.name })} onClose={onClose}>
        {result.noSecondPerson && result.waitingUntil && (
          <p className="notice notice--warn" role="note">
            <strong>{t('Periodo di attesa di 72 ore.')}</strong> {waitingText(result.user.name, result.waitingUntil)}
          </p>
        )}
        {result.originWarning && <p className="notice notice--warn" role="note">{result.originWarning}</p>}
        {p ? <ProposalWaiting p={p} /> : <p>{t('{name} entra come {role} solo quando una seconda persona conferma. Fino ad allora non può entrare.', { name: result.user.name, role: label(role) })}</p>}
        <p className="small">
          {p?.releaseAt
            ? t('Il collegamento d’invito non lo ricevi subito: se nessuno annulla, dal{when} lo liberi tu da «Proposte da confermare». Così nessuno da solo può dare un ruolo di governo o di controllo.', { when: whenText(p.releaseAt) })
            : p?.credentials?.codeTo === 'email'
              ? t('Il collegamento d’invito lo vede solo chi conferma, che lo consegna a {name}: tu non lo ricevi. Il codice di attivazione arriva a {name} per e-mail. Così nessuno da solo può dare un ruolo di governo o di controllo.', { name: result.user.name })
              : t('Alla conferma il collegamento d’invito va a chi conferma, che lo consegna a {name}: tu non lo ricevi. Il codice di attivazione invece lo leggi tu, una volta sola, in «Proposte da confermare», e lo consegni a {name} per un canale diverso dal collegamento (per esempio a voce). Servono entrambi: così nessuno da solo può dare un ruolo di governo o di controllo.', { name: result.user.name })}
        </p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }
  // auth-0.1.12: invio per e-mail acceso, il collegamento non si mostra
  if (result?.deliveredTo === 'email') {
    return (
      <Modal title={t('Invito mandato a {name}', { name: result.user.name })} onClose={onClose}>
        <p role="status">
          {tx('Abbiamo mandato l’invito a <b>{email}</b>.{expiry} Chi lo apre sceglie la propria password.', { b: (c) => <strong>{c}</strong>, email: result.user.email, expiry: result.expiresAt ? ` ${t('Vale fino al{when}.', { when: whenText(result.expiresAt) })}` : '' })}
        </p>
        <p className="small muted">{t('Se non arriva, dalla sua riga «Invia invito» ne manda uno nuovo e annulla quello di prima.')}</p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }
  if (result) {
    const link = result.link ?? '';
    return (
      <Modal title={t('Invito per {name}', { name: result.user.name })} onClose={onClose} description={t('Copia il collegamento e mandalo alla persona (per esempio per e-mail o in chat). Chi lo apre sceglie la propria password.')}>
        <div className="field">
          <label className="field__label" htmlFor="new-user-link">{t('Collegamento d’invito')}</label>
          <input id="new-user-link" className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
          <span className="field__hint">
            {result.expiresAt
              ? t('Vale fino al{when} e si usa una volta sola: aperto e scelta la password, non funziona più. Se scade, generane un altro con «Invia invito» sulla sua riga.', { when: whenText(result.expiresAt) })
              : t('Vale si usa una volta sola: aperto e scelta la password, non funziona più. Se scade, generane un altro con «Invia invito» sulla sua riga.')}
          </span>
        </div>
        <p className="small">
          {result.mfaRequired
            ? t('Per il ruolo {role} serve il secondo fattore: al primo accesso, dopo la password, lo attiverà con un’app sul telefono.', { role: label(role) })
            : t('Per il ruolo {role} il secondo fattore non è obbligatorio: potrà attivarlo da «Il mio accesso».', { role: label(role) })}
        </p>
        <div className="dialog__actions">
          <CopyButton text={link} label={t('Copia il collegamento')} className="btn btn--primary" />
          <button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }

  const gov = strict && isGovernanceRole(role);
  return (
    <Modal title={t('Invita una persona nuova')} onClose={onClose} busy={m.isPending} description={t('La persona entra nella tua organizzazione con il ruolo che scegli. Per i ruoli ordinari ricevi un collegamento d’invito da mandarle: con quello sceglie la password.')}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={ids.name}>{t('Nome e cognome')}</label>
          <input id={ids.name} className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </div>
        <div className="field">
          <label className="field__label" htmlFor={ids.email}>{t('E-mail di lavoro')}</label>
          <input id={ids.email} className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        </div>
        <div className="field">
          <label className="field__label" htmlFor={ids.role}>{t('Ruolo')}</label>
          <select id={ids.role} className="select" value={role} onChange={(e) => setRole(e.target.value)} aria-describedby={`${ids.role}-h`}>
            <option value="">{t('Scegli…')}</option>
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r} value={r}>{label(r)}</option>
            ))}
          </select>
          <span id={`${ids.role}-h`} className="field__hint">
            {role ? (
              <>
                <strong>{label(role)}:</strong> {ROLE_HELP[role]}{' '}
                {MFA_ROLES.includes(role) ? t('Per questo ruolo serve il secondo fattore: lo attiverà al primo accesso.') : t('Per questo ruolo il secondo fattore non è obbligatorio.')}
              </>
            ) : (
              t('Sotto il ruolo trovi che cosa fa e se serve il secondo fattore.')
            )}
          </span>
        </div>
        {gov && (
          <p className="notice" role="note">
            {tx('<b>{role} è un ruolo di governo o di controllo:</b> la tua sarà una proposta. La persona entra solo quando la conferma una seconda persona, che riceve il collegamento d’invito e lo consegna.', { b: (c) => <strong>{c}</strong>, role: label(role) })}
          </p>
        )}
        <div className="field">
          <label className="field__label" htmlFor={ids.job}>{t('Mansione (facoltativa)')}</label>
          <input id={ids.job} className="input" value={job} maxLength={120} onChange={(e) => setJob(e.target.value)} placeholder={t('Per esempio: responsabile ufficio crediti')} />
        </div>
        {(err || m.isError) && (
          <p className="notice notice--warn" role="alert">{err ?? userAdminError(m.error)}</p>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={m.isPending}>{m.isPending ? t('Invio…') : gov ? t('Proponi') : t('Crea l’invito')}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- Cambia ruolo ---------------- */

/** Le conseguenze del cambio, prima di confermare (dal contratto auth-0.1.9), in parole semplici. */
export function roleChangeConsequences(name: string, from: string, to: string): string[] {
  const out: string[] = [];
  out.push(t('Le decisioni in sospeso affidate a {name} che con il ruolo {role} non può più prendere passano a un’altra persona ammessa. Se nessuno può deciderle, le proposte che riducono una tutela decadono e resta tutto com’era.', { name, role: label(to) }));
  out.push(t('Le altre attività aperte che il nuovo ruolo non consente restano a suo nome, segnalate con «Manca chi può farlo»: andranno affidate a un’altra persona.'));
  if (to === 'auditor') {
    out.push(t('Da auditor non può essere responsabile di impieghi: se lo è, prima vanno affidati ad altri.'));
    out.push(t('Ciò su cui ha già lavorato conta come coinvolgimento: non potrà verificarlo in modo indipendente.'));
  }
  if (from === 'auditor' && to !== 'auditor') {
    out.push(t('Esce dalle squadre delle verifiche indipendenti aperte. Le verifiche che conduce passano a un altro auditor indipendente; se non ce n’è, restano sospese finché non ne arriva uno.'));
  }
  out.push(MFA_ROLES.includes(to) ? t('Le sue sessioni aperte si chiudono subito, su tutti i dispositivi: al prossimo accesso vale il ruolo nuovo, e dovrà usare il secondo fattore.') : t('Le sue sessioni aperte si chiudono subito, su tutti i dispositivi: al prossimo accesso vale il ruolo nuovo.'));
  out.push(t('Se è amministratore degli accessi, lo resta: il cambio di ruolo non lo toglie.'));
  return out;
}

function resultText(u: ManagedUser, r: RoleChangeResult): string {
  if (r.status === 'pending_confirmation') return [proposalText(r.proposal), r.originWarning ?? ''].filter(Boolean).join(' ');
  const parts = [t('{name} ora è {role}: le sue sessioni aperte sono state chiuse.', { name: u.name, role: label(r.to) })];
  if (r.waitingUntil) parts.push(waitingText(u.name, r.waitingUntil));
  if (r.decisionsReassigned) parts.push(tp('Una decisione è passata a un’altra persona.|{count} decisioni sono passate a un’altra persona.', r.decisionsReassigned));
  if (r.decisionsLapsed) parts.push(tp('Una proposta è decaduta: nessuno poteva deciderla.|{count} proposte sono decadute: nessuno poteva deciderla.', r.decisionsLapsed));
  if (r.tasksFlagged) parts.push(tp('Un’attività resta a suo nome con «Manca chi può farlo».|{count} attività restano a suo nome con «Manca chi può farlo».', r.tasksFlagged));
  if (r.teamsLeft) parts.push(tp('È uscita da una squadra di verifica.|È uscita da {count} squadre di verifica.', r.teamsLeft));
  if (r.engagementsHandedOver) parts.push(tp('Una verifica che conduceva è passata a un altro auditor.|{count} verifiche che conduceva sono passate a un altro auditor.', r.engagementsHandedOver));
  if (r.engagementsSuspended) parts.push(tp('Una verifica è sospesa in attesa di un auditor.|{count} verifiche sono sospese in attesa di un auditor.', r.engagementsSuspended));
  if (r.mfaRequired) parts.push(t('Al prossimo accesso userà il secondo fattore.'));
  const h = waitHandoverText(u.name, r.credentialHandover);
  if (h) parts.push(h);
  if (r.originWarning) parts.push(r.originWarning);
  return parts.join(' ');
}

/** 409 LAST_OF_ROLE_WARNING: che cosa resta scoperto (testo del server in `details.uncovered`). */
function lastOfRoleOf(err: unknown): { role: string; uncovered: string } | null {
  if (!(err instanceof ApiError) || err.code !== 'LAST_OF_ROLE_WARNING') return null;
  return { role: String(err.details.role ?? ''), uncovered: typeof err.details.uncovered === 'string' ? err.details.uncovered : '' };
}

export function RoleChangeDialog({ user, onClose, onDone }: { user: ManagedUser; onClose: () => void; onDone: (msg: string) => void }) {
  const qc = useQueryClient();
  const from = user.roles.find((r) => r !== 'admin') ?? '';
  const ids = { role: useId(), why: useId(), ack: useId() };
  const [to, setTo] = useState('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  // impieghi in uso di cui risponde: chi diventa auditor deve prima lasciarli (lo si dice prima, non solo al 409)
  const owned = useSystems({ ownerId: user.id });
  const ownedNow = (owned.data ?? []).filter((s) => s.ownerId === user.id && !['retired', 'dismesso'].includes(String(s.status)));
  const m = useMutation({
    mutationFn: (acknowledge: boolean) => changeUserRole(user.id, to, why.trim(), acknowledge),
    onSuccess: (r) => {
      onDone(resultText(user, r));
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['role-proposals'] });
      onClose();
    },
  });
  const blocked = m.error instanceof ApiError && m.error.code === 'ROLE_CHANGE_BLOCKED' ? (Array.isArray(m.error.details.systems) ? (m.error.details.systems as { code?: string; name?: string }[]) : []) : null;
  const mustLeave = to === 'auditor' ? (blocked ?? ownedNow.map((s) => ({ code: s.code, name: s.shortName, id: s.id }))) : [];
  const last = lastOfRoleOf(m.error);
  const strict = useStrictAccess();
  const twoPeople = strict && !!to && (isGovernanceRole(from) || isGovernanceRole(to));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!to) return setErr(t('Scegli il nuovo ruolo.'));
    if (to === from) return setErr(t('Ha già questo ruolo: scegline un altro.'));
    if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri): resta nel registro.', { n: MIN_RATIONALE }));
    if (last && !ack) return setErr(t('Per procedere conferma di aver letto che cosa resta scoperto.'));
    setErr(null);
    m.mutate(!!last && ack);
  }

  return (
    <Modal title={t('Cambia il ruolo di {name}', { name: user.name })} onClose={onClose} busy={m.isPending} description={t('Oggi è {role}. Prima di confermare leggi che cosa succede.', { role: label(from) })}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={ids.role}>{t('Nuovo ruolo')}</label>
          <select id={ids.role} className="select" value={to} onChange={(e) => { setTo(e.target.value); setAck(false); m.reset(); }}>
            <option value="">{t('Scegli…')}</option>
            {ASSIGNABLE_ROLES.filter((r) => r !== from).map((r) => (
              <option key={r} value={r}>{label(r)}</option>
            ))}
          </select>
          {to && <span className="field__hint"><strong>{label(to)}:</strong> {ROLE_HELP[to]}</span>}
        </div>
        {twoPeople && (
          <p className="notice" role="note">
            {tx('<b>Serve una seconda persona.</b> Il cambio tocca un ruolo di governo o di controllo: il tuo è una proposta e vale solo quando la conferma un altro amministratore degli accessi o un membro del vertice. Se non c’è nessuno che può confermare, vale subito con un periodo di attesa di 72 ore.', { b: (c) => <strong>{c}</strong> })}
          </p>
        )}
        {to && (
          <div className="notice" role="note">
            <p style={{ marginTop: 0 }}><strong>{t('Che cosa succede quando il cambio ha effetto:')}</strong></p>
            <ul className="plain-list">
              {roleChangeConsequences(user.name, from, to).map((c) => <li key={c}>{c}</li>)}
            </ul>
          </div>
        )}
        {mustLeave.length > 0 && (
          <div className="notice notice--warn" role="alert">
            <p style={{ marginTop: 0 }}>
              <strong>{tp('Prima deve lasciare questo impiego, di cui oggi è responsabile:|Prima deve lasciare questi {count} impieghi, di cui oggi è responsabile:', mustLeave.length)}</strong>
            </p>
            <ul className="plain-list">
              {mustLeave.map((s) => {
                const sid = 'id' in s ? (s as { id: string }).id : (owned.data ?? []).find((x) => x.code === s.code)?.id;
                return (
                  <li key={s.code ?? s.name}>
                    {s.name}
                    {sid && (
                      <>
                        {' · '}
                        <Link to={`/sistemi/${sid}?affida=1`} aria-label={t('Affida {name} a un’altra persona', { name: s.name })}>{t('Affida a un’altra persona')}</Link>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            <p style={{ marginBottom: 0 }}>
              {tx('Vanno affidati a un altro responsabile: «Affida a un’altra persona» apre la scheda dell’impiego con la scelta già aperta. Se l’impiego non è in bozza il cambio lo conferma Compliance o il CAIO. Li trovi anche nell’<link>elenco degli impieghi AI, filtrato per {name}</link>. Poi torna qui e cambia il ruolo.', { link: (c) => <Link to={`/sistemi?owner=${encodeURIComponent(user.id)}`}>{c}</Link>, name: user.name })}
            </p>
          </div>
        )}
        {last && (
          <div className="notice notice--warn" role="alert">
            <p style={{ marginTop: 0 }}>
              <strong>{last.role === 'board' ? t('{name} è l’ultimo membro attivo del vertice.', { name: user.name }) : t('{name} è l’ultimo auditor attivo.', { name: user.name })}</strong> {last.uncovered ? t('Se procedi, {uncovered}.', { uncovered: last.uncovered }) : t('Se procedi, il ruolo resta scoperto.')}
            </p>
            <label htmlFor={ids.ack} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <input id={ids.ack} type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>{t('Ho capito che cosa resta scoperto: procedi lo stesso.')}</span>
            </label>
          </div>
        )}
        <div className="field">
          <label className="field__label" htmlFor={ids.why}>{t('Perché cambia (obbligatorio, resta nel registro)')}</label>
          <textarea id={ids.why} className="textarea" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} placeholder={t('Per esempio: passa all’ufficio controlli interni dal 1° gennaio.')} />
        </div>
        {(err || (m.isError && !blocked && !last)) && <p className="notice notice--warn" role="alert">{err ?? userAdminError(m.error)}</p>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={m.isPending || mustLeave.length > 0}>
            {m.isPending ? t('Invio…') : !to ? t('Cambia il ruolo') : twoPeople ? t('Proponi: {role}', { role: label(to) }) : t('Cambia in {role}', { role: label(to) })}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- Amministrazione degli accessi ---------------- */

function adminResultText(u: ManagedUser, give: boolean, r: AdminChangeResult): string {
  if (r.status === 'pending_confirmation') return [proposalText(r.proposal), r.originWarning ?? ''].filter(Boolean).join(' ');
  const head = give ? t('{name} ora amministra gli accessi: le sue sessioni aperte sono state chiuse.', { name: u.name }) : t('{name} non amministra più gli accessi: le sue sessioni aperte sono state chiuse.', { name: u.name });
  return [head, r.waitingUntil ? waitingText(u.name, r.waitingUntil) : '', waitHandoverText(u.name, r.credentialHandover), r.originWarning ?? ''].filter(Boolean).join(' ');
}

/** Dare o togliere l'amministrazione degli accessi (`POST /users/:id/admin`): sempre una proposta, se c'è chi conferma. */
export function AdminChangeDialog({ user, onClose, onDone }: { user: ManagedUser; onClose: () => void; onDone: (msg: string) => void }) {
  const qc = useQueryClient();
  const give = !user.roles.includes('admin');
  const strict = useStrictAccess();
  const id = useId();
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => changeUserAdmin(user.id, give, why.trim()),
    onSuccess: (r) => {
      onDone(adminResultText(user, give, r));
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['role-proposals'] });
      onClose();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri): resta nel registro.', { n: MIN_RATIONALE }));
    setErr(null);
    m.mutate();
  }
  return (
    <Modal
      title={give ? t('Dai a {name} l’amministrazione degli accessi', { name: user.name }) : t('Togli a {name} l’amministrazione degli accessi', { name: user.name })}
      onClose={onClose}
      busy={m.isPending}
      description={
        give
          ? t('Chi amministra gli accessi invita le persone, propone i cambi di ruolo, genera i collegamenti per la password e disattiva gli account. {name} mantiene il suo ruolo.', { name: user.name })
          : t('{name} mantiene il suo ruolo ma non potrà più invitare persone né gestire gli accessi.', { name: user.name })
      }
    >
      <form onSubmit={submit} noValidate>
        {strict && <p className="notice" role="note">
          {give
            ? tx('<b>Serve una seconda persona.</b> È una proposta: vale solo quando la conferma un altro amministratore degli accessi o un membro del vertice. Se non c’è nessuno che può confermare, vale subito con un periodo di attesa di 72 ore.', { b: (c) => <strong>{c}</strong> })
            : tx('<b>Serve una seconda persona.</b> È una proposta: vale solo quando la conferma un altro amministratore degli accessi o un membro del vertice. Se non c’è nessuno che può confermare, vale subito.', { b: (c) => <strong>{c}</strong> })}
        </p>}
        <div className="field">
          <label className="field__label" htmlFor={id}>{t('Perché (obbligatorio, resta nel registro)')}</label>
          <textarea id={id} className="textarea" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
        </div>
        {(err || m.isError) && <p className="notice notice--warn" role="alert">{err ?? userAdminError(m.error)}</p>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={m.isPending}>{m.isPending ? t('Invio…') : strict ? t('Proponi') : give ? t('Dai l’amministrazione') : t('Togli l’amministrazione')}</button>
        </div>
      </form>
    </Modal>
  );
}
