import { describe, expect, it } from 'vitest';
import type { ChainRow, ComplianceChain, SystemControl, SystemListItem } from '../../api/types';
import {
  countsOfRows,
  countsOfSummary,
  deadlinesOf,
  evidenceItems,
  gapsOf,
  groupOf,
  groupRisks,
  matrixOf,
  requiredDocs,
  systemRisks,
  upcomingLaw,
  whoDoesWhat,
} from './riskModel';

const TODAY = '2026-12-05';

function sys(id: string, over: Partial<SystemListItem> = {}): SystemListItem {
  return {
    id, code: id, name: `Impiego ${id}`, shortName: `Impiego ${id}`, description: null, applicationId: null, applicationName: null, riskLevel: null,
    aiActCategory: 'minimal', aiActClassStatus: 'confirmed', aiActRoles: ['deployer'], roleVerifiedAt: null, status: 'active',
    pilotEndsOn: null, ownerId: 'u1', ownerName: 'Giulia Moretti', providerName: null, systemType: null, compliance: null,
    openFacts: [], updatedAt: null, replacedBy: null, replacesSystemId: null, ...over,
  };
}

let n = 0;
function row(over: Partial<ChainRow> & { code?: string } = {}): ChainRow {
  n += 1;
  const { code = `REQ-${n}`, ...rest } = over;
  return {
    requirement: { id: `r${n}`, code, reference: `Art. ${code}`, title: `Obbligo ${code}`, framework: 'AIA' },
    applicability: 'applicable', unknownFacts: [], appliesFrom: '2025-01-01', inForce: true,
    control: { id: `c${n}`, title: `Controllo ${code}`, ownerName: 'Laura Conti' },
    evidence: { id: `e${n}`, title: `Prova ${code}`, date: '2026-01-01', validity: 'valid', validUntil: '2027-06-01', version: 1, status: 'approved' },
    decision: { status: 'approved', approverName: 'Laura Conti', date: '2026-01-02' },
    gap: null, status: 'complete', ...rest,
  };
}
const chain = (rows: ChainRow[]): ComplianceChain => ({
  summary: { total: rows.length, applicable: 0, undetermined: 0, complete: 0, inReview: 0, broken: 0, notDue: 0 },
  applicability: { rulesVersion: '1.0.0', catalogVersion: '2026.11-1', provisional: false, openFacts: [], confirmedByName: null, confirmedAt: null },
  rows,
});

const missing = (over: Partial<ChainRow> & { code?: string } = {}) =>
  row({ evidence: null, decision: null, status: 'broken', gap: { missing: 'DPIA firmata', note: null, dueDate: null }, ...over });

