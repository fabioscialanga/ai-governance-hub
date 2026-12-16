/**
 * Modello finto per i test di sicurezza del Wizard con il modello (contratto 0.8.0), a scatola nera.
 * L'SDK ufficiale legge ANTHROPIC_BASE_URL: avviando l'istanza dedicata con
 *   ANTHROPIC_BASE_URL=http://127.0.0.1:3199  ANTHROPIC_API_KEY=sk-ant-fake-sec-test
 * le chiamate del server arrivano qui. Nessuna chiamata a servizi esterni.
 *
 *   POST /v1/messages        risposta: la prossima della coda (o una risposta di testo predefinita); registra la richiesta
 *   POST /__script           { responses: [...] } accoda risposte (contenuto e stop_reason in formato Messages API)
 *   POST /__reset            svuota coda e registro
 *   GET  /__requests         richieste ricevute (corpo + intestazioni, senza la chiave)
 *   POST /__delay            { ms } ritardo per le risposte successive (prove di concorrenza)
 *
 * Uso: node tests/scripts/fake-anthropic.mjs [porta]
 */
import http from 'node:http';

const port = Number(process.argv[2] ?? 3199);
let queue = [];
let requests = [];
let delayMs = 0;

const defaultResponse = () => ({ content: [{ type: 'text', text: 'Ho letto. Continuiamo con le domande.' }], stop_reason: 'end_turn' });

function read(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const server = http.createServer(async (req, res) => {
  const body = await read(req);
  const send = (status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_fake_${requests.length}` });
    res.end(JSON.stringify(obj));
  };
  const url = req.url ?? '';
  if (url.startsWith('/__script')) {
    queue.push(...(JSON.parse(body || '{}').responses ?? []));
    return send(200, { queued: queue.length });
  }
  if (url.startsWith('/__reset')) {
    queue = [];
    requests = [];
    delayMs = 0;
    return send(200, { ok: true });
  }
  if (url.startsWith('/__delay')) {
    delayMs = Number(JSON.parse(body || '{}').ms ?? 0);
    return send(200, { delayMs });
  }
  if (url.startsWith('/__requests')) return send(200, { requests });
  if (url.startsWith('/v1/messages')) {
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      /* corpo non JSON */
    }
    const headers = { ...req.headers };
    const hadKey = typeof headers['x-api-key'] === 'string' && headers['x-api-key'].length > 0;
    delete headers['x-api-key'];
    delete headers.authorization;
    requests.push({ at: new Date().toISOString(), url, headers, hadKey, body: parsed });
    const next = queue.shift() ?? defaultResponse();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (next.httpStatus) return send(next.httpStatus, next.error ?? { type: 'error', error: { type: 'api_error', message: 'fake' } });
    return send(200, {
      id: `msg_fake_${requests.length}`,
      type: 'message',
      role: 'assistant',
      model: next.model ?? parsed?.model ?? 'claude-opus-5-5',
      content: next.content,
      stop_reason: next.stop_reason ?? 'end_turn',
      stop_sequence: null,
      usage: next.usage ?? { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
  }
  send(404, { type: 'error', error: { type: 'not_found_error', message: 'fake' } });
});
server.listen(port, '127.0.0.1', () => console.log(`modello finto su http://127.0.0.1:${port}`));
