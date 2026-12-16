/**
 * Segregazione dei compiti: chi carica un'evidenza non la approva; chi ha eseguito una
 * valutazione non la approva. Requisiti: contratto §Evidenze e §Attività; SEC-15, SEC-16.
 */
import { describe, expect, test } from 'vitest';
import { config, TEST_PREFIX } from '../src/config.js';
import { api, describe as d, errorCode } from '../src/http.js';
import { governanceSnapshot, tenantAData, tenantBData, uploadTarget, userWithRole } from '../src/fixtures.js';
import { minimalPdf, uploadEvidence } from '../src/files.js';

/** Uploader con diritti di revisione: così un 403 dipende dalla segregazione, non dal ruolo. */
async function uploaderWithReviewRights(): Promise<string | undefined> {
  return (await userWithRole('A', 'compliance')) ?? (await userWithRole('A', 'caio'));
}

async function uploadFresh(user: string) {
  const tg = await uploadTarget();
  const ctl = tg && { id: tg.controlId, systemId: tg.systemId };
  if (!ctl) return { skipReason: 'nessun controllo nella compliance-chain del tenant A' } as const;
  const res = await uploadEvidence(user, ctl.systemId, {
    controlId: ctl.id,
    title: `${TEST_PREFIX} evidenza per segregazione`,
    filename: 'evidenza-segregazione.pdf',
    content: minimalPdf(),
    contentType: 'application/pdf',
  });
  const id: string | undefined = res.body?.id ?? res.body?.evidence?.id;
  return { res, id, systemId: ctl.systemId } as const;
}

describe('[contratto] chi carica un\'evidenza non la approva', () => {
  test('stesso utente: upload → review "approved" → 403 SEGREGATION_OF_DUTIES', async ({ skip }) => {
    const user = await uploaderWithReviewRights();
    if (!user) skip('nessun utente compliance o caio nel tenant A');
    const up = await uploadFresh(user!);
    if ('skipReason' in up) skip(up.skipReason);
    expect(up.res!.status, d(up.res!)).toBeLessThan(300);
    expect(up.id, 'ID dell\'evidenza creata').toBeTruthy();
    const before = await governanceSnapshot(user!, up.systemId!);
    const res = await api('POST', `/evidence/${up.id}/review`, {
      user,
      json: { outcome: 'approved', rationale: 'Autoapprovazione: deve essere rifiutata dal server' },
    });
    expect(res.status, d(res)).toBe(403);
    expect(errorCode(res)).toBe('SEGREGATION_OF_DUTIES');
    expect(await governanceSnapshot(user!, up.systemId!), 'lo stato è cambiato dopo un 403').toBe(before);
  });

  test('[SEC-15] stesso utente: anche "rejected" sulla propria evidenza → 403', async ({ skip }) => {
    const user = await uploaderWithReviewRights();
    if (!user) skip('nessun utente compliance o caio nel tenant A');
    const up = await uploadFresh(user!);
    if ('skipReason' in up) skip(up.skipReason);
    if (!up.id) skip(`upload non riuscito: ${d(up.res!)}`);
    const res = await api('POST', `/evidence/${up.id}/review`, {
      user,
      json: { outcome: 'rejected', rationale: 'Autorevisione: deve essere rifiutata dal server' },
    });
    expect(res.status, d(res)).toBe(403);
  });
});

/** Cerca nel dettaglio di un task un campo che indichi chi ha eseguito la valutazione. */
function assessorOf(detail: any): string | undefined {
  let found: string | undefined;
  const visit = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 4 || found) return;
    for (const [k, v] of Object.entries(node)) {
      if (/assess|evaluat|valutat|performedBy|preparedBy/i.test(k)) {
        if (typeof v === 'string') found = v;
        else if (v && typeof v === 'object' && typeof (v as any).id === 'string') found = (v as any).id;
      }
      visit(v, depth + 1);
    }
  };
  visit(detail, 0);
  return found;
}

async function findSelfAssessedTask(): Promise<{ taskId: string; user: string } | undefined> {
  if (config.sodTaskId && config.sodUser) return { taskId: config.sodTaskId, user: config.sodUser };
  // Il seed può collocare il caso in uno qualunque dei due tenant: si cercano entrambi.
  for (const data of [await tenantAData(), await tenantBData()]) {
    for (const t of data.tasks.filter((x) => x.filter === 'todo')) {
      const res = await api('GET', `/tasks/${t.id}`, { user: t.owner });
      if (res.status !== 200) continue;
      if (assessorOf(res.body) === t.owner) return { taskId: t.id, user: t.owner };
      // Segnale esposto dal dettaglio: condizione di segregazione non soddisfatta per chi guarda.
      const conds: any[] = Array.isArray(res.body?.conditions) ? res.body.conditions : [];
      const sod = conds.find((c) => /segregat/i.test(`${c?.key} ${c?.type}`) && c?.satisfied === false);
      const actions: string[] = res.body?.allowedActions ?? [];
      if (sod && actions.includes('approve')) return { taskId: t.id, user: t.owner };
    }
  }
  return undefined;
}

describe('[contratto] chi ha eseguito la valutazione non la approva', () => {
  for (const action of ['approve', 'approve_with_conditions']) {
    test(`decisione "${action}" del valutatore → 403 SEGREGATION_OF_DUTIES`, async ({ skip }) => {
      const found = await findSelfAssessedTask();
      if (!found) {
        skip(
          'nessun task con valutatore = assegnatario: impostare AGH_SOD_TASK_ID e AGH_SOD_USER ' +
            '(il contratto non espone chi ha eseguito la valutazione)',
        );
      }
      const body: Record<string, unknown> = { action, rationale: 'Il valutatore tenta di approvare la propria valutazione' };
      if (action === 'approve_with_conditions') body.conditions = [`${TEST_PREFIX} condizione di prova`];
      const res = await api('POST', `/tasks/${found!.taskId}/decision`, { user: found!.user, json: body });
      expect(res.status, d(res)).toBe(403);
      expect(errorCode(res)).toBe('SEGREGATION_OF_DUTIES');
    });
  }
});
