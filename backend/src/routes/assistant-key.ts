/**
 * Giro 33 — «Assistente del Wizard: chiave» nell'area amministrativa (contratto 0.34.0). Modello: i «Collegamenti».
 *
 *   GET    /wizard/assistant/key   stato, MAI la chiave: { source, organizationKey, organizationKeyUnreadable, serverKey,
 *                                  canStore, updatedAt, updatedBy, permissions }
 *   PUT    /wizard/assistant/key   { apiKey } salva o sostituisce la chiave dell'organizzazione
 *   DELETE /wizard/assistant/key   toglie la chiave dell'organizzazione (si torna a quella del server, se c'è)
 *
 * Chi: legge l'amministratore degli accessi (anche `access_admin`), il CAIO, Compliance e il vertice; salva e toglie solo
 * l'amministratore degli accessi, con una SESSIONE vera (e-mail, password e secondo fattore: la sola intestazione
 * dimostrativa non basta) e un'autenticazione recente, come i collegamenti. Nessuna seconda persona, in nessuna
 * modalità degli accessi: la chiave non dà poteri nella piattaforma, l'indirizzo del fornitore è fissato dal server, ogni
 * cambio è nel registro e avvisa CAIO, Compliance e gli altri amministratori; toglierla riduce l'esposizione.
 * Il corpo della PUT non finisce mai nei log (i log delle richieste non hanno corpi: app.ts) né negli errori.
 */
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import type { AuthService } from '../auth/service.js';
import { AppError } from '../errors.js';
import { assertSettingsManager, assertSettingsReader } from '../domain/admin-settings.js';
import { removeTenantKey, setTenantKey, tenantKeyView } from '../wizard/assist/tenant-key.js';

const WHAT = 'La chiave dell’assistente del Wizard';

export async function assistantKeyRoutes(app: FastifyInstance, deps: AppDeps, auth?: AuthService) {
  app.get('/wizard/assistant/key', async (req) =>
    deps.tx(req, async (db, p) => {
      const admin = await assertSettingsReader(db, p, WHAT);
      const v = await tenantKeyView(db, p.tenantId);
      return { ...v, permissions: { canManage: admin && !!req.authSession && v.canStore, canRemove: admin && !!req.authSession && v.organizationKey } };
    }),
  );

  app.put('/wizard/assistant/key', async (req) => {
    // il corpo si legge a mano: nessuno schema che possa riportare il valore in un messaggio d'errore
    const body = req.body as Record<string, unknown> | null | undefined;
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    if (!keys || keys.length !== 1 || keys[0] !== 'apiKey' || typeof body!.apiKey !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corpo non valido: serve solo { apiKey }', { field: 'apiKey', reason: 'shape' });
    }
    return deps.tx(req, async (db, p) => {
      await assertSettingsManager(db, p, req, auth, WHAT);
      const r = await setTenantKey(db, p, body!.apiKey as string);
      const v = await tenantKeyView(db, p.tenantId);
      return { ...v, warning: r.warning, permissions: { canManage: v.canStore, canRemove: v.organizationKey } };
    });
  });

  app.delete('/wizard/assistant/key', async (req) =>
    deps.tx(req, async (db, p) => {
      await assertSettingsManager(db, p, req, auth, WHAT);
      const r = await removeTenantKey(db, p);
      const v = await tenantKeyView(db, p.tenantId);
      return { ...v, removed: r.removed, permissions: { canManage: v.canStore, canRemove: v.organizationKey } };
    }),
  );
}
