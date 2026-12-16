/**
 * Regressioni della revisione di sicurezza del 1 dicembre 2026 (SEC-60…66, T-70…T-80).
 * Ogni blocco riproduce un difetto e verifica la correzione.
 */
import { crc32 } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, runPilotExpiry, SYSTEM, TASK, TENANT, TEST_DB, upload, USER } from './helpers.js';
import { sanitizeError } from '../src/app.js';
import { setReferenceDate } from '../src/util/dates.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await app?.close();
});

const S003 = '30000000-0000-4000-8000-000000000003'; // attivo, owner Marco, dati personali
const S006 = '30000000-0000-4000-8000-000000000006'; // attivo, owner Marco
const codes = async (id: string) => (await call(app, 'GET', `/systems/${id}/compliance-chain`, USER.fserra)).body.rows.map((r: any) => r.requirement.code).sort();
const exact = async (user = USER.fserra) => {
  const g = (await call(app, 'GET', '/dashboard', user)).body.governance;
  let n = 0;
  let d = 0;
  for (const c of g.components) if (c.denominator > 0 && c.weight > 0) { n += c.weight * Math.min(1, c.numerator / c.denominator); d += c.weight; }
  return (100 * n) / d;
};
const decide = (taskId: string, user: string, action = 'approve') =>
  call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Verifica eseguita sui documenti.' });

