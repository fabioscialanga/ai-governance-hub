import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { REGISTER_ROUTE } from './text/glossary.js';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import type { AppConfig } from './config.js';
import { isDemoAuthEnabled } from './config.js';
import { sql } from 'drizzle-orm';
import { createDb, withTenant, type Db, type Tx } from './db/client.js';
import { createAuthProvider } from './auth/index.js';
import { AuthService, readSessionCookie, type SessionCtx } from './auth/service.js';
import { resolveMfaKey, safeEqual } from './auth/crypto.js';
import { SecurityEvents } from './auth/security-events.js';
import { authRoutes } from './routes/auth.js';
import { usersAdminRoutes } from './routes/users-admin.js';
import { organizationRoutes } from './routes/organization.js';
import type { AuthProvider, Principal } from './auth/types.js';
import { AppError, unauthenticated } from './errors.js';
type DestinationStream = { write(msg: string): void };
import { LocalDiskStorage, type EvidenceStorage } from './storage/storage.js';
import { elideDeep, setReferenceDate } from './util/dates.js';
import { withSystemShortNames } from './domain/short-name.js';
import { sessionRoutes } from './routes/session.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { systemRoutes } from './routes/systems.js';
import { evidenceRoutes } from './routes/evidence.js';
import { taskRoutes } from './routes/tasks.js';
import { proposalRoutes } from './routes/proposals.js';
import { moduleRoutes } from './routes/modules.js';
import { applicationRoutes } from './routes/applications.js';
import { catalogRoutes } from './routes/catalog.js';
import { auditRoutes } from './routes/audit.js';
import { securityEventsRoutes } from './routes/security-events.js';
import { wizardRoutes } from './routes/wizard.js';
// MVP 2, tappa 1: incidenti, azioni, comunicazioni, politica incidenti, notifiche (registrano anche i gestori delle decisioni)
import { incidentRoutes } from './routes/incidents.js';
import { actionRoutes } from './routes/actions.js';
import { vendorRoutes } from './routes/vendors.js'; // MVP2 tappa 2: fornitori (registra anche i gestori delle decisioni)
import { oversightRoutes } from './routes/oversight.js'; // MVP2: sorveglianza umana (registra anche gli agganci alle attività)
import { assuranceRoutes } from './routes/assurance.js'; // MVP2: verifiche indipendenti (registra anche gli agganci)
import { boardReportRoutes } from './routes/board-report.js'; // relazione al vertice (0041; registra la visibilità delle attività)
import { shadowRoutes } from './routes/shadow.js'; // usi non autorizzati (0042; registra visibilità e chiusura delle attività)
import { cultureRoutes } from './routes/culture.js'; // cultura e adesione (0047; registra visibilità e chiusura delle attività)
import { configureCultureKey } from './domain/culture-service.js'; // chiave delle impronte d'autore delle esperienze
import { comparisonRoutes } from './routes/comparison.js'; // confronto interno (0049; registra decisione, decadenza e visibilità delle attività)
import { initiativeRoutes } from './routes/initiatives.js'; // iniziative e valore (0045; registra visibilità e chiusura delle attività)
import './vendors/renewal.js';
import { startDeadlineClock } from './jobs/deadlines.js';
import { configureEmail } from './email/outbox.js'; // invio delle e-mail: coda d'uscita (aggancio agli avvisi)
import { emailRoutes } from './email/routes.js';
import { startEmailWorker } from './email/worker.js';
// collegamenti con altri sistemi (0046): avvisi in uscita verso la chat aziendale (aggancio agli avvisi, giro d'invio)
import { configureOutbound } from './connections/config.js';
import { setChatTransport } from './connections/service.js';
import { startConnectionsWorker } from './connections/worker.js';
import type { ChatTransport } from './connections/transport.js';
import { connectionRoutes } from './routes/connections.js';
import { assistantKeyRoutes } from './routes/assistant-key.js';
import { mailSettingsRoutes } from './routes/mail-settings.js';
import { configureTenantMail } from './email/tenant-mail.js';
import { canSealPlatformSecrets } from './connections/platform-secret.js';
import { mvp3Routes } from './mvp3/routes.js'; // MVP3
// registrano i gestori delle decisioni speciali (dichiarazioni, sperimentazioni scadute)
import './domain/declarations.js';
import './domain/jobs.js';
import './domain/replacement.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
    /** Sessione vera (cookie) della richiesta, se c'è. */
    authSession: SessionCtx | null;
    /** Lavori da eseguire dopo l'invio della risposta (audit di esiti che non devono differire nei tempi). */
    authAfter: (() => Promise<void>)[] | null;
  }
}

