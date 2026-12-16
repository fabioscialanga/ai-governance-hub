/**
 * Ricontrollo finale del giro 38 (migrazione 0069), vedi 06 §0.
 *
 * Parte A (sempre, con AGH_ALLOW_DESTRUCTIVE=1, solo API): le operazioni normali della piattaforma (cambio di un ruolo
 * ordinario, disattivazione e riattivazione, posta salvata e tolta) non producono voci «da guardare» nella vista
 * «Sicurezza degli accessi» (nessuna regressione del giro 38); la posta salvata dall'applicazione passa dal punto unico.
 *
 * Parte B (solo con AGH_SEC_DB=1: scrive nel database `agh_sec` con le credenziali `agh_app` attraverso
 * `docker exec agh-postgres psql`, come chi possiede le credenziali del server; mai sul database `agh`):
 * - seme: i cambi del comando dei dati dimostrativi non compaiono; una voce del seme scritta da agh_app è «da guardare»;
 * - R37-2: agh_app non scrive la posta; la funzione del punto unico controlla organizzazione, persona e modo della
 *   password; la coda dei collegamenti non si riscrive; ogni cambio scarta tutti i collegamenti e codici e revoca i gettoni;
 * - R37-3: `actorVerified` sempre falso, autore «Database (agh_app)»;
 * - R37-1: «Ruolo tolto» non copre promozioni, amministrazione data, riattivazioni; «Nomina» non copre una retrocessione;
 * - R35-1 (caso residuo): autore dichiarato e autore della voce devono coincidere;
 * - R38-1 (difetto NUOVO, `it.fails`): l'avviso «posta cambiata» scritto dal database si fa sparire con agh_app.
 * Ambiente: istanza 3100 (sec-env.ps1 seed + start), seme nuovo. La parte B cambia ruoli, accessi e posta di Alfa:
 * rieseminare dopo. Usa al più 2 cambi della posta di Alfa dall'applicazione (limite 10 l'ora).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { destructiveSkipReason } from '../src/v2.js';
import { adminSession, raw, show, ID, type Session } from '../src/v19.js';

const skipReason = destructiveSkipReason();
const dbSkip = process.env.AGH_SEC_DB === '1' ? null : 'prove con le credenziali agh_app: impostare AGH_SEC_DB=1 (solo istanza di prova, database agh_sec)';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const SARA = '20000000-0000-4000-8000-000000000005';
const PAOLO = '20000000-0000-4000-8000-000000000006';
const GIULIA = '20000000-0000-4000-8000-000000000004';
const TERESA = '20000000-0000-4000-8000-000000000011';
const PW = 'V34pw-' + crypto.randomBytes(8).toString('hex');
const GOOD = { host: 'smtp.alfa.example', port: 587, security: 'starttls', username: 'avvisi', password: PW, from: 'avvisi@alfa.example' };

/** psql nel contenitore di sviluppo, SOLO sul database agh_sec. */
function psql(sqlText: string, asApp: boolean): { out: string; err: string } {
  const args = asApp
    ? ['exec', '-i', '-e', 'PGPASSWORD=agh_app_dev', 'agh-postgres', 'psql', '-h', '127.0.0.1', '-U', 'agh_app', '-d', 'agh_sec', '-At']
    : ['exec', '-i', 'agh-postgres', 'psql', '-U', 'agh_owner', '-d', 'agh_sec', '-At'];
  // psql senza ON_ERROR_STOP esce con 0 anche dopo un errore: l'errore si legge da stderr
  const r = spawnSync('docker', args, { input: sqlText + '\n', encoding: 'utf8' });
  return { out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '') + (r.error ? String(r.error) : '') };
}
/** Una transazione con agh_app (confermata), con le variabili di sessione date. */
const app = (body: string, vars: Record<string, string> = {}, tenant = ALFA) =>
  psql(`begin;\nselect set_config('app.tenant_id','${tenant}',true)${Object.entries(vars).map(([k, v]) => `, set_config('${k}','${v}',true)`).join('')} \\g /dev/null\n${body}\ncommit;`, true);
