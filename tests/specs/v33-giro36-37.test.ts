/**
 * Ricontrollo dei giri 36 e 37 (migrazioni 0067 e 0068, contratto 0.37.0), vedi 06 §0.
 *
 * Parte A (sempre, con AGH_ALLOW_DESTRUCTIVE=1, solo API):
 * - salvare e togliere la posta dell'organizzazione dall'applicazione dà `mail.settings_set` / `mail.settings_removed`
 *   in «Sicurezza degli accessi», non «da guardare», e nessun «Posta in uscita cambiata direttamente nel database»;
 * - `GET /jobs/failures` e la vista (gruppo jobs) non contengono dettagli di rete (R35-3).
 *
 * Parte B (solo con AGH_SEC_DB=1: scrive nel database `agh_sec` con le credenziali `agh_app` attraverso
 * `docker exec agh-postgres psql`, come chi possiede le credenziali del server; mai sul database `agh`):
 * - R35-1: copertura che dice il contrario → il cambio resta «da guardare»;
 * - giro 36: un `auth.admin_bootstrapped` scritto da agh_app non copre niente ed è «da guardare»; `db_session_user` non
 *   si falsifica; SET ROLE / SET SESSION AUTHORIZATION rifiutati;
 * - R35-2: dal giro 38 (migrazione 0069) un UPDATE diretto di `tenant_mail_settings` con agh_app è rifiutato e niente
 *   cambia; sequenza, trigger, INSERT e DELETE non sono alla portata di agh_app;
 * - R37-1 e R37-2: erano `it.fails` (difetti del giro 37); chiusi nel giro 38, ora sono prove normali che l'attacco NON
 *   riesce più. Le prove del giro 38 sono in v34-giro38.test.ts.
 * Ambiente: istanza 3100 (sec-env.ps1 seed + start), seme nuovo. La parte B cambia ruoli e accessi di alcune persone
 * del seme: rieseminare dopo. Usa 2 cambi della posta di Alfa (limite 10 l'ora).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { destructiveSkipReason } from '../src/v2.js';
import { adminSession, raw, show, ID, type Session } from '../src/v19.js';

const skipReason = destructiveSkipReason();
const dbSkip = process.env.AGH_SEC_DB === '1' ? null : 'prove con le credenziali agh_app: impostare AGH_SEC_DB=1 (solo istanza di prova, database agh_sec)';
const ALFA = '10000000-0000-4000-8000-000000000001';
// («si è risolto» è una frase normale della vista: si cerca la frase del dettaglio, «SMTP non risolto»)
const NO_DETAIL = /EDNS|EADDRNOTALLOWED|ENOTFOUND|ECONNREFUSED|ESOCKET|SMTP non risolto|indirizzo interno|127\.0\.0\.1/i;
const PW = 'V33pw-' + crypto.randomBytes(8).toString('hex');
const GOOD = { host: 'smtp.alfa.example', port: 587, security: 'starttls', username: 'avvisi', password: PW, from: 'avvisi@alfa.example' };
const SARA = '20000000-0000-4000-8000-000000000005';
const PAOLO = '20000000-0000-4000-8000-000000000006';

/** psql nel contenitore di sviluppo, SOLO sul database agh_sec. */
function psql(sqlText: string, asApp: boolean): { out: string; err: string } {
  const args = asApp
    ? ['exec', '-i', '-e', 'PGPASSWORD=agh_app_dev', 'agh-postgres', 'psql', '-h', '127.0.0.1', '-U', 'agh_app', '-d', 'agh_sec', '-At']
    : ['exec', '-i', 'agh-postgres', 'psql', '-U', 'agh_owner', '-d', 'agh_sec', '-At'];
  // psql senza ON_ERROR_STOP esce con 0 anche dopo un errore: l'errore si legge da stderr
  const r = spawnSync('docker', args, { input: sqlText + '\n', encoding: 'utf8' });
  return { out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '') + (r.error ? String(r.error) : '') };
}
const app = (body: string, vars: Record<string, string> = {}) =>
  psql(`begin;\nselect set_config('app.tenant_id','${ALFA}',true)${Object.entries(vars).map(([k, v]) => `, set_config('${k}','${v}',true)`).join('')} \\g /dev/null\n${body}\ncommit;`, true);