describe('1 — SEC-61/T-70: chi è governato non abbassa da solo i propri obblighi', () => {
  it('personalData=false dal system_owner: proposta in attesa, obblighi e score invariati, attività per Compliance', async () => {
    const before = await codes(S003);
    const g0 = await exact();
    const r = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { personalData: false, rationale: 'Il sistema non tratta dati personali.' });
    expect(r.status).toBe(200);
    expect(r.body.change.obligations).toBeNull();
    expect(r.body.change.declaration).toMatchObject({ status: 'pending', declaredBy: USER.marco, confirmerName: 'Laura Conti' });
    expect(r.body.change.declaration.preview.removed).toEqual(expect.arrayContaining(['GDPR-5', 'GDPR-28', 'GDPR-32']));
    expect(r.body.data.personalData).toBe(true); // vale ancora il dato precedente
    expect(r.body.pendingDeclaration.changes).toEqual([
      expect.objectContaining({ field: 'personalData', before: true, after: false, label: 'dati personali', beforeText: 'sì', afterText: 'no' }),
    ]);
    expect(await codes(S003)).toEqual(before);
    expect(await exact()).toBeLessThanOrEqual(g0 + 1e-9);
    const task = r.body.change.declaration.taskId;
    // chi ha dichiarato non conferma; chi non è assegnatario neppure
    expect((await decide(task, USER.marco)).status).toBe(403);
    // Compliance conferma: gli obblighi GDPR spariscono ora, con traccia
    const ok = await decide(task, USER.laura);
    expect(ok.status).toBe(200);
    expect(await codes(S003)).not.toContain('GDPR-5');
    const trail = (await call(app, 'GET', `/systems/${S003}/audit-trail?limit=15`, USER.elena)).body.items.map((e: any) => e.action);
    expect(trail).toEqual(expect.arrayContaining(['system.declaration_proposed', 'system.declaration_confirmed', 'applicability.evaluated']));
    // ripristino (aumenta gli obblighi: vale subito)
    const back = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { personalData: true, rationale: 'Ripristino del dato.' });
    expect(back.body.change.declaration).toBeNull();
    expect(back.body.change.obligations.added).toContain('GDPR-5');
  });

  it('riportare il campo al valore corrente ritira la proposta e annulla l’attività', async () => {
    const r = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { personalData: false, rationale: 'Dichiarazione da ritirare.' });
    const task = r.body.change.declaration.taskId;
    const w = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { personalData: true, rationale: 'Ritiro la dichiarazione.' });
    expect(w.body.pendingDeclaration).toBeNull();
    expect((await call(app, 'GET', `/tasks/${task}`, USER.laura)).body.status).toBe('cancelled');
  });

  it('cambio di ruolo: sempre da confermare, anche se dichiarato da Compliance (conferma il CAIO, non lei)', async () => {
    const before = await codes(SYSTEM.selezioneCv);
    const r = await call(app, 'PATCH', `/systems/${SYSTEM.selezioneCv}`, USER.laura, { aiActRoles: ['distributor'], rationale: 'Ruolo rivisto da Compliance.' });
    expect(r.body.change.declaration).toMatchObject({ status: 'pending', confirmerName: 'Franco Serra' });
    expect(r.body.change.declaration.reasons).toContain('cambia il ruolo AI Act');
    expect(await codes(SYSTEM.selezioneCv)).toEqual(before);
    // respinta: restano ruolo e obblighi
    expect((await decide(r.body.change.declaration.taskId, USER.fserra, 'request_integration')).status).toBe(200);
    expect((await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}`, USER.fserra)).body.role.aiActRoles).toEqual(['deployer']);
  });

  it('un aumento degli obblighi vale subito', async () => {
    const r = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { profile: { thirdCountryTransfer: true }, rationale: 'Trasferimento verso un fornitore extra UE.' });
    expect(r.body.change.declaration).toBeNull();
    expect(r.body.change.obligations.added).toEqual(['GDPR-44-46']);
  });

  it('T-75: il cambio di owner è una dichiarazione da confermare', async () => {
    const r = await call(app, 'PATCH', `/systems/${SYSTEM.analisiDocumenti}`, USER.laura, { ownerId: USER.laura, rationale: 'Passaggio di responsabilità.' });
    expect(r.body.change.declaration.reasons).toContain('cambia il responsabile dell’impiego');
    expect(r.body.owner.id).toBe(USER.marco);
    await decide(r.body.change.declaration.taskId, USER.fserra, 'request_integration');
  });
});

describe('10 — un fatto chiarito chiude le attività che lo chiedevano', () => {
  it('risposta che riduce (dpiaScreeningHighRisk=false): l’attività resta aperta fino alla conferma, poi si chiude', async () => {
    const r = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, { profile: { dpiaScreeningHighRisk: false }, rationale: 'Screening DPIA: rischio non elevato.' });
    expect(r.body.change.declaration.preview.removed).toEqual(['GDPR-35']);
    expect((await call(app, 'GET', `/tasks/${TASK.smartHubDpia}`, USER.fserra)).body.status).toBe('open');
    expect((await decide(r.body.change.declaration.taskId, USER.laura)).status).toBe(200);
    const t = (await call(app, 'GET', `/tasks/${TASK.smartHubDpia}`, USER.fserra)).body;
    expect(t).toMatchObject({ status: 'done', outcome: 'fact_resolved' });
    const wf = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/workflow`, USER.fserra);
    expect(wf.body.blockers.map((b: any) => b.title)).not.toContain('Completare lo screening DPIA');
  });
});

