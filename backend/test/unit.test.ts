import { describe, expect, it } from 'vitest';
import { scoreFrom, riskApproved, SCORE_RULES } from '../src/domain/governance.js';
import { validityOf } from '../src/domain/compliance.js';
import { detectAllowedType, sanitizeFilename } from '../src/storage/file-validation.js';
import { BUILTIN_DEFINITIONS } from '../src/workflow/definitions.js';
import { parseDefinition } from '../src/workflow/engine.js';
import { appliesFromDate, evaluate, evaluateRequirement, expandRefs } from '../src/domain/applicability.js';
import { loadTaxonomy, validateTaxonomy } from '../src/catalog/taxonomy.js';
import { assertSafeStartup, isDemoAuthEnabled, loadConfig } from '../src/config.js';
import { MIN_PDF } from './helpers.js';

describe('governance score', () => {
  const comps = [
    { key: 'inventory', label: '', numerator: 14, denominator: 17 },
    { key: 'risk_approved', label: '', numerator: 11, denominator: 14 },
    { key: 'requirements_covered', label: '', numerator: 13, denominator: 16 },
    { key: 'human_oversight', label: '', numerator: 12, denominator: 14 },
    { key: 'qualified_roles', label: '', numerator: 19, denominator: 25 },
  ];
  it('è la media pesata dei rapporti, versionata', () => {
    expect(scoreFrom(comps)).toBe(82);
    expect(SCORE_RULES.version).toBe('score-1.2.0');
  });
  it('un rapporto oltre 1 non gonfia lo score e i denominatori nulli sono esclusi', () => {
    const inflated = comps.map((c) => (c.key === 'inventory' ? { ...c, numerator: 40 } : c));
    expect(scoreFrom(inflated)).toBeLessThanOrEqual(100);
    expect(scoreFrom([{ key: 'inventory', label: '', numerator: 0, denominator: 0 }])).toBe(0);
  });
  it('rischio approvato richiede classificazione confermata e ultima valutazione approvata e valida', () => {
    const ev = (status: string, d: string, validUntil: string | null = null, reviewedBy: string | null = 'revisore') => ({
      status,
      version: 1,
      uploadedAt: new Date(d),
      validUntil,
      reviewedBy,
      uploadedBy: 'autore',
    });
    expect(riskApproved({ aiActClassStatus: 'confirmed' }, [ev('approved', '2026-01-01', '2027-01-01')], '2026-11-30')).toBe(true);
    // approvata da chi l'ha caricata, o senza revisore registrato: non vale
    expect(riskApproved({ aiActClassStatus: 'confirmed' }, [ev('approved', '2026-01-01', null, 'autore')], '2026-11-30')).toBe(false);
    expect(riskApproved({ aiActClassStatus: 'confirmed' }, [ev('approved', '2026-01-01', null, null)], '2026-11-30')).toBe(false);
    expect(riskApproved({ aiActClassStatus: 'proposed' }, [ev('approved', '2026-01-01')], '2026-11-30')).toBe(false);
    expect(riskApproved({ aiActClassStatus: 'confirmed' }, [ev('approved', '2026-01-01'), ev('submitted', '2026-11-01')], '2026-11-30')).toBe(false);
    expect(riskApproved({ aiActClassStatus: 'confirmed' }, [ev('approved', '2026-01-01', '2026-11-01')], '2026-11-30')).toBe(false);
  });
});

describe('validità delle evidenze', () => {
  it('distingue valida, in scadenza (30 giorni) e scaduta', () => {
    expect(validityOf(null, '2026-11-30')).toBe('valid');
    expect(validityOf('2026-12-23', '2026-11-30')).toBe('expiring');
    expect(validityOf('2026-11-29', '2026-11-30')).toBe('expired');
    expect(validityOf('2027-03-01', '2026-11-30')).toBe('valid');
  });
});

