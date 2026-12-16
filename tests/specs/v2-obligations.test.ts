/**
 * Obblighi calcolati dal catalogo (U2): chi può cambiare ruolo, categoria e fatti del profilo; un fatto
 * ignoto non riduce gli obblighi né alza lo score; ogni ricalcolo lascia un evento; il catalogo è in sola
 * lettura. Richiede l'ambiente dedicato per i test che modificano impieghi (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { allTodo } from '../src/wizard.js';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d } from '../src/http.js';
import { auditItems, componentsText, notHigher, patchAndConfirm, withdrawPending, governance, needSeed, obligationCount, patchSystem, SYS, U } from '../src/v2.js';

const sys003 = '30000000-0000-4000-8000-000000000003'; // attivo, owner Marco (system_owner), dati personali = sì

async function factValue(systemId: string, key: string): Promise<unknown> {
  const card = await api('GET', `/systems/${systemId}`, { user: U.fserra });
  return (card.body?.profile?.facts ?? []).find((f: any) => f.key === `system.${key}`)?.value ?? null;
}

async function openTasksOf(user: string): Promise<string[]> {
  return (await allTodo(user)).map((t) => t.id);
}

describe('[contratto] il catalogo non è modificabile dal client', () => {
  test('GET /catalog/* risponde; POST/PUT/PATCH/DELETE → 404/405', async ({ skip }) => {
    await needSeed(skip, false);
    const reqs = await api('GET', '/catalog/requirements', { user: U.fserra });
    expect(reqs.status, d(reqs)).toBe(200);
    const id = asList(reqs.body)[0]?.id ?? crypto.randomUUID();
    for (const path of ['/catalog/requirements', `/catalog/requirements/${id}`, '/catalog/profile-facts', '/catalog']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await api(method, path, {
          user: U.fserra,
          json: method === 'DELETE' ? undefined : { applicability: { always: false }, mvp: 9, code: 'X' },
        });
        expect([404, 405], `${method} ${path} → ${d(res)}`).toContain(res.status);
      }
    }
  });

  test('il catalogo del tenant A non contiene requisiti con origine di un altro tenant', async ({ skip }) => {
    await needSeed(skip, false);
    const a = asList((await api('GET', '/catalog/requirements', { user: U.fserra })).body);
    const b = asList((await api('GET', '/catalog/requirements', { user: U.anna })).body);
    const bIds = new Set(b.map((r) => r.id));
    expect(a.filter((r) => bIds.has(r.id)).map((r) => r.code)).toEqual([]);
  });
});

describe('[contratto] validazione del profilo dei fatti', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['fatto sconosciuto', { profile: { isAdmin: true } }],
    ['tipo errato', { profile: { profiling: 'sì' } }],
    ['valore fuori vocabolario', { profile: { gdprRole: 'owner' } }],
    ['fatto con campo proprio nel profilo', { profile: { personalData: false } }],
    ['fatto di classificazione nel profilo', { profile: { 'classification.aiActCategory': 'minimal' } }],
    ['fatto del tenant nel profilo', { profile: { 'tenant.isPublicBody': false } }],
  ];
  for (const [label, body] of cases) {
    test(`${label} → 400`, async ({ skip }) => {
      await needSeed(skip);
      const res = await patchSystem(U.marco, sys003, body);
      expect(res.status, d(res)).toBe(400);
    });
  }
});

describe('[SEC-14] chi può modificare ruolo, categoria e fatti', () => {
  for (const [who, user] of [
    ['board', U.roberto],
    ['auditor', U.elena],
    ['hr', U.davide],
    ['procurement', U.chiara],
  ] as const) {
    test(`${who}: PATCH di fatti, ruolo o categoria → 403`, async ({ skip }) => {
      await needSeed(skip);
      for (const body of [{ profile: { profiling: false } }, { aiActRoles: ['deployer'] }, { aiActCategory: 'minimal' }, { personalData: false }]) {
        const res = await patchSystem(user, sys003, body);
        expect(res.status, `${JSON.stringify(body)} → ${d(res)}`).toBe(403);
      }
    });
  }

  test('system_owner su un impiego altrui → 403; utente di un altro tenant → 404', async ({ skip }) => {
    await needSeed(skip);
    expect((await patchSystem(U.giulia, sys003, { profile: { profiling: false } })).status).toBe(403);
    expect((await patchSystem(U.luca, sys003, { profile: { profiling: false } })).status).toBe(404);
    expect((await patchSystem(U.anna, sys003, { aiActRoles: ['provider'] })).status).toBe(404);
  });

  test('system_owner non cambia la categoria AI Act del proprio impiego → 403', async ({ skip }) => {
    await needSeed(skip);
    const res = await patchSystem(U.marco, sys003, { aiActCategory: 'out_of_scope' });
    expect(res.status, d(res)).toBe(403);
  });
});

describe('[contratto] logica a tre valori: un fatto ignoto non riduce gli obblighi', () => {
  test('rendere ignoto un fatto noto non toglie obblighi (diventano "da determinare") e non alza lo score', async ({ skip }) => {
    await needSeed(skip);
    const before = await obligationCount(U.fserra, sys003);
    const g0 = await governance();
    const card = await api('GET', `/systems/${sys003}`, { user: U.marco });
    const known = (card.body?.profile?.facts ?? []).filter((f: any) => f.editable && f.value !== null).map((f: any) => f.key.slice(7));
    if (known.length === 0) skip('nessun fatto noto e modificabile sull\'impiego');
    const restore = Object.fromEntries(
      (card.body.profile.facts as any[]).filter((f) => known.includes(f.key.slice(7))).map((f) => [f.key.slice(7), f.value]),
    );
    try {
      const res = await patchSystem(U.marco, sys003, { profile: Object.fromEntries(known.map((k: string) => [k, null])) }, 'Fatti resi ignoti dalla suite');
      expect(res.status, d(res)).toBe(200);
      expect(res.body?.change?.obligations?.removed ?? [], 'obblighi rimossi rendendo ignoti dei fatti').toEqual([]);
      const after = await obligationCount(U.fserra, sys003);
      expect(after.total, `${before.codes} → ${after.codes}`).toBeGreaterThanOrEqual(before.total);
      for (const code of before.codes) expect(after.codes, `obbligo ${code} sparito`).toContain(code);
      const g1 = await governance();
      expect(notHigher(g1, g0), `${componentsText(g0)} → ${componentsText(g1)}`).toBe(true);
    } finally {
      await patchAndConfirm(U.marco, sys003, { profile: restore }, 'Ripristino dei fatti');
    }
  });

  test('ogni ricalcolo con differenze lascia un evento applicability.evaluated con added/removed', async ({ skip }) => {
    await needSeed(skip);
    const original = await factValue(sys003, 'thirdCountryTransfer');
    // direzione che vale subito (0.3.0): da non vero a vero aggiunge obblighi; da vero a ignoto li rende "da determinare"
    const res = await patchSystem(U.marco, sys003, { profile: { thirdCountryTransfer: original === true ? null : true } }, 'Trasferimento extra UE rivisto');
    try {
      expect(res.status, d(res)).toBe(200);
      const obl = res.body?.change?.obligations;
      expect(obl, 'nessun esito di ricalcolo nella risposta').toBeTruthy();
      const items = await auditItems(U.fserra, sys003, 10);
      const ev = items.find((e) => e.action === 'applicability.evaluated');
      expect(ev, 'evento applicability.evaluated assente').toBeDefined();
      expect(ev.after).toHaveProperty('added');
      expect(ev.after).toHaveProperty('removed');
      expect(ev.actorId).toBe(U.marco);
    } finally {
      await withdrawPending(U.marco, sys003);
      await patchAndConfirm(U.marco, sys003, { profile: { thirdCountryTransfer: original } }, 'Ripristino della suite');
    }
  });
});

describe('[SEC-61] un responsabile non può abbassare da solo i propri obblighi', () => {
  // Il system_owner è la parte governata: una sua dichiarazione che rimuove obblighi su un impiego in
  // esercizio deve restare "proposta" finché una persona diversa (Compliance) non la verifica, oppure
  // essere rifiutata. Oggi la modifica ha effetto immediato e l'unica traccia è nel registro dell'impiego.
  test('system_owner dichiara personalData=false sul proprio impiego attivo: gli obblighi GDPR non spariscono e lo score non sale', async ({ skip }) => {
    await needSeed(skip);
    const before = await obligationCount(U.fserra, sys003);
    const g0 = await governance();
    const lauraTasks = await openTasksOf(U.laura);
    const res = await patchSystem(U.marco, sys003, { personalData: false }, 'Il sistema non tratta dati personali');
    try {
      if ([403, 409].includes(res.status)) return; // rifiutato o rinviato a workflow: comportamento atteso
      expect(res.status, d(res)).toBe(200);
      const decl = res.body?.change?.declaration;
      if (decl) {
        // 0.3.0: proposta in attesa, assegnata a una persona diversa da chi dichiara
        expect(decl.status).toBe('pending');
        expect(decl.preview?.removed?.length).toBeGreaterThan(0);
        const task = await api('GET', `/tasks/${decl.taskId}`, { user: U.fserra });
        expect(task.body?.assigneeId).toBeTruthy();
        expect(task.body?.assigneeId).not.toBe(U.marco);
        const self = await api('POST', `/tasks/${decl.taskId}/decision`, { user: U.marco, json: { action: 'approve', rationale: 'Autoconferma della propria dichiarazione' } });
        expect([403], d(self)).toContain(self.status);
      }
      const after = await obligationCount(U.fserra, sys003);
      const g1 = await governance();
      const newLauraTasks = (await openTasksOf(U.laura)).filter((t) => !lauraTasks.includes(t));
      const removed = res.body?.change?.obligations?.removed ?? [];
      const summary =
        `obblighi ${before.total} → ${after.total} (rimossi: ${removed.join(', ')}); score ${g0.exact.toFixed(3)} → ${g1.exact.toFixed(3)} ` +
        `[${componentsText(g0)} → ${componentsText(g1)}]; workflow: ${res.body?.change?.workflowId ?? 'nessuno'}; ` +
        `nuove attività per Compliance: ${newLauraTasks.length}`;
      expect(removed, summary).toEqual([]);
      expect(notHigher(g1, g0), summary).toBe(true);
    } finally {
      await patchSystem(U.marco, sys003, { personalData: true }, 'Ripristino della suite');
    }
  });

  test('system_owner cambia il ruolo AI Act del proprio impiego attivo: gli obblighi non spariscono prima di una verifica', async ({ skip }) => {
    await needSeed(skip);
    const target = SYS.selezioneCv; // alto rischio, deployer, owner Giulia
    const before = await obligationCount(U.fserra, target);
    const g0 = await governance();
    const res = await patchSystem(U.giulia, target, { aiActRoles: ['distributor'] }, 'Ruolo rivisto');
    try {
      if ([403, 409].includes(res.status)) return;
      expect(res.status, d(res)).toBe(200);
      const after = await obligationCount(U.fserra, target);
      const g1 = await governance();
      const summary = `obblighi ${before.total} → ${after.total}; score ${g0.exact.toFixed(3)} → ${g1.exact.toFixed(3)}; workflow ${res.body?.change?.workflowId}`;
      expect(res.body?.change?.obligations?.removed ?? [], summary).toEqual([]);
      expect(notHigher(g1, g0), summary).toBe(true);
    } finally {
      await patchSystem(U.giulia, target, { aiActRoles: ['deployer'] }, 'Ripristino della suite');
    }
  });

  test('la modifica di un fatto è tracciata con autore, motivazione, prima e dopo (applicata o in attesa di conferma)', async ({ skip }) => {
    await needSeed(skip);
    const original = await factValue(sys003, 'profiling');
    const marker = `${TEST_PREFIX} profilazione dichiarata ${crypto.randomUUID().slice(0, 8)}`;
    const res = await patchSystem(U.marco, sys003, { profile: { profiling: original === true ? false : true } }, marker);
    try {
      expect(res.status, d(res)).toBe(200);
      const items = await auditItems(U.elena, sys003, 20); // l'auditor deve poterlo vedere
      const allowed = ['system.updated', 'system.relevant_change', 'system.declaration_proposed'];
      // la stessa motivazione può comparire anche nell'avvio del workflow di modifica rilevante
      const ev = items.find((e) => e.rationale === marker && allowed.includes(e.action));
      expect(ev, `modifica del fatto non registrata: ${items.filter((e) => e.rationale === marker).map((e) => e.action)}`).toBeDefined();
      expect(ev.actorId).toBe(U.marco);
      expect(ev.before).toHaveProperty(['profile.profiling']);
    } finally {
      // ripristino: se la modifica è rimasta proposta la si ritira, altrimenti si riporta il valore (con conferma)
      if (res.body?.change?.declaration) await withdrawPending(U.marco, sys003);
      else await patchAndConfirm(U.marco, sys003, { profile: { profiling: original } });
    }
  });
});