describe('riskModel: conteggi', () => {
  it('conta soddisfatti, in corso, scoperti, da chiarire e non ancora in vigore senza sovrapposizioni', () => {
    const rows = [
      row(),
      row({ status: 'in_review', evidence: { id: 'x', title: 't', date: null, validity: 'valid', status: 'submitted' }, decision: { status: 'in_review', approverName: null, date: null } }),
      missing(),
      row({ applicability: 'undetermined', status: 'broken', evidence: null, decision: null }),
      row({ status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-08-02' }),
    ];
    expect(countsOfRows(rows)).toEqual({ total: 5, satisfied: 1, inProgress: 1, uncovered: 1, toClarify: 1, notDue: 1 });
  });

  it('dal riepilogo del registro: i «da chiarire» non si contano due volte tra gli scoperti', () => {
    expect(countsOfSummary({ total: 19, applicable: 18, undetermined: 1, complete: 13, inReview: 3, broken: 2, notDue: 1 })).toEqual({
      total: 19, satisfied: 13, inProgress: 3, uncovered: 1, toClarify: 1, notDue: 1,
    });
    expect(countsOfSummary(null).total).toBe(0);
  });

  it('raggruppa per livello AI Act nell’ordine di gravità, senza gruppi vuoti', () => {
    expect(groupOf('high_risk')).toBe('high_risk');
    expect(groupOf('annex_iii_not_high_risk')).toBe('minimal');
    expect(groupOf('transparency_only')).toBe('transparency');
    expect(groupOf(null)).toBe('unclassified');
    const systems = [sys('a', { aiActCategory: 'minimal' }), sys('b', { aiActCategory: 'high_risk' }), sys('c', { aiActCategory: null })];
    const chains = new Map([['a', chain([row()])], ['b', chain([missing()])], ['c', chain([row()])]]);
    const groups = groupRisks(systemRisks(systems, chains, TODAY));
    expect(groups.map((g) => g.key)).toEqual(['high_risk', 'minimal', 'unclassified']);
    expect(groups[0].withUncovered).toBe(1);
    expect(groups[0].counts.uncovered).toBe(1);
  });

  it('senza catena usa il riepilogo del registro e lo dichiara', () => {
    const s = sys('a', { compliance: { total: 4, applicable: 4, undetermined: 0, complete: 2, inReview: 1, broken: 1, notDue: 0 } });
    const [r] = systemRisks([s], new Map(), TODAY);
    expect(r.fromSummary).toBe(true);
    expect(r.counts.uncovered).toBe(1);
  });
});

describe('riskModel: scadenze e scoperti', () => {
  it('scadenze vicine: entrate in vigore entro un anno, termini interni, prove in scadenza', () => {
    const rows = [
      row({ status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-08-02' }),
      row({ status: 'not_due', evidence: null, decision: null, appliesFrom: '2029-01-01' }),
      missing({ gap: { missing: 'x', note: null, dueDate: '2026-12-15' } }),
      row({ evidence: { id: 'z', title: 'z', date: null, validity: 'expiring', validUntil: '2026-12-23', status: 'approved' } }),
    ];
    const d = deadlinesOf(rows, TODAY);
    expect(d.map((x) => `${x.kind}:${x.date}`)).toEqual(['gap:2026-12-15', 'expiry:2026-12-23', 'law:2027-08-02']);
  });

  it('ordina gli scoperti per gravità (alto rischio in esercizio prima) e indica il prossimo passo e chi', () => {
    const systems = [sys('min', { aiActCategory: 'minimal' }), sys('hr', { aiActCategory: 'high_risk', ownerName: 'Marco Rinaldi' })];
    const chains = new Map([
      ['min', chain([missing({ code: 'GDPR-35' })])],
      ['hr', chain([missing({ code: 'AIA-26', control: { id: 'k', title: 'Sorveglianza', ownerName: 'Marco Rinaldi' } }), row({ code: 'AIA-9', control: null, evidence: null, decision: null, status: 'broken' })])],
    ]);
    const gaps = gapsOf(systems, chains, TODAY);
    expect(gaps[0].system.id).toBe('hr');
    expect(gaps[gaps.length - 1].system.id).toBe('min');
    const upload = gaps.find((g) => g.row.requirement.code === 'AIA-26')!;
    expect(upload.kind).toBe('no_evidence');
    expect(upload.nextStep).toBe('Caricare «DPIA firmata».');
    expect(upload.who).toBe('Marco Rinaldi');
    const noCtl = gaps.find((g) => g.row.requirement.code === 'AIA-9')!;
    expect(noCtl.kind).toBe('no_control');
    expect(noCtl.who).toBe('Compliance');
  });

  it('prova scaduta o respinta: il prossimo passo è rinnovarla', () => {
    const chains = new Map([
      ['a', chain([
        row({ code: 'X', status: 'broken', evidence: { id: 'e', title: 'DPIA', date: null, validity: 'expired', validUntil: '2025-10-28', status: 'approved' } }),
        row({ code: 'Y', status: 'broken', evidence: { id: 'f', title: 'Test', date: null, validity: 'valid', status: 'rejected' }, decision: { status: 'rejected', approverName: 'L', date: null } }),
      ])],
    ]);
    const gaps = gapsOf([sys('a')], chains, TODAY);
    expect(gaps.find((g) => g.row.requirement.code === 'X')!.nextStep).toBe('Rinnovare «DPIA», scaduto il 28/10/2025.');
    expect(gaps.find((g) => g.row.requirement.code === 'Y')!.kind).toBe('rejected');
  });
});

describe('riskModel: matrice e scadenze di legge', () => {
  it('una riga per obbligo con lo stato in ogni impiego; prima quelli con più scoperti', () => {
    const chains = new Map([
      ['a', chain([row({ code: 'AIA-4' }), missing({ code: 'GDPR-35' })])],
      ['b', chain([missing({ code: 'GDPR-35' }), row({ code: 'AIA-50', applicability: 'undetermined', status: 'broken', evidence: null, decision: null })])],
    ]);
    const m = matrixOf([sys('a'), sys('b')], chains);
    expect(m[0].key).toBe('GDPR-35');
    expect(m[0].missing).toBe(2);
    expect(m.find((x) => x.key === 'AIA-50')!.cells[0].state).toBe('ask');
    expect(m.find((x) => x.key === 'AIA-4')!.open).toBe(0);
  });

  it('prossime entrate in vigore raggruppate per data e obbligo', () => {
    const chains = new Map([
      ['a', chain([row({ code: 'AIA-25', status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-08-02' })])],
      ['b', chain([row({ code: 'AIA-25', status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-08-02' })])],
    ]);
    const l = upcomingLaw([sys('a'), sys('b')], chains, TODAY);
    expect(l).toHaveLength(1);
    expect(l[0].systems.map((s) => s.id)).toEqual(['a', 'b']);
  });
});

describe('riskModel: controlli ed evidenze', () => {
  it('classifica gli anelli fermi della catena e dice chi deve muoversi', () => {
    const rows = [
      missing({ code: 'A' }),
      row({ code: 'B', status: 'broken', evidence: { id: 'e', title: 'v', date: null, validity: 'expired', validUntil: '2025-01-01', status: 'approved' } }),
      row({ code: 'C', status: 'in_review', evidence: { id: 'f', title: 'w', date: '2026-11-20', validity: 'valid', status: 'submitted' }, decision: { status: 'in_review', approverName: 'Paolo Greco', date: '2026-11-20' } }),
      row({ code: 'D', evidence: { id: 'g', title: 'z', date: null, validity: 'expiring', validUntil: '2026-12-23', status: 'approved' } }),
      row({ code: 'E', control: null, evidence: null, decision: null, status: 'broken' }),
      row({ code: 'F' }),
      row({ code: 'G', applicability: 'undetermined', status: 'broken', evidence: null, decision: null }),
      row({ code: 'H', status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-08-02' }),
    ];
    const items = evidenceItems([sys('s')], new Map([['s', chain(rows)]]), TODAY);
    expect(items.map((i) => `${i.row.requirement.code}:${i.issue}`)).toEqual(['A:no_evidence', 'B:expired', 'C:awaiting', 'D:expiring', 'E:no_control']);
    expect(items.find((i) => i.issue === 'awaiting')!.who).toBe('Paolo Greco');
    const people = whoDoesWhat(items);
    expect(people.find((p) => p.name === 'Laura Conti')).toMatchObject({ upload: 1, renew: 2, decide: 0 });
    expect(people.find((p) => p.name === 'Paolo Greco')).toMatchObject({ decide: 1 });
    expect(people.find((p) => p.name === 'Compliance')).toMatchObject({ define: 1 });
  });
});

describe('riskModel: documentazione', () => {
  it('un documento per controllo, con il nome dal tipo atteso e lo stato peggiore tra gli obblighi che prova', () => {
    const shared = { id: 'ctl-dpia', title: 'DPIA approvata', ownerName: 'Marco Rinaldi' };
    const rows = [
      row({ code: 'GDPR-35', control: shared, status: 'broken', evidence: { id: 'e', title: 'DPIA 2025', date: null, validity: 'expired', validUntil: '2025-10-28', status: 'approved' } }),
      row({ code: 'GDPR-36', control: shared, evidence: { id: 'e', title: 'DPIA 2025', date: null, validity: 'expired', validUntil: '2025-10-28', status: 'approved' } }),
      missing({ code: 'AIA-13', control: { id: 'ctl-ifu', title: 'Istruzioni', ownerName: null } }),
      row({ code: 'AIA-26', control: { id: 'ctl-log', title: 'Log', ownerName: 'Laura Conti' } }),
      row({ code: 'AIA-50', applicability: 'undetermined', status: 'broken', evidence: null, decision: null }),
      row({ code: 'AIA-25', status: 'not_due', evidence: null, decision: null, appliesFrom: '2027-12-02', control: { id: 'ctl-role', title: 'Ruolo', ownerName: 'Laura Conti' } }),
    ];
    const controls: SystemControl[] = [
      { id: 'ctl-dpia', title: 'DPIA approvata', requirementCodes: [], requirementReference: null, evidenceKind: 'EVT-DPIA', ownerName: null, dueDate: null },
      { id: 'ctl-ifu', title: 'Istruzioni', requirementCodes: [], requirementReference: null, evidenceKind: 'EVT-INSTRUCTIONS-FOR-USE', ownerName: null, dueDate: '2027-01-15' },
    ];
    const docs = requiredDocs(chain(rows), controls, 'Sara Vitale');
    expect(docs.map((d) => `${d.name}:${d.state}`)).toEqual([
      'Istruzioni per l’uso:missing',
      'Valutazione d’impatto privacy (DPIA):old',
      'Ruolo:later',
      'Log:present',
    ]);
    const ifu = docs[0];
    expect(ifu.who).toBe('Sara Vitale'); // controllo senza persona: il responsabile dell'impiego
    expect(ifu.dueDate).toBe('2027-01-15');
    expect(ifu.family).toBe('Documentazione tecnica e istruzioni');
    expect(docs[1].obligations.map((o) => o.title)).toEqual(['Obbligo GDPR-35', 'Obbligo GDPR-36']);
    expect(requiredDocs(undefined, undefined, null)).toEqual([]);
  });
});
