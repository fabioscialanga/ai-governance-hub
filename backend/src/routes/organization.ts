/**
 * Giro 29 (G, dall'analisi dell'installazione):
 * - `GET /onboarding`: una sola risposta per la schermata «Primi passi» (secondo fattore, persone per ruolo di governo,
 *   presidi accesi, impieghi, DPO, perimetro, governo rigoroso degli accessi; giro 33: assistente del Wizard acceso). La leggono gli amministratori degli
 *   accessi, il CAIO e il vertice.
 * - `PATCH /organization`: cambia il perimetro (`expected_ai_systems`, il denominatore del punteggio). Lo cambia il
 *   CAIO o il vertice, con motivazione; evento `tenant.perimeter_changed` nel registro con prima e dopo, avviso all'altro
 *   ruolo (chi lo abbassa migliora i numeri: resta tracciato e visibile).
 */
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { forbidden, unauthenticated } from '../errors.js';
import { parse, zRationale } from '../http/validation.js';
import { activeModules } from '../domain/modules.js';
import { isStrictAccess } from '../domain/strict-access.js';
import { providerProblemFor } from '../wizard/assist/config.js';
import { assistTablesReady, tenantSettings } from '../wizard/assist/session.js';
import { resolveAssistantKey } from '../wizard/assist/tenant-key.js';
import { emailEnabled } from '../email/outbox.js';
import { tenantMailOn } from '../email/tenant-mail.js';

const rowsOf = <T = Record<string, unknown>>(r: unknown) => (r as { rows: T[] }).rows;
const perimeterBody = z.object({ expectedAiSystems: z.number().int().min(1).max(100000), rationale: zRationale }).strict();

