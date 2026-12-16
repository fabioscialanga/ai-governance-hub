/**
 * Rallentamento per indirizzo (T-154, riprogettato per T-166).
 *
 * Il limite per indirizzo non è un cancello che nega l'accesso a tutti quelli che arrivano da lì (dietro un proxy o un
 * NAT sono molti): oltre `AUTH_IP_MAX_FAILURES` errori nella finestra, ogni accesso da quell'indirizzo che non porta un
 * cookie di dispositivo riconosciuto viene ritardato (1 s, 2 s, 4 s… fino al tetto).
 *
 * T-166: con 2 soli «posti» per indirizzo e il 429 immediato, tre richieste sbagliate sempre in volo bastavano a tenere
 * fuori chiunque altro da quell'indirizzo. Ora (OWASP Authentication / Credential Stuffing: rallentare, non negare):
 *  - i posti per indirizzo sono di più (`AUTH_IP_SLOWDOWN_CONCURRENCY`, 32) e chi li trova pieni NON riceve subito 429:
 *    entra in una CODA FIFO e attende fino a `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS` (il tempo in coda vale come parte del
 *    ritardo). Le richieste nuove dell'attaccante si mettono in fila DIETRO il titolare, quindi un numero limitato di
 *    richieste in volo non può più scavalcarlo;
 *  - la coda per indirizzo è limitata (`AUTH_IP_SLOWDOWN_QUEUE`, 64) e c'è un tetto globale di accessi rallentati in
 *    corso o in coda (`AUTH_SLOWDOWN_GLOBAL_MAX`, 2000): solo oltre questi limiti si risponde 429. Per negare l'accesso
 *    agli altri un attaccante deve tenere aperte decine di richieste insieme dallo stesso indirizzo, un costo
 *    paragonabile al limite globale di frequenza (`RATE_LIMIT_MAX`), che vale comunque per tutte le API;
 *  - account esistenti e inesistenti seguono la stessa via: trattarli diversamente (posti riservati, 429 solo per gli
 *    uni) direbbe all'attaccante quali e-mail esistono.
 * I contatori sono nella memoria del processo (con più istanze valgono per istanza).
 */
import type { AuthConfig } from '../config.js';

/** Ritardo (ms) per un indirizzo con `failures` errori nella finestra: 0 sotto il limite. */
export function slowdownDelayMs(failures: number, a: Pick<AuthConfig, 'ipMaxFailures' | 'ipSlowdownBaseMs' | 'ipSlowdownMaxMs'>): number {
  if (failures < a.ipMaxFailures) return 0;
  const level = Math.min(Math.floor((failures - a.ipMaxFailures) / 10), 16);
  return Math.min(a.ipSlowdownBaseMs * 2 ** level, a.ipSlowdownMaxMs);
}

type Waiter = { grant: (release: () => void) => void; timer: NodeJS.Timeout };
type Lane = { running: number; queue: Waiter[] };

const lanes = new Map<string, Lane>();
let globalInUse = 0;

export type SlotLimits = { concurrency: number; maxQueue: number; maxWaitMs: number; globalMax: number };

export function slotLimits(a: Pick<AuthConfig, 'ipSlowdownConcurrency' | 'ipSlowdownQueue' | 'ipSlowdownQueueWaitMs' | 'slowdownGlobalMax'>): SlotLimits {
  return { concurrency: a.ipSlowdownConcurrency, maxQueue: a.ipSlowdownQueue, maxWaitMs: a.ipSlowdownQueueWaitMs, globalMax: a.slowdownGlobalMax };
}

function releaser(key: string, lane: Lane): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    globalInUse--;
    // il posto passa al primo in coda (FIFO), altrimenti si libera
    const next = lane.queue.shift();
    if (next) {
      clearTimeout(next.timer);
      globalInUse++;
      next.grant(releaser(key, lane));
      return;
    }
    lane.running--;
    if (lane.running <= 0 && lane.queue.length === 0) lanes.delete(key);
  };
}

/**
 * Posto per un accesso rallentato da `key` (indirizzo). Subito se c'è, altrimenti in coda FIFO fino a `maxWaitMs`.
 * Risolve con la funzione che libera il posto (una volta sola) e i millisecondi passati in coda, oppure null se la coda
 * è piena, il tetto globale è raggiunto o l'attesa è scaduta (→ 429).
 */
export function acquireSlot(key: string, l: SlotLimits): Promise<{ release: () => void; waitedMs: number } | null> {
  const started = Date.now();
  let lane = lanes.get(key);
  if (!lane) {
    lane = { running: 0, queue: [] };
    lanes.set(key, lane);
  }
  const ln = lane;
  if (ln.running < Math.max(1, l.concurrency) && globalInUse < l.globalMax) {
    ln.running++;
    globalInUse++;
    return Promise.resolve({ release: releaser(key, ln), waitedMs: 0 });
  }
  if (ln.queue.length >= l.maxQueue || globalInUse + queuedTotal() >= l.globalMax || l.maxWaitMs <= 0) {
    if (ln.running <= 0 && ln.queue.length === 0) lanes.delete(key);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const w: Waiter = {
      grant: (release) => resolve({ release, waitedMs: Date.now() - started }),
      timer: setTimeout(() => {
        const i = ln.queue.indexOf(w);
        if (i >= 0) ln.queue.splice(i, 1);
        if (ln.running <= 0 && ln.queue.length === 0) lanes.delete(key);
        resolve(null);
      }, l.maxWaitMs),
    };
    ln.queue.push(w);
  });
}

function queuedTotal(): number {
  let n = 0;
  for (const l of lanes.values()) n += l.queue.length;
  return n;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
