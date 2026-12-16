/**
 * «Collegamenti con altri sistemi» (contratto col-0.1.0) — rotte. Versione minima: avvisi in uscita verso un canale
 * della chat aziendale; niente in ingresso.
 *
 *   GET  /integrations                    elenco (amministratore degli accessi, CAIO, Security; Compliance e vertice ridotto)
 *   GET  /integrations/:id                scheda senza segreto + ultimi 50 invii
 *   GET  /integrations/:id/destination    405 sempre: l'indirizzo del canale non si rilegge mai
 *   POST /integrations                    chiede un collegamento (amministratore, SESSIONE con autenticazione recente)
 *   PUT  /integrations/:id/destination    sostituisce l'indirizzo (torna da provare e da approvare)
 *   PUT  /integrations/:id/events         cambia gli avvisi (uno in più: torna da approvare)
 *   POST /integrations/:id/test           messaggio di prova (3 all'ora)
 *   POST /integrations/:id/submit         chiede l'approvazione (chi approva: punto unico, mai chi ha chiesto o modificato)
 *   POST /integrations/:id/decision       approva o non approva (solo chi ha l'attività, SoD-COL-1)
 *   POST /integrations/:id/resume         riprende dopo una pausa (con una prova riuscita)
 *   POST /integrations/:id/revoke         scollega: segreto cancellato, coda annullata (anche a presidio spento)
 *
 * I corpi sono schemi chiusi: nessun campo di testo del messaggio (SoD-COL-3) e nessun campo persona. L'indirizzo del
 * canale non torna mai indietro, nemmeno negli errori di validazione (solo il motivo).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { AuthService } from '../auth/service.js';
import { AppError, unauthenticated } from '../errors.js';
import { parse, pathId, zRationale } from '../http/validation.js';
import { reauthRequired } from './auth.js';
import { CHAT_PROVIDERS } from '../connections/config.js';
import { CHAT_EVENT_KINDS } from '../connections/texts.js';
import {
  SegregationRefused,
  changeEvents,
  createConnection,
  decideConnection,
  getConnection,
  listConnections,
  recordSegregationRefused,
  replaceDestination,
  resumeConnection,
  revokeConnection,
  submitConnection,
  testConnection,
} from '../connections/service.js';

const zEvents = z.array(z.enum(CHAT_EVENT_KINDS as unknown as [string, ...string[]])).max(CHAT_EVENT_KINDS.length);
// l'indirizzo è una stringa qualunque fino a 4096 caratteri: il controllo vero (e il motivo del rifiuto) è nel servizio
const zDestination = z.string({ error: 'indirizzo del canale obbligatorio' }).max(4096, 'indirizzo del canale troppo lungo');
const zVersion = z.number().int().min(1);

const createBody = z
  .object({
    provider: z.enum(CHAT_PROVIDERS as unknown as [string, ...string[]]),
    label: z.string().trim().min(3, 'il nome deve avere almeno 3 caratteri').max(60, 'il nome può avere al più 60 caratteri'),
    destinationUrl: zDestination,
    events: zEvents,
  })
  .strict();
const destinationBody = z.object({ destinationUrl: zDestination, version: zVersion }).strict();
const eventsBody = z.object({ events: zEvents, version: zVersion }).strict();
const versionBody = z.object({ version: zVersion }).strict();
const emptyBody = z.object({}).strict();
const decisionBody = z.object({ decision: z.enum(['approve', 'reject']), rationale: zRationale }).strict();
const rationaleBody = z.object({ rationale: zRationale }).strict();

export async function connectionRoutes(app: FastifyInstance, deps: AppDeps, auth?: AuthService) {
  const { tx } = deps;
  const ID = 'Collegamento';
  /**
   * Azioni forti (chiedere, cambiare indirizzo o avvisi, provare, chiedere l'approvazione, riprendere): come
   * l'amministrazione degli accessi servono una SESSIONE vera (e-mail e password) e un'autenticazione recente. La sola
   * intestazione dimostrativa non basta (giro 21, T-223): un collegamento apre un'uscita verso l'esterno.
   */
  const recent = (req: FastifyRequest) => {
    if (!req.authSession) {
      if (req.principal) throw new AppError(403, 'FORBIDDEN', 'I collegamenti verso l’esterno si gestiscono con un accesso con e-mail e password', { reason: 'session_required' });
      throw unauthenticated();
    }
    if (auth && !auth.isRecentlyAuthenticated(req.authSession)) throw reauthRequired();
  };

  app.get('/integrations', async (req) => tx(req, (db, p) => listConnections(db, p)));

  app.get('/integrations/:id', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    return tx(req, (db, p) => getConnection(db, p, id));
  });

  // l'indirizzo segreto non si rilegge mai: nessuna rotta lo restituisce (C-04)
  app.get('/integrations/:id/destination', async (_req, reply) =>
    reply.status(405).header('Allow', 'PUT').send({ error: { code: 'METHOD_NOT_ALLOWED', message: 'L’indirizzo del canale non si può rileggere: si può solo sostituire', details: {} } }),
  );

  app.post('/integrations', async (req, reply) => {
    recent(req);
    const body = parse(createBody, req.body) as { provider: 'teams' | 'slack'; label: string; destinationUrl: string; events: (typeof CHAT_EVENT_KINDS)[number][] };
    const out = await tx(req, (db, p) => createConnection(db, p, body));
    return reply.status(201).send(out);
  });

  app.put('/integrations/:id/destination', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    recent(req);
    const body = parse(destinationBody, req.body);
    return tx(req, (db, p) => replaceDestination(db, p, id, body));
  });

  app.put('/integrations/:id/events', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    recent(req);
    const body = parse(eventsBody, req.body) as { events: (typeof CHAT_EVENT_KINDS)[number][]; version: number };
    return tx(req, (db, p) => changeEvents(db, p, id, body));
  });

  app.post('/integrations/:id/test', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    recent(req);
    parse(emptyBody, req.body ?? {});
    return testConnection((fn) => tx(req, fn), id);
  });

  app.post('/integrations/:id/submit', async (req, reply) => {
    const id = pathId((req.params as { id: string }).id, ID);
    recent(req);
    const body = parse(versionBody, req.body);
    const out = await tx(req, (db, p) => submitConnection(db, p, id, body));
    return reply.status(202).send(out);
  });

  app.post('/integrations/:id/decision', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    const body = parse(decisionBody, req.body) as { decision: 'approve' | 'reject'; rationale: string };
    try {
      return await tx(req, (db, p) => decideConnection(db, p, id, body));
    } catch (e) {
      // il tentativo respinto per separazione dei compiti resta nel registro (transazione separata)
      if (e instanceof SegregationRefused || (e instanceof AppError && e.code === 'SEGREGATION_OF_DUTIES')) {
        try {
          await tx(req, (db, p) => recordSegregationRefused(db, p, id, e as AppError));
        } catch (logErr) {
          req.log.error({ err: { type: (logErr as Error)?.constructor?.name ?? 'Error' } }, 'registrazione del rifiuto per separazione dei compiti non riuscita');
        }
      }
      throw e;
    }
  });

  app.post('/integrations/:id/resume', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    recent(req);
    const body = parse(rationaleBody, req.body);
    return resumeConnection((fn) => tx(req, fn), id, body);
  });

  app.post('/integrations/:id/revoke', async (req) => {
    const id = pathId((req.params as { id: string }).id, ID);
    const body = parse(rationaleBody, req.body);
    return tx(req, (db, p) => revokeConnection(db, p, id, body));
  });
}
