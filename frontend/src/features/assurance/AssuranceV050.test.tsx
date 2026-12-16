import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, onUserDisabled, onUserEnabled, SYS, U } from '../../mocks/data';
import { AU, auDb, SELF_DECLARATION_MAX } from '../../mocks/audit';
import { ApiError, assignmentErrorText, errorField } from '../../api/client';
import { normalizeTaskListItem } from '../../api/normalize';
import { normalizeAssuranceDashboard, normalizeBoardDecisions, normalizeConflict, normalizeEngagement, normalizeMyConflicts } from '../../api/assurance';
import { auditError, auditHref } from './assuranceText';
import { conflictText } from './ConflictList';

/* audit-0.5.0 (docs/contratto-api-verifiche.md, V.18) e auth-0.1.6: verifica sospesa e annullamento motivato, conflitti
 * da atti propri con contestazione, decisioni del vertice di riserva (I-VER-5), errori di assegnazione, «Manca chi può farlo». */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const today = () => new Date().toISOString().slice(0, 10);
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const err = (status: number, code: string, details: Record<string, unknown> = {}, message = 'x') => new ApiError(status, code, message, details);
const WHY = 'L’impiego è stato dismesso a fine novembre: la verifica non serve più.';

describe('audit-0.5.0 · verifica sospesa (T-193)', () => {
  it('chi conduce disattivato senza un altro auditor: la verifica si sospende, niente si chiude, il CAIO ha l’attività; alla riattivazione riprende', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    expect(e.status).toBe('criteria');
    onUserDisabled(U.elena, U.franco);
    expect(e.status).toBe('suspended');
    expect(e.criteria.length).toBeGreaterThan(0);
    const t = [...db.tasks.values()].find((x) => x.detail.status === 'open' && x.detail.category === 'audit_engagement_suspended')!;
    expect(t.detail).toMatchObject({ assigneeId: U.franco, auditEngagementId: e.id });
    const v = normalizeEngagement((await api(U.franco, `/audit/engagements/${e.id}`)).body);
    expect(v.status).toBe('suspended');
    expect(v.suspension).toMatchObject({ from: 'criteria' });
    expect(v.suspension!.cancellers.map((c) => c.id)).toEqual([U.franco]);
    expect(v.permissions.canCancel).toBe(true);
    expect(v.nextStep!.primaryAction).toMatchObject({ kind: 'cancel_engagement' });
    expect(auditHref(v.nextStep!.primaryAction)).toBe(`/verifiche/incarichi/${e.id}`);
    // riattivata Elena, la verifica riprende dallo stesso passo
    onUserEnabled(U.elena, U.franco);
    expect(e.status).toBe('criteria');
    expect(e.history.some((h) => h.action === 'audit.engagement_resumed')).toBe(true);
    expect(db.tasks.get(t.detail.id)!.detail.status).not.toBe('open');
  });

  it('la pagina dice che cosa succede e chi può sbloccarla; il CAIO annulla con motivazione e conferma', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    onUserDisabled(U.elena, U.franco);
    const { user } = renderApp(`/verifiche/incarichi/${e.id}`, U.franco);
    expect(await screen.findByRole('heading', { name: 'Sospesa: manca chi la conduce' })).toBeInTheDocument();
    expect(screen.getByText('Sospesa')).toBeInTheDocument();
    expect(screen.getByText(/niente si perde/)).toBeInTheDocument();
    expect(screen.getByText(/la può annullare Franco Serra, con una motivazione/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Annulla la verifica' }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg).toHaveTextContent(/non conta per la copertura/);
    // motivazione troppo corta: si dice accanto, non parte niente
    await user.type(within(dlg).getByLabelText('Perché la annulli'), 'Non serve');
    await user.click(within(dlg).getByRole('button', { name: 'Annulla la verifica' }));
    expect(within(dlg).getByRole('alert')).toHaveTextContent(/almeno 20 caratteri/);
    expect(e.status).toBe('suspended');
    await user.clear(within(dlg).getByLabelText('Perché la annulli'));
    await user.type(within(dlg).getByLabelText('Perché la annulli'), WHY);
    await user.click(within(dlg).getByRole('checkbox'));
    await user.click(within(dlg).getByRole('button', { name: 'Annulla la verifica' }));
    expect(await screen.findByRole('heading', { name: 'Perché è stata annullata' })).toBeInTheDocument();
    expect(e.status).toBe('cancelled');
    expect(e.cancellation).toMatchObject({ by: U.franco, reason: WHY });
    expect(screen.getByText(/L’ha annullata Franco Serra/)).toBeInTheDocument();
  });

  it('POST /cancel: 400 senza motivazione, 403 SoD-AUD-8 per chi conduce (con chi può), 409 se già annullata', async () => {
    const path = `/audit/engagements/${AU.engCv}/cancel`;
    const short = await api(U.franco, path, 'POST', { rationale: 'troppo corta' });
    expect(short.status).toBe(400);
    expect(short.body.error.details.field).toBe('rationale');
    const lead = await api(U.elena, path, 'POST', { rationale: WHY });
    expect(lead.status).toBe(403);
    expect(lead.body.error.details).toMatchObject({ rule: 'SoD-AUD-8' });
    expect(lead.body.error.details.cancellers.map((c: Json) => c.id)).toEqual([U.franco]);
    expect(auditError(err(403, 'SEGREGATION_OF_DUTIES', lead.body.error.details))).toMatch(/La può annullare Franco Serra/);
    expect((await api(U.franco, path, 'POST', { rationale: WHY })).status).toBe(200);
    const again = await api(U.franco, path, 'POST', { rationale: WHY });
    expect(again.body.error.code).toBe('ENGAGEMENT_CLOSED');
    expect(auditError(err(409, 'ENGAGEMENT_CLOSED'))).toMatch(/già chiusa o annullata/);
  });
});

