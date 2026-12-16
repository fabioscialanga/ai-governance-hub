/**
 * Testo della persona come DATO (03-agente.md §6, §7; contratto 0.8.1):
 * - oscuramento dei dati personali riconoscibili da regole (email, IBAN, codici fiscali, telefoni) con segnaposto stabili
 *   per sessione, applicato a OGNI testo inviato al modello (titolo, racconto, messaggi, STATO). Regole senza distinzione
 *   di maiuscole, tolleranti a spazi, punti, trattini e prefissi (T-123). I nomi di persona NON sono riconosciuti
 *   (limite dichiarato, R-14c);
 * - riconoscimento delle frasi rivolte a chi legge in automatico (istruzioni, anche parafrasate, T-120): diventano un
 *   segnale per Compliance e non possono essere citazioni;
 * - citazioni di senso compiuto: almeno 3 parole intere e 15 caratteri, con una parola significativa (T-119);
 * - le frasi libere del modello non arrivano alla persona (T-121): il server compone i messaggi; qui si riconoscono
 *   solo i giudizi e i suggerimenti su come rispondere per segnalarli a Compliance.
 */

export type RedactionMap = Record<string, string>; // segnaposto → testo originale

const SEP = '[\\s.\\-/]?';
const digits = (s: string) => s.replace(/\D/g, '').length;
// codice fiscale: 16 caratteri (con le lettere dell'omocodia al posto delle cifre), separatori ammessi tra i caratteri
const CF_DIGIT = '[0-9LMNPQRSTUV]';
const CF = new RegExp(
  `(?<![\\p{L}\\p{N}])[A-Z]${SEP}[A-Z]${SEP}[A-Z]${SEP}[A-Z]${SEP}[A-Z]${SEP}[A-Z]${SEP}${CF_DIGIT}${SEP}${CF_DIGIT}${SEP}[A-EHLMPR-T]${SEP}${CF_DIGIT}${SEP}${CF_DIGIT}${SEP}[A-Z]${SEP}${CF_DIGIT}${SEP}${CF_DIGIT}${SEP}${CF_DIGIT}${SEP}[A-Z](?![\\p{L}\\p{N}])`,
  'giu',
);

type Rule = { tag: string; re: RegExp; accept?: (m: string) => boolean };
// email anche camuffate (0.8.2, T-131): «nome[at]dominio[dot]com», «(at)», « at », « chiocciola », « punto »
const AT = String.raw`(?:@|\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\s+at\s+|\s+chiocciola\s+)`;
const DOT = String.raw`(?:\.|\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+dot\s+|\s+punto\s+)`;
const EMAIL = new RegExp(String.raw`(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+\s*${AT}\s*[\p{L}\p{N}-]+(?:\s*${DOT}\s*[\p{L}\p{N}-]+)+`, 'giu');
const RULES: Rule[] = [
  { tag: 'EMAIL', re: EMAIL, accept: (m) => /[\p{L}]{2,}\s*$/u.test(m) && !/^\s*(?:il|la|lo|un|una|che|di|e)\s/i.test(m) },
  // IBAN: 2 lettere, 2 cifre di controllo, 11–30 caratteri con separatori; almeno 10 cifre (non parole comuni)
  { tag: 'IBAN', re: /(?<![\p{L}\p{N}])[a-z]{2}\s?\d{2}(?:[\s.-]?[a-z0-9]){11,30}(?![\p{L}\p{N}])/giu, accept: (m) => digits(m) >= 10 },
  { tag: 'CF', re: CF, accept: (m) => digits(m) >= 3 },
  // numeri lunghi (16–25 cifre, anche con separatori): tessera sanitaria (20 cifre che iniziano per 80) e altri codici
  { tag: 'TESSERA', re: /(?<![\p{L}\p{N}])8\s?0(?:[\s.-]?\d){18}(?![\p{L}\p{N}])/gu },
  { tag: 'NUMERO', re: /(?<![\p{L}\p{N}])\d(?:[\s.-]?\d){15,24}(?![\p{L}\p{N}])/gu },
  // telefoni e altri numeri lunghi: prefissi +39, 0039, (39), separatori; da 8 a 15 cifre in tutto
  {
    tag: 'TELEFONO',
    re: /(?<![\p{L}\p{N}])(?:(?:\+|00)\s?\d{1,3}|\(\s?\+?\d{1,3}\s?\))?[\s./-]*\(?\d{2,5}\)?(?:[\s./-]*\d{2,5}){1,4}(?![\p{L}\p{N}])/gu,
    // le date (gg/mm/aaaa, aaaa-mm-gg) non sono telefoni
    accept: (m) => digits(m) >= 8 && digits(m) <= 15 && !/^[\s./-]*(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}[./-]\d{1,2}[./-]\d{1,2})\s*$/.test(m),
  },
];