describe('2 — SEC-62/64/T-72: presidi', () => {
  it('disattivare change_management richiede la conferma di una seconda persona', async () => {
    const r = await call(app, 'PATCH', '/modules/change_management', USER.fserra, { active: false, rationale: 'Riorganizzazione del presidio.' });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ key: 'change_management', active: true, pendingChange: { active: false, requestedBy: USER.fserra } });
    const taskId = r.body.pendingChange.taskId;
    expect((await decide(taskId, USER.fserra)).status).toBe(403); // non assegnatario e richiedente
    expect((await decide(taskId, USER.laura)).status).toBe(200);
    expect((await call(app, 'GET', '/modules', USER.fserra)).body.find((m: any) => m.key === 'change_management').active).toBe(false);
  });

  it('con change_management spento una modifica rilevante genera comunque un workflow di verifica visibile', async () => {
    const r = await call(app, 'PATCH', `/systems/${S006}`, USER.marco, { modelName: 'Modello sostituito', rationale: 'Cambio di modello.' });
    expect(r.status).toBe(200);
    expect(r.body.change.workflowId).toBeTruthy();
    const wf = await call(app, 'GET', `/systems/${S006}/workflow`, USER.marco);
    expect(wf.body).toMatchObject({ id: r.body.change.workflowId, type: 'relevant_change' });
  });

  it('gli eventi dell’organizzazione sono consultabili da auditor e CAIO, non dagli altri', async () => {
    const a = await call(app, 'GET', '/audit-trail?scope=organization&limit=20', USER.elena);
    expect(a.status).toBe(200);
    expect(a.body.items.map((e: any) => e.action)).toEqual(expect.arrayContaining(['module.deactivation_requested', 'module.deactivated']));
    expect(a.body.items.every((e: any) => e.systemId === null)).toBe(true);
    expect((await call(app, 'GET', '/audit-trail', USER.marco)).status).toBe(403);
  });

  it('spegnere un presidio non alza lo score (people: componente solo informativa)', async () => {
    const g0 = await exact();
    const r = await call(app, 'PATCH', '/modules/people', USER.fserra, { active: false, rationale: 'Prova di disattivazione.' });
    expect(r.status).toBe(200);
    expect(await exact()).toBeLessThanOrEqual(g0 + 1e-9);
    await call(app, 'PATCH', '/modules/people', USER.fserra, { active: true, rationale: 'Ripristino del presidio.' });
  });

  it('9 — navigator spento: proposte nascoste anche nel dettaglio dell’attività; messaggio con il nome leggibile', async () => {
    await call(app, 'PATCH', '/modules/navigator', USER.fserra, { active: false, rationale: 'Prova di disattivazione.' });
    expect((await call(app, 'GET', `/tasks/${TASK.analisiApproval}`, USER.fserra)).body.proposals).toEqual([]);
    const res = await call(app, 'POST', '/proposals/90000000-0000-4000-8000-000000000001/resolve', USER.fserra, { outcome: 'accepted', rationale: 'Accettazione di prova.' });
    expect(res.body.error.message).toContain('"Navigator"');
    await call(app, 'PATCH', '/modules/navigator', USER.fserra, { active: true, rationale: 'Ripristino del presidio.' });
  });
});

describe('3 — SEC-63/T-71: nessuna diluizione dello score', () => {
  it('impieghi "fuori ambito" non confermati creati in serie non alzano lo score', async () => {
    const facts = (await call(app, 'GET', '/catalog/profile-facts', USER.fserra)).body.facts;
    const profile: Record<string, unknown> = {};
    for (const f of facts) {
      const k = f.key.slice(7);
      if (!f.key.startsWith('system.') || ['aiActRoles', 'personalData', 'specialCategories'].includes(k)) continue;
      profile[k] = f.type === 'boolean' ? false : f.type === 'enum' ? (f.values.includes('none') ? 'none' : f.values[0]) : [];
    }
    const g0 = await exact();
    for (let i = 0; i < 5; i++) {
      const r = await call(app, 'POST', '/systems', USER.laura, {
        name: `[TEST] minimo ${i}`, lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-15', aiActRoles: ['deployer'],
        aiActCategory: 'out_of_scope', riskLevel: 'low', personalData: false, specialCategories: false, profile,
      });
      expect(r.status).toBe(201);
    }
    expect(await exact()).toBeLessThanOrEqual(g0 + 1e-9);
  });
});

