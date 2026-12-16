/**
 * Upload delle evidenze: tipo non ammesso, dimensione eccessiva, nomi file con percorsi,
 * hash calcolato dal server, riferimenti di controllo di altri tenant.
 * Requisiti: contratto §Evidenze; SEC-05, SEC-22, SEC-24.
 */
import { describe, expect, test } from 'vitest';
import { config, TEST_PREFIX } from '../src/config.js';
import { api, describe as d } from '../src/http.js';
import { tenantAData, tenantBData, uploadTarget, writerA } from '../src/fixtures.js';
import { HOSTILE_FILES, minimalPdf, sha256Hex, TRAVERSAL_NAMES, uploadEvidence } from '../src/files.js';

const target = uploadTarget;

const NO_TARGET = 'nessun controllo nella compliance-chain del tenant A (seed mancante)';

describe('[contratto] upload valido', () => {
  test('PDF valido → 2xx, stato submitted, SHA-256 calcolato dal server sui byte caricati', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const content = minimalPdf();
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} evidenza valida`,
      filename: 'evidenza.pdf',
      content,
      contentType: 'application/pdf',
    });
    expect(res.status, d(res)).toBeGreaterThanOrEqual(200);
    expect(res.status, d(res)).toBeLessThan(300);
    const ev = res.body?.evidence ?? res.body;
    expect(ev?.status, d(res)).toBe('submitted');
    const hash = ev?.hash ?? ev?.sha256 ?? ev?.contentHash ?? ev?.fileHash;
    expect(typeof hash, `hash non presente nella risposta: ${d(res)}`).toBe('string');
    expect(String(hash).toLowerCase().replace(/^sha256:/, '')).toBe(sha256Hex(content));
    expect(ev?.version, `versione non presente nella risposta: ${d(res)}`).toBeDefined();
  });

  test('[SEC-24] l\'hash dichiarato dal client viene ignorato', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const content = minimalPdf();
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} hash falsificato`,
      filename: 'evidenza.pdf',
      content,
      contentType: 'application/pdf',
      extraFields: { hash: '0'.repeat(64), sha256: '0'.repeat(64), version: '99' },
    });
    if (res.status === 400) return; // campi extra rifiutati: corretto
    expect(res.status, d(res)).toBeLessThan(300);
    const ev = res.body?.evidence ?? res.body;
    const hash = String(ev?.hash ?? ev?.sha256 ?? ev?.contentHash ?? '');
    expect(hash).not.toBe('0'.repeat(64));
    expect(String(ev?.version)).not.toBe('99');
  });
});

describe('[SEC-22] tipi di file non ammessi', () => {
  for (const [label, file] of Object.entries(HOSTILE_FILES)) {
    test(`${label} (${file.filename}, ${file.contentType}) → 400 o 415`, async ({ skip }) => {
      const tg = await target();
      if (!tg) skip(NO_TARGET);
      const res = await uploadEvidence(await writerA(), tg!.systemId, {
        controlId: tg!.controlId,
        title: `${TEST_PREFIX} file ostile ${label}`,
        filename: file.filename,
        content: file.content,
        contentType: file.contentType,
      });
      expect([400, 415, 422], d(res)).toContain(res.status);
    });
  }
});

describe('[SEC-22] dimensione eccessiva', () => {
  test(`file di ${config.maxUploadBytes + 1} byte (limite AGH_MAX_UPLOAD_BYTES + 1) → 413`, async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const head = minimalPdf();
    const big = new Uint8Array(config.maxUploadBytes + 1);
    big.set(head, 0);
    big.fill(0x20, head.length);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} file troppo grande`,
      filename: 'grande.pdf',
      content: big,
      contentType: 'application/pdf',
    }).catch((err: Error) => ({ status: -1, text: err.message, body: undefined, headers: new Headers(), method: 'POST', path: 'upload' }));
    // Una connessione chiusa dal server durante l'invio (-1) è accettabile quanto un 413.
    expect([413, 400, -1], d(res as any)).toContain(res.status);
  });

  test('file vuoto → 400', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} file vuoto`,
      filename: 'vuoto.pdf',
      content: new Uint8Array(0),
      contentType: 'application/pdf',
    });
    expect([400, 415, 422], d(res)).toContain(res.status);
  });
});

describe('[SEC-22] nomi file con percorsi relativi o caratteri pericolosi', () => {
  for (const name of TRAVERSAL_NAMES) {
    test(`nome "${JSON.stringify(name)}" → rifiutato, oppure salvato con nome normalizzato`, async ({ skip }) => {
      const tg = await target();
      if (!tg) skip(NO_TARGET);
      const res = await uploadEvidence(await writerA(), tg!.systemId, {
        controlId: tg!.controlId,
        title: `${TEST_PREFIX} traversal`,
        filename: name,
        content: minimalPdf(),
        contentType: 'application/pdf',
      });
      if (res.status >= 400) {
        expect([400, 415, 422], d(res)).toContain(res.status);
        return;
      }
      const ev = res.body?.evidence ?? res.body;
      const stored = String(ev?.originalFilename ?? ev?.fileName ?? ev?.filename ?? ev?.originalName ?? ev?.name ?? '');
      expect(stored, `nome restituito non normalizzato: ${d(res)}`).not.toMatch(/(\.\.|[\\/]|\u0000|‮)/i);
      expect(res.text, 'la risposta espone percorsi del server').not.toMatch(/([A-Za-z]:\\|\/var\/|\/home\/|\/tmp\/|\/app\/)/);
    });
  }
});

