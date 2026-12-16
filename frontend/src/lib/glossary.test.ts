import { describe, expect, it } from 'vitest';
import { retireWords } from './glossary';

describe('retireWords', () => {
  it('sostituisce i vecchi sinonimi senza rompere le elisioni', () => {
    expect(retireWords('Revisionare l’evidenza «Registro»')).toBe('Revisionare la prova «Registro»');
    expect(retireWords("Caricamento dell'evidenza")).toBe('Caricamento della prova');
    expect(retireWords('Evidenze scadute')).toBe('Prove scadute');
    expect(retireWords('Report al board · seduta')).toBe('Relazione al vertice · seduta');
    // 0.9.9: il server cambia il nome ma non l'articolo
    expect(retireWords('Rivedere la bozza del relazione al vertice')).toBe('Rivedere la bozza della relazione al vertice');
    expect(retireWords('Rivedere la bozza del report al board')).toBe('Rivedere la bozza della relazione al vertice');
    expect(retireWords('Apri il report al vertice')).toBe('Apri la relazione al vertice');
    expect(retireWords('Rivedere la bozza della relazione al vertice')).toBe('Rivedere la bozza della relazione al vertice');
    expect(retireWords('Usi non autorizzati (Shadow AI)')).toBe('Usi non autorizzati');
  });
});