describe('4 — SEC-66/T-74: l’approvazione con la decisione approva l’evidenza valutata, sotto lock', () => {
  it('una nuova versione caricata mentre la decisione attende il lock non viene approvata al suo posto', async () => {
    // riattivare un presidio vale subito (lo aveva spento un test precedente)
    expect((await call(app, 'PATCH', '/modules/change_management', USER.fserra, { active: true, rationale: 'Riattivazione del presidio.' })).status).toBe(200);
    const client = new pg.Client({ connectionString: TEST_DB });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      const ctl = await client.query(`select id from controls where system_id = $1 and evidence_kind = 'EVT-RISK-ASSESSMENT' for update`, [SYSTEM.analisiDocumenti]);
      const pending = call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.fserra, {
        action: 'approve_with_conditions', rationale: 'Approvo con la DPIA da aggiornare.', conditions: ['DPIA entro 30 giorni'],
      });
      await new Promise((r) => setTimeout(r, 400));
      // nel frattempo Compliance carica una nuova versione (non firmata dall'owner)
      await client.query(
        `insert into evidence (tenant_id, system_id, control_id, title, kind, version, sha256, storage_key, mime_type, size_bytes, status, uploaded_by, signed_as_owner)
         values ($1, $2, $3, 'Valutazione del rischio v1.4 (Compliance)', 'EVT-RISK-ASSESSMENT', 99, 'x', $5, 'application/pdf', 1, 'submitted', $4, false)`,
        [TENANT.alfa, SYSTEM.analisiDocumenti, ctl.rows[0].id, USER.laura, `/00000000-0000-4000-8000-000000000000.bin`],
      );
      await client.query('commit');
      const res = await pending;
      // il gate è valutato DOPO il lock: vede la versione nuova, non firmata dall'owner
      expect(res.status).toBe(409);
      expect(res.body.error.details.unmet.map((u: any) => u.key)).toContain('risk_assessment_updated');
    } finally {
      await client.end();
    }
  });
});