export async function organizationRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/onboarding', async (req) => {
    const p = req.principal;
    if (!p) throw unauthenticated();
    const isAdmin = !!req.authSession?.account.is_admin;
    if (!isAdmin && p.role !== 'caio' && p.role !== 'board') throw forbidden('I primi passi li vedono gli amministratori degli accessi, il CAIO e il vertice');
    return deps.tx(req, async (db) => {
      const [t] = rowsOf<{ name: string; expected: number; note: string | null }>(await db.execute(sql`select name, expected_ai_systems as expected, perimeter_note as note from tenants where id = ${p.tenantId}`));
      const people = rowsOf<{ role: string; n: number }>(await db.execute(sql`select role::text as role, count(*)::int as n from users where tenant_id = ${p.tenantId} and active group by role`));
      const count = (r: string) => people.find((x) => x.role === r)?.n ?? 0;
      const [adm] = rowsOf<{ admins: number; without_mfa: number }>(
        await db.execute(sql`select count(*)::int as admins, count(*) filter (where a.mfa_enabled_at is null)::int as without_mfa from auth_accounts a join users u on u.id = a.user_id where u.tenant_id = ${p.tenantId} and u.active and a.is_admin and a.disabled_at is null`),
      );
      const [sys] = rowsOf<{ n: number; active: number }>(await db.execute(sql`select count(*)::int as n, count(*) filter (where lifecycle_status = 'active')::int as active from ai_systems where tenant_id = ${p.tenantId}`));
      const hasQualifiers = !!rowsOf<{ t: string | null }>(await db.execute(sql`select to_regclass('mvp3_user_qualifiers')::text as t`))[0]?.t;
      const dpo = hasQualifiers
        ? rowsOf<{ name: string }>(await db.execute(sql`select u.name from mvp3_user_qualifiers q join users u on u.id = q.user_id where q.tenant_id = ${p.tenantId} and q.qualifier = 'is_dpo' and q.status = 'active' and u.active order by q.granted_at desc limit 1`))[0]?.name ?? null
        : null;
      const mods = [...(await activeModules(db, p.tenantId))].sort();
      const mfaMe = req.authSession ? !!req.authSession.account.mfa_enabled_at : null;
      const strict = await isStrictAccess(db, p.tenantId);
      // giro 33: l'assistente del Wizard è acceso? Un booleano e da dove viene la chiave: MAI la chiave né sue parti
      const key = await resolveAssistantKey(db, p.tenantId);
      const assistantOn = (await assistTablesReady(db)) && providerProblemFor(key) === null && (await tenantSettings(db, p.tenantId)).enabled;
      // giro 33: posta in uscita attiva? (dell'organizzazione o del server) — solo booleano e provenienza
      const mailOrg = await tenantMailOn(db, p.tenantId);
      const mailSource = mailOrg ? 'organization' : emailEnabled() ? 'server' : 'none';
      const governance = { caio: count('caio'), board: count('board'), compliance: count('compliance'), auditor: count('auditor'), accessAdmins: adm?.admins ?? 0 };
      const steps: { key: string; done: boolean; text: string; optional?: boolean }[] = [
        { key: 'mfa', done: mfaMe !== false, text: mfaMe === false ? 'Attiva il secondo fattore da «Il mio accesso»' : 'Secondo fattore attivo' },
        { key: 'caio', done: governance.caio > 0, text: governance.caio > 0 ? 'CAIO nominato' : 'Aggiungi il CAIO da «Persone e accessi»' },
        { key: 'compliance', done: governance.compliance > 0, text: governance.compliance > 0 ? 'Compliance nominata' : 'Aggiungi chi segue la compliance' },
        { key: 'systems', done: (sys?.n ?? 0) > 0, text: (sys?.n ?? 0) > 0 ? `${sys!.n} impieghi registrati` : 'Registra il primo impiego di AI' },
        { key: 'dpo', done: !!dpo, text: dpo ? `DPO designato: ${dpo}` : 'Designa il DPO (Persone › qualifiche)' },
      ];
      // giro 33: due passi FACOLTATIVI di configurazione, solo per l'amministratore di sistema (li configura lui): non
      // contano per «Primi passi completati»
      if (isAdmin) {
        steps.push(
          { key: 'mail', done: mailSource !== 'none', optional: true, text: mailSource !== 'none' ? 'Posta in uscita configurata' : 'Facoltativo: configura la posta in uscita (Amministrazione › Posta in uscita)' },
          { key: 'assistant', done: assistantOn, optional: true, text: assistantOn ? 'Assistente del Wizard acceso' : 'Facoltativo: accendi l’assistente del Wizard (Amministrazione › Assistente del Wizard)' },
        );
      }
      return {
        tenantName: t?.name ?? null,
        mfa: { me: mfaMe, accessAdminsWithoutMfa: adm?.without_mfa ?? 0 },
        governance,
        activeModules: mods,
        systems: { total: sys?.n ?? 0, active: sys?.active ?? 0 },
        dpo: dpo ? { name: dpo } : null,
        perimeter: { expectedAiSystems: t?.expected ?? 0, note: t?.note ?? null },
        strictAccessGovernance: strict,
        assistant: { enabled: assistantOn, source: key.source },
        mail: { enabled: mailSource !== 'none', source: mailSource },
        steps,
        nextStep: steps.find((s) => !s.done && !s.optional)?.text ?? 'Primi passi completati',
      };
    });
  });

  app.patch('/organization', async (req) => {
    const p = req.principal;
    if (!p) throw unauthenticated();
    if (p.role !== 'caio' && p.role !== 'board') throw forbidden('Il perimetro lo cambia il CAIO o il vertice');
    const b = parse(perimeterBody, req.body);
    return deps.tx(req, async (db) => {
      const [r] = rowsOf<{ before: number }>(await db.execute(sql`select agh_set_expected_ai_systems(${b.expectedAiSystems}) as before`));
      const before = Number(r?.before);
      if (before !== b.expectedAiSystems) {
        await recordEvent(db, p, p.tenantId, {
          action: 'tenant.perimeter_changed', entityType: 'tenant', entityId: p.tenantId, systemId: null,
          summary: `Perimetro cambiato da ${p.name ?? 'una persona'}: impieghi di AI attesi da ${before} a ${b.expectedAiSystems}`.slice(0, 1000),
          rationale: b.rationale, before: { expectedAiSystems: before }, after: { expectedAiSystems: b.expectedAiSystems },
        });
        const other = rowsOf<{ id: string }>(await db.execute(sql`select id from users where tenant_id = ${p.tenantId} and active and role in ('caio', 'board') and id <> ${p.userId}`)).map((x) => x.id);
        if (other.length) {
          await enqueueNotification(db, p.tenantId, { userIds: other, event: 'tenant.perimeter_changed', title: `Perimetro cambiato: impieghi attesi da ${before} a ${b.expectedAiSystems}`.slice(0, 300), body: `Da ${p.name ?? 'una persona'}. Motivo: ${b.rationale}`.slice(0, 2000), link: null });
        }
      }
      return { expectedAiSystems: b.expectedAiSystems, previous: before, changed: before !== b.expectedAiSystems };
    });
  });
}
