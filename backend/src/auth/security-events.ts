/**
 * Eventi di sicurezza con indirizzo di origine e user agent (T-162).
 *
 * Il registro dell'organizzazione (`audit_events`) è append-only e non si cancella: non è il posto per gli indirizzi IP
 * (dato personale da conservare per un tempo limitato). Qui, in `security_events` (migrazione 0016):
 *  - indirizzo (`req.ip`, che rispetta solo i proxy fidati di TRUST_PROXY) e user agent troncato a 200 caratteri;
 *  - anche gli eventi senza account o senza tenant: tentativi su e-mail inesistenti (solo HMAC dell'e-mail, mai in
 *    chiaro), rifiuti CSRF, collegamenti sconosciuti;
 *  - AGGREGAZIONE: una riga per (tipo, tenant, utente, indirizzo) ogni 15 minuti con un contatore, non una riga per
 *    richiesta; i tentativi su e-mail inesistenti si aggregano per indirizzo (non per e-mail). Oltre
 *    `SECURITY_EVENTS_MAX_NEW_PER_BUCKET` righe nuove nello stesso quarto d'ora si finisce in una riga di «troppo pieno»
 *    per tipo: nessuno può far crescere la tabella senza limite;
 *  - conservazione: righe più vecchie di `SECURITY_EVENTS_RETENTION_DAYS` (90) cancellate al più una volta l'ora, come
 *    «chiusura di segmento» della catena delle impronte (audit-0.10.2, `security_events_close_segment`);
 *  - catena delle impronte (migrazione 0031): ogni riga ha `hash`; si aggiornano solo contatore e ultimo istante.
 *    Dalla 0032 (T-209): l'impronta dell'identificativo e lo user agent sono quelli della prima richiesta della finestra;
 *    il contatore sale di poco per volta e l'ultimo istante solo «adesso» (il database rifiuta il resto).
 * Ogni evento va anche nel log (livello info) con indirizzo e tipo. La tabella non ha API: la legge l'operatore.
 * Le scritture avvengono dopo l'invio della risposta (nessuna differenza di tempi) e un errore non blocca la richiesta.
 */
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db, Executor } from '../db/client.js';
import { sha256hex } from './crypto.js';

const rows = <T = any>(r: unknown) => (r as { rows: T[] }).rows;
/** Classe del lock consultivo per la finestra di `security_events` (numero fisso dell'applicazione). */
const LOCK_CLASS = 41_620_168;

export type SecurityEventInput = {
  kind: string;
  tenantId?: string | null;
  userId?: string | null;
  /** E-mail (o altro identificativo) del tentativo: salvata solo come HMAC. */
  subject?: string | null;
};

const BUCKET_MS = 15 * 60 * 1000;
const OVERFLOW = '(oltre il limite)';

/**
 * User agent leggibile e innocuo, al più 200 caratteri. T-168: via tutti i caratteri di controllo (C0, DEL e C1
 * U+0080–U+009F, come CSI a 8 bit e NEL), quelli di formato invisibili (direzione del testo U+202A–U+202E e
 * U+2066–U+2069, spazi a larghezza zero, trattino morbido, BOM) e i separatori di riga e paragrafo U+2028/U+2029:
 * chi legge la tabella in un terminale non vede testo manipolato. I surrogati spaiati diventano U+FFFD.
 */
export function cleanUserAgent(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return [...s].slice(0, 200).join('') || null;
}

export class SecurityEvents {
  private subjectKey: Buffer;
  private lastPurge = 0;
  readonly maxNewPerBucket: number;