describe('validazione dei file', () => {
  it('riconosce i tipi dai magic bytes, non dal nome', () => {
    expect(detectAllowedType(MIN_PDF, 'x.exe')?.mime).toBe('application/pdf');
    expect(detectAllowedType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), 'a.pdf')?.mime).toBe('image/png');
    expect(detectAllowedType(Buffer.from('a;b\n1;2\n'), 'dati.csv')?.mime).toBe('text/csv');
  });
  it('rifiuta HTML, SVG, eseguibili e ZIP generici', () => {
    expect(detectAllowedType(Buffer.from('<!DOCTYPE html><html></html>'), 'a.txt')).toBeNull();
    expect(detectAllowedType(Buffer.from('<svg onload="alert(1)"></svg>'), 'a.txt')).toBeNull();
    expect(detectAllowedType(Buffer.from('MZ\x90\x00\x03'), 'a.pdf')).toBeNull();
    expect(detectAllowedType(Buffer.from('PK\x03\x04qualcosa'), 'a.docx')).toBeNull();
    expect(detectAllowedType(Buffer.alloc(0), 'a.txt')).toBeNull();
  });
  it('ripulisce il nome del client', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\win.ini')).toBe('win.ini');
    expect(sanitizeFilename('a\u0000b‮fdp.exe')).toBe('abfdp.exe');
    expect(sanitizeFilename('x'.repeat(500)).length).toBe(200);
  });
});

describe('definizioni di workflow', () => {
  it('tutte le definizioni incluse sono valide e i gate usano tipi di condizione noti', () => {
    const defs = BUILTIN_DEFINITIONS.map((d) => parseDefinition(d));
    expect(defs.find((d) => d.key === 'system_onboarding')!.steps).toHaveLength(8);
    expect(defs.find((d) => d.key === 'relevant_change')!.steps).toHaveLength(6);
  });
  it('una definizione con tipo di condizione sconosciuto è rifiutata', () => {
    const bad = structuredClone(BUILTIN_DEFINITIONS[0]) as any;
    bad.steps[1].gate = [{ key: 'x', type: 'non_esiste', label: 'x' }];
    expect(() => parseDefinition(bad)).toThrow(/sconosciuto/);
  });
  it('una nuova definizione (dati) è accettata senza modificare il motore', () => {
    const def = parseDefinition({
      key: 'vendor_review',
      version: 1,
      name: 'Revisione fornitore',
      shortName: 'Fornitore',
      subject: 'none',
      module: 'vendors',
      steps: [
        { key: 'dd', label: 'Due diligence', kind: 'task', taskTitle: 'Due diligence', category: 'vendor', assignee: { type: 'role', roles: ['procurement'] } },
        {
          key: 'ok',
          label: 'Approvazione',
          kind: 'decision',
          taskTitle: 'Approvare',
          category: 'vendor',
          assignee: { type: 'role', roles: ['caio'] },
          segregationFrom: ['dd'],
          actions: { approve: { transition: 'advance' }, request_integration: { transition: 'return', to: 'dd' } },
        },
      ],
    });
    expect(def.steps[1].segregationFrom).toEqual(['dd']);
  });
});