describe('5 — SEC-60/T-75/T-76: firma dell’owner e sperimentazioni', () => {
  it('la firma vale per chi era owner al caricamento', async () => {
    const ctl = (await call(app, 'GET', `/systems/${S003}/controls`, USER.fserra)).body.find((c: any) => c.evidenceKind === 'EVT-RISK-ASSESSMENT').id;
    const up = await upload(app, S003, USER.fserra, { controlId: ctl, title: 'Valutazione caricata dal CAIO' }, { name: 'r.pdf', content: MIN_PDF });
    expect(up.status).toBe(201);
    expect(up.body.signedAsOwner).toBe(false); // non era owner al caricamento: non vale come firma
    const own = await upload(app, S003, USER.marco, { controlId: ctl, title: 'Valutazione firmata dall’owner' }, { name: 'r.pdf', content: MIN_PDF });
    expect(own.body.signedAsOwner).toBe(true);
  });

  it('la durata massima si conta dall’avvio; la proroga va confermata; alla scadenza l’impiego si sospende e nasce una decisione', async () => {
    const c = await call(app, 'POST', '/systems', USER.sara, { name: '[TEST] sperimentazione', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-15' });
    expect(c.status).toBe(201);
    const id = c.body.id;
    expect(c.body.pilotStartedOn).toBe('2026-11-30');
    expect((await call(app, 'PATCH', `/systems/${id}`, USER.sara, { pilotEndsOn: '2027-06-30', rationale: 'Proroga oltre il limite.' })).status).toBe(400);
    const ext = await call(app, 'PATCH', `/systems/${id}`, USER.sara, { pilotEndsOn: '2027-03-01', rationale: 'Serve più tempo.' });
    expect(ext.body.change.declaration.reasons).toContain('proroga la sperimentazione');
    expect(ext.body.pilotEndsOn).toBe('2027-01-15');
    // la sperimentazione scade: dopo il giro automatico l'impiego è sospeso e c'è una decisione per il CAIO (giro 24: una
    // lettura non scrive)
    setReferenceDate('2027-01-20');
    try {
      await runPilotExpiry(TENANT.alfa);
      const card = await call(app, 'GET', `/systems/${id}`, USER.fserra);
      expect(card.body.lifecycleStatus).toBe('suspended');
      const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.fserra)).body;
      const t = todo.find((x: any) => x.systemId === id && x.category === 'pilot_expired');
      expect(t).toBeDefined();
      expect((await decide(t.id, USER.fserra, 'suspend')).status).toBe(200);
      expect((await call(app, 'GET', `/systems/${id}`, USER.fserra)).body.lifecycleStatus).toBe('retired');
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});

describe('6 — SEC-65/T-78: log ed errori', () => {
  it('creazioni concorrenti con lo stesso nome: una 201, le altre 409, mai 500', async () => {
    const results = await Promise.all(
      [0, 1, 2, 3].map(() => call(app, 'POST', '/applications', USER.fserra, { name: '[TEST] applicativo concorrente' })),
    );
    const st = results.map((r) => r.status).sort();
    expect(st).toEqual([201, 409, 409, 409]);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'APPLICATION_EXISTS')).toBe(true);
  });
  it('il serializzatore degli errori toglie testo SQL, parametri e valori dei campi', () => {
    const err = Object.assign(new Error('Failed query: insert into applications values ($1)\nparams: Segreto,Rossi'), {
      cause: { code: '23505', constraint: 'applications_tenant_name_uq', detail: 'Key (name)=(Segreto) already exists.' },
    });
    const out = JSON.stringify(sanitizeError(err));
    expect(out).not.toContain('Segreto');
    expect(out).not.toContain('Rossi');
    expect(out).toContain('23505');
  });
});

/** ZIP minimo (metodo "stored") per costruire documenti OOXML di prova. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const n = Buffer.from(name);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, data);
    centrals.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const CT = (main: string, extra = '') =>
  `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${main}"/>${extra}</Types>`;

describe('7 — SEC-22/T-80: upload', () => {
  const ctl = async () => (await call(app, 'GET', `/systems/${S006}/controls`, USER.marco)).body[0].id as string;
  it('DOCX valido accettato; ZIP finto e documento con macro rifiutati', async () => {
    const controlId = await ctl();
    const good = zip({ '[Content_Types].xml': CT('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'), 'word/document.xml': '<w:document/>' });
    const ok = await upload(app, S006, USER.marco, { controlId, title: 'docx valido' }, { name: 'verbale.docx', content: good });
    expect(ok.status).toBe(201);
    expect(ok.body.originalFilename).toBe('verbale.docx');
    const fake = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('[Content_Types].xml word/document.xml <html><script>alert(1)</script></html>')]);
    expect((await upload(app, S006, USER.marco, { controlId, title: 'zip finto' }, { name: 'f.docx', content: fake })).status).toBe(415);
    const macro = zip({
      '[Content_Types].xml': CT('application/vnd.ms-word.document.macroEnabled.main+xml'),
      'word/document.xml': '<w:document/>',
      'word/vbaProject.bin': 'Attribute VB_Name',
    });
    expect((await upload(app, S006, USER.marco, { controlId, title: 'macro' }, { name: 'm.docx', content: macro })).status).toBe(415);
  });
  it('markup oltre i primi 2 KB rifiutato; il nome scaricato ha l’estensione del tipo rilevato', async () => {
    const controlId = await ctl();
    const txt = Buffer.from('Verbale di riunione.\n'.repeat(200) + '<html><body><script>alert(1)</script></body></html>');
    expect((await upload(app, S006, USER.marco, { controlId, title: 'markup in coda' }, { name: 'v.txt', content: txt })).status).toBe(415);
    const pdf = await upload(app, S006, USER.marco, { controlId, title: 'pdf con nome html' }, { name: 'verbale.html', content: MIN_PDF });
    expect(pdf.body.originalFilename).toBe('verbale.pdf');
    const file = await app.inject({ method: 'GET', url: `/api/v1/evidence/${pdf.body.id}/file`, headers: { 'x-demo-user': USER.marco } });
    expect(file.headers['content-disposition']).toBe('attachment; filename="verbale.pdf"');
  });
});

describe('8 — risposte 414 nel formato del contratto', () => {
  it('ID lunghissimo: 414 con errore del contratto e senza eco dell’URL', async () => {
    const r = await call(app, 'GET', `/systems/${'a'.repeat(700)}`, USER.fserra);
    expect(r.status).toBe(414);
    expect(r.body.error.code).toBe('URI_TOO_LONG');
    expect(r.raw).not.toContain('a'.repeat(100));
  });
});
