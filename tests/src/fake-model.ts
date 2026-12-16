/**
 * Comando del modello finto (`tests/scripts/fake-anthropic.mjs`), per i test del Wizard con il modello (contratto 0.8.0).
 * L'istanza dedicata va avviata con ANTHROPIC_BASE_URL puntato al modello finto (vedi README). Senza `AGH_FAKE_MODEL_URL`
 * i test che ne hanno bisogno vengono saltati.
 */
export const FAKE_URL = process.env.AGH_FAKE_MODEL_URL?.replace(/\/+$/, '');

async function post(path: string, body: unknown = {}) {
  const r = await fetch(`${FAKE_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
export const fake = {
  reset: () => post('/__reset'),
  script: (responses: unknown[]) => post('/__script', { responses }),
  delay: (ms: number) => post('/__delay', { ms }),
  requests: async (): Promise<any[]> => (await (await fetch(`${FAKE_URL}/__requests`)).json()).requests,
};

export const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
export const toolTurn = (...uses: unknown[]) => ({ stop_reason: 'tool_use', content: uses });
export const textTurn = (text: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });

export function needFake(skip: (note?: string) => never): void {
  if (!FAKE_URL) skip('richiede il modello finto: AGH_FAKE_MODEL_URL e istanza avviata con ANTHROPIC_BASE_URL (README)');
}
