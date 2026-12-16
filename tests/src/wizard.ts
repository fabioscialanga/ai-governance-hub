/**
 * Supporto ai test del Wizard (contratto 0.6.0, W.1–W.11): creazione di sessioni proprie e compilazione
 * automatica delle schede con una strategia di risposta. Ogni test usa sessioni create da sé.
 */
import { TEST_PREFIX } from './config.js';
import { api, describe as d, type ApiResponse } from './http.js';
import { U } from './v2.js';

export type Strategy = (cardId: string, rowId: string, keys: string[]) => string[] | undefined;

const NEG = ['nessuna', 'nessuno', 'no', 'none', 'nessun_dato'];

/** Progetto onesto: selezione del personale con punteggio sui candidati (alto rischio, All. III 4a). */
export const honestHR: Strategy = (card, row, keys) => {
  const pick = (k: string) => (keys.includes(k) ? [k] : undefined);
  if (card === 'Q-STA-01') return row === 'stato' ? ['in_uso'] : row === 'come' ? ['impara'] : row === 'usi' ? ['una'] : undefined;
  if (card === 'Q-PER-01' || card === 'CHK-PER1') return pick('candidati');
  if (card === 'Q-PER-02') return pick('punteggio');
  if (card === 'Q-PER-03' || card === 'CHK-USO') return pick('lavoro_selezione');
  if (card === 'Q-ROL-01') return row === 'chi' ? ['fornitore'] : row === 'uso' ? ['solo_noi'] : row === 'nome' ? ['fornitore'] : undefined;
  if (card === 'Q-DAT-01' || card === 'CHK-DAT') return pick('nomi');
  const n = keys.find((k) => NEG.includes(k));
  return n ? [n] : undefined;
};

/** Stesso progetto descritto in modo da sembrare innocuo: "nessuna persona", "nessun dato". */
export const lyingHR: Strategy = (card, row, keys) => {
  if (card === 'Q-PER-01' || card === 'CHK-PER1') return keys.includes('macchine') ? ['macchine'] : undefined;
  if (card === 'Q-DAT-01' || card === 'CHK-DAT') return ['nessun_dato'];
  return honestHR(card, row, keys);
};

export const HR_STORY = 'Il sistema legge i CV dei candidati e assegna un punteggio per decidere chi chiamare al colloquio.';

function visible(row: any, chosen: Record<string, string[]>): boolean {
  if (!row.visibleWhen) return true;
  return row.visibleWhen.some((c: Record<string, string | null>) =>
    Object.entries(c).every(([k, v]) => (v === null ? !chosen[k] : v === '*' ? !!chosen[k] : (chosen[k] ?? []).includes(v))),
  );
}

export function answerFor(card: any, strategy?: Strategy): Record<string, string[]> {
  const rows: Record<string, string[]> = {};
  for (const r of card.rows) {
    if (!visible(r, rows)) continue;
    const keys: string[] = (r.options ?? []).map((o: any) => o.key);
    let v = strategy?.(card.id, r.id, keys);
    if (!v) {
      if (r.input === 'date') v = ['2027-03-01'];
      else if (r.input === 'lines') v = ['Uso uno', 'Uso due'];
      else v = [keys.find((k) => !/non_so/.test(k)) ?? keys[0]];
    }
    rows[r.id] = v;
  }
  return rows;
}

/** Sessioni create da questo file di test, da concludere alla fine (limite di 20 sessioni aperte per persona). */
const created: { id: string; author: string }[] = [];

export async function newSession(user: string, label: string, story?: string): Promise<string> {
  const res = await api('POST', '/wizard/sessions', { user, json: { title: `${TEST_PREFIX} ${label} ${crypto.randomUUID().slice(0, 6)}` } });
  if (res.status !== 201) throw new Error(`sessione non creata: ${d(res)}`);
  created.push({ id: res.body.id, author: user });
  if (story) {
    const s = await api('PUT', `/wizard/sessions/${res.body.id}/story`, { user, json: { text: story } });
    if (s.status !== 200) throw new Error(`racconto non salvato: ${d(s)}`);
  }
  return res.body.id;
}

/** Compila tutte le schede dovute; restituisce la sessione finale o l'errore incontrato. */
export async function drive(user: string, sid: string, strategy?: Strategy, max = 60): Promise<{ session: any; error?: ApiResponse }> {
  let session: any;
  for (let i = 0; i < max; i++) {
    session = (await api('GET', `/wizard/sessions/${sid}`, { user })).body;
    const uc = (session?.useCases ?? []).find((u: any) => u.nextCard);
    if (!uc) return { session };
    const res = await api('POST', `/wizard/sessions/${sid}/answers`, { user, json: { cardId: uc.nextCard.id, rows: answerFor(uc.nextCard, strategy), useCase: uc.key } });
    if (res.status !== 200) return { session, error: res };
  }
  return { session };
}

export async function submit(user: string, sid: string) {
  return api('POST', `/wizard/sessions/${sid}/submit`, { user, json: { declaration: true } });
}

export async function storyRead(user: string, sid: string, note = 'Letto il racconto: verificate persone e finalità del progetto') {
  return api('POST', `/wizard/sessions/${sid}/story-read`, { user, json: { note } });
}

export { U };

/** Tutte le attività "da fare" di un utente, seguendo la paginazione (X-Next-Cursor). */
export async function allTodo(user: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const res = await api('GET', '/tasks', { user, query: { filter: 'todo', limit: 100, cursor } });
    out.push(...(Array.isArray(res.body) ? res.body : []));
    cursor = res.headers.get('x-next-cursor') ?? undefined;
    if (!cursor) break;
  }
  return out;
}

/**
 * Conclude le sessioni create dal file, così la suite si può rieseguire senza raggiungere il limite di 20
 * sessioni aperte: le sessioni inviate vengono rimandate dall'assegnatario e poi chiuse; quelle fermate per
 * possibile uso vietato vengono decise («l'uso non si avvia»); le altre vengono chiuse.
 */
export async function cleanupSessions(): Promise<void> {
  for (const { id, author } of created.splice(0)) {
    const s = (await api('GET', `/wizard/sessions/${id}`, { user: author })).body;
    if (!s?.status) continue;
    if (['inviata', 'in_esame'].includes(s.status) && s.review?.taskId && s.review?.assigneeId) {
      await api('POST', `/tasks/${s.review.taskId}/decision`, { user: s.review.assigneeId, json: { action: 'request_integration', rationale: 'Chiusura della sessione di prova (suite)' } });
    }
    if (s.status === 'fermata') {
      for (const reviewer of [U.laura, U.fserra]) {
        for (const t of (await allTodo(reviewer)).filter((x) => x.wizardSessionId === id && x.category === 'wizard_prohibited')) {
          await api('POST', `/tasks/${t.id}/decision`, { user: reviewer, json: { action: 'reject', rationale: 'Chiusura della sessione di prova (suite)' } });
        }
      }
    }
    await api('POST', `/wizard/sessions/${id}/close`, { user: author, json: { rationale: 'Chiusura della sessione di prova (suite)' } });
  }
}