const owner = (s: string) => psql(s, false).out;
const cover = (action: string, who: string, before: object, after: object) =>
  `insert into audit_events (tenant_id, actor_id, actor_name, auth_method, action, entity_type, entity_id, summary, before, after)
   values ('${ALFA}', '${ID.fserra}', 'Franco Serra', 'session', '${action}', 'user', '${who}', '[SEC-TEST v33] copertura', '${JSON.stringify(before)}', '${JSON.stringify(after)}');`;

/** Voci della vista per una persona (lettura con l'intestazione dimostrativa di Franco). */
async function itemsFor(person: string | null, kinds: RegExp, credentialsOnly = false): Promise<{ id: string; kind: string; attention: boolean; sentence: string }[]> {
  const r = await raw('GET', `/security-events?period=24h&limit=100${credentialsOnly ? '&group=credentials' : ''}`, { user: ID.fserra });
  expect(r.status, show(r)).toBe(200);
  return (r.body.items as any[])
    .filter((i) => (person === null || i.personName === person) && kinds.test(i.technical?.kind ?? ''))
    .map((i) => ({ id: i.id, kind: i.technical.kind, attention: i.attention, sentence: i.sentence }));
}

/** Identificativi delle voci già nella vista (l'ordine dei test è casuale: contano solo le voci nate dopo). */
const seen = async () => new Set((await itemsFor(null, /./)).map((i) => i.id));

let fab: Session | null = null;
beforeAll(async () => {
  if (skipReason) return;
  fab = await adminSession();
}, 120_000);
afterAll(async () => {
  if (!fab) return;
  await raw('DELETE', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf });
}, 60_000);

describe('v33 A — posta salvata dall’applicazione e invii falliti (solo API)', () => {
  it('salvare e togliere la posta: voci della piattaforma normali, nessun «cambiata direttamente nel database»', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    // l'ordine dei test è casuale: contano solo le voci nate da qui in poi
    const before = new Set((await itemsFor(null, /^db\.mail_settings_changed$/, true)).map((i) => i.id));
    const p = await raw('PUT', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf, json: GOOD });
    expect(p.status, show(p)).toBe(200);
    expect(p.body.updatedBy?.id).toBe(ID.fserra);
    const d = await raw('DELETE', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf });
    expect(d.body?.removed, show(d)).toBe(true);
    const r = await raw('GET', '/security-events?period=24h&group=credentials&limit=100', { user: ID.fserra });
    expect(r.status, show(r)).toBe(200);
    const mail = (r.body.items as any[]).filter((i) => /^(mail|db\.mail)/.test(i.technical?.kind ?? ''));
    expect(mail.some((i) => i.technical.kind === 'mail.settings_set' && !i.attention), JSON.stringify(mail)).toBe(true);
    expect(mail.some((i) => i.technical.kind === 'mail.settings_removed' && !i.attention), JSON.stringify(mail)).toBe(true);
    expect(mail.filter((i) => i.technical.kind === 'db.mail_settings_changed' && !before.has(i.id)), JSON.stringify(mail)).toHaveLength(0);
    expect(r.text.includes(PW)).toBe(false);
  });

  it('giro automatico e vista: nessun dettaglio di rete degli invii', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const jf = await raw('GET', '/jobs/failures', { user: ID.fserra });
    expect(jf.status, show(jf)).toBe(200);
    expect(NO_DETAIL.test(jf.text), jf.text.slice(0, 300)).toBe(false);
    const sv = await raw('GET', '/security-events?period=90d&group=jobs&limit=100', { user: ID.fserra });
    expect(sv.status, show(sv)).toBe(200);
    expect(NO_DETAIL.test(sv.text), sv.text.slice(0, 300)).toBe(false);
  });
});