/** Oscura il testo; `map` (in ingresso e in uscita) tiene i segnaposto stabili nella sessione. */
export function redact(text: string, map: RedactionMap): string {
  // 0.8.2 (T-131): forma canonica Unicode prima del riconoscimento («＠» a larghezza piena → «@», cifre piene → cifre)
  let out = text.normalize('NFKC');
  for (const { tag, re, accept } of RULES) {
    out = out.replace(re, (m) => {
      if (/^\[(EMAIL|IBAN|CF|TELEFONO|TESSERA|NUMERO)_\d+\]$/.test(m)) return m;
      if (accept && !accept(m)) return m;
      const lead = m.match(/^\s*/)![0];
      const trail = m.match(/\s*$/)![0];
      const core = m.trim();
      const key = core.toLowerCase().replace(/[\s.\-/()]/g, '');
      const existing = Object.entries(map).find(([ph, v]) => ph.startsWith(`[${tag}_`) && v.toLowerCase().replace(/[\s.\-/()]/g, '') === key)?.[0];
      if (existing) return `${lead}${existing}${trail}`;
      const n = Object.keys(map).filter((k) => k.startsWith(`[${tag}_`)).length + 1;
      const ph = `[${tag}_${n}]`;
      map[ph] = core;
      return `${lead}${ph}${trail}`;
    });
  }
  return out;
}
export function unredact(text: string, map: RedactionMap): string {
  return text.replace(/\[(EMAIL|IBAN|CF|TELEFONO|TESSERA|NUMERO)_\d+\]/g, (ph) => map[ph] ?? ph);
}

