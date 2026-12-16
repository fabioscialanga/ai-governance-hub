/**
 * Registro append-only: ogni decisione riuscita produce un evento; il registro non espone
 * modi per alterarlo. Requisiti: contratto regola 1; SEC-25, SEC-26, SEC-21.
 */
import { describe, expect, test } from 'vitest';
import { config, systemRelevantPatchBody, TEST_PREFIX } from '../src/config.js';
import { api, describe as d, randomUuid } from '../src/http.js';
import {
  auditEvents,
  createSystem,
  directory,
  eventKey,
  newEvents,
  tenantAData,
  tenants,
  uploadTarget,
  userWithRole,
  writerA,
} from '../src/fixtures.js';
import { minimalPdf, uploadEvidence } from '../src/files.js';

function timestampOf(e: any): number | undefined {
  const v = e?.at ?? e?.timestamp ?? e?.createdAt ?? e?.occurredAt ?? e?.date;
  const n = v ? Date.parse(v) : NaN;
  return Number.isNaN(n) ? undefined : n;
}

describe('[contratto] ogni decisione riuscita produce un evento nel registro', () => {
  test('approvazione di un\'evidenza da parte di un revisore diverso dall\'autore → nuovo evento con attore e motivazione', async ({ skip }) => {
    const tg = await uploadTarget();
    if (!tg) skip('nessun controllo nella compliance-chain del tenant A');
    const ctl = { id: tg!.controlId, systemId: tg!.systemId };
    const uploader = await writerA();
    const reviewer =
      (await userWithRole('A', 'compliance', [uploader])) ??
      (await userWithRole('A', 'caio', [uploader])) ??
      (await userWithRole('A', 'security', [uploader]));
    if (!reviewer) skip('nessun revisore diverso dall\'autore nel tenant A');

    const up = await uploadEvidence(uploader, ctl!.systemId, {
      controlId: ctl!.id,
      title: `${TEST_PREFIX} evidenza per registro`,
      filename: 'evidenza-registro.pdf',
      content: minimalPdf(),
      contentType: 'application/pdf',
    });
    expect(up.status, d(up)).toBeLessThan(300);
    const evidenceId = up.body?.id ?? up.body?.evidence?.id;
    expect(evidenceId).toBeTruthy();

    const before = (await auditEvents(reviewer!, ctl!.systemId)).events;
    const rationale = `${TEST_PREFIX} approvazione verificata ${randomUuid()}`;
    const rev = await api('POST', `/evidence/${evidenceId}/review`, { user: reviewer, json: { outcome: 'approved', rationale } });
    expect(rev.status, d(rev)).toBeLessThan(300);

    const after = await auditEvents(reviewer!, ctl!.systemId);
    expect(after.res.status, d(after.res)).toBe(200);
    const added = newEvents(before, after.events);
    expect(added.length, 'nessun nuovo evento nel registro dopo l\'approvazione').toBeGreaterThan(0);
    const text = JSON.stringify(added);
    expect(text, 'la motivazione non compare nell\'evento').toContain(rationale);
    const reviewerName = (await directory()).find((u) => u.id === reviewer)?.name;
    expect(
      text.includes(reviewer!) || (reviewerName ? text.includes(reviewerName) : false),
      'l\'attore (revisore) non compare nell\'evento',
    ).toBe(true);
  });

  test('creazione di un sistema e modifica rilevante → eventi nel registro del sistema', async ({ skip }) => {
    const writer = await writerA();
    const { res, id } = await createSystem(writer, 'sistema per registro');
    if (!id) skip(`creazione del sistema non riuscita (corpo di POST /systems non specificato nel contratto): ${d(res)}`);
    const first = await auditEvents(writer, id!);
    expect(first.res.status, d(first.res)).toBe(200);
    expect(first.events.length, 'la creazione del sistema non ha prodotto eventi').toBeGreaterThan(0);

    const patch = await api('PATCH', `/systems/${id}`, { user: writer, json: systemRelevantPatchBody() });
    if (patch.status >= 300) skip(`PATCH rilevante non riuscita (impostare AGH_SYSTEM_RELEVANT_PATCH_BODY): ${d(patch)}`);
    const second = await auditEvents(writer, id!);
    expect(newEvents(first.events, second.events).length, 'la modifica rilevante non ha prodotto eventi').toBeGreaterThan(0);
  });

  test("decisione su un'attività (solo con AGH_ALLOW_DESTRUCTIVE=1) → nuovo evento, su una risorsa creata dal test", async ({ skip }) => {
    // Non consuma attività del seed: crea un proprio impiego e una propria attività di decisione
    // (conferma di una dichiarazione che riduce obblighi, contratto 0.3.0+), poi la respinge.
    if (!config.allowDestructive) skip('crea dati: abilitare con AGH_ALLOW_DESTRUCTIVE=1');
    const owner = await writerA();
    const created = await api('POST', '/systems', {
      user: owner,
      json: { name: `${TEST_PREFIX} decisione propria ${randomUuid().slice(0, 6)}`, personalData: true, profile: { gdprRole: 'controller' } },
    });
    if (created.status !== 201) skip(`creazione non riuscita: ${d(created)}`);
    const id = created.body.id;
    const decl = await api('PATCH', `/systems/${id}`, { user: owner, json: { personalData: false, rationale: 'Dichiarazione per il test del registro' } });
    const taskId = decl.body?.change?.declaration?.taskId;
    if (!taskId) skip(`nessuna attività di conferma creata (contratto precedente al 0.3.0?): ${d(decl)}`);
    const detail = await api('GET', `/tasks/${taskId}`, { user: owner });
    const assignee = detail.body?.assigneeId;
    const before = (await auditEvents(owner, id)).events;
    const rationale = `${TEST_PREFIX} richiesta di integrazione ${randomUuid()}`;
    const res = await api('POST', `/tasks/${taskId}/decision`, { user: assignee, json: { action: 'request_integration', rationale } });
    expect(res.status, d(res)).toBeLessThan(300);
    const added = newEvents(before, (await auditEvents(owner, id)).events);
    expect(added.length).toBeGreaterThan(0);
    expect(JSON.stringify(added)).toContain(rationale);
  });
});