/** Errore PostgreSQL (eventualmente avvolto da Drizzle in `cause`). */
function pgErrorOf(err: any): { code?: string; constraint?: string } | null {
  for (let e = err, i = 0; e && i < 4; e = e.cause, i++) {
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e;
  }
  return null;
}

/**
 * Serializzazione degli errori per i log: tipo, codice e vincolo, mai i parametri della query, i valori dei
 * campi (`detail` di PostgreSQL) o il testo SQL con i dati (T-78).
 */
export function sanitizeError(err: any): Record<string, unknown> {
  if (!err || typeof err !== 'object') return { message: String(err) };
  const pg = pgErrorOf(err);
  const msg = String(err.message ?? '')
    .split(/\n?params:/i)[0]
    .replace(/^Failed query:[\s\S]*/i, 'Failed query (testo e parametri omessi)')
    .slice(0, 300);
  return {
    type: err.constructor?.name ?? 'Error',
    message: msg,
    code: err.code,
    ...(pg ? { pgCode: pg.code, constraint: pg.constraint ?? undefined } : {}),
    stack: typeof err.stack === 'string' ? err.stack.split('\n').filter((l: string) => l.trim().startsWith('at ')).slice(0, 8).join('\n') : undefined,
  };
}

export type AppDeps = {
  cfg: AppConfig;
  db: Db;
  storage: EvidenceStorage;
  auth: AuthProvider;
  /** Esegue fn in una transazione legata al tenant dell'utente autenticato. */
  tx: <T>(req: FastifyRequest, fn: (tx: Tx, p: Principal) => Promise<T>) => Promise<T>;
};