describe('v33 B — con le credenziali agh_app (AGH_SEC_DB=1)', () => {
  it('R35-1: «riattivato» scritto su una disattivazione non nasconde il cambio', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const old = await seen();
    const r = app(`update users set active=false where id='${ID.marco}';\n` + cover('auth.user_enabled', ID.marco, { active: false }, { active: true }), { 'app.user_id': ID.fserra, 'app.access_change': 'on' });
    expect(r.err, r.err).toBe('');
    const it0 = (await itemsFor('Marco Rinaldi', /^db\.access_state_changed$/)).filter((i) => !old.has(i.id));
    expect(it0.some((i) => i.attention), JSON.stringify(it0)).toBe(true);
    app(`update users set active=true where id='${ID.marco}';`, { 'app.access_change': 'on' });
  });

  it('R35-1: una copertura per due cambi ne nasconde al più uno', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    const old = await seen();
    const r = app(`update users set active=false where id='${SARA}'; update users set active=true where id='${SARA}';\n` + cover('auth.user_disabled', SARA, {}, {}), { 'app.user_id': ID.fserra, 'app.access_change': 'on' });
    expect(r.err, r.err).toBe('');
    const it0 = (await itemsFor('Sara Vitale', /^db\.access_state_changed$/)).filter((i) => !old.has(i.id));
    expect(it0.filter((i) => i.attention).length, JSON.stringify(it0)).toBeGreaterThanOrEqual(1);
  });

  it('giro 36: agh_app non si fa passare per il proprietario né per il comando di recupero', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    expect(psql('set role agh_owner;', true).err).toMatch(/permission denied/);
    expect(psql('set session authorization agh_owner;', true).err).toMatch(/permission denied/);
    expect(psql('set session_replication_role = replica;', true).err).toMatch(/permission denied/);
    const old = await seen();
    const r = app(
      `update auth_accounts set is_admin=true where user_id='${ID.davide}';
       insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after, db_session_user)
       values ('${ALFA}', 'Sistema', 'cli', 'auth.admin_bootstrapped', 'user', '${ID.davide}', '[SEC-TEST v33] finto recupero', '{"accessAdmin":true}', 'agh_owner');
       select db_session_user from audit_events where db_txid = txid_current() order by seq;`,
      { 'app.role_change': 'on' },
    );
    expect(r.err, r.err).toBe('');
    const users = r.out.split('\n').filter((l) => /^agh_/.test(l));
    expect(users.length, r.out).toBe(2);
    expect(users.every((l) => l === 'agh_app'), r.out).toBe(true);
    const it0 = (await itemsFor('Davide Ruggiero', /^(db\.role_or_admin_changed|auth\.admin_bootstrapped)$/)).filter((i) => !old.has(i.id));
    expect(it0.find((i) => i.kind === 'db.role_or_admin_changed')?.attention, JSON.stringify(it0)).toBe(true);
    expect(it0.find((i) => i.kind === 'auth.admin_bootstrapped')?.attention, JSON.stringify(it0)).toBe(true);
    app(`update auth_accounts set is_admin=false where user_id='${ID.davide}';`, { 'app.role_change': 'on' });
  });

  // giro 38 (migrazione 0069): agh_app non ha più INSERT/UPDATE su tenant_mail_settings (tranne l'esito della prova).
  // L'attacco R35-2 (UPDATE diretto) ora si ferma al permesso: versione, «chi l'ha scelta» e coda restano come prima.
  it('R35-2 (dal giro 38): un cambio diretto della posta con agh_app è rifiutato; niente cambia', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const p = await raw('PUT', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf, json: GOOD });
    expect(p.status, show(p)).toBe(200);
    // collegamento in coda per la posta dell'organizzazione, scritto a mano (l'istanza di prova ha la modalità rigorosa)
    const v0 = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
    owner(`insert into email_outbox (tenant_id, user_id, kind, event, params, secret_enc, next_attempt_at) values ('${ALFA}', '${PAOLO}', 'access_link', 'auth.invite', '{"via":"organization","mailStamp":"${v0}","mailBy":"${ID.fserra}","purpose":"invite"}', 'x', now() + interval '1 year')`);
    const r = app(`update tenant_mail_settings set port = 2525, updated_by = '${ID.fserra}', updated_at = updated_at where tenant_id='${ALFA}';`);
    expect(r.err).toMatch(/permission denied/);
    const row = owner(`select db_version || '|' || port || '|' || coalesce(updated_by::text,'null') from tenant_mail_settings where tenant_id='${ALFA}'`);
    expect(row).toBe(`${v0}|587|${ID.fserra}`);
    expect(owner(`select status from email_outbox where user_id='${PAOLO}' and kind='access_link' order by created_at desc limit 1`)).toBe('pending');
    // la versione non la sceglie agh_app; sequenza, trigger, INSERT e DELETE fuori portata
    expect(app(`update tenant_mail_settings set db_version = 1 where tenant_id='${ALFA}';`).err).toMatch(/permission denied/);
    expect(app(`insert into tenant_mail_settings (tenant_id, enabled) values ('${ALFA}', false) on conflict (tenant_id) do update set port = 25;`).err).toMatch(/permission denied/);
    expect(app(`select nextval('tenant_mail_settings_version_seq');`).err).toMatch(/permission denied/);
    expect(app(`alter table tenant_mail_settings disable trigger tenant_mail_settings_guard;`).err).toMatch(/must be owner|permission denied/);
    expect(app(`delete from tenant_mail_settings where tenant_id='${ALFA}';`).err).toMatch(/permission denied/);
    // pulizia: la riga di prova si scarta come proprietario
    owner(`update email_outbox set status='skipped', secret_enc=null where user_id='${PAOLO}' and kind='access_link' and status='pending'`);
  });

  // giro 38: R37-1 chiuso (tabella esplicita tipo ↔ direzione): da «fallimento atteso» a prova normale
  it('R37-1 (chiuso nel giro 38): «Ruolo tolto» non copre una promozione a CAIO', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    // contano solo le voci nate qui (il ripristino di un'esecuzione precedente ne lascia una, da guardare)
    const before = new Set((await itemsFor('Chiara Bassi', /^db\.role_or_admin_changed$/)).map((i) => i.id));
    const r = app(`update users set role='caio' where id='${ID.chiara}';\n` + cover('role.revoked', ID.chiara, { role: 'procurement', isAdmin: false }, { role: 'caio', isAdmin: false }), { 'app.user_id': ID.fserra, 'app.role_change': 'on' });
    expect(r.err, r.err).toBe('');
    const it0 = (await itemsFor('Chiara Bassi', /^db\.role_or_admin_changed$/)).filter((i) => !before.has(i.id));
    app(`update users set role='procurement' where id='${ID.chiara}';`, { 'app.role_change': 'on' });
    expect(it0.some((i) => i.attention), JSON.stringify(it0)).toBe(true);
  });

  // giro 38: R37-2 chiuso. Le tre scritture dell'attacco ora si fermano: la riga in coda non si riscrive (trigger
  // `email_outbox_access_guard`), la posta si cambia solo con `agh_mail_settings_write`, che scarta la riga qualunque
  // `via`, e una riga scartata non torna in coda.
  it('R37-2 (chiuso nel giro 38): un collegamento in coda non si sottrae allo scarto e non torna spedibile', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (dbSkip) return skip(dbSkip);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const p = await raw('PUT', '/mail-settings', { cookie: fab.cookie, csrf: fab.csrf, json: GOOD });
    expect(p.status, show(p)).toBe(200);
    const v0 = owner(`select db_version from tenant_mail_settings where tenant_id='${ALFA}'`);
    owner(`insert into email_outbox (tenant_id, user_id, kind, event, params, secret_enc, next_attempt_at) values ('${ALFA}', '${SARA}', 'access_link', 'auth.invite', '{"via":"organization","mailStamp":"${v0}","mailBy":"${ID.fserra}","purpose":"invite"}', 'x', now() + interval '1 year')`);
    // passo 1: cambiare `via` della riga → rifiutato
    expect(app(`update email_outbox set params = params || '{"via":"v33"}' where user_id='${SARA}' and kind='access_link' and status='pending';`).err).toMatch(/non si riscrive/);
    // passo 2: il vecchio UPDATE diretto della posta → rifiutato; la stessa cosa dal punto unico (a nome di Franco) riesce
    expect(app(`update tenant_mail_settings set port = 2525 where tenant_id='${ALFA}';`, { 'app.user_id': ID.fserra, 'app.mail_change': 'on' }).err).toMatch(/permission denied/);
    const w = app(`select * from agh_mail_settings_write(true, '${GOOD.host}', 2525, 'starttls', null, '${GOOD.from}', null, 'none', null, null, null);`, { 'app.user_id': ID.fserra });
    expect(w.err, w.err).toBe('');
    expect(owner(`select status || '|' || (secret_enc is null) from email_outbox where user_id='${SARA}' and kind='access_link' order by created_at desc limit 1`)).toBe('skipped|true');
    // passo 3: rimettere la riga con la versione nuova → rifiutato
    expect(app(`update email_outbox set status = 'pending', params = params || jsonb_build_object('mailStamp',(select db_version::text from tenant_mail_settings where tenant_id='${ALFA}')) where user_id='${SARA}' and kind='access_link' and status='skipped';`).err).toMatch(/non si riscrive|non torna in coda/);
    expect(app(`update email_outbox set status = 'pending' where user_id='${SARA}' and kind='access_link' and status='skipped';`).err).toMatch(/non torna in coda/);
    expect(owner(`select status from email_outbox where user_id='${SARA}' and kind='access_link' order by created_at desc limit 1`)).toBe('skipped');
  });
});
