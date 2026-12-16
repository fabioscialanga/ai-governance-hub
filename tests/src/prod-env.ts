/**
 * Ventunesima riprova: le prove «in produzione con i valori predefiniti» (v21 T-171, v22 T-173) caricano la
 * configurazione del backend nel processo dei test. Se la shell che lancia la suite ha avviato l'istanza con
 * `tests/scripts/sec-env.ps1` (prima della correzione del giro 21), eredita le variabili dell'istanza di prova, per
 * esempio `RATE_LIMIT_MAX=20000`, rifiutato in produzione: la prova fallisce solo in quell'ordine. Queste variabili
 * appartengono all'istanza, non a ciò che si vuole provare: si tolgono per la durata della prova e si rimettono dopo.
 * La prova non si indebolisce: ogni variabile che il test vuole provare la imposta il test stesso.
 */
export const INSTANCE_ONLY_KEYS = [
  'REFERENCE_DATE',
  'AUTH_DEMO_MODE_CONSENT',
  'AUTH_TRUSTED_ORIGINS',
  'RATE_LIMIT_MAX',
  'CORS_ORIGINS',
  'MAX_UPLOAD_BYTES',
  'LOG_LEVEL',
  'HOST',
  'PORT',
  'STORAGE_DIR',
  'CATALOG_PATH',
  'DATABASE_URL',
  'DATABASE_ADMIN_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'EMAIL_TRANSPORT',
  'EMAIL_WORKER',
  'EMAIL_FILE_DIR',
  'SMTP_FROM',
  'OUTBOUND_TRANSPORT',
  'OUTBOUND_WORKER',
  'INVITE_LIMIT_PER_ADMIN_HOUR',
] as const;