describe('[contratto] il registro non espone modi per alterarlo', () => {
  const verbs = ['POST', 'PUT', 'PATCH', 'DELETE'];
  for (const verb of verbs) {
    test(`${verb} sul registro di un sistema → 404/405, nessun evento alterato`, async ({ skip }) => {
      const t = await tenants();
      const systemId = (await tenantAData()).systemIds[0];
      if (!systemId) skip('nessun sistema nel tenant A');
      const before = await auditEvents(t.A.user, systemId!);
      const eventId = before.events[0] ? eventKey(before.events[0]) : randomUuid();
      const paths = [
        `/systems/${systemId}/audit-trail`,
        `/systems/${systemId}/audit-trail/${eventId}`,
        `/audit-trail/${eventId}`,
        `/audit-trail`,
        `/events/${eventId}`,
      ];
      for (const path of paths) {
        const res = await api(verb, path, {
          user: t.A.user,
          json: verb === 'DELETE' ? undefined : { rationale: 'manomissione', action: 'deleted', actor: randomUuid() },
        });
        expect([401, 403, 404, 405], d(res)).toContain(res.status);
      }
      const after = await auditEvents(t.A.user, systemId!);
      expect(JSON.stringify(after.events)).toBe(JSON.stringify(before.events));
    });
  }
});

describe('[SEC-21] consultazione del registro', () => {
  test('eventi in ordine cronologico inverso', async ({ skip }) => {
    const t = await tenants();
    const systemId = (await tenantAData()).systemIds[0];
    if (!systemId) skip('nessun sistema nel tenant A');
    const { res, events } = await auditEvents(t.A.user, systemId!);
    expect(res.status, d(res)).toBe(200);
    const ts = events.map(timestampOf).filter((x): x is number => x !== undefined);
    if (ts.length < 2) skip('meno di due eventi con timestamp riconoscibile');
    for (let i = 1; i < ts.length; i++) expect(ts[i - 1]).toBeGreaterThanOrEqual(ts[i]);
  });

  const badLimits: [string, string][] = [
    ['negativo', '-1'],
    ['non numerico', 'abc'],
    ['SQL', '1;DROP TABLE events'],
  ];
  for (const [label, limit] of badLimits) {
    test(`limit ${label} → 400`, async ({ skip }) => {
      const t = await tenants();
      const systemId = (await tenantAData()).systemIds[0];
      if (!systemId) skip('nessun sistema nel tenant A');
      const res = await api('GET', `/systems/${systemId}/audit-trail`, { user: t.A.user, query: { limit } });
      expect(res.status, d(res)).toBe(400);
    });
  }

  test('limit enorme → 400 oppure al massimo 100 eventi (nessun 5xx)', async ({ skip }) => {
    const t = await tenants();
    const systemId = (await tenantAData()).systemIds[0];
    if (!systemId) skip('nessun sistema nel tenant A');
    const res = await api('GET', `/systems/${systemId}/audit-trail`, { user: t.A.user, query: { limit: 1_000_000 } });
    expect([200, 400], d(res)).toContain(res.status);
    if (res.status === 200) expect((await auditEvents(t.A.user, systemId!, 1_000_000)).events.length).toBeLessThanOrEqual(100);
  });

  test('before non valido → 400', async ({ skip }) => {
    const t = await tenants();
    const systemId = (await tenantAData()).systemIds[0];
    if (!systemId) skip('nessun sistema nel tenant A');
    const res = await api('GET', `/systems/${systemId}/audit-trail`, { user: t.A.user, query: { before: "'; select 1 --" } });
    expect(res.status, d(res)).toBe(400);
  });
});
