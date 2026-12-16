/**
 * Turno del modello attorno alle transazioni: la chiamata al modello avviene FUORI dalla transazione del database
 * (nessun blocco tenuto per secondi), tra una transazione di preparazione e una di applicazione.
 *
 * Il racconto o il messaggio della persona è già salvato prima della chiamata: se il modello non risponde, sbaglia
 * formato, manca la chiave o un tetto è superato, si registra il passaggio alle domande guidate e la persona prosegue.
 * Il blocco del turno e le prenotazioni di spesa stanno nel database (0.8.1, T-124): reggono con più istanze.
 * Questa funzione non lancia mai errori tecnici verso l'interfaccia.
 */
import type { FastifyBaseLogger } from 'fastify';
import { withTenant, type Db, type Tx } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { loadSession, runAll, unreadStoryTexts, type SessionRow } from '../service.js';
import { WIZARD_RULES_VERSION } from '../rules/classify.js';
import type { Bank } from '../bank.js';
import { assistConfig, getProvider } from './config.js';
import { resolveAssistantKey } from './tenant-key.js';
import { applyTurn, availability, circuitIsOpen, circuitRecord, loadAssist, prepareTurn, recordCall, recordMessageWithoutModel, releaseTurnLock, reserveCall, settleCall, type PreparedTurn } from './session.js';
import { LINES_PREFIX, runTurn, type TurnResult, type TurnUseCase } from './turn.js';

export type AssistRunOutcome = { ran: boolean; outcome: 'ok' | 'fallback' | 'skipped'; reason: string | null };

export async function runAssistTurn(
  db: Db,
  p: Principal,
  sessionId: string,
  msg: { kind: 'story' | 'chat'; text: string; archived?: { version: number } },
  log: FastifyBaseLogger,
): Promise<AssistRunOutcome> {
  // 1) preparazione (transazione breve): disponibilità, blocco del turno nel database, messaggio oscurato
  const prep = await safeTx(db, p, log, async (tx) => {
    const s = await loadSession(tx, p.tenantId, sessionId);
    const a = await loadAssist(tx, p.tenantId, sessionId);
    const av = await availability(tx, p.tenantId, a, s);
    const storyVersion = msg.archived ? msg.archived.version : msg.kind === 'story' ? (s.storyVersions.at(-1)?.version ?? 1) : undefined;
    // lo stesso racconto già letto non si rilegge (nessuna spesa inutile)
    if (msg.kind === 'story' && !msg.archived && a?.analyzedStorySha256 && a.analyzedStorySha256 === s.storyVersions.at(-1)?.sha256) return { skip: 'already_read' } as const;
    if (!av.available) {
      // il messaggio scritto resta nella conversazione anche senza modello (il racconto è già nella sessione)
      if (msg.kind === 'chat' && !msg.text.startsWith(LINES_PREFIX) && av.reason !== 'not_installed' && av.reason !== 'session_closed') await recordMessageWithoutModel(tx, p.tenantId, sessionId, { kind: msg.kind, text: msg.text, storyVersion }, av.reason ?? 'off');
      return { skip: av.reason } as const;
    }
    const seeds = [s.title ?? '', ...s.useCases.map((u) => u.title ?? '')].filter(Boolean);
    const pt = await prepareTurn(tx, p.tenantId, sessionId, { kind: msg.kind, text: msg.text, storyVersion, archived: !!msg.archived }, seeds);
    if (!pt) {
      if (msg.kind === 'chat') await recordMessageWithoutModel(tx, p.tenantId, sessionId, { kind: msg.kind, text: msg.text, storyVersion }, 'busy');
      return { skip: 'busy' } as const;
    }
    const all = await runAll(tx, s);
    const useCases: TurnUseCase[] = all.map((u) => ({ key: u.key, title: u.title, pendingCard: u.state.pending?.card ?? null, facts: u.state.facts, stop: u.state.stop, complete: !u.state.pending }));
    // giro 33: chiave dell'organizzazione (decifrata solo in memoria, per questo turno) o quella del server
    const apiKey = (await resolveAssistantKey(tx, p.tenantId)).apiKey;
    return { s, pt, useCases, bank: all[0].run.bank, sha: s.storyVersions.at(-1)?.sha256, apiKey } as const;
  });
  if (!prep) return { ran: false, outcome: 'fallback', reason: 'error' };
  if ('skip' in prep) return { ran: false, outcome: 'skipped', reason: prep.skip ?? null };
  const { s, pt, useCases, bank, sha, apiKey } = prep as { s: SessionRow; pt: PreparedTurn; useCases: TurnUseCase[]; bank: Bank; sha?: string; apiKey: string | null };

  // 2) il modello, fuori dalle transazioni; ogni chiamata prenota prima il costo nel database
  let r: TurnResult;
  try {
    r = await runTurn({
      kind: msg.kind,
      tenantId: p.tenantId,
      bank,
      versions: { bank: s.bankVersion, rules: WIZARD_RULES_VERSION },
      turn: pt.assist.messages.filter((m) => m.role === 'user').length + 1,
      useCases,
      history: pt.assist.history,
      messages: pt.assist.messages,
      newMessage: pt.newMessage,
      proposals: pt.assist.proposals,
      signals: pt.assist.signals,
      redactions: pt.redactions,
      provider: getProvider(apiKey),
      cfg: assistConfig(),
      // il controllo dei tetti che non riesce a leggere il database vale come «non si chiama» (prudente)
      reserve: async (worst) => {
        const x = await safeTx(db, p, log, async (tx) => ({ problem: await reserveCall(tx, p.tenantId, s.authorId, pt.assist.id, pt.caps, worst) }));
        return x ? x.problem : 'error';
      },
      settle: async (worst, actual) => {
        await safeTx(db, p, log, (tx) => settleCall(tx, p.tenantId, s.authorId, pt.assist.id, worst, actual));
      },
      circuit: {
        // se il database non risponde l'interruttore vale come aperto (prudente: nessuna chiamata)
        isOpen: async () => (await safeTx(db, p, log, async (tx) => ({ open: await circuitIsOpen(tx, p.tenantId) })))?.open ?? true,
        record: async (ok, code) => {
          await safeTx(db, p, log, (tx) => circuitRecord(tx, p.tenantId, ok, code));
        },
      },
      onCall: async (c) => {
        await safeTx(db, p, log, (tx) => recordCall(tx, p.tenantId, sessionId, p.userId, `wizard.${msg.kind}`, c));
      },
    });
  } catch (e) {
    log.warn({ wizardAssist: { sessionId, phase: 'turn', error: (e as { code?: string })?.code ?? (e as Error)?.name ?? 'Error' } }, 'turno del modello non riuscito: modalità guidata');
    r = { outcome: 'fallback', reason: 'unknown', historyAppend: null, proposals: [], signals: [], cardLinks: {}, reply: null, models: [], calls: 0, usd: 0, rejected: [], promptVersion: '' };
  }

  // 3) applicazione (transazione breve; libera il blocco); se fallisce, il passaggio alle domande guidate resta registrato
  const applied = await safeTx(db, p, log, (tx) => applyTurn(tx, p, s, pt, r, msg.kind, { storySha256: msg.kind === 'story' && !msg.archived ? sha : undefined }));
  if (!applied) {
    await safeTx(db, p, log, async (tx) => {
      await recordMessageWithoutModel(tx, p.tenantId, sessionId, { kind: msg.kind, text: msg.text }, 'error');
      await releaseTurnLock(tx, p.tenantId, pt.assist.id);
    });
    return { ran: true, outcome: 'fallback', reason: 'error' };
  }
  // nei log solo codici e numeri: mai il racconto, le citazioni o le risposte del modello
  log.info({ wizardAssist: { sessionId, outcome: r.outcome, reason: r.reason, calls: r.calls, usd: +r.usd.toFixed(4), proposals: r.proposals.length, rejected: r.rejected.length } }, 'turno del modello');
  return { ran: true, outcome: r.outcome, reason: r.reason };
}