  constructor(
    private readonly db: Db,
    key: Buffer,
    private readonly retentionDays: number,
    maxNewPerBucket = Number(process.env.SECURITY_EVENTS_MAX_NEW_PER_BUCKET ?? 5000),
  ) {
    this.subjectKey = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from('agh-security-subject-v1'), 32));
    this.maxNewPerBucket = Number.isFinite(maxNewPerBucket) && maxNewPerBucket > 0 ? maxNewPerBucket : 5000;
  }

  /** HMAC dell'identificativo (e-mail normalizzata): confrontabile tra eventi, non reversibile senza la chiave. */
  subjectHash(subject: string): string {
    return crypto.createHmac('sha256', this.subjectKey).update(subject, 'utf8').digest('hex');
  }

  /** Accoda l'evento dopo l'invio della risposta (`req.authAfter`) e lo scrive subito nel log. */
  later(req: FastifyRequest, e: SecurityEventInput): void {
    const ip = String(req.ip ?? '').slice(0, 64) || null;
    const ua = cleanUserAgent(req.headers['user-agent']);
    req.log.info({ securityEvent: e.kind, ip, userAgent: ua, tenantId: e.tenantId ?? undefined, userId: e.userId ?? undefined }, 'evento di sicurezza');
    (req.authAfter ??= []).push(() => this.write(e, ip, ua));
  }

  /**
   * Scrittura (aggregata) nella tabella. T-168: il tetto di righe nuove per quarto d'ora è contato NEL DATABASE e sotto
   * un lock transazionale per finestra (`pg_advisory_xact_lock`): con richieste parallele, o con più istanze o dopo un
   * riavvio, le righe nuove non superano mai il tetto (più al più una riga di troppo pieno per tipo). Una riga già
   * esistente si aggiorna senza lock.
   */
  async write(e: SecurityEventInput, ip: string | null, ua: string | null): Promise<void> {
    const now = Date.now();
    const bucket = Math.floor(now / BUCKET_MS) * BUCKET_MS;
    const bucketIso = new Date(bucket).toISOString();
    const subjectHash = e.subject ? this.subjectHash(e.subject) : null;
    const kind = e.kind.slice(0, 64);
    // i tentativi senza utente si aggregano per indirizzo (non per e-mail): non si crea una riga per ogni e-mail inventata
    const keyOf = (tenantId: string | null, userId: string | null, sourceIp: string | null) => sha256hex(['v1', e.kind, tenantId ?? '', userId ?? '', sourceIp ?? ''].join('|'));
    const bump = async (ex: Executor, aggKey: string) =>
      rows(
        await ex.execute(sql`
          update security_events set count = count + 1, last_at = greatest(last_at, now())
          where agg_key = ${aggKey} and bucket_start = ${bucketIso}::timestamptz returning id`),
      ).length > 0;
    const aggKey = keyOf(e.tenantId ?? null, e.userId ?? null, ip);
    if (await bump(this.db, aggKey)) return this.purge(now);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_CLASS}, ${Math.floor(bucket / BUCKET_MS) % 2_000_000_000})`);
      if (await bump(tx, aggKey)) return;
      const n = Number(
        rows(await tx.execute(sql`select count(*)::int as n from security_events where bucket_start = ${bucketIso}::timestamptz and source_ip is distinct from ${OVERFLOW}`))[0]?.n ?? 0,
      );
      const overflow = n >= this.maxNewPerBucket;
      const k = overflow ? keyOf(null, null, OVERFLOW) : aggKey;
      if (overflow && (await bump(tx, k))) return;
      await tx.execute(sql`
        insert into security_events as s (agg_key, bucket_start, kind, tenant_id, user_id, subject_hash, source_ip, user_agent)
        values (${k}, ${bucketIso}::timestamptz, ${kind}, ${overflow ? null : e.tenantId ?? null}, ${overflow ? null : e.userId ?? null},
                ${overflow ? null : subjectHash}, ${overflow ? OVERFLOW : ip}, ${overflow ? null : ua})
        on conflict (agg_key, bucket_start) do update set count = s.count + 1, last_at = greatest(s.last_at, now())`);
    });
    await this.purge(now);
  }

  private async purge(now: number): Promise<void> {
    if (now - this.lastPurge > 3600_000) {
      this.lastPurge = now;
      // audit-0.10.2: «chiusura di segmento» — prima di eliminare il prefisso più vecchio della catena si registra
      // l'àncora con l'impronta dell'ultima riga eliminata (la catena resta verificabile); mai meno di 30 giorni
      // audit-0.10.3 (T-209): la soglia non la passa chi chiama: la legge il database (`security_retention_settings`,
      // scrivibile solo dal proprietario); `SECURITY_EVENTS_RETENTION_DAYS` resta il valore atteso e, se diverso,
      // va riportato nel database con la procedura del README
      await this.db.execute(sql`select security_events_retention_purge()`);
    }
  }
}
