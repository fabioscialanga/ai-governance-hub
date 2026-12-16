/**
 * Endpoint del Wizard in modalità guidata (contratto 0.6.0, §«Wizard»). Nessuna chiamata a modelli.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { requirePermission } from '../auth/permissions.js';
import { conflict, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { currentBank } from '../wizard/bank.js';
import type { Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { assistConfig, configureAssist, providerProblemFor } from '../wizard/assist/config.js';
import { resolveAssistantKey } from '../wizard/assist/tenant-key.js';
import { readUnreadStoryVersions, runAssistTurn } from '../wizard/assist/run.js';
import { LINES_PREFIX } from '../wizard/assist/turn.js';
import { assistTablesReady, dismissProposal, personDefaults, setTenantSettings, tenantSettings, tenantUsageToday } from '../wizard/assist/session.js';
import { withDenialAudit } from './denials.js';
import {
  assertAuthor,
  assertEditable,
  assertCanView,
  cardForEdit,
  closeSession,
  listReviews,
  listReviewsForAudit,
  recordStoryConsultation,
  createSession,
  examView,
  listSessions,
  loadSession,
  recordAnswer,
  registerStoryRead,
  returnToAuthor,
  saveStory,
  sessionView,
  submitSession,
} from '../wizard/service.js';

const zTitle = z.string().trim().min(1).max(200);
const createBody = z.object({ systemId: zUuid.nullable().optional(), title: zTitle.nullable().optional() }).strict();
const storyBody = z.object({ text: z.string().trim().min(1, 'racconto vuoto').max(10_000, 'il racconto può avere al massimo 10.000 caratteri'), title: zTitle.optional() }).strict();
const answerBody = z
  .object({
    useCase: z.string().regex(/^u\d{1,2}$/).optional(),
    cardId: z.string().min(1).max(40),
    rows: z.record(z.string().max(40), z.array(z.string().max(200)).max(20)).optional(),
    // 0.8.3: «vale lo stesso?» → la risposta dello stesso lavoro indicato (gesto esplicito della persona)
    sameAs: z.string().regex(/^u\d{1,2}$/).optional(),
    // 0.8.5 (T-139): conferma esplicita della risposta per le righe delicate del lavoro unito («Vale anche per …?»)
    confirmedLines: z.array(z.string().max(200)).max(6).optional(),
  })
  .strict()
  .refine((b) => (b.rows === undefined) !== (b.sameAs === undefined), { message: 'indica le risposte (rows) oppure «vale lo stesso» (sameAs), non entrambi', path: ['rows'] });
const submitBody = z.object({ declaration: z.literal(true, { error: 'serve la dichiarazione «le risposte descrivono il sistema come funziona davvero»' }) }).strict();
const readBody = z
  .object({
    note: z.string().trim().min(10, 'scrivi almeno 10 caratteri: che cosa hai verificato').max(2000),
    // R4-05 (0.6.3): per un esame «specifico» la nota cita il racconto o risponde alle domande guida
    quote: z.string().trim().min(1).max(500).optional(),
    answers: z.array(z.object({ code: z.string().regex(/^E\.q\.[a-z0-9_]+$/), answer: z.string().trim().min(1).max(1000) }).strict()).max(10).optional(),
  })
  .strict();
const returnBody = z
  .object({
    useCase: z.string().regex(/^u\d{1,2}$/).optional(),
    cardId: z.string().min(1).max(40),
    quote: z.string().trim().max(500).default(''),
    note: z.string().trim().min(10, 'spiega all’autore che cosa rivedere (almeno 10 caratteri)').max(2000),
  })
  .strict();
const listQuery = z
  .object({
    status: z.enum(['open', 'all']).default('open'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d{1,6}$/).optional(),
  })
  .strict();
const closeBody = z.object({ rationale: zRationale }).strict();
const auditReviewsQuery = z
  .object({
    outcome: z.enum(['confirmed', 'decided', 'all']).default('confirmed'),
    low: z.enum(['true', 'false']).optional(),
    kind: z.enum(['routine', 'specific']).optional(),
    // T-104 (0.6.5): solo gli esami con (true) o senza (false) segnali
    flagged: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^[0-9]{1,6}$/).optional(),
  })
  .strict();
const reviewsQuery = z
  .object({
    status: z.enum(['open', 'all']).default('open'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^[0-9]{1,6}$/).optional(),
  })
  .strict();
const cardQuery = z.object({ useCase: z.string().regex(/^u[0-9]{1,2}$/).optional() }).strict();

const messageBody = z.object({ text: z.string().trim().min(1, 'messaggio vuoto').max(2000, 'il messaggio può avere al massimo 2.000 caratteri') }).strict();
const dismissBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
const money = z.number().min(0).max(10_000);
const settingsBody = z
  .object({
    enabled: z.boolean().optional(),
    maxUsdSession: money.nullable().optional(),
    maxCallsSession: z.number().int().min(0).max(1000).nullable().optional(),
    maxUsdDay: money.nullable().optional(),
    maxCallsDay: z.number().int().min(0).max(100_000).nullable().optional(),
    // 0.8.2 (T-129): quota giornaliera per persona
    maxUsdPersonDay: money.nullable().optional(),
    maxCallsPersonDay: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict();

async function assistantSettingsView(db: Tx, p: Principal) {
  const ready = await assistTablesReady(db);
  const cfg = assistConfig();
  const t = ready ? await tenantSettings(db, p.tenantId) : { enabled: false, caps: { ...cfg.caps, ...personDefaults(cfg.caps) }, custom: false };
  const usage = ready ? await tenantUsageToday(db, p.tenantId) : { calls: 0, usd: 0 };
  // giro 33: conta anche la chiave dell'organizzazione inserita dall'area amministrativa
  const problem = ready ? providerProblemFor(await resolveAssistantKey(db, p.tenantId)) : 'not_installed';
  return {
    enabled: t.enabled,
    serverAvailable: !problem,
    serverReason: problem,
    model: cfg.model,
    fallbackModel: cfg.fallbackModel,
    caps: t.caps,
    // 0.8.3: anche le quote predefinite per persona
    defaults: { ...cfg.caps, ...personDefaults(cfg.caps) },
    custom: t.custom,
    usageToday: { calls: usage.calls, usd: +usage.usd.toFixed(4) },
  };
}

export async function wizardRoutes(app: FastifyInstance, deps: AppDeps) {
  // la banca si carica e si valida all'avvio: una banca non valida ferma il server (come il catalogo)
  currentBank();
  // 0.8.0: configurazione del modello (variabili WIZARD_AI_*; in test mai il fornitore reale)
  configureAssist(deps.cfg.nodeEnv);
  app.get('/catalog/wizard-bank', async () => {
    const b = currentBank();
    return { version: b.version, source: b.source, bank: b.raw };
  });

  app.get('/wizard/sessions', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const q = parse(listQuery, req.query);
      const offset = q.cursor ? Number(q.cursor) : 0;
      const r = await listSessions(db, p, q.status, { limit: q.limit, offset });
      reply.header('X-Total-Count', String(r.total));
      if (offset + r.items.length < r.total) reply.header('X-Next-Cursor', String(offset + r.items.length));
      return r.items;
    }),
  );

  // 0.6.1: esami per chi esamina (Compliance, CAIO), anche quelli senza impiego collegato
  app.get('/wizard/reviews', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const q = parse(reviewsQuery, req.query);
      const offset = q.cursor ? Number(q.cursor) : 0;
      const r = await listReviews(db, p, q.status, { limit: q.limit, offset });
      reply.header('X-Total-Count', String(r.total));
      if (offset + r.items.length < r.total) reply.header('X-Next-Cursor', String(offset + r.items.length));
      return r.items;
    }),
  );

  // T-103 (0.6.4): campione degli esami per l'auditor (sola lettura)
  app.get('/wizard/audit/reviews', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const q = parse(auditReviewsQuery, req.query);
      const offset = q.cursor ? Number(q.cursor) : 0;
      const r = await listReviewsForAudit(db, p, { outcome: q.outcome, low: q.low === undefined ? undefined : q.low === 'true', kind: q.kind, flagged: q.flagged === undefined ? undefined : q.flagged === 'true' }, { limit: q.limit, offset });
      reply.header('X-Total-Count', String(r.total));
      if (offset + r.items.length < r.total) reply.header('X-Next-Cursor', String(offset + r.items.length));
      return r.items;
    }),
  );

  // T-102 (0.6.4): l'esame in sola lettura per l'auditor (stesso contenuto di …/exam, canDecide sempre false)
  app.get('/wizard/audit/sessions/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const view = await examView(db, p, id, { readOnly: true });
      // T-105 (0.6.5): ogni consultazione dell'auditor (e di Compliance e CAIO da qui) è nel registro
      await recordStoryConsultation(db, p, id, 'audit');
      return view;
    }),
  );

  // 0.6.1: una scheda già risposta, pronta da mostrare per «Correggi» (righe visibili in quel punto e risposte correnti)
  app.get('/wizard/sessions/:id/cards/:cardId', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const cardId = String((req.params as any).cardId ?? '');
      if (!/^(Q|CHK)-[A-Z0-9-]{1,20}$/.test(cardId)) throw notFound('Scheda');
      const q = parse(cardQuery, req.query);
      return cardForEdit(db, p, id, cardId, q.useCase);
    }),
  );

  // T-97: liberare un impiego bloccato da una sessione aperta (autore, owner dell'impiego, Compliance, CAIO)
  app.post('/wizard/sessions/:id/close', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const body = parse(closeBody, req.body);
      const s = await closeSession(db, p, id, body.rationale);
      return sessionView(db, p, s);
    }),
  );

  app.post('/wizard/sessions', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      requirePermission(p, 'wizard.use');
      const body = parse(createBody, req.body);
      const s = await createSession(db, p, body);
      reply.status(201);
      return sessionView(db, p, s);
    }),
  );

  app.get('/wizard/sessions/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSession(db, p.tenantId, pathId((req.params as any).id, 'Sessione del Wizard'));
      assertCanView(p, s);
      return sessionView(db, p, s);
    }),
  );

  // 0.8.0: dopo il salvataggio, se il modello è disponibile, legge il racconto (fuori dalla transazione) e propone
  // suggerimenti con citazione; se non risponde la sessione prosegue in modalità guidata (il racconto è già salvato)
  app.put('/wizard/sessions/:id/story', async (req) => {
    const id = pathId((req.params as any).id, 'Sessione del Wizard');
    const body = parse(storyBody, req.body);
    const saved = await deps.tx(req, async (db, p) => saveStory(db, p, id, body));
    if (saved.story) await runAssistTurn(deps.db, req.principal!, id, { kind: 'story', text: saved.story }, req.log);
    return deps.tx(req, async (db, p) => sessionView(db, p, await loadSession(db, p.tenantId, id)));
  });

  // 0.8.0: messaggio scritto all'assistente (domanda, precisazione). Il modello propone fatti con citazione e risponde
  // in breve; senza modello il messaggio resta nella conversazione e lo legge Compliance.
  app.post('/wizard/sessions/:id/messages', async (req) => {
    const id = pathId((req.params as any).id, 'Sessione del Wizard');
    const body = parse(messageBody, req.body);
    const s = await deps.tx(req, async (db, p) => {
      const x = await loadSession(db, p.tenantId, id, true);
      assertAuthor(p, x);
      assertEditable(x);
      return x;
    });
    // un racconto non ancora letto dal modello (salvato quando non era disponibile) si legge prima del messaggio
    if (s.story) await runAssistTurn(deps.db, req.principal!, id, { kind: 'story', text: s.story }, req.log);
    await runAssistTurn(deps.db, req.principal!, id, { kind: 'chat', text: body.text }, req.log);
    return deps.tx(req, async (db, p) => sessionView(db, p, await loadSession(db, p.tenantId, id)));
  });

  // 0.8.0: «non è così»: chi compila scarta un suggerimento dell'assistente (resta visibile a Compliance)
  app.post('/wizard/sessions/:id/assistant/proposals/:proposalId/dismiss', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const pid = pathId((req.params as any).proposalId, 'Proposta');
      const body = parse(dismissBody, req.body ?? {});
      const s = await loadSession(db, p.tenantId, id, true);
      assertAuthor(p, s);
      assertEditable(s);
      if (!(await dismissProposal(db, p, s, pid, body.note ?? null))) throw notFound('Proposta');
      return sessionView(db, p, await loadSession(db, p.tenantId, id));
    }),
  );

  // 0.8.0: impostazioni del modello per il tenant (CAIO modifica; CAIO e Compliance leggono)
  app.get('/wizard/assistant/settings', async (req) =>
    deps.tx(req, async (db, p) => {
      if (!['caio', 'compliance'].includes(p.role)) throw forbidden('Le impostazioni dell’assistente le vedono il CAIO e Compliance');
      return assistantSettingsView(db, p);
    }),
  );
  app.patch('/wizard/assistant/settings', async (req) =>
    deps.tx(req, async (db, p) => {
      if (p.role !== 'caio') throw forbidden('Le impostazioni dell’assistente le cambia il CAIO');
      const body = parse(settingsBody, req.body);
      if (!(await assistTablesReady(db))) throw conflict('WIZARD_ASSISTANT_NOT_INSTALLED', 'L’assistente non è installato su questo server: servono le migrazioni del database');
      await setTenantSettings(db, p, body);
      return assistantSettingsView(db, p);
    }),
  );

  app.post('/wizard/sessions/:id/answers', async (req) => {
    const id = pathId((req.params as any).id, 'Sessione del Wizard');
    const body = parse(answerBody, req.body);
    const saved = await deps.tx(req, async (db, p) => recordAnswer(db, p, id, body));
    // 0.8.4 (T-136): con l'assistente acceso, le righe di «Fa più lavori diversi?» le legge il modello, che può proporre
    // (con la citazione) che siano lavori diversi prima della conferma Q-IMP-02. Le risposte alle altre schede no.
    if (body.cardId === 'Q-IMP-01' && saved.bankVersion !== '0.3.1' && saved.bankVersion !== '0.3.2') {
      const lines = saved.answers.filter((a) => a.cardId === 'Q-IMP-01').at(-1)?.rows.risposta ?? [];
      if (lines.length > 1) await runAssistTurn(deps.db, req.principal!, id, { kind: 'chat', text: `${LINES_PREFIX}\n${lines.map((l) => `- ${l}`).join('\n')}` }, req.log);
    }
    return deps.tx(req, async (db, p) => sessionView(db, p, await loadSession(db, p.tenantId, id)));
  });

  app.post('/wizard/sessions/:id/submit', async (req) => {
    const id = pathId((req.params as any).id, 'Sessione del Wizard');
    parse(submitBody, req.body);
    // 0.8.4 (T-137): prima dell'invio l'assistente, se disponibile, legge il racconto e le versioni precedenti non lette
    const story = await deps.tx(req, async (db, p) => {
      const x = await loadSession(db, p.tenantId, id);
      return x.authorId === p.userId && ['in_corso', 'rimandata'].includes(x.status) ? x.story : null;
    });
    if (story) {
      await runAssistTurn(deps.db, req.principal!, id, { kind: 'story', text: story }, req.log);
      await readUnreadStoryVersions(deps.db, req.principal!, id, req.log);
    }
    return deps.tx(req, async (db, p) => sessionView(db, p, await submitSession(db, p, id)));
  });

  app.get('/wizard/sessions/:id/exam', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const view = await examView(db, p, id);
      // T-105 (0.6.5): chi apre un esame che non gli è assegnato lascia traccia
      await recordStoryConsultation(db, p, id, 'exam');
      return view;
    }),
  );

  // i tentativi respinti per segregazione sono registrati (SEC-15)
  app.post('/wizard/sessions/:id/story-read', async (req) => {
    const id = pathId((req.params as any).id, 'Sessione del Wizard');
    return withDenialAudit(deps, req, { type: 'wizard_session', id }, () =>
      deps.tx(req, async (db, p) => {
        const body = parse(readBody, req.body);
        await registerStoryRead(db, p, id, body.note, { quote: body.quote, answers: body.answers });
        return examView(db, p, id);
      }),
    );
  });

  app.post('/wizard/sessions/:id/return', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Sessione del Wizard');
      const body = parse(returnBody, req.body);
      if (!body.cardId) throw validationError('cardId obbligatorio', { field: 'cardId' });
      await returnToAuthor(db, p, id, body);
      return examView(db, p, id);
    }),
  );
}