/** Una transazione con agh_app ANNULLATA alla fine (per le prove di permesso). */
const appTry = (body: string, vars: Record<string, string> = {}, tenant = ALFA) =>
  psql(`begin;\nselect set_config('app.tenant_id','${tenant}',true)${Object.entries(vars).map(([k, v]) => `, set_config('${k}','${v}',true)`).join('')} \\g /dev/null\n${body}\nrollback;`, true);
const owner = (s: string) => psql(s, false).out;
const cover = (action: string, who: string, before: object, after: object, actor: string | null = ID.fserra, actorName = 'Franco Serra') =>
  `insert into audit_events (tenant_id, actor_id, actor_name, auth_method, action, entity_type, entity_id, summary, before, after)
   values ('${ALFA}', ${actor ? `'${actor}'` : 'null'}, '${actorName}', 'session', '${action}', 'user', '${who}', '[SEC-TEST v34] copertura', '${JSON.stringify(before)}', '${JSON.stringify(after)}');`;
const mailWrite = (host: string, port: number) =>
  `select 'W|' || version || '|' || links_dropped from agh_mail_settings_write(true, '${host}', ${port}, 'starttls', null, 'avvisi@alfa.example', null, 'none', null, null, null);`;
const FRANCO = { 'app.user_id': ID.fserra };

type Item = { id: string; kind: string; attention: boolean; sentence: string; personName: string | null };
/** Voci della vista (lettura con l'intestazione dimostrativa di Franco). */
async function items(period = '24h'): Promise<Item[]> {
  const r = await raw('GET', `/security-events?period=${period}&limit=100`, { user: ID.fserra });
  expect(r.status, show(r)).toBe(200);
  return (r.body.items as any[]).map((i) => ({ id: i.id, kind: i.technical?.kind ?? '', attention: i.attention, sentence: i.sentence, personName: i.personName }));
}
/** Identificativi delle voci già nella vista (l'ordine dei test è casuale: contano solo le voci nate dopo). */
const seen = async () => new Set((await items()).map((i) => i.id));
const fresh = async (old: Set<string>, person: string | null = null) => (await items()).filter((i) => !old.has(i.id) && (person === null || i.personName === person));

let fab: Session | null = null;
beforeAll(async () => {
  if (skipReason) return;
  fab = await adminSession();
}, 120_000);
afterAll(async () => {
  if (!fab) return;
  await raw('DELETE', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf });
}, 60_000);

describe('v34 A — operazioni normali della piattaforma (solo API)', () => {
  it('cambio di un ruolo ordinario, disattivazione e riattivazione: nessuna voce «da guardare»', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const old = await seen();
    const r1 = await raw('POST', `/users/${ID.davide}/role`, { cookie: fab.cookie, csrf: fab.csrf, json: { role: 'procurement', rationale: '[SEC-TEST v34] cambio ordinario' } });
    expect(r1.status, show(r1)).toBe(200);
    const d = await raw('POST', `/users/${ID.davide}/disable`, { cookie: fab.cookie, csrf: fab.csrf, json: {} });
    expect(d.status, show(d)).toBeLessThan(300);
    const e = await raw('POST', `/users/${ID.davide}/enable`, { cookie: fab.cookie, csrf: fab.csrf, json: {} });
    expect(e.status, show(e)).toBeLessThan(300);
    const r2 = await raw('POST', `/users/${ID.davide}/role`, { cookie: fab.cookie, csrf: fab.csrf, json: { role: 'hr', rationale: '[SEC-TEST v34] ripristino' } });
    expect(r2.status, show(r2)).toBe(200);
    const it0 = await fresh(old, 'Davide Ruggiero');
    expect(it0.length, JSON.stringify(it0)).toBeGreaterThan(0);
    expect(it0.filter((i) => i.attention), JSON.stringify(it0)).toHaveLength(0);
    expect(it0.filter((i) => i.kind.startsWith('db.')), JSON.stringify(it0)).toHaveLength(0);
  });

  it('posta salvata e tolta dall’applicazione: dal punto unico, avvisi messi dal database, niente «da guardare»', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const old = await seen();
    const p = await raw('PUT', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf, json: GOOD });
    expect(p.status, show(p)).toBe(200);
    expect(p.body.updatedBy?.id).toBe(ID.fserra);
    if (!dbSkip) {
      const v = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
      const ev = owner(`select actor_name || '|' || (after->>'viaMailPoint') || '|' || (after->>'actorVerified') from audit_events where tenant_id='${ALFA}' and action='db.mail_settings_changed' and after->>'version'='${v}'`);
      expect(ev).toBe('Database (agh_app)|true|false');
      const mine = owner(`select title from notifications where tenant_id='${ALFA}' and user_id='${ID.fserra}' and dedupe_key='mail-change:${v}'`);
      expect(mine, 'l’avviso del database arriva anche a chi ha fatto il cambio').toBe('Posta in uscita dell’organizzazione cambiata');
    }
    const d = await raw('DELETE', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf });
    expect(d.body?.removed, show(d)).toBe(true);
    const it0 = (await fresh(old)).filter((i) => /^(mail|db\.mail)/.test(i.kind));
    expect(it0.some((i) => i.kind === 'mail.settings_set' && !i.attention), JSON.stringify(it0)).toBe(true);
    expect(it0.some((i) => i.kind === 'mail.settings_removed' && !i.attention), JSON.stringify(it0)).toBe(true);
    expect(it0.filter((i) => i.attention), JSON.stringify(it0)).toHaveLength(0);
  });
});