/**
 * 0.8.4 (T-137): all'invio, se l'assistente è disponibile, legge anche le versioni precedenti del racconto che non
 * aveva letto (al massimo 3, entro i tetti). Quello che vi trova resta agli atti come «versione precedente»; se non
 * può leggerle, l'esame diventa specifico per quel motivo (overlay). Non lancia mai errori.
 */
export async function readUnreadStoryVersions(db: Db, p: Principal, sessionId: string, log: FastifyBaseLogger): Promise<number> {
  const todo = await safeTx(db, p, log, async (tx) => {
    const s = await loadSession(tx, p.tenantId, sessionId);
    if (!['in_corso', 'rimandata'].includes(s.status) || s.authorId !== p.userId) return [];
    const a = await loadAssist(tx, p.tenantId, sessionId);
    const av = await availability(tx, p.tenantId, a, s);
    return av.available ? unreadStoryTexts(s, a).slice(-3) : [];
  });
  let n = 0;
  for (const x of todo ?? []) {
    const r = await runAssistTurn(db, p, sessionId, { kind: 'story', text: x.text, archived: { version: x.version } }, log);
    if (r.outcome !== 'ok') break;
    n++;
  }
  return n;
}

async function safeTx<T>(db: Db, p: Principal, log: FastifyBaseLogger, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  try {
    return await withTenant(db, p.tenantId, fn);
  } catch (e) {
    log.warn({ wizardAssist: { phase: 'db', error: (e as { code?: string })?.code ?? (e as Error)?.name ?? 'Error' } }, 'operazione del modello non riuscita');
    return null;
  }
}
