/**
 * Calcolo della gravità (`01` §1.2): regola nel codice, mai scritta dal client.
 * 1. grado = danno; +1 (max 4) se estensione ≥ 3 o rimediabilità ≥ 3: estensione e reversibilità possono solo alzare.
 * 2. S = 5 − grado (grado 4 → S1, 1 → S4).
 * 3. Forzature: possibile incidente grave (sì / da valutare) o rischio nell'uso conforme (art. 26(5)) → S1;
 *    violazione di dati personali → almeno S2.
 */
import type { Severity } from './policy.js';

export type Dims = { harmLevel: number; extent: number; reversibility: number };
export type LegalAnswers = { seriousIncidentCandidate?: string | null; personalDataBreach?: string | null; art26_5Risk?: string | null };

export const SEVERITY_LABELS: Record<Severity, string> = { s1: 'S1 – critica', s2: 'S2 – alta', s3: 'S3 – media', s4: 'S4 – bassa' };

const HARM = ['', 'nessun effetto sulle persone', 'disagio o errore facile da correggere', 'danno concreto alle persone', 'danno grave a salute, sicurezza o diritti'];

export function computeSeverity(d: Dims, legal: LegalAnswers): { severity: Severity; explanation: string } {
  let grade = d.harmLevel;
  const raisers: string[] = [];
  if (d.extent >= 3) raisers.push('molte persone coinvolte');
  if (d.reversibility >= 3) raisers.push('difficile da rimediare');
  const raised = raisers.length > 0 && grade < 4;
  if (raisers.length > 0) grade = Math.min(4, grade + 1);
  let sev = `s${5 - grade}` as Severity;
  let why = `${HARM[d.harmLevel] ?? 'danno indicato'}`;
  if (raised) why += `, ma ${raisers.join(' e ')} (si alza di un livello)`;
  const forced: string[] = [];
  if (legal.seriousIncidentCandidate === 'yes' || legal.seriousIncidentCandidate === 'to_assess') {
    forced.push(legal.seriousIncidentCandidate === 'yes' ? 'possibile incidente grave secondo l’AI Act' : 'possibile incidente grave AI Act da valutare');
    sev = 's1';
  }
  if (legal.art26_5Risk === 'yes') {
    forced.push('rischio anche nell’uso conforme alle istruzioni (art. 26(5) AI Act)');
    sev = 's1';
  }
  if (legal.personalDataBreach === 'yes' && (sev === 's3' || sev === 's4')) {
    forced.push('violazione di dati personali (almeno S2)');
    sev = 's2';
  }
  const explanation = forced.length
    ? `${SEVERITY_LABELS[sev]}. Perché: ${forced.join('; ')}. Dalle tre risposte: ${why}.`
    : `${SEVERITY_LABELS[sev]}. Perché: ${why}.`;
  return { severity: sev, explanation };
}

export const severityRank = (s: Severity | string | null | undefined) => (s ? 5 - Number(String(s).slice(1)) : 0); // s1 → 4