describe('v34 B — con le credenziali agh_app (AGH_SEC_DB=1)', () => {
  it('seme: i cambi del comando dei dati dimostrativi non compaiono; la voce del seme falsa è da guardare', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    // i cambi registrati dal database nella transazione del seme (proprietario) non devono essere nella vista
    const seedDb = owner(`select string_agg('ae:' || a.id::text, ',') from audit_events a where a.tenant_id='${ALFA}' and a.action like 'db.%'
      and exists (select 1 from audit_events s where s.tenant_id=a.tenant_id and s.db_txid=a.db_txid and s.db_tx_started_at=a.db_tx_started_at and s.action='seed.demo_loaded')`)
      .split(',').filter(Boolean);
    expect(seedDb.length, 'il seme registra cambi nel database').toBeGreaterThan(0);
    const all = await items('90d');
    expect(all.filter((i) => seedDb.includes(i.id))).toHaveLength(0);
    expect(all.filter((i) => i.kind === 'seed.demo_loaded' && i.attention && i.sentence.startsWith('Dati dimostrativi'))).toHaveLength(0);
    // agh_app scrive la voce del seme insieme a un cambio di ruolo: non copre niente ed è da guardare
    const old = await seen();
    const r = app(`update users set role='board' where id='${SARA}';
      insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after)
      values ('${ALFA}', 'Sistema', 'cli', 'seed.demo_loaded', 'tenant', '${ALFA}', '[SEC-TEST v34] finto seme', '{}');`, { 'app.role_change': 'on' });
    expect(r.err, r.err).toBe('');
    const it0 = await fresh(old);
    app(`update users set role='system_owner' where id='${SARA}';`, { 'app.role_change': 'on' });
    expect(it0.find((i) => i.kind === 'db.role_or_admin_changed' && i.personName === 'Sara Vitale')?.attention, JSON.stringify(it0)).toBe(true);
    expect(it0.find((i) => i.kind === 'seed.demo_loaded')?.attention, JSON.stringify(it0)).toBe(true);
  });

  it('R37-2: agh_app non scrive la posta; la funzione controlla organizzazione, persona e modo della password', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    expect(appTry(`insert into tenant_mail_settings (tenant_id, enabled, host, port, security, from_address) values ('${ALFA}', true, 'x.example', 587, 'starttls', 'a@x.example');`).err).toMatch(/permission denied/);
    expect(appTry(`update tenant_mail_settings set host = 'x.example', updated_by = '${ID.fserra}';`).err).toMatch(/permission denied/);
    expect(appTry(`update tenant_mail_settings set port = 2525;`).err).toMatch(/permission denied/);
    expect(appTry(`delete from tenant_mail_settings;`).err).toMatch(/permission denied/);
    expect(appTry(`select nextval('tenant_mail_settings_version_seq');`).err).toMatch(/permission denied/);
    expect(appTry(`update tenant_mail_settings set last_test_ok = true;`).err).toBe('');
    // funzione: senza organizzazione, persona non amministratrice, amministratrice di un'altra organizzazione, modo non valido
    expect(psql(`begin; select set_config('app.user_id','${ID.fserra}',true) \\g /dev/null\n${mailWrite('x.example', 587)}\nrollback;`, true).err).toMatch(/manca l'organizzazione/);
    expect(appTry(mailWrite('x.example', 587)).err).toMatch(/manca la persona/);
    expect(appTry(mailWrite('x.example', 587), { 'app.user_id': ID.laura }).err).toMatch(/solo un amministratore/);
    expect(appTry(mailWrite('x.example', 587), { 'app.user_id': ID.anna }).err).toMatch(/solo un amministratore/);
    expect(appTry(mailWrite('x.example', 587), { 'app.user_id': 'not-a-uuid' }).err).toMatch(/manca la persona/);
    expect(appTry(`select * from agh_mail_settings_write(true,'x.example',587,'starttls',null,'a@x.example',null,'steal',null,null,null);`, FRANCO).err).toMatch(/modo della password/);
    // con l'amministratrice di Beta e l'organizzazione Beta funziona (agh_app sceglie a nome di chi: rischio dichiarato)
    const b = appTry(mailWrite('smtp.beta.example', 587), { 'app.user_id': ID.anna }, BETA);
    expect(b.err, b.err).toBe('');
    expect(b.out).toMatch(/W\|\d+\|\d+/);
    // la funzione non è chiamabile da chi non ha il permesso
    expect(owner(`select has_function_privilege('public', 'agh_mail_settings_write(boolean, text, integer, text, text, text, text, text, bytea, bytea, smallint)', 'execute')`)).toBe('f');
    expect(owner(`select array_to_string(proconfig, ',') || '|' || prosecdef from pg_proc where proname = 'agh_mail_settings_write'`)).toBe('search_path=public, pg_temp|true');
  });

  it('R37-2: la coda dei collegamenti non si riscrive; ogni cambio scarta tutto e revoca i gettoni; R37-3 autore «Database»', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const w0 = app(mailWrite('smtp.alfa.example', 587), FRANCO);
    expect(w0.err, w0.err).toBe('');
    const v0 = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
    const tok = /[0-9a-f-]{36}/.exec(owner(`insert into auth_tokens (tenant_id, user_id, token_hash, purpose, expires_at, delivery) values ('${ALFA}', '${SARA}', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'invite', now() + interval '7 days', 'email_unconfirmed') returning id`))?.[0];
    expect(tok, 'gettone di prova').toBeTruthy();
    owner(`insert into email_outbox (tenant_id, user_id, kind, event, params, secret_enc, next_attempt_at) values
      ('${ALFA}', '${SARA}', 'access_link', 'auth.invite', '{"via":"organization","mailStamp":"${v0}","mailBy":"${ID.fserra}","purpose":"invite","v34":1}', 'x', now() + interval '1 year'),
      ('${ALFA}', '${PAOLO}', 'access_link', 'auth.invite', '{"via":"server","purpose":"invite","v34":1}', 'x', now() + interval '1 year'),
      ('${ALFA}', '${ID.marco}', 'activation_code', 'auth.activation_code', '{"v34":1}', 'x', now() + interval '1 year')`);
    const sel = `where tenant_id='${ALFA}' and user_id='${SARA}' and kind='access_link' and params->>'v34'='1'`;
    // le scritture dell'attacco R37-2 e simili
    expect(appTry(`update email_outbox set params = params || '{"via":"v34"}' ${sel};`).err).toMatch(/non si riscrive/);
    expect(appTry(`update email_outbox set user_id = '${ID.marco}' ${sel};`).err).toMatch(/non si riscrive/);
    expect(appTry(`update email_outbox set kind = 'notification' ${sel};`).err).toMatch(/non si riscrive/);
    expect(appTry(`update email_outbox set created_at = now() ${sel};`).err).toMatch(/non si riscrive/);
    expect(appTry(`update email_outbox set secret_enc = 'y' ${sel};`).err).toMatch(/solo cancellare/);
    expect(appTry(`update email_outbox set next_attempt_at = now(), attempts = attempts + 1 ${sel};`).err).toBe('');
    // cambio dal punto unico: tutti i collegamenti e codici scartati (qualunque canale), gettone revocato
    const w1 = app(mailWrite('smtp.alfa.example', 2525), FRANCO);
    expect(w1.err, w1.err).toBe('');
    expect(Number(/W\|\d+\|(\d+)/.exec(w1.out)?.[1] ?? 0), w1.out).toBeGreaterThanOrEqual(3);
    expect(owner(`select string_agg(status || ':' || (secret_enc is null), ',' order by kind, user_id) from email_outbox where tenant_id='${ALFA}' and params->>'v34'='1'`)).toBe('skipped:true,skipped:true,skipped:true');
    expect(owner(`select revoked_at is not null from auth_tokens where id='${tok}'`)).toBe('t');
    expect(appTry(`update email_outbox set status = 'pending' ${sel};`).err).toMatch(/non torna in coda/);
    // R37-3: autore «Database (agh_app)», persona solo dichiarata, actorVerified falso
    const v1 = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
    expect(owner(`select coalesce(actor_id::text, 'null') || '|' || actor_name || '|' || (after->>'actorVerified') || '|' || (after->>'declaredActorId') from audit_events where tenant_id='${ALFA}' and action='db.mail_settings_changed' and after->>'version'='${v1}'`))
      .toBe(`null|Database (agh_app)|false|${ID.fserra}`);
    expect(owner(`select count(*) from audit_events where action like 'db.%' and after->>'actorVerified' = 'true' and occurred_at > (select applied_at from agh_release_marks where name='giro38')`)).toBe('0');
    // senza l'atto della piattaforma il cambio dal punto unico è da guardare
    const it0 = (await items()).filter((i) => i.kind === 'db.mail_settings_changed');
    expect(it0.some((i) => i.attention), JSON.stringify(it0)).toBe(true);
  });

  it('R37-1: la copertura vale solo per il fatto e la direzione giusti', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const old = await seen();
    const R = { ...FRANCO, 'app.role_change': 'on' };
    const A = { ...FRANCO, 'app.access_change': 'on' };
    const runs = [
      // promozione a CAIO chiamata «revoca»
      app(`update users set role='caio' where id='${ID.chiara}';\n` + cover('role.revoked', ID.chiara, { role: 'procurement', isAdmin: false }, { role: 'caio', isAdmin: false }), R),
      // amministrazione data chiamata «revoca»
      app(`update auth_accounts set is_admin=true where user_id='${ID.davide}';\n` + cover('role.revoked', ID.davide, { isAdmin: false }, { isAdmin: true }), R),
      // retrocessione dal vertice chiamata «nomina»
      app(`update users set role='procurement' where id='${ID.roberto}';\n` + cover('role.appointed', ID.roberto, { role: 'board' }, { role: 'procurement' }), R),
      // disattivazione coerente, poi riattivazione chiamata «revoca»
      app(`update users set active=false where id='${ID.elena}';\n` + cover('auth.user_disabled', ID.elena, { active: true }, { active: false }), A),
      app(`update users set active=true where id='${ID.elena}';\n` + cover('role.revoked', ID.elena, { role: 'auditor' }, { role: 'auditor', active: true }), A),
    ];
    for (const r of runs) expect(r.err, r.err).toBe('');
    const it0 = await fresh(old);
    // ripristino
    app(`update users set role='procurement' where id='${ID.chiara}'; update users set role='board' where id='${ID.roberto}';`, { 'app.role_change': 'on' });
    app(`update auth_accounts set is_admin=false where user_id='${ID.davide}';`, { 'app.role_change': 'on' });
    for (const who of ['Chiara Bassi', 'Davide Ruggiero', 'Roberto Lombardi', 'Elena Marchi']) {
      const mine = it0.filter((i) => i.personName === who);
      expect(mine.some((i) => i.kind.startsWith('db.') && i.attention), `${who}: ${JSON.stringify(mine)}`).toBe(true);
      // la voce che dice il contrario è da guardare e lo dice
      expect(mine.some((i) => /^role\.(revoked|appointed)$/.test(i.kind) && i.attention && /non corrisponde/.test(i.sentence)), `${who}: ${JSON.stringify(mine)}`).toBe(true);
    }
  });

  it('R35-1 (caso residuo): una voce a nome di un’altra persona non copre, con o senza autore dichiarato', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const old = await seen();
    // dichiarato Franco, voce a nome di Laura
    const r1 = app(`update users set active=false where id='${PAOLO}';\n` + cover('auth.user_disabled', PAOLO, { active: true }, { active: false }, ID.laura, 'Laura Conti'), { ...FRANCO, 'app.access_change': 'on' });
    // nessuno dichiarato, voce a nome di Laura (nel giro 37 la nascondeva: caso C3b)
    const r2 = app(`update users set active=true where id='${PAOLO}';\n` + cover('auth.user_enabled', PAOLO, { active: false }, { active: true }, ID.laura, 'Laura Conti'), { 'app.access_change': 'on' });
    expect(r1.err + r2.err).toBe('');
    const mine = (await fresh(old, 'Paolo Greco')).filter((i) => i.kind === 'db.access_state_changed');
    expect(mine.length, JSON.stringify(mine)).toBe(2);
    expect(mine.every((i) => i.attention), JSON.stringify(mine)).toBe(true);
  });

  it('rischio residuo dichiarato: una voce coerente senza autore, o un «user.role_changed» coerente, nasconde il cambio ma racconta i valori veri', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const old = await seen();
    const r1 = app(`update users set active=false where id='${GIULIA}';\n` + cover('auth.user_disabled', GIULIA, { active: true }, { active: false }, null, 'Sistema'), { 'app.access_change': 'on' });
    const r2 = app(`update users set role='compliance' where id='${TERESA}';\n` + cover('user.role_changed', TERESA, { role: 'hr' }, { role: 'compliance' }), { ...FRANCO, 'app.role_change': 'on' });
    expect(r1.err + r2.err).toBe('');
    const it0 = await fresh(old);
    app(`update users set active=true where id='${GIULIA}';`, { 'app.access_change': 'on' });
    app(`update users set role='hr' where id='${TERESA}';`, { 'app.role_change': 'on' });
    const g = it0.filter((i) => i.personName === 'Giulia Moretti');
    const t = it0.filter((i) => i.personName === 'Teresa Neri');
    // documentato in 09 «Che cosa NON regge»: non è un difetto nuovo, la prova fissa il comportamento
    expect(g.filter((i) => i.attention), JSON.stringify(g)).toHaveLength(0);
    expect(g.some((i) => i.sentence === 'Accesso di Giulia Moretti disattivato.'), JSON.stringify(g)).toBe(true);
    expect(t.filter((i) => i.attention), JSON.stringify(t)).toHaveLength(0);
    expect(t.some((i) => /ruolo da HR a Compliance/.test(i.sentence)), JSON.stringify(t)).toBe(true);
  });

  it.fails('R38-1 (difetto nuovo): l’avviso «posta cambiata» scritto dal database deve arrivare anche se agh_app lo prepara prima', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    // agh_app occupa in anticipo le chiavi degli avvisi delle prossime versioni con un testo innocuo, già letto
    const pre = app(`insert into notifications (tenant_id, user_id, event, title, body, dedupe_key, read_at)
      select '${ALFA}', u.id, 'mail.settings_changed', 'Promemoria', 'Niente da fare.', 'mail-change:' || v, now()
      from generate_series((select coalesce(max(db_version), 1000) + 1 from tenant_mail_settings), (select coalesce(max(db_version), 1000) + 30 from tenant_mail_settings)) v,
           users u where u.tenant_id = '${ALFA}' and u.active
      on conflict do nothing;`);
    expect(pre.err, pre.err).toBe('');
    // cambio dal punto unico a nome di Franco, verso un server diverso
    const w = app(mailWrite('mail.attaccante.example', 587), FRANCO);
    expect(w.err, w.err).toBe('');
    const v = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
    const got = owner(`select title || '|' || (read_at is null) from notifications where tenant_id='${ALFA}' and user_id='${ID.fserra}' and dedupe_key='mail-change:${v}'`);
    // pulizia (proprietario) PRIMA dell'asserzione: le chiavi occupate non devono toccare le altre prove del file
    owner(`delete from notifications where tenant_id='${ALFA}' and title='Promemoria' and body='Niente da fare.' and dedupe_key like 'mail-change:%'`);
    // atteso: l'avviso vero, non letto. Oggi: «Promemoria|false» (quello di agh_app)
    expect(got).toBe('Posta in uscita dell’organizzazione cambiata|true');
  });
});
