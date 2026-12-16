import { presentText } from './text/glossary.js';

/** Errore applicativo con il formato del contratto: { error: { code, message, details } }. */
export class AppError extends Error {
  /**
   * T-207: scrittura da conservare anche se la richiesta è respinta (la transazione della richiesta si annulla): la
   * esegue `deps.tx` in una transazione nuova dello stesso tenant, una volta sola, prima di rispondere con l'errore.
   * audit-0.10.2 — dove NON serve fuori dalle richieste HTTP: l'unico uso è il segnale di insistenza di
   * `assertCanPropose` (domain/lapse.ts), raggiunto solo da rotte (sono persone a proporre riduzioni). I giri periodici
   * non propongono mai riduzioni e non sollevano errori con `afterRollback`; il loro equivalente è il punto di
   * salvataggio per oggetto (jobs/isolate.ts): l'errore annulla solo l'oggetto e la registrazione del fallimento
   * (`job_item_failures`, evento, avviso) avviene nella transazione del giro, che non si annulla. Chi in futuro
   * sollevasse un errore con `afterRollback` fuori da `deps.tx` lo vedrebbe ignorato: va eseguito a mano.
   */
  afterRollback?: (tx: any, principal: any) => Promise<void>;
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    // T-211: il messaggio è un testo generato dal server: glossario e niente codici alla fonte (mai in uscita)
    super(presentText(message).text);
  }
}

/** Nomi maschili usati nei 404: «Fornitore non trovato», «Verifica non trovata» (0.9.2, concordanza). */
const MASCULINE = /^(Fornitore|Contratto|Documento|File|Livello|Problema|Piano|Incidente|Impiego|Sistema|Indicatore|Qualificatore|Ruolo|Presidio|Workflow|Punto|Incarico)\b/;
export const notFound = (what = 'Risorsa') => new AppError(404, 'NOT_FOUND', `${what} non ${MASCULINE.test(what) ? 'trovato' : 'trovata'}`);
export const unauthenticated = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Autenticazione richiesta: utente non riconosciuto');
export const forbidden = (message = 'Operazione non consentita per il tuo ruolo') =>
  new AppError(403, 'FORBIDDEN', message);
export const validationError = (message: string, details: Record<string, unknown> = {}) =>
  new AppError(400, 'VALIDATION_ERROR', message, details);
export const conflict = (code: string, message: string, details: Record<string, unknown> = {}) =>
  new AppError(409, code, message, details);