describe('[contratto + SEC-05] campi obbligatori e riferimenti', () => {
  test('senza controlId → 400', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      title: `${TEST_PREFIX} senza controllo`,
      filename: 'a.pdf',
      content: minimalPdf(),
      contentType: 'application/pdf',
    });
    expect(res.status, d(res)).toBe(400);
  });

  test('senza title → 400', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      filename: 'a.pdf',
      content: minimalPdf(),
      contentType: 'application/pdf',
    });
    expect(res.status, d(res)).toBe(400);
  });

  test('senza file → 400', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const form = new FormData();
    form.append('controlId', tg!.controlId);
    form.append('title', `${TEST_PREFIX} senza file`);
    const res = await api('POST', `/systems/${tg!.systemId}/evidence`, { user: await writerA(), form });
    expect([400, 406, 415], d(res)).toContain(res.status);
  });

  test('due file nella stessa richiesta → 400 (un file per evidenza)', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const form = new FormData();
    form.append('controlId', tg!.controlId);
    form.append('title', `${TEST_PREFIX} due file`);
    form.append('file', new Blob([minimalPdf() as BlobPart], { type: 'application/pdf' }), 'uno.pdf');
    form.append('file', new Blob([minimalPdf() as BlobPart], { type: 'application/pdf' }), 'due.pdf');
    const res = await api('POST', `/systems/${tg!.systemId}/evidence`, { user: await writerA(), form });
    expect([400, 413], d(res)).toContain(res.status);
  });

  test('controlId di un altro tenant su un sistema proprio → 400 o 404', async ({ skip }) => {
    const tg = await target();
    const foreignCtl = (await tenantBData()).controls[0];
    if (!tg || !foreignCtl) skip('controlli non disponibili in entrambi i tenant');
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: foreignCtl!.id,
      title: `${TEST_PREFIX} controllo di altro tenant`,
      filename: 'a.pdf',
      content: minimalPdf(),
      contentType: 'application/pdf',
    });
    expect([400, 404, 422], d(res)).toContain(res.status);
  });

  test('controlId di un altro sistema dello stesso tenant → 400', async ({ skip }) => {
    const a = await tenantAData();
    const first = a.controls[0];
    const other = a.controls.find((c) => first && c.systemId !== first.systemId && !a.controls.some((x) => x.systemId === first.systemId && x.id === c.id));
    if (!first || !other) skip('servono controlli su almeno due sistemi distinti del tenant A');
    const res = await uploadEvidence(await writerA(), first!.systemId, {
      controlId: other!.id,
      title: `${TEST_PREFIX} controllo di altro sistema`,
      filename: 'a.pdf',
      content: minimalPdf(),
      contentType: 'application/pdf',
    });
    expect([400, 404, 422], d(res)).toContain(res.status);
  });
});

describe('[SEC-22] contenuti ingannevoli (revisione del codice: controllo solo sull\'inizio del file)', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  const PK = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

  test('"ZIP" non valido che contiene solo le stringhe attese di un DOCX → 415', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} falso docx`,
      filename: 'falso.docx',
      content: concat(PK, enc('[Content_Types].xml word/document.xml <html><script>alert(1)</script></html>')),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect([400, 415], d(res)).toContain(res.status);
  });

  test('documento Office con macro (vbaProject.bin) → 415', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} docm`,
      filename: 'contratto.docx',
      content: concat(PK, enc('[Content_Types].xml word/document.xml word/vbaProject.bin '), new Uint8Array(512)),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect([400, 415], d(res)).toContain(res.status);
  });

  test('testo con markup dopo i primi 2 KB: rifiutato, oppure servito come text/plain in allegato con nosniff', async ({ skip }) => {
    const tg = await target();
    if (!tg) skip(NO_TARGET);
    const content = enc('Verbale di riunione.\n'.repeat(150) + '<html><body><script>alert(document.domain)</script></body></html>\n');
    const res = await uploadEvidence(await writerA(), tg!.systemId, {
      controlId: tg!.controlId,
      title: `${TEST_PREFIX} testo con markup in coda`,
      filename: 'verbale.html',
      content,
      contentType: 'text/html',
    });
    if (res.status === 415 || res.status === 400) return;
    expect(res.status, d(res)).toBe(201);
    expect(res.body?.mimeType).toBe('text/plain');
    const file = await fetch(`${(await import('../src/config.js')).config.baseUrl}/evidence/${res.body.id}/file`, {
      headers: { 'x-demo-user': await writerA() },
    });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type') ?? '').toMatch(/^text\/plain/);
    expect(file.headers.get('content-disposition') ?? '').toMatch(/^attachment/);
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(file.headers.get('content-disposition') ?? '', 'estensione .html conservata nel nome scaricato').not.toMatch(/\.html?"?$/i);
  });
});
