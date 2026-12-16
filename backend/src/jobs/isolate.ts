/**
 * T-208 (audit-0.10.2): ogni oggetto elaborato da un giro periodico (scadenze, solleciti, escalation, decadenze,
 * ricalcoli, mensili) gira nel PROPRIO punto di salvataggio (SAVEPOINT). Un errore su un oggetto annulla solo il lavoro
 * di quell'oggetto: l'oggetto si salta, l'errore si conserva (`ItemFailure`) e il giro prosegue con gli altri. A fine
 * giro `recordFailures` registra gli oggetti falliti (evento `job.item_failed`, tabella `job_item_failures` con il
 * contatore dei giri consecutivi) e avvisa chi amministra la piattaforma e il CAIO.
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';

/** `category`: categoria dell'oggetto (per le attività la loro categoria; altrimenti il tipo di lavoro); `label`: che cosa è, in parole (titolo dell'attività), mai dati personali. */
export type ItemMeta = { job: string; entityType: string; entityId: string | null; category?: string | null; label?: string | null };
export type ItemFailure = ItemMeta & { message: string };

/** Messaggio NON sensibile: mai la query né i parametri (possono contenere dati personali), al più 200 caratteri. */
export function safeMessage(e: unknown): string {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const inner = err?.cause?.message ? err.cause : err;
  let m = String(inner?.message ?? e ?? 'errore');
  // gli errori del driver includono «Failed query: … params: …»: si tiene solo la causa
  if (/^Failed query:/i.test(m)) m = 'errore del database';
  m = m.split('\n')[0].replace(/params:.*$/i, '').trim();
  const code = (inner as { code?: string })?.code ?? err?.code;
  return `${code ? `[${code}] ` : ''}${m}`.slice(0, 200);
}

export class Isolator {
  readonly failures: ItemFailure[] = [];
  private seq = 0;
  constructor(private readonly tx: Executor) {}

  /** Esegue `fn` in un punto di salvataggio; in caso d'errore lo annulla, registra il fallimento e ritorna undefined. */
  async item<T>(meta: ItemMeta, fn: () => Promise<T>): Promise<T | undefined> {
    const sp = `agh_item_${++this.seq}`;
    await this.tx.execute(sql.raw(`savepoint ${sp}`));
    try {
      const r = await fn();
      await this.tx.execute(sql.raw(`release savepoint ${sp}`));
      return r;
    } catch (e) {
      await this.tx.execute(sql.raw(`rollback to savepoint ${sp}`));
      await this.tx.execute(sql.raw(`release savepoint ${sp}`));
      // audit-0.10.3: la categoria è sempre valorizzata (in mancanza, il tipo di lavoro del giro)
      this.failures.push({ ...meta, category: meta.category ?? meta.job.split('.').pop() ?? meta.job, message: safeMessage(e) });
      return undefined;
    }
  }
}

/** Senza isolatore (chiamate dirette, test): esegue e basta. */
export const runItem = <T>(iso: Isolator | undefined, meta: ItemMeta, fn: () => Promise<T>): Promise<T | undefined> => (iso ? iso.item(meta, fn) : fn());
