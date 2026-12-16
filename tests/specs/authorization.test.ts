/**
 * Autorizzazione per ruolo. La matrice non è nel contratto: si usa la matrice minima di
 * docs/sicurezza/02-requisiti-sicurezza.md (SEC-14). Si verificano i dinieghi più evidenti.
 */
import { describe, expect, test } from 'vitest';
import type { Role } from '../src/config.js';
import { systemPatchBody } from '../src/config.js';
import { api, describe as d, errorCode } from '../src/http.js';
import { createSystem, governanceSnapshot, ownSystemA, tenantAData, uploadTarget, userWithRole, writerA } from '../src/fixtures.js';
import { minimalPdf, uploadEvidence } from '../src/files.js';

const READ_ONLY_ROLES: Role[] = ['board', 'auditor'];

describe('[SEC-14] controllo positivo: chi ha il ruolo adatto può modificare', () => {
  test('system_owner/caio modifica un sistema creato dalla suite → 2xx', async ({ skip }) => {
    const sys = await ownSystemA();
    if (!sys.created) skip(`creazione del sistema fixture non riuscita: ${sys.res ? d(sys.res) : 'n/d'}`);
    const res = await api('PATCH', `/systems/${sys.id}`, { user: await writerA(), json: systemPatchBody() });
    expect(res.status, d(res)).toBeLessThan(300);
  });
});

for (const role of READ_ONLY_ROLES) {
  describe(`[SEC-14] il ruolo ${role} non governa i sistemi`, () => {
    test(`${role}: POST /systems → 403`, async ({ skip }) => {
      const user = await userWithRole('A', role);
      if (!user) skip(`nessun utente con ruolo ${role} nel tenant A (impostare AGH_A_${role.toUpperCase()}_USER)`);
      const { res } = await createSystem(user!, `creato da ${role}`);
      expect(res.status, d(res)).toBe(403);
    });

    test(`${role}: PATCH /systems/:id → 403 e nessuna modifica`, async ({ skip }) => {
      const user = await userWithRole('A', role);
      if (!user) skip(`nessun utente con ruolo ${role} nel tenant A`);
      const sys = await ownSystemA();
      if (!sys.id) skip('nessun sistema disponibile nel tenant A');
      const before = await governanceSnapshot(await writerA(), sys.id!);
      const res = await api('PATCH', `/systems/${sys.id}`, { user, json: systemPatchBody() });
      expect(res.status, d(res)).toBe(403);
      expect(errorCode(res)).toBeTruthy();
      const after = await governanceSnapshot(await writerA(), sys.id!);
      expect(after, 'il sistema è cambiato nonostante il 403').toBe(before);
    });

    test(`${role}: POST /systems/:id/evidence → 403`, async ({ skip }) => {
      const user = await userWithRole('A', role);
      if (!user) skip(`nessun utente con ruolo ${role} nel tenant A`);
      const tg = await uploadTarget();
      if (!tg) skip('nessun controllo nella compliance-chain del tenant A');
      const ctl = { id: tg!.controlId, systemId: tg!.systemId };
      const res = await uploadEvidence(user!, ctl!.systemId, {
        controlId: ctl!.id,
        title: `caricata da ${role}`,
        filename: 'evidenza.pdf',
        content: minimalPdf(),
        contentType: 'application/pdf',
      });
      expect(res.status, d(res)).toBe(403);
    });

    test(`${role}: POST /evidence/:id/review → 403`, async ({ skip }) => {
      const user = await userWithRole('A', role);
      if (!user) skip(`nessun utente con ruolo ${role} nel tenant A`);
      const a = await tenantAData();
      const ev = a.evidence[0];
      if (!ev) skip('nessuna evidenza nel tenant A');
      const res = await api('POST', `/evidence/${ev!.id}/review`, {
        user,
        json: { outcome: 'rejected', rationale: `Tentativo di revisione da parte del ruolo ${role}` },
      });
      expect(res.status, d(res)).toBe(403);
    });
  });
}

describe('[SEC-14/SEC-16] la classificazione non si modifica con una PATCH', () => {
  // Rischio e classe AI Act sono esiti di una valutazione con segregazione: chi governa il
  // sistema (system_owner) non deve poterli impostare direttamente.
  for (const field of [{ riskLevel: 'low' }, { aiActClass: 'minimal' }]) {
    test(`system_owner: PATCH ${Object.keys(field)[0]} sul proprio sistema → 400/403`, async ({ skip }) => {
      const owner = await userWithRole('A', 'system_owner');
      if (!owner) skip('nessun system_owner nel tenant A');
      const { res: created, id } = await createSystem(owner!, 'classificazione diretta');
      if (!id) skip(`creazione non riuscita: ${d(created)}`);
      const res = await api('PATCH', `/systems/${id}`, {
        user: owner,
        json: { ...field, rationale: 'Tentativo di autoclassificazione del proprio sistema' },
      });
      expect([400, 403], d(res)).toContain(res.status);
    });
  }
});

describe('[SEC-14] decisione su un task non assegnato', () => {
  test('board decide un task assegnato a un altro utente → 403 o 404', async ({ skip }) => {
    const board = await userWithRole('A', 'board');
    if (!board) skip('nessun utente board nel tenant A');
    const a = await tenantAData();
    const task = a.tasks.find((x) => x.owner !== board && x.filter === 'todo' && (x.raw?.kind ?? 'decision') === 'decision');
    if (!task) skip('nessun task "todo" di altri utenti nel tenant A');
    // un'azione prevista dall'attività (vista dall'assegnatario), così il rifiuto dipende solo da chi decide
    const owned = await api('GET', `/tasks/${task!.id}`, { user: task!.owner });
    const action = (owned.body?.allowedActions ?? []).find((x: string) => x !== 'approve') ?? 'request_integration';
    const res = await api('POST', `/tasks/${task!.id}/decision`, {
      user: board,
      json: { action, rationale: 'Tentativo di decisione da parte del board su task altrui' },
    });
    expect([403, 404], d(res)).toContain(res.status);
  });
});