describe('motore di applicabilità a tre valori (doc 02 §3.3)', () => {
  const tax = loadTaxonomy();
  const rule = (code: string) => {
    const r = tax.requirements.find((x) => x.code === code)!;
    return { applicability: expandRefs(r.applicability, tax.definitions) as any, appliesFrom: ('preset' in r.appliesFrom ? { preset: tax.appliesFromPresets[r.appliesFrom.preset] } : r.appliesFrom) as any };
  };
  const base = {
    'tenant.isPublicBody': false,
    'tenant.providesPublicServices': false,
    'classification.aiActCategory': 'high_risk',
    'classification.highRiskRoute': 'annex_iii',
    'classification.annexIIIPoint': '4a',
    'classification.art25RoleShift': false,
    'system.personalData': true,
    'system.gdprRole': 'controller',
  };
  it('un fatto ignoto dà "da determinare", non "non applicabile"', () => {
    const u = new Set<string>();
    expect(evaluate({ all: [{ always: true }, { fact: 'system.profiling', op: 'isTrue' }] } as any, {}, u)).toBeNull();
    expect([...u]).toEqual(['system.profiling']);
    expect(evaluate({ all: [{ fact: 'system.profiling', op: 'isTrue' }, { fact: 'system.x', op: 'isTrue' }] } as any, { 'system.x': false })).toBe(false);
    expect(evaluate({ any: [{ fact: 'system.a', op: 'isTrue' }, { fact: 'system.b', op: 'isTrue' }] } as any, { 'system.b': true })).toBe(true);
    expect(evaluate({ not: { fact: 'system.a', op: 'isTrue' } } as any, {})).toBeNull();
  });
  it('gli obblighi del FORNITORE ad alto rischio (art. 9–15) non valgono per un utilizzatore', () => {
    const deployer = { ...base, 'system.aiActRoles': ['deployer'] };
    expect(evaluateRequirement(rule('AIA-9'), deployer).applicability).toBe('not_applicable');
    expect(evaluateRequirement(rule('AIA-26-2'), deployer).applicability).toBe('applicable');
    const provider = { ...base, 'system.aiActRoles': ['provider'] };
    expect(evaluateRequirement(rule('AIA-9'), provider).applicability).toBe('applicable');
    expect(evaluateRequirement(rule('AIA-26-2'), provider).applicability).toBe('not_applicable');
  });
  it('il livello di rischio organizzativo non conta: conta la categoria AI Act', () => {
    const minimal = { ...base, 'classification.aiActCategory': 'minimal', 'system.aiActRoles': ['provider'] };
    expect(evaluateRequirement(rule('AIA-9'), minimal).applicability).toBe('not_applicable');
  });
  it('ruolo ignoto → obbligo da determinare, con il fatto mancante', () => {
    const r = evaluateRequirement(rule('AIA-4'), { ...base, 'classification.aiActCategory': 'minimal' });
    expect(r.applicability).toBe('undetermined');
    expect(r.unknownFacts).toEqual(['system.aiActRoles']);
  });
  it('decorrenza per percorso: Allegato III dal 2027-12-02, Allegato I dal 2028-08-02', () => {
    expect(appliesFromDate(rule('AIA-26-2').appliesFrom, base)).toBe('2027-12-02');
    expect(appliesFromDate(rule('AIA-26-2').appliesFrom, { ...base, 'classification.highRiskRoute': 'annex_i' })).toBe('2028-08-02');
  });
  it('il catalogo è validato: riferimenti rotti sono rifiutati', () => {
    const bad = structuredClone(tax);
    bad.requirements[0].controls = ['CTL-NON-ESISTE'];
    expect(() => validateTaxonomy(bad)).toThrow(/CTL-NON-ESISTE/);
    const bad2 = structuredClone(tax);
    (bad2.requirements[3].applicability as any) = { fact: 'system.aiActRoles', op: 'contains', value: 'imperatore' };
    expect(() => validateTaxonomy(bad2)).toThrow(/imperatore/);
  });
});

describe('configurazione di avvio (fail closed)', () => {
  it('la modalità demo è attiva solo in sviluppo/test e su loopback', () => {
    expect(isDemoAuthEnabled(loadConfig({ authMode: 'demo', nodeEnv: 'production' }))).toBe(false);
    expect(() => assertSafeStartup(loadConfig({ authMode: 'demo', nodeEnv: 'production' }))).toThrow();
    expect(() => assertSafeStartup(loadConfig({ authMode: 'demo', nodeEnv: 'development', host: '0.0.0.0' }))).toThrow();
    expect(() => assertSafeStartup(loadConfig({ authMode: 'demo', nodeEnv: 'development', host: '127.0.0.1' }))).not.toThrow();
  });
});