/** Percorsi con segreti nell'URL (collegamenti di invito/reimpostazione): mai nei log. */
export function redactUrl(url: string): string {
  return String(url ?? '')
    .split('?')[0]
    .replace(/(\/auth\/password\/token\/)[^/]*/i, '$1[omesso]')
    .slice(0, 200);
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Rotte /auth senza sessione (il gestore decide da sé quando serve la sessione). */
const AUTH_OPEN = /^\/api\/v1\/auth\/(config|session|login|logout|mfa\/(verify|setup|enable)|password\/(forgot|reset|token\/[^/]*))$/;
/** Esenti dal token anti-CSRF (contratto auth §1): chiamate fatte senza sessione. */
/**
 * giro 24 (T-230): l'amministratore degli accessi SENZA ruolo di governo (`access_admin`) usa solo queste rotte: accesso
 * e credenziali proprie, persone e nomine, le attività che gli sono affidate (es. «manca una persona ammessa a
 * decidere»), avvisi ed eventi di sicurezza; giro 29: l'opzione «governo rigoroso degli accessi» e i primi passi
 * (solo conteggi); giro 33: la chiave dell'assistente del Wizard e la posta in uscita (configurazione tecnica, nessun contenuto di governo).
 * Ogni altra rotta → 403 ACCESS_ADMIN_ONLY: non vede né decide nulla di governo.
 */
export const ACCESS_ADMIN_ROUTES =
  /^\/api\/v1\/(auth\/[^?]*|me|me\/(credential-requests|email\/confirm|notification-preferences)|users(\/[^?]*)?|role-proposals(\/[^?]*)?|tasks|tasks\/[^/?]+(\/complete)?|notifications(\/[^?]*)?|security-events(\/attention)?|demo-users|access-governance(\/proposals\/[^/?]+\/(confirm|reject|cancel))?|onboarding|wizard\/assistant\/key|mail-settings(\/test)?)$/;
const CSRF_EXEMPT = /^\/api\/v1\/auth\/(login|mfa\/verify|password\/(forgot|reset))$/;

export async function buildApp(cfg: AppConfig, opts: { db?: Db; storage?: EvidenceStorage; logStream?: DestinationStream; chatTransport?: ChatTransport } = {}) {
  setReferenceDate(cfg.referenceDate);
  let pool: { end: () => Promise<void> } | null = null;
  let db = opts.db;
  if (!db) {
    const created = createDb(cfg.databaseUrl, cfg.dbTimeouts);
    db = created.db;
    pool = created.pool;
  }
  const storage = opts.storage ?? new LocalDiskStorage(cfg.storageDir);
  const auth = createAuthProvider(cfg, db);
  const demoMode = isDemoAuthEnabled(cfg);
  const authService = new AuthService(db, cfg, resolveMfaKey(cfg));
  const security = new SecurityEvents(db, authService.key, cfg.securityEventsRetentionDays);
  // invio delle e-mail: spento senza configurazione (la piattaforma funziona come prima)
  configureEmail(cfg.email, authService.key);
  configureCultureKey(authService.key);
  // avvisi verso la chat: spenti senza configurazione; in sviluppo la chiave si può derivare da quella dell'accesso
  configureOutbound(cfg.outbound, cfg.nodeEnv, authService.key);
  // giro 33: posta dell'organizzazione (porte ammesse, server interni ammessi)
  configureTenantMail(process.env, cfg.nodeEnv);
  setChatTransport(opts.chatTransport ?? null);

  const app = Fastify({
    logger:
      cfg.logLevel === 'silent'
        ? false
        : {
            level: cfg.logLevel,
            ...(opts.logStream ? { stream: opts.logStream } : {}),
            redact: ['req.headers["x-demo-user"]', 'req.headers["x-csrf-token"]', 'req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
            // nei log: niente parametri di query né dati applicativi (SEC-32, SEC-65, T-78)
            serializers: {
              // nessun corpo (mai password o codici) e nessun segreto nel percorso
              // T-162: indirizzo di origine (rispetta solo i proxy fidati di TRUST_PROXY)
              req: (r: { method?: string; url?: string; id?: string; ip?: string }) => ({ id: r.id, method: r.method, url: redactUrl(String(r.url ?? '')), remoteAddress: r.ip }),
              res: (r: { statusCode?: number }) => ({ statusCode: r.statusCode }),
              err: sanitizeError,
            },
          },
    bodyLimit: 1024 * 1024,
    // T-154: solo i proxy elencati in TRUST_PROXY (mai `true` generico); senza elenco vale l'indirizzo della connessione.
    // `req.ip` (limiti, rallentamento, rate limit globale, eventi di sicurezza) è quindi l'indirizzo vero del client.
    trustProxy: cfg.trustProxy.length ? cfg.trustProxy : false,
    // errori del router (ID oltre la lunghezza massima, URL non valido) nel formato del contratto, senza eco dell'URL
    frameworkErrors: (error: any, _req: any, reply: any) => {
      const tooLong = (error as { code?: string }).code === 'FST_ERR_MAX_PARAM_LENGTH';
      reply
        .status(tooLong ? 414 : 400)
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store')
        .send({ error: { code: tooLong ? 'URI_TOO_LONG' : 'BAD_REQUEST', message: tooLong ? 'Indirizzo troppo lungo' : 'Indirizzo non valido', details: {} } });
    },
    // errori del parser HTTP (header troppo grandi, richiesta malformata) prima di Fastify
    clientErrorHandler: (err: any, socket: any) => {
      if (!socket.writable) return socket.destroy();
      const tooLarge = (err as { code?: string }).code === 'HPE_HEADER_OVERFLOW';
      const status = tooLarge ? 431 : 400;
      const body = JSON.stringify({
        error: { code: tooLarge ? 'HEADERS_TOO_LARGE' : 'BAD_REQUEST', message: tooLarge ? 'Intestazioni della richiesta troppo grandi' : 'Richiesta non valida', details: {} },
      });
      socket.end(
        `HTTP/1.1 ${status} ${tooLarge ? 'Request Header Fields Too Large' : 'Bad Request'}\r\nContent-Type: application/json; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    },
  } as any) as unknown as FastifyInstance;

  const deps: AppDeps = {
    cfg,
    db,
    storage,
    auth,
    tx: async (req, fn) => {
      const p = req.principal;
      if (!p) throw unauthenticated();
      const run = <R>(f: (tx: Tx) => Promise<R>) =>
        withTenant(db!, p.tenantId, async (tx) => {
          // audit-0.7.0: chi agisce, per le reti del database (risposta all'invito, rimozione, istantanee dei doveri)
          await tx.execute(sql`select set_config('app.user_id', ${p.userId}, true)`);
          return f(tx);
        });
      try {
        return await run((tx) => fn(tx, p));
      } catch (e) {
        // T-207: ciò che va conservato anche quando la richiesta è respinta (es. il segnale di insistenza al vertice)
        if (e instanceof AppError && e.afterRollback) {
          const after = e.afterRollback;
          e.afterRollback = undefined;
          try {
            await run((tx) => after(tx, p));
          } catch (logErr) {
            req.log.error({ err: logErr }, 'scrittura dopo il rifiuto fallita');
          }
        }
        throw e;
      }
    },
  };

  await app.register(cors, {
    origin: cfg.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Demo-User', 'X-CSRF-Token', 'X-Activity'],
    exposedHeaders: ['X-Total-Count', 'X-Next-Cursor'],
    credentials: false,
  });
  // per indirizzo: `req.ip` tiene conto dei soli proxy fidati (T-154)
  await app.register(rateLimit, { max: cfg.rateLimitMax, timeWindow: '1 minute', keyGenerator: (req) => req.ip });
  await app.register(multipart, {
    limits: { fileSize: cfg.maxUploadBytes, files: 1, fields: 10, fieldSize: 10_000, parts: 12 },
  });

  app.decorateRequest('principal', null);
  app.decorateRequest('authSession', null);
  app.decorateRequest('authAfter', null);

  // Header di sicurezza sulle risposte API (SEC-11; T-164: CSP, Permissions-Policy, COOP/CORP; HSTS fuori dallo sviluppo).
  // Le API non servono HTML: la CSP più chiusa possibile (anche un file scaricato e aperto per errore non esegue nulla).
  const hsts = cfg.auth.cookieSecure ? 'max-age=31536000' : null;
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-site');
    reply.header('X-Permitted-Cross-Domain-Policies', 'none');
    if (hsts) reply.header('Strict-Transport-Security', hsts);
    reply.removeHeader('X-Powered-By');
    return payload;
  });

  // Autenticazione: tutto /api/v1 tranne le rotte pubbliche richiede un'identità valida.
  // Ordine: sessione vera (cookie) → modalità dimostrativa (X-Demo-User, solo se attiva) → 401.
  // Con la modalità dimostrativa spenta l'header X-Demo-User è sempre rifiutato (401), anche sulle rotte pubbliche.
  const PUBLIC = new Set(['/api/v1/demo-users', '/health']);
  function assertAccessAdminRoute(p: { role: string }, url: string) {
    if (p.role !== 'access_admin' || ACCESS_ADMIN_ROUTES.test(url)) return;
    throw new AppError(403, 'ACCESS_ADMIN_ONLY', 'L’amministratore degli accessi gestisce solo persone, nomine e credenziali: questa pagina è di chi ha un ruolo di governo', { role: 'access_admin' });
  }
  app.addHook('onRequest', async (req) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/v1') || req.method === 'OPTIONS') return;
    if (req.headers['x-demo-user'] !== undefined && !demoMode) throw unauthenticated();
    const token = readSessionCookie(req, cfg);
    if (token) {
      const ctx = await authService.resolveSession(token, req.headers['x-activity'] !== 'background');
      if (ctx) {
        req.authSession = ctx;
        req.principal = ctx.principal;
        assertAccessAdminRoute(ctx.principal, url);
        // rotte pubbliche (/auth/config, /demo-users) e /auth/* ammesse anche con la password provvisoria
        if (ctx.account.must_change_password && !url.startsWith('/api/v1/auth/') && !PUBLIC.has(url)) {
          throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Prima di continuare scegli una nuova password');
        }
        return;
      }
    }
    if (PUBLIC.has(url) || AUTH_OPEN.test(url)) return;
    const p = demoMode ? await auth.authenticate(req) : null;
    if (!p) throw unauthenticated();
    assertAccessAdminRoute(p, url);
    req.principal = p;
  });

  /** Origine della richiesta: stessa origine, origini del frontend dichiarate, oppure nessuna indicazione. */
  const allowedOrigins = new Set([...cfg.corsOrigins, ...cfg.auth.trustedOrigins]);
  function sameOriginRequest(req: FastifyRequest): boolean {
    const sfs = req.headers['sec-fetch-site'];
    if (typeof sfs === 'string' && sfs !== 'same-origin' && sfs !== 'none') return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    if (typeof origin !== 'string' || origin === 'null') return false;
    if (allowedOrigins.has(origin)) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  // Anti-CSRF (dopo la lettura del corpo): sulle richieste che modificano con
  // identità dal cookie serve X-CSRF-Token legato alla sessione; per quelle e per le /auth/* pubbliche si verificano
  // anche Origin e Sec-Fetch-Site. Le richieste con X-Demo-User (header personalizzato) non sono interessate.
  app.addHook('preHandler', async (req) => {
    if (!MUTATING.has(req.method)) return;
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/v1')) return;
    const s = req.authSession;
    const csrfError = () => {
      // T-162: anche i rifiuti CSRF finiscono tra gli eventi di sicurezza (aggregati per indirizzo)
      security.later(req, { kind: 'auth.csrf_rejected', tenantId: s?.principal.tenantId ?? null, userId: s?.principal.userId ?? null });
      return new AppError(403, 'CSRF_INVALID', 'Richiesta non valida: ricarica la pagina e riprova');
    };
    if ((s || url.startsWith('/api/v1/auth/')) && !sameOriginRequest(req)) throw csrfError();
    if (!s) return;
    // Con una sessione valida nel browser serve sempre il token, anche su mfa/setup e mfa/enable con `challengeId`
    // (riprova OWASP: l'esenzione valeva solo per il primo accesso, che non ha ancora una sessione — il login chiude
    // quella eventualmente presente — e senza sessione si esce già sopra).
    if (CSRF_EXEMPT.test(url)) return;
    const h = req.headers['x-csrf-token'];
    if (typeof h !== 'string' || !safeEqual(h, s.csrfToken)) throw csrfError();
  });

  // T-211: nessuna riscrittura in uscita di ciò che è memorizzato. Il glossario si applica alla fonte, quando il server
  // genera un testo (src/text/glossary.ts, src/domain/task-texts.ts); i testi scritti dalle persone e le voci dei
  // registri escono identici a come sono memorizzati. Resta solo l'elisione dell'articolo davanti alle date sulle frasi
  // calcolate a ogni richiesta (lista positiva dei campi in `elideDeep`); mai sui registri, sul Wizard, sul catalogo.
  app.addHook('preSerialization', async (req, _reply, payload) => {
    if (!payload || typeof payload !== 'object') return payload;
    const url = req.url ?? '';
    if (/^\/api\/v1\/(wizard|catalog)(?:\/|\?|$)/.test(url) || REGISTER_ROUTE.test(url)) return payload;
    const out = elideDeep(payload);
    // giro 20 (richiesta del frontend, voce 43): dove una risposta porta `systemId` e `systemName`, anche il nome breve
    // (`systemShortName`), da un punto solo; mai sui registri (sopra)
    const tenantId = req.principal?.tenantId;
    return tenantId ? withSystemShortNames(deps.db, tenantId, out) : out;
  });

  // Sulle risposte dell'accesso nessuna copia in cache (anche oltre l'header globale qui sotto)
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/v1/auth/') || req.url.startsWith('/api/v1/users')) {
      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');
    }
    return payload;
  });

  app.addHook('onResponse', async (req) => {
    const jobs = req.authAfter;
    if (!jobs) return;
    req.authAfter = null;
    for (const job of jobs) {
      await job().catch((err) => req.log.error({ err: sanitizeError(err) }, 'registrazione differita non riuscita'));
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const code: string | undefined = err?.code;
    if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT' || code === 'FST_FIELDS_LIMIT') {
      const tooLarge = code === 'FST_REQ_FILE_TOO_LARGE';
      return reply.status(tooLarge ? 413 : 400).send({
        error: {
          code: tooLarge ? 'FILE_TOO_LARGE' : 'VALIDATION_ERROR',
          message: tooLarge ? `File troppo grande: massimo ${cfg.maxUploadBytes} byte` : 'Un solo file per richiesta',
          details: {},
        },
      });
    }
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.status(413).send({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Corpo della richiesta troppo grande', details: {} } });
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      return reply.status(415).send({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Tipo di contenuto non supportato', details: {} } });
    }
    if (err?.statusCode === 429) {
      return reply.status(429).send({ error: { code: 'RATE_LIMITED', message: 'Troppe richieste, riprova più tardi', details: {} } });
    }
    if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      const st = err.statusCode === 414 ? 414 : err.statusCode;
      return reply.status(st).send({ error: { code: st === 414 ? 'URI_TOO_LONG' : 'BAD_REQUEST', message: 'Richiesta non valida', details: {} } });
    }
    // violazioni di unicità (es. creazioni concorrenti): 409, mai 500 (SEC-65)
    const pgErr = pgErrorOf(err);
    // stallo o serializzazione tra transazioni concorrenti: 409, da ripetere (mai 500)
    if (pgErr?.code === '40P01' || pgErr?.code === '40001') {
      return reply.status(409).send({
        error: { code: 'CONFLICT', message: 'La risorsa è stata modificata in parallelo: riprova', details: {} },
      });
    }
    // giro 27 (Bassa): sotto carico un lock atteso oltre `DB_LOCK_TIMEOUT_MS` (55P03) o un'istruzione oltre il tempo
    // massimo (57014) non sono errori interni: 503 con «riprova» e Retry-After, nessuna modifica è stata salvata
    if (pgErr?.code === '55P03' || pgErr?.code === '57014') {
      req.log.warn({ err: sanitizeError(err) }, 'database occupato: richiesta da ripetere');
      return reply.status(503).header('retry-after', '5').send({
        error: { code: 'BUSY_RETRY', message: 'In questo momento la piattaforma è molto occupata e non ha salvato nulla: riprova tra qualche secondo', details: { retryAfterSeconds: 5 } },
      });
    }
    if (pgErr?.code === '23505') {
      const appExists = pgErr.constraint === 'applications_tenant_name_uq';
      const replaced = pgErr.constraint === 'ai_systems_replaces_uq';
      return reply.status(409).send({
        error: {
          code: appExists ? 'APPLICATION_EXISTS' : replaced ? 'SYSTEM_ALREADY_REPLACED' : 'CONFLICT',
          message: appExists
            ? 'Esiste già un applicativo con questo nome'
            : replaced
              ? 'L’impiego è già stato sostituito'
              : 'La risorsa esiste già o è stata modificata in parallelo',
          details: {},
        },
      });
    }
    req.log.error({ err: sanitizeError(err) }, 'errore non gestito');
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Errore interno', details: { requestId: req.id } } });
  });

  app.setNotFoundHandler((_req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Risorsa non trovata', details: {} } });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  await app.register(
    async (api) => {
      await sessionRoutes(api, deps, { demoUsers: demoMode });
      await authRoutes(api, deps, authService, { demoMode, security });
      await usersAdminRoutes(api, deps, authService, security);
      await organizationRoutes(api, deps); // giro 29: primi passi e perimetro
      await dashboardRoutes(api, deps);
      await systemRoutes(api, deps);
      await evidenceRoutes(api, deps);
      await taskRoutes(api, deps);
      await proposalRoutes(api, deps);
      await moduleRoutes(api, deps);
      await applicationRoutes(api, deps);
      await catalogRoutes(api, deps);
      await auditRoutes(api, deps);
      await securityEventsRoutes(api, deps); // «Sicurezza degli accessi» (sola lettura)
      await wizardRoutes(api, deps);
      await mvp3Routes(api, deps); // MVP3
      await incidentRoutes(api, deps); // MVP2 tappa 1
      await actionRoutes(api, deps); // MVP2 tappa 1
      await vendorRoutes(api, deps); // MVP2 tappa 2
      await oversightRoutes(api, deps, authService); // MVP2: sorveglianza umana
      await assuranceRoutes(api, deps); // MVP2: verifiche indipendenti
      await boardReportRoutes(api, deps); // relazione al vertice (0041)
      await shadowRoutes(api, deps); // usi non autorizzati (0042)
      await cultureRoutes(api, deps); // cultura e adesione (0047)
      await comparisonRoutes(api, deps); // confronto interno (0049)
      await initiativeRoutes(api, deps); // iniziative e valore (0045)
      await emailRoutes(api, deps); // preferenze di avviso per e-mail
      await connectionRoutes(api, deps, authService); // collegamenti con altri sistemi (0046)
      await assistantKeyRoutes(api, deps, authService); // giro 33: chiave dell'assistente del Wizard (0063)
      await mailSettingsRoutes(api, deps, authService); // giro 33: posta in uscita dell'organizzazione (0063)
    },
    { prefix: '/api/v1' },
  );

  // MVP2 (E10): orologio delle scadenze nel processo del server, con lock consultivo per tenant; spento nei test e con DEADLINE_CLOCK=off
  const stopDeadlineClock = cfg.nodeEnv !== 'test' && process.env.DEADLINE_CLOCK !== 'off' ? startDeadlineClock(db, app.log) : null;
  // invio delle e-mail: giro ogni minuto se acceso (posta del server, o posta delle organizzazioni possibile: giro 33);
  // mai nei test (lì si chiama runEmailJob con il trasporto finto)
  const stopEmailWorker = (cfg.email.enabled || canSealPlatformSecrets()) && cfg.nodeEnv !== 'test' && process.env.EMAIL_WORKER !== 'off' ? startEmailWorker(db, cfg.email, cfg.nodeEnv, authService.key, app.log) : null;
  // avvisi verso la chat: giro ogni minuto se configurati; mai nei test (lì si chiama runConnectionsJob con il trasporto finto)
  const stopConnectionsWorker = cfg.outbound.enabled && cfg.nodeEnv !== 'test' && process.env.OUTBOUND_WORKER !== 'off' ? startConnectionsWorker(db, app.log, opts.chatTransport ?? null) : null;

  app.addHook('onClose', async () => {
    stopDeadlineClock?.();
    stopEmailWorker?.();
    stopConnectionsWorker?.();
    if (pool) await pool.end();
  });

  return app;
}
