/**
 * Preferenze di avviso per e-mail della persona (sempre e solo le proprie: l'utente è quello della sessione, mai un
 * campo del corpo). `GET/PUT /me/notification-preferences` `{ email: 'urgent' | 'daily' | 'all' | 'none' }`,
 * predefinito `urgent`. Gli avvisi di sicurezza partono sempre, qualunque sia la scelta.
 * Giro 33: `emailEnabled` vale per l'organizzazione della persona (posta del server o posta dell'organizzazione).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { parse } from '../http/validation.js';
import { getEmailPref, setEmailPref } from './outbox.js';
import { emailEnabledFor } from './tenant-mail.js';
import { EMAIL_PREFS } from './templates.js';

const prefBody = z.object({ email: z.enum(EMAIL_PREFS as unknown as ['urgent', 'daily', 'all', 'none']) }).strict();

export async function emailRoutes(app: FastifyInstance, deps: AppDeps) {
  const view = (email: string, on: boolean) => ({ email, emailEnabled: on, securityAlwaysSent: true });

  app.get('/me/notification-preferences', async (req) => deps.tx(req, async (tx, p) => view(await getEmailPref(tx, p.tenantId, p.userId), await emailEnabledFor(tx, p.tenantId))));

  app.put('/me/notification-preferences', async (req) => {
    const b = parse(prefBody, req.body);
    return deps.tx(req, async (tx, p) => view(await setEmailPref(tx, p.tenantId, p.userId, b.email), await emailEnabledFor(tx, p.tenantId)));
  });
}
