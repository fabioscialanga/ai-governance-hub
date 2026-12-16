/**
 * «Sicurezza degli accessi» — sola lettura (nessun atto che cambia stato).
 *
 *   GET /security-events?period=24h|7d|30d|90d&group=access|segregation|roles|credentials|chain|jobs&limit=&cursor=
 *     dettaglio: CAIO, Security, chi amministra gli accessi (punto unico: `decideSecurityEventsRead`, scope `full`)
 *   GET /security-events/attention?period=…
 *     solo il conteggio «da guardare adesso», senza persone né indirizzi: anche il vertice
 *
 * Isolamento: ogni fonte è filtrata per l'organizzazione di chi legge (le righe senza organizzazione non escono mai).
 * Nessun segreto in uscita: niente impronte, chiavi di aggregazione, HMAC dell'e-mail, `before`/`after` del registro.
 * Indirizzo di rete e programma usato solo in `technical`. Le frasi sono generate qui dal server (glossario alla
 * fonte); i testi memorizzati escono identici (`technical.summary`, `technical.detail`).
 * La lettura NON lascia traccia nel registro: come /audit-trail e /audit-chain (scelta uniforme delle rotte di registro).
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { parse } from '../http/validation.js';
import { assertAllowed, decideSecurityEventsRead } from '../domain/policy.js';
import { now } from '../util/clock.js';
import {
  SECURITY_GROUPS, SECURITY_PERIOD_MS, SECURITY_VIEW_LIMITS, CURSOR_RE, afterCursor, attentionSummary, countsByGroup, cursorOf, loadSecurityItems,
  type SecurityPeriod,
} from '../audit/security-view.js';

const PERIODS = Object.keys(SECURITY_PERIOD_MS) as [SecurityPeriod, ...SecurityPeriod[]];

const listQuery = z
  .object({
    period: z.enum(PERIODS).default('7d'),
    group: z.enum(SECURITY_GROUPS).optional(),
    limit: z.coerce.number().int().min(1).max(SECURITY_VIEW_LIMITS.pageMax).default(SECURITY_VIEW_LIMITS.pageDefault),
    cursor: z.string().max(80).regex(CURSOR_RE, 'cursore non valido').optional(),
  })
  .strict();
const attentionQuery = z.object({ period: z.enum(PERIODS).default('7d') }).strict();

async function viewerOf(db: Executor, p: Principal) {
  const admin = ((await db.execute(sql`select 1 from auth_accounts where user_id = ${p.userId} and is_admin and disabled_at is null`)).rows as unknown[]).length > 0;
  return { role: p.role, isAdmin: admin };
}

export async function securityEventsRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/security-events', async (req) =>
    deps.tx(req, async (db, p) => {
      assertAllowed(decideSecurityEventsRead(await viewerOf(db, p), 'full'));
      const q = parse(listQuery, req.query);
      const to = now();
      const from = new Date(to.getTime() - SECURITY_PERIOD_MS[q.period]);
      const { items, truncated } = await loadSecurityItems(db, p.tenantId, from);
      const shown = items.filter((i) => !q.group || i.group === q.group);
      const after = q.cursor ? shown.filter((i) => afterCursor(i, q.cursor!)) : shown;
      const page = after.slice(0, q.limit);
      return {
        period: q.period,
        from: from.toISOString(),
        to: to.toISOString(),
        attention: attentionSummary(items),
        counts: countsByGroup(items),
        retentionDays: deps.cfg.securityEventsRetentionDays,
        truncated,
        items: page,
        nextCursor: after.length > q.limit ? cursorOf(page[page.length - 1]) : null,
      };
    }),
  );

  app.get('/security-events/attention', async (req) =>
    deps.tx(req, async (db, p) => {
      assertAllowed(decideSecurityEventsRead(await viewerOf(db, p), 'attention'));
      const q = parse(attentionQuery, req.query);
      const to = now();
      const from = new Date(to.getTime() - SECURITY_PERIOD_MS[q.period]);
      const { items, truncated } = await loadSecurityItems(db, p.tenantId, from);
      const att = items.filter((i) => i.attention);
      // nessuna persona, nessun indirizzo, nessuna frase delle singole voci: solo quante e di che tipo
      return {
        period: q.period,
        from: from.toISOString(),
        to: to.toISOString(),
        attention: {
          count: att.length,
          heading: att.length === 0 ? 'Niente da guardare adesso' : att.length === 1 ? 'C’è una cosa da guardare negli accessi' : `Ci sono ${att.length} cose da guardare negli accessi`,
          sentence:
            att.length === 0
              ? 'Nel periodo non c’è niente di insolito negli accessi e nel registro.'
              : 'Le seguono il CAIO, Security e chi amministra gli accessi nella pagina «Sicurezza degli accessi».',
        },
        counts: countsByGroup(items, (i) => i.attention),
        truncated,
      };
    }),
  );
}
