/**
 * 0.10.1 (T-211): il registro esce come è salvato (`summary`); la frase da mostrare è `presentation`, composta alla
 * lettura: senza codici interni e con «prova» al posto di «evidenza». Il mock la calcola come il server, solo se la
 * voce non ne porta già una.
 */
const CODE = String.raw`[A-Z]{2,4}-\d{2,4}(?:-\d{1,4})*`;
const LEADING = new RegExp(String.raw`^${CODE}\s*[·:]\s*`);
const PAREN = new RegExp(String.raw`\s*\(${CODE}\)`, 'g');

export function presentationOf(summary: string): string {
  return summary
    .replace(LEADING, '')
    .replace(PAREN, '')
    .replace(/\bl’evidenza\b/g, 'la prova')
    .replace(/\bevidenze\b/g, 'prove')
    .replace(/\bevidenza\b/g, 'prova');
}

export function withPresentation<T extends { summary: string; presentation?: string | null }>(e: T): T & { presentation: string; technicalSummary: string } {
  return { ...e, presentation: e.presentation ?? presentationOf(e.summary), technicalSummary: e.summary };
}