describe('audit-0.5.0 · conflitti da atti propri e contestazione (T-192, V.18 punto 2)', () => {
  it('forma: fonte, atto, data e oggetto; il ruolo di CAIO non si contesta; un server vecchio non si contesta', () => {
    const c = normalizeConflict({ key: 'oversight_assessment:1', kind: 'risk_assessor', source: 'oversight_assessment', act: 'ha verificato le quattro condizioni', label: 'ha verificato le quattro condizioni di «Scarto CV»', date: '2026-11-10', ref: { type: 'decision_point', id: 'p1', code: 'DP-001-01' }, contestable: true, contest: null });
    expect(c).toMatchObject({ key: 'oversight_assessment:1', contestable: true, ref: { type: 'decision_point', code: 'DP-001-01' } });
    expect(conflictText(c)).toMatch(/^Ha verificato le quattro condizioni di «Scarto CV», il .+ \(punto decisionale\)$/);
    expect(conflictText(c)).not.toMatch(/DP-/);
    expect(normalizeConflict({ kind: 'governs_the_programme', source: 'role', label: 'è il CAIO', contestable: true }).contestable).toBe(false);
    const old = normalizeConflict({ kind: 'approver', label: 'ha approvato', date: null });
    expect(old).toMatchObject({ key: 'approver:ha approvato', contestable: false, contest: null });
  });

  it('GET /audit/involvements/mine e POST /contests: una volta sola; la nota accompagna il conflitto', async () => {
    const mine = normalizeMyConflicts((await api(U.laura, '/audit/involvements/mine')).body);
    const cv = mine.find((m) => m.systemId === SYS.selezioneCv)!;
    expect(cv.conflicts.length).toBeGreaterThan(0);
    const c = cv.conflicts.find((x) => x.contestable)!;
    expect(c.source).toBeTruthy();
    expect(c.act).toBeTruthy();
    const r = await api(U.laura, '/audit/involvements/contests', 'POST', { systemId: SYS.selezioneCv, conflictKey: c.key, note: 'La data è sbagliata: ero in ferie.' });
    expect(r.status).toBe(201);
    expect(r.body.conflict.contest.note).toBe('La data è sbagliata: ero in ferie.');
    const again = await api(U.laura, '/audit/involvements/contests', 'POST', { systemId: SYS.selezioneCv, conflictKey: c.key, note: 'Ci riprovo.' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_CONTESTED');
    expect(auditError(err(409, 'ALREADY_CONTESTED'))).toMatch(/una sola/);
    // il conflitto resta, con la nota
    const after = normalizeMyConflicts((await api(U.laura, '/audit/involvements/mine')).body).find((m) => m.systemId === SYS.selezioneCv)!;
    expect(after.conflicts.find((x) => x.key === c.key)!.contest!.note).toBe('La data è sbagliata: ero in ferie.');
  });

  it('pagina dei coinvolgimenti: «I tuoi conflitti», «Non sono d’accordo» e poi la nota al posto del pulsante', async () => {
    const { user } = renderApp('/verifiche/coinvolgimenti', U.laura);
    expect(await screen.findByRole('heading', { name: 'I tuoi conflitti trovati dalla piattaforma' })).toBeInTheDocument();
    const before = screen.getAllByRole('button', { name: 'Non sono d’accordo' }).length;
    await user.click(screen.getAllByRole('button', { name: 'Non sono d’accordo' })[0]);
    const dlg = await screen.findByRole('dialog');
    expect(dlg).toHaveTextContent(/una volta sola/);
    await user.type(within(dlg).getByLabelText('Perché non sei d’accordo'), 'Non ho mai firmato quel verbale.');
    await user.click(within(dlg).getByRole('button', { name: 'Registra il mio disaccordo' }));
    expect(await screen.findByText(/hai detto di non essere d’accordo/)).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Non sono d’accordo' }).length).toBe(before - 1);
  });

  it('aggiungere alla squadra chi è in conflitto: l’errore elenca i fatti in parole', async () => {
    const { user } = renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    const select = await screen.findByLabelText('Aggiungi alla squadra');
    await user.selectOptions(select, U.laura);
    await user.click(screen.getByRole('button', { name: 'Aggiungi' }));
    const alert = await screen.findByText(/non può far parte della squadra/);
    expect(alert.closest('[role="alert"]')!.querySelectorAll('li').length).toBeGreaterThan(0);
  });
});

describe('audit-0.5.0 · decisioni del vertice di riserva (T-195) e cruscotto', () => {
  it('GET /audit/board-decisions per CAIO, Compliance, auditor e vertice; elenco solo a CAIO, Compliance e vertice; I-VER-5', async () => {
    const caio = normalizeBoardDecisions((await api(U.franco, '/audit/board-decisions')).body);
    expect(caio.byKind.map((k) => k.kind)).toEqual(expect.arrayContaining(['risk_acceptance', 'engagement_cancellation']));
    expect(typeof caio.sentence).toBe('string');
    const aud = await api(U.elena, '/audit/board-decisions');
    expect(aud.status).toBe(200);
    expect(aud.body.items ?? []).toEqual([]);
    expect((await api(U.giulia, '/audit/board-decisions')).status).toBe(403);
    const o = (await api(U.franco, '/audit/overview')).body;
    expect(o.indicators.map((i: Json) => i.code)).toContain('I-VER-5');
  });

  it('dashboard: verifiche sospese e decisioni del vertice nel riquadro', async () => {
    onUserDisabled(U.elena, U.franco);
    const d = (await api(U.franco, '/dashboard')).body;
    const a = normalizeAssuranceDashboard(d.assurance)!;
    expect(a.suspended).toBeGreaterThan(0);
    expect(a.boardFallback).not.toBeNull();
    // un server vecchio: niente campi, niente frasi
    const old = normalizeAssuranceDashboard({ ...d.assurance, suspended: undefined, boardFallback: undefined })!;
    expect(old).toMatchObject({ suspended: 0, boardFallback: null });
  });
});

describe('audit-0.5.0 · errori di assegnazione e «Manca chi può farlo»', () => {
  it('testi accanto al campo, con che cosa fare invece', () => {
    expect(assignmentErrorText(err(400, 'AUDITOR_NOT_ASSIGNABLE', { field: 'userId', rule: 'SoD-AUD-6' }))).toMatch(/Scegli un’altra persona/);
    expect(assignmentErrorText(err(409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', { field: 'ownerId', engagementCode: 'VER-2026-002', planned: false }))).toMatch(/squadra di una verifica ancora aperta.*aspetta che la verifica sia chiusa/);
    // nessun codice interno nel testo (blocco 4)
    expect(assignmentErrorText(err(409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', { field: 'ownerId', engagementCode: 'VER-2026-002', planned: false }))).not.toMatch(/VER-/);
    expect(assignmentErrorText(err(409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', { planned: true }))).toMatch(/pianificata/);
    expect(assignmentErrorText(err(409, 'SELF_DECLARATION_LIMIT', { limit: 30 }))).toMatch(/30 .*chiedi al CAIO o a Compliance/);
    expect(errorField(err(400, 'AUDITOR_NOT_ASSIGNABLE', { field: 'suspensionHolderId' }))).toBe('suspensionHolderId');
    expect(auditError(err(400, 'AUDITOR_NOT_ASSIGNABLE', { field: 'userId' }))).toMatch(/auditor/);
  });

  it(`oltre ${SELF_DECLARATION_MAX} dichiarazioni proprie attive: 409 SELF_DECLARATION_LIMIT`, async () => {
    const tid = auDb.engagements.get(AU.engCv)!.tenantId;
    for (let i = 0; i < SELF_DECLARATION_MAX; i++) {
      auDb.involvements.push({ id: `self-${i}`, tenantId: tid, systemId: SYS.analisi, userId: U.paolo, kind: 'approver', label: `approvazione ${i}`, date: plus(today(), -3), recordedBy: U.paolo, recordedAt: new Date().toISOString(), revokedAt: null, revokedBy: null, revocationReason: null, status: 'confirmed', selfDeclared: true } as never);
    }
    const r = await api(U.paolo, '/audit/involvements', 'POST', { systemId: SYS.selezioneCv, userId: U.paolo, kind: 'approver', label: 'ho approvato la modifica', occurredOn: plus(today(), -1) });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'SELF_DECLARATION_LIMIT', details: { limit: SELF_DECLARATION_MAX } });
  });

  it('assigneeMissing: letto dalla lista, assente con un server vecchio', () => {
    const t = normalizeTaskListItem({ id: 't1', title: 'x', status: 'open', assigneeMissing: { reason: 'assignee_inactive', need: 'una persona con lo stesso ruolo' } });
    expect(t.assigneeMissing).toEqual({ reason: 'assignee_inactive', need: 'una persona con lo stesso ruolo' });
    expect(normalizeTaskListItem({ id: 't2', title: 'x', status: 'open' }).assigneeMissing).toBeNull();
  });
});
