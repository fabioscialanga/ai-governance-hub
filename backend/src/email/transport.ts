/**
 * Invio delle e-mail — trasporti.
 * - `smtp`: nodemailer, TLS obbligatorio (STARTTLS richiesto o TLS implicito), certificato sempre verificato, solo
 *   testo semplice, nessun accesso a file o URL dal messaggio, tempi massimi di connessione e risposta.
 * - `file`: scrive ogni e-mail in un file della cartella `EMAIL_FILE_DIR` (sviluppo e prove; non spedisce niente).
 * - memoria (`MemoryTransport`): per i test; tiene le e-mail in un elenco.
 * Ogni trasporto riceve un messaggio già controllato: destinatario e mittente semplici, oggetto su una riga.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { EmailConfig } from './config.js';
import { isSafeAddress } from './config.js';
import { headerSafe } from './templates.js';

export type OutMessage = { to: string; subject: string; text: string };
export interface EmailTransport {
  readonly kind: string;
  send(m: OutMessage): Promise<void>;
  close?(): void;
}

/** Errore di invio senza dati personali: codice e frase fissa (mai il testo del server, che può contenere l'indirizzo). */
export class SendError extends Error {
  constructor(readonly code: string, message: string, readonly permanent = false) {
    super(message);
  }
}

/** Controllo finale prima di ogni invio (difesa in profondità contro l'iniezione di intestazioni). */
export function checkMessage(m: OutMessage, from: string | null): OutMessage {
  if (!isSafeAddress(m.to)) throw new SendError('EADDRESS', 'indirizzo del destinatario non valido', true);
  if (from !== null && !isSafeAddress(from)) throw new SendError('EFROM', 'mittente non valido', true);
  const subject = headerSafe(m.subject);
  if (!subject) throw new SendError('ESUBJECT', 'oggetto vuoto', true);
  return { to: m.to, subject, text: m.text };
}

/** Traduce un errore di nodemailer in un messaggio fisso con il codice (mai il testo del server SMTP). */
export function smtpError(e: unknown): SendError {
  const err = e as { code?: string; responseCode?: number; message?: string };
  let code = typeof err?.code === 'string' && /^[A-Z_]{2,20}$/.test(err.code) ? err.code : 'ESEND';
  // giro 35: un certificato rifiutato arriva da nodemailer come errore di rete generico; è un problema di TLS
  if (code === 'ESOCKET' && /certificate|self[- ]signed|unable to verify|altname|CERT_/i.test(String(err?.message ?? ''))) code = 'ETLS';
  const rc = typeof err?.responseCode === 'number' ? err.responseCode : null;
  const what: Record<string, string> = {
    EAUTH: 'credenziali SMTP rifiutate',
    ECONNECTION: 'server SMTP non raggiungibile',
    ETIMEDOUT: 'tempo scaduto con il server SMTP',
    ESOCKET: 'errore di rete con il server SMTP',
    ETLS: 'connessione cifrata non riuscita',
    EENVELOPE: 'destinatario o mittente rifiutato',
    EMESSAGE: 'messaggio rifiutato',
    EDNS: 'nome del server SMTP non risolto',
  };
  const permanent = rc !== null && rc >= 500 && rc < 600 && code === 'EENVELOPE';
  return new SendError(code, `${what[code] ?? 'invio non riuscito'}${rc ? ` (risposta ${rc})` : ''}`, permanent);
}

export class MemoryTransport implements EmailTransport {
  readonly kind = 'memory';
  readonly sent: OutMessage[] = [];
  failNext = 0;
  async send(m: OutMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new SendError('ECONNECTION', 'server SMTP non raggiungibile');
    }
    this.sent.push(m);
  }
}

export class FileTransport implements EmailTransport {
  readonly kind = 'file';
  constructor(private readonly dir: string, private readonly from: string | null) {}
  async send(m: OutMessage): Promise<void> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(6).toString('hex')}.txt`;
    const body = `From: ${this.from ?? ''}\r\nTo: ${m.to}\r\nSubject: ${m.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${m.text}\r\n`;
    await fs.promises.writeFile(path.join(this.dir, name), body, { encoding: 'utf8', mode: 0o600 });
  }
}

export class SmtpTransport implements EmailTransport {
  readonly kind = 'smtp';
  private transporter: import('nodemailer').Transporter | null = null;
  constructor(private readonly cfg: NonNullable<EmailConfig['smtp']>, private readonly from: string) {}
  private async get() {
    if (this.transporter) return this.transporter;
    const nodemailer = (await import('nodemailer')).default;
    const c = this.cfg;
    this.transporter = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.tls === 'implicit',
      requireTLS: c.tls === 'starttls',
      ignoreTLS: c.tls === 'none',
      auth: c.user ? { user: c.user, pass: c.password ?? '' } : undefined,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: c.host },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
      debug: false,
    });
    return this.transporter;
  }
  async send(m: OutMessage): Promise<void> {
    const t = await this.get();
    try {
      await t.sendMail({
        from: this.from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        // nessun HTML, nessun allegato, nessuna intestazione dall'esterno
        disableFileAccess: true,
        disableUrlAccess: true,
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
      });
    } catch (e) {
      throw smtpError(e);
    }
  }
  close() {
    this.transporter?.close();
    this.transporter = null;
  }
}

/** Trasporto della configurazione. Nei test lo SMTP non si crea mai (nessuna e-mail esce dalla macchina). */
export function createTransport(cfg: EmailConfig, nodeEnv: string): EmailTransport | null {
  if (!cfg.enabled) return null;
  if (cfg.transport === 'file') return new FileTransport(cfg.fileDir, cfg.from);
  if (cfg.transport === 'smtp' && cfg.smtp && cfg.from) {
    if (nodeEnv === 'test') throw new Error('Trasporto SMTP vietato nei test: usare MemoryTransport');
    return new SmtpTransport(cfg.smtp, cfg.from);
  }
  return null;
}
