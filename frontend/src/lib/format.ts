import type { RiskLevel } from '../api/types';
import { getLang, locale, t } from '../i18n';

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "4 dic" */
export function shortDate(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return '';
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(d).replace('.', '');
}

/** "26 nov 2026" */
export function mediumDate(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return '';
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(d).replace('.', '');
}

/** Un valore di risposta da mostrare: una data «2027-03-01» diventa «1 marzo 2027», il resto resta com'è. */
export function plainValue(v: string | null | undefined): string {
  if (!v) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? longDate(`${v.trim()}T12:00:00`) || v : v;
}

/** "il 26 nov 2026", ma "l'8 dic 2026" e "l'11 dic 2026". */
export function onDate(iso: string | null | undefined): string {
  const m = mediumDate(iso);
  if (!m) return '';
  if (getLang() === 'en') return `on ${m}`;
  return /^(8|11)\b/.test(m) ? `l’${m}` : `il ${m}`;
}

/** "26 novembre 2026" */
export function longDate(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return '';
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

/** "Lunedì 30 novembre 2026" */
export function fullDate(d: Date): string {
  const s = new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Giorni da oggi alla data (negativo se passata). */
export function daysUntil(iso: string | null | undefined, now = new Date()): number | null {
  const d = toDate(iso);
  if (!d) return null;
  const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const b = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((b - a) / 86_400_000);
}

export const RISK_LABEL: Record<RiskLevel, string> = { high: t('alto'), medium: t('medio'), low: t('basso') };

export function riskLabel(r: RiskLevel | null | undefined): string {
  return r ? RISK_LABEL[r] : t('da classificare');
}

export const STATUS_LABEL: Record<string, string> = {
  draft: t('Bozza'),
  pilot: t('In sperimentazione'),
  onboarding: t('In attivazione'),
  active: t('In esercizio'),
  suspended: t('Sospeso'),
  retired: t('Dismesso'),
};

export function statusLabel(s: string | null | undefined): string {
  if (!s) return '—';
  return STATUS_LABEL[s] ?? s;
}

export const WORKFLOW_LABEL: Record<string, string> = {
  onboarding: t('Onboarding'),
  system_onboarding: t('Onboarding'),
  relevant_change: t('Modifica rilevante'),
  significant_change: t('Modifica rilevante'),
  change: t('Modifica rilevante'),
  incident: t('Incidente'),
  vendor: t('Fornitore'),
  audit: t('Audit'),
  training: t('Formazione'),
  shadow_ai: t('Usi non autorizzati'),
  review: t('Riesame'),
};

export function workflowLabel(kind: string | null | undefined): string {
  if (!kind) return t('Workflow');
  return WORKFLOW_LABEL[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1).replace(/_/g, ' ');
}

const NUMBER_WORDS = [t('Nessuna'), t('Una'), t('Due'), t('Tre'), t('Quattro'), t('Cinque'), t('Sei'), t('Sette'), t('Otto'), t('Nove'), t('Dieci')];

/** "Tre decisioni" / "Una decisione" / "12 decisioni" */
export function decisionsHeadline(n: number): { lead: string; tail: string } {
  if (n === 0) return { lead: t('Nessuna decisione'), tail: t('ti attende oggi.') };
  const word = n <= 10 ? NUMBER_WORDS[n] : String(n);
  return n === 1 ? { lead: t('{word} decisione', { word }), tail: t('attende te.') } : { lead: t('{word} decisioni', { word }), tail: t('attendono te.') };
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export const AI_ACT_LABEL: Record<string, string> = {
  prohibited: t('pratica vietata'),
  high: t('alto rischio'),
  limited: t('rischio limitato'),
  minimal: t('rischio minimo'),
  gpai: t('modello per finalità generali (GPAI)'),
};

/** "AI Act: rischio limitato, da confermare" */
export function aiActLabel(cls: string | null | undefined, status: string | null | undefined): string | null {
  if (!cls) return null;
  return `AI Act: ${AI_ACT_LABEL[cls] ?? cls}${status === 'proposed' ? t(', da confermare') : ''}`;
}

export const VALIDITY_LABEL: Record<string, string> = {
  valid: t('valido'),
  expiring: t('in scadenza'),
  expired: t('scaduto'),
};

export const EVIDENCE_STATUS_LABEL: Record<string, string> = {
  submitted: t('caricato, da verificare'),
  approved: t('approvato'),
  rejected: t('respinto'),
};

/** "2026-10" → "ottobre 2026" */
export function periodLabel(p: string | null | undefined): string | null {
  if (!p) return null;
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  if (!m) return p;
  return new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' }).format(new Date(Number(m[1]), Number(m[2]) - 1, 1));
}
/** A che cosa serve ciascun passo dei percorsi (chiave `steps[].key` del backend). */
export const STEP_PURPOSE: Record<string, string> = {
  draft: t('si registra il sistema con le informazioni essenziali'),
  census: t('si completano i dati di base: a cosa serve, chi lo usa, quali dati tratta'),
  classification: t('si stabilisce quanto è rischioso e in quale categoria dell’AI Act rientra'),
  risk_assessment: t('si valutano i rischi e le misure per ridurli'),
  controls_evidence: t('si raccolgono i documenti che provano che ogni obbligo è rispettato'),
  opinions: t('le funzioni di controllo (per esempio Compliance e DPO) danno il loro parere'),
  approval: t('chi ne ha l’autorità decide se il sistema può essere usato'),
  activation: t('il sistema entra in uso'),
  change_event: t('si registra che cosa è cambiato'),
  impact_check: t('si verifica se il cambiamento è importante'),
  risk_reassessment: t('si rivaluta il rischio dopo il cambiamento'),
  test: t('si prova il sistema dopo il cambiamento'),
  documents_update: t('si aggiornano i documenti, per esempio la valutazione d’impatto (DPIA)'),
  new_approval: t('si decide se il sistema può continuare a funzionare dopo il cambiamento'),
};

/** Una riga che spiega a che cosa serve ciascun tipo di percorso. */
export const WORKFLOW_PURPOSE: Record<string, string> = {
  system_onboarding: t('Il percorso per mettere in uso un nuovo sistema AI, dalla registrazione all’attivazione.'),
  onboarding: t('Il percorso per mettere in uso un nuovo sistema AI, dalla registrazione all’attivazione.'),
  relevant_change: t('Si apre quando un sistema cambia in modo importante (modello, fornitore, finalità o dati) e va riapprovato.'),
  incident: t('Il percorso per gestire un problema del sistema: contenerlo, capirne le cause e correggerlo.'),
  shadow_ai: t('Il percorso per gestire strumenti AI usati senza autorizzazione.'),
  vendor: t('Il percorso per valutare e rinnovare un fornitore.'),
  review: t('Una verifica puntuale su un aspetto del sistema.'),
};

/** "Caricare la DPIA" → "caricare la DPIA" (per usare il titolo dentro una frase). */
export function lowerFirst(s: string): string {
  if (!s || /^[A-Z]{2}/.test(s)) return s; // sigle come DPIA, AI Act
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * 0.10.0: «Dopo: …» di una riga. Il testo è del server (`whatHappensNext`, frase intera); quello del frontend resta
 * solo come riserva se il campo manca. Restituisce «Dopo: <frase>.» oppure ''.
 */
export function afterText(server: string | null | undefined, fallback?: string | null): string {
  const text = (server ?? fallback ?? '').trim().replace(/\.\s*$/, '');
  return text ? t('Dopo: {text}.', { text: lowerFirst(text) }) : '';
}
