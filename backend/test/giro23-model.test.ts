/**
 * Giro 23 (T-229) — verifiche indipendenti, scelte dal mondo già caricato: chi accetta il rischio, chi valuta la non
 * pertinenza e chi decide sui rilievi escludono anche chi è legato per origine alle parti e ai membri della squadra,
 * nei due versi e a due anelli. Senza database: mondo minimo finto.
 */
import { describe, expect, it } from 'vitest';
import { findingPermissions, partiesInWorld, riskAcceptorsOf, teamLinked } from '../src/assurance/model.js';

const at = new Date(Date.now() - 5 * 86_400_000);
const U = (id: string, role: string) => ({ id, name: id, role, active: true });
function world(edges: [string, string][]) {
  const users = [U('own', 'system_owner'), U('aud', 'auditor'), U('mem', 'compliance'), U('ada', 'caio'), U('bea', 'caio'), U('bob', 'board'), U('aud2', 'auditor')];
  return {
    users,
    userById: new Map(users.map((u) => [u.id, u])),
    sysById: new Map([['s1', { id: 's1', ownerId: 'own', name: 'S' }]]),
    engagements: [{ id: 'e1', systemId: 's1', leadAuditorId: 'aud' }],
    members: [{ engagementId: 'e1', userId: 'mem', role: 'member', acceptance: 'accepted' }],
    actionById: new Map([['f1', { id: 'f1', ownerId: 'own', status: 'awaiting_decision', verifierId: null }]]),
    involvements: [],
    declarations: [],
    independenceAssessments: [],
    originEdges: edges.map(([userId, originId]) => ({ userId, originId, at, kind: 'create' })),
  } as any;
}
const finding = { id: 'f1', engagementId: 'e1', createdBy: 'aud', state: 'issued', isLegalBreach: false, pertinence: null } as any;
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('giro 23: scelte delle verifiche con le origini', () => {
  it('partiesInWorld: due versi e due anelli', () => {
    const w = world([['ada', 'own'], ['x', 'ada'], ['own', 'bea']]);
    expect([...partiesInWorld(w, ['own'])].sort()).toEqual(['ada', 'bea', 'own', 'x']);
  });

  it('riskAcceptorsOf: senza legami i due CAIO; la creatura del responsabile (e la sua creatura) no; l’origine del responsabile no', () => {
    expect(ids(riskAcceptorsOf(world([]), finding))).toEqual(['ada', 'bea']);
    expect(ids(riskAcceptorsOf(world([['ada', 'own']]), finding))).toEqual(['bea']);
    expect(ids(riskAcceptorsOf(world([['ada', 'own'], ['bea', 'ada']]), finding))).toEqual(['bob']);
    expect(ids(riskAcceptorsOf(world([['own', 'ada']]), finding))).toEqual(['bea']);
  });

  it('riskAcceptorsOf e SoD-AUD-3: chi è legato per origine a un membro della squadra non accetta né decide', () => {
    const w = world([['bea', 'mem']]);
    expect(teamLinked(w, w.engagements[0], 'bea')).toBe(true);
    expect(ids(riskAcceptorsOf(w, finding))).toEqual(['ada']);
    expect(findingPermissions(w, { userId: 'bea', role: 'caio' } as any, finding).canDecideAction).toBe(false);
    expect(findingPermissions(w, { userId: 'ada', role: 'caio' } as any, finding).canDecideAction).toBe(true);
  });

  it('canReviewPertinence: la creatura di chi propone la non pertinenza non la valuta', () => {
    const f = { ...finding, pertinence: { proposedBy: 'ada', reviewerId: 'aud2', outcome: null } };
    expect(findingPermissions(world([]), { userId: 'aud2', role: 'auditor' } as any, f).canReviewPertinence).toBe(true);
    expect(findingPermissions(world([['aud2', 'ada']]), { userId: 'aud2', role: 'auditor' } as any, f).canReviewPertinence).toBe(false);
  });
});