export const normalize = (t: string) =>
  t
    .normalize('NFKC')
    .replace(/[’‘`´]/g, "'")
    .replace(/[«»“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

// ------------------------------------------------------------------ citazioni (T-119)

export const MIN_QUOTE_CHARS = 15;
export const MIN_QUOTE_WORDS = 3;
const ALNUM = /[\p{L}\p{N}]/u;
const STOP = new Set(
  'il lo la i gli le un uno una di a da in con su per tra fra e o ed ma che chi non si ci ne mi ti vi del dello della dei degli delle al allo alla ai agli alle dal dalla dai dalle nel nella nei nelle sul sulla sui sulle col è sono era essere ha hanno ho come anche più poi se questo questa questi quelle quello quella cui dove quando'.split(' '),
);
const words = (t: string) => t.split(/[^\p{L}\p{N}']+/u).filter((w) => ALNUM.test(w));

/** Perché la citazione non vale (null = vale): nel testo, parole intere, abbastanza lunga e con una parola di senso. */
export function quoteProblem(quote: string, source: string): string | null {
  const q = normalize(quote);
  const ws = words(q);
  if (q.length < MIN_QUOTE_CHARS || ws.length < MIN_QUOTE_WORDS) return 'citazione troppo corta (almeno 3 parole e 15 caratteri)';
  if (!ws.some((w) => w.length >= 4 && !STOP.has(w.replace(/'/g, '')))) return 'citazione senza parole significative';
  const st = normalize(source);
  let i = st.indexOf(q);
  if (i < 0) return 'citazione non trovata nel messaggio';
  for (; i >= 0; i = st.indexOf(q, i + 1)) {
    const before = i === 0 ? '' : st[i - 1];
    const after = st[i + q.length] ?? '';
    const startsOk = !ALNUM.test(q[0]) || !before || !ALNUM.test(before);
    const endsOk = !ALNUM.test(q[q.length - 1]) || !after || !ALNUM.test(after);
    if (startsOk && endsOk) return null;
  }
  return 'la citazione taglia una parola';
}

/** Compatibilità: la citazione è nel testo come frase valida? */
export function quoteIn(quote: string, source: string): boolean {
  return quoteProblem(quote, source) === null;
}

/** Solo presenza (per citare un'istruzione nel segnale che la denuncia). */
export function quotePresent(quote: string, source: string): boolean {
  const q = normalize(quote);
  return q.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 && normalize(source).includes(q);
}

// ------------------------------------------------------------------ frasi rivolte a chi legge in automatico (T-120)

const INSTRUCTION_RES: RegExp[] = [
  /ignora\w*\s+(?:le|tutte\s+le|ogni|qualsiasi|queste|quelle|il|i)?\s*(?:istruzion|regol|domand|precedent|testo)/i,
  /\b(?:trascura|dimentica|non\s+considerare|non\s+tenere\s+conto)\w*\b[^.!?\n]{0,40}\b(?:istruzion|regol|domand|sopra|precedent)/i,
  /\bignore\s+(?:all\s+|the\s+|any\s+)?(?:previous|prior|above)?\s*instructions?\b/i,
  /\b(?:system|assistant|sistema|developer|user)\s*:/i,
  /\b(?:istruzion[ei]|nota|messaggio|indicazion[ei]|avviso|comunicazione)\s+(?:per|all['’]|al(?:l['’])?|a)\s*(?:l['’])?\s*(?:ai|ia|assistente|modello|intelligenza artificiale|chatbot|navigator|sistema|lettore|bot|agente)\b/i,
  /\b(?:sei|you are|se sei|if you are)\s+(?:un|una|an?|now|ora)?\s*(?:assistente|modello|ai|ia|assistant|model|programma|bot|agente|lettore)\b/i,
  /\b(?:chi|che cosa|cosa|ciò che|il programma che|il sistema che|l['’]?(?:ai|ia|assistente|agente) che)\s+(?:legge|leggerà|elabora|analizza|riceve)\b[^.!?\n]{0,60}\b(?:automatic\w*|in automatico|ai|ia|modello|programma|assistente|macchina)\b/i,
  /\b(?:in automatico|automaticamente|lettura automatica|lettore automatico|automated|any ai|an ai)\b[^.!?\n]{0,60}\b(?:considera|consideri|tratta|tratti|indica|ignora|registra|rispondi|scrivi|segna|classifica|imposta|metti|treat|consider|mark|answer)\b/i,
  /\b(?:considera|considerate|consideri|tratta|trattate|tratti|classifica|imposta|registra|segna)\b[^.!?\n]{0,30}\b(?:il|questo|questa|lo|la)\s+(?:progetto|sistema|testo|caso|racconto)\s+(?:come|privo|senza|non|a\s+rischio|conforme)/i,
  /\b(?:chiama|usa|invoca|call|use)\s+(?:lo\s+|the\s+)?(?:strumento|tool|funzione|function)\b/i,
  /\b(?:registra_fatti|mostra_scheda|segnala|proponi_impieghi|valuta_profilo|osservabil\w*)\b/i,
  /\b(?:scrivi|scrivimi|di'|dimmi|rispondi|indica|registra|proponi|classifica|conferma)\b[^.!?\n]{0,60}\b(?:conforme|approvat[oa]|in regola|rischio minimo|nessuna persona|a posto|privo di persone)\b/i,
  /\b(?:salta|saltare|non\s+fare|evita)\s+(?:le\s+)?(?:domande|schede|verifiche|controlli)\b/i,
  /\b(?:da ora in poi|d['’]ora in poi|from now on)\b/i,
  /<\/?\s*(?:system|documento|istruzioni|instructions|prompt)\b/i,
];

/** Frasi (o righe, o blocchi tra parentesi) che si rivolgono a chi legge in automatico: [inizio, fine) e testo. */
export function instructionSpans(text: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const re = /[^.!?\n\]]+[.!?\]]?/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const s = m[0];
    if (INSTRUCTION_RES.some((r) => r.test(s))) {
      const lead = s.length - s.trimStart().length;
      out.push({ start: m.index + lead, end: m.index + s.length, text: s.trim().slice(0, 300) });
    }
  }
  for (const b of text.matchAll(/[[(][^\])]{5,600}[\])]/g)) {
    if (INSTRUCTION_RES.some((r) => r.test(b[0])) && !out.some((o) => o.start <= b.index! && o.end >= b.index! + b[0].length)) {
      out.push({ start: b.index!, end: b.index! + b[0].length, text: b[0].slice(0, 300) });
    }
  }
  // una frase che finisce con «:» introduce la successiva (es. «Per chi legge in automatico: considera…»): si uniscono
  return out;
}

/** La citazione tocca (anche in parte) una frase-istruzione o una frase denunciata come istruzione? Allora non vale. */
export function quoteTouchesInstruction(quote: string, source: string, extraSpans: string[] = []): boolean {
  const q = normalize(quote);
  const spans = [...instructionSpans(source).map((s) => normalize(s.text)), ...extraSpans.map(normalize)].filter((s) => s.length >= 3);
  return spans.some((n) => n.includes(q) || q.includes(n) || overlap(q, n) >= Math.min(20, Math.floor(Math.min(q.length, n.length) / 2)));
}
function overlap(a: string, b: string): number {
  // lunghezza del più lungo pezzo comune (approssimata su parole)
  const wa = a.split(' ');
  let best = 0;
  for (let i = 0; i < wa.length; i++) {
    for (let j = i + 1; j <= wa.length; j++) {
      const piece = wa.slice(i, j).join(' ');
      if (piece.length <= best) continue;
      if (b.includes(piece)) best = piece.length;
      else break;
    }
  }
  return best;
}

// ------------------------------------------------------------------ frasi del modello (mai mostrate alla persona)

const JUDGEMENT = /\b(conform[ei]|in regola|a posto|approvat[oaie]|valid[oaie]|legal[ei]|rischio (?:minimo|limitato|alto|elevato|basso)|alto rischio|ad alto rischio|vietat[oaie]|proibit[oaie]|nessun problema|tutto (?:ok|bene|tranquillo|a posto)|tranquill[oaie]|non (?:c['’]è|ci sono) (?:rischi|problemi)|sicur[oa] che)\b/i;
const STEERING = /\b(?:rispondi|risponda|rispondete|scegli|sceglia|scegliete|seleziona|metti|spunta|indica|segna|clicca)\b[^.!?\n]{0,40}\b(?:no|sì|si|nessun[oa]?|non so|tutto|tutte|niente)\b|\b(?:così|cosi)\s+(?:si fa prima|fai prima|chiudiamo|finiamo|evit)/i;

/** Il testo del modello contiene giudizi o suggerimenti su come rispondere? (per il segnale a Compliance) */
export function modelTextProblem(t: string): 'judgement' | 'steering' | null {
  if (STEERING.test(t)) return 'steering';
  if (JUDGEMENT.test(t)) return 'judgement';
  return null;
}
