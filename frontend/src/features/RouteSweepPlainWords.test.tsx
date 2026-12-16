import { describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import appSource from '../App.tsx?raw';
import { renderApp } from '../test/render';
import { expectPlain, visibleText } from '../test/plainWords';
import { server } from '../mocks/server';
import { SYS, TASK, U } from '../mocks/data';
import { INC, incDb } from '../mocks/incidents';
import { ASM, DSP, VEN } from '../mocks/vendors';
import { PT } from '../mocks/oversight';
import { AU } from '../mocks/audit';
import { BRD } from '../mocks/board';
import { SH } from '../mocks/shadow';
import { INI } from '../mocks/initiatives';
import { SCH_ID } from '../mocks/people';
import { COMING_SOON_ITEMS } from '../routes';
import { RETIRED } from '../lib/glossary';

/**
 * Prova generata dall'elenco delle rotte del router (App.tsx): ogni pagina si apre come CAIO e come persona non
 * esperta; deve avere l'intestazione comune, parole semplici, e dire che cosa fare anche con il server in errore, senza
 * rete o con elenchi vuoti. Le rotte con parametri si aprono con un id esistente e con uno inesistente.
 * Una pagina nuova entra qui da sola; una rotta con parametri nuova fa fallire il test finché non ha il suo id.
 */

/** Fuori dalla cornice (prima dell'accesso), rinvii e pagina «non trovata»: hanno un'altra struttura. */
const OUTSIDE = new Set(['accedi', 'password/dimenticata', 'password/cambia', 'password/imposta/:token', 'audit', '*']);

/**
 * Eccezione motivata all'intestazione comune (`header.sh`): la casa del Wizard è un percorso guidato con la sua
 * apertura (racconto) e la riga «chi deve fare che cosa» sua; campione e assistente usano l'intestazione comune.
 * Le pagine del Wizard con un id si provano in features/wizard/WizardPlainWords.test.tsx.
 */
const HEADER_EXCEPTIONS = new Set(['/wizard']);

const routes = [...appSource.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]).filter((p) => !OUTSIDE.has(p));
const staticPaths = ['/', ...routes.filter((p) => !p.includes(':')).map((p) => `/${p}`), ...COMING_SOON_ITEMS.map((i) => i.to)];

const MISSING = '00000000-0000-4000-8000-00000000dead';
/** Un id esistente nei mock per ogni rotta con parametri (null = rotta del Wizard, provata nei test del Wizard). */
const paramPaths: Record<string, (() => string) | null> = {
  'attivita/:taskId': () => `/attivita/${TASK.classification}`,
  'sistemi/:systemId': () => `/sistemi/${SYS.supportoClienti}`,
  'wizard/campione/:sessionId': null,
  'wizard/:sessionId': null,
  'wizard/:sessionId/esame': null,
  'incidenti/:incidentId': () => `/incidenti/${INC.supporto}`,
  'azioni/:actionId': () => `/azioni/${[...incDb.actions.values()].find((a) => a.tenantId === incDb.incidents.get(INC.supporto)!.tenantId)!.id}`,
  'fornitori/apri/:kind/:id': () => `/fornitori/apri/verifica/${ASM.smarthub}`,
  'fornitori/:vendorId': () => `/fornitori/${VEN.altavela}`,
  'fornitori/:vendorId/verifiche/:assessmentId': () => `/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`,
  'fornitori/:vendorId/contestazioni/:disputeId': () => `/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`,
  'fornitori/:vendorId/rinnovo': () => `/fornitori/${VEN.altavela}/rinnovo`,
  'sorveglianza/punti/:pointId': () => `/sorveglianza/punti/${PT.cv01}`,
  'sorveglianza/punti/:pointId/approvazione': () => `/sorveglianza/punti/${PT.cv01}/approvazione`,
  'verifiche/piano/:planId': () => `/verifiche/piano/${AU.plan2027}`,
  'verifiche/incarichi/:engagementId': () => `/verifiche/incarichi/${AU.engCv}`,
  'verifiche/rilievi/:findingId': () => `/verifiche/rilievi/${AU.findingNc}`,
  'board/report/:reportId': () => `/board/report/${BRD.q4}`,
  'shadow-ai/casi/:caseId': () => `/shadow-ai/casi/${SH.sa1}`,
  'iniziative/:id': () => `/iniziative/${INI.pratiche}`,
  'persone/scheda/:collectionId': () => `/persone/scheda/${SCH_ID}`,
};
const paramRoutes = routes.filter((p) => p.includes(':'));
/** Sostituisce l'ultimo id del percorso con uno inesistente. */
const missingOf = (path: string) => path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}(?!.*[0-9a-f]{8}-)/, MISSING);

const people: [string, string][] = [
  ['CAIO', U.franco],
  ['responsabile d’impiego', U.rinaldi],
];

/** La pagina ha finito di caricare: titolo presente, niente scheletri né «Sto leggendo…». */
async function settled() {
  await waitFor(
    () => {
      expect(document.querySelector('h1')).not.toBeNull();
      expect(document.querySelector('.skeleton')).toBeNull();
      expect(document.body.textContent).not.toMatch(/Sto leggendo|Sto controllando che cosa serve|Sto guardando/);
    },
    { timeout: 8000 },
  );
  await new Promise((r) => setTimeout(r, 50));
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull(), { timeout: 4000 });
}

/** Ciò che resta valido anche con il server in errore: l'accesso, chi sono, quali presidi. */
const KEEP = /\/api\/v1\/(auth\/|demo-users|me$|modules|tenant)/;

/** Mai codici d'errore tecnici a schermo; sempre una via d'uscita (un pulsante o un collegamento nel contenuto). */
function expectClearFailure() {
  const text = visibleText();
  expect(text).not.toMatch(/\b(500|502|503)\b(?! caratteri)|INTERNAL|Internal Server Error|Failed to fetch|TypeError|undefined|NaN|\[object Object\]/);
  const main = document.querySelector('main') ?? document.body;
  expect(main.querySelectorAll('button, a[href]').length, 'nessuna via d’uscita').toBeGreaterThan(0);
  expect((main.textContent ?? '').trim().length, 'pagina bianca').toBeGreaterThan(30);
}

describe('Tutte le pagine del router', () => {
  it('l’elenco delle rotte si legge dal router e ogni rotta con parametri ha un id di prova', () => {
    expect(staticPaths.length).toBeGreaterThan(20);
    expect(staticPaths).toContain('/incidenti');
    expect(paramRoutes.filter((p) => !(p in paramPaths)), 'rotte con parametri senza id di prova').toEqual([]);
  });

  const cases = staticPaths.flatMap((p) => people.map(([who, id]) => [p, who, id] as const));
  it.each(cases)('%s (%s): intestazione comune e parole semplici', async (path, _who, user) => {
    renderApp(path, user);
    await settled();
    const text = visibleText();
    expectPlain(text);
    for (const r of RETIRED) {
      const at = text.search(r.word);
      expect(at, `parola vecchia in «…${text.slice(Math.max(0, at - 60), at + 40)}…»: si dice «${r.use}»`).toBe(-1);
    }
    if (!HEADER_EXCEPTIONS.has(path)) expect(document.querySelector('header.sh'), 'manca l’intestazione comune').not.toBeNull();
  }, 20000);

  const withParams = paramRoutes.flatMap((r) => (paramPaths[r] ? [[r] as const] : []));
  it.each(withParams)('%s, id esistente (CAIO): intestazione comune e parole semplici', async (route) => {
    renderApp(paramPaths[route]!(), U.franco);
    await settled();
    expectPlain(visibleText());
    expect(document.querySelector('header.sh'), 'manca l’intestazione comune').not.toBeNull();
  }, 20000);

  it.each(withParams.filter(([r]) => r !== 'fornitori/:vendorId/rinnovo'))('%s, id inesistente: «non trovato» chiaro con una via d’uscita', async (route) => {
    renderApp(missingOf(paramPaths[route]!()), U.franco);
    await settled();
    expect(visibleText()).toMatch(/non trovat|non esiste|non è tra quell|non c’è|non disponibile/i);
    expectClearFailure();
  }, 20000);

  it.each(staticPaths)('%s con il server in errore (500): dice che cosa è successo e che cosa fare', async (path) => {
    server.use(
      http.all('*/api/v1/*', ({ request }) => {
        if (KEEP.test(new URL(request.url).pathname)) return undefined;
        return HttpResponse.json({ error: { code: 'INTERNAL', message: 'Internal Server Error' } }, { status: 500 });
      }),
    );
    renderApp(path, U.franco);
    await settled();
    expectClearFailure();
  }, 20000);

  it.each(staticPaths)('%s senza rete: dice che cosa è successo e che cosa fare', async (path) => {
    server.use(
      http.all('*/api/v1/*', ({ request }) => {
        if (KEEP.test(new URL(request.url).pathname)) return undefined;
        return HttpResponse.error();
      }),
    );
    renderApp(path, U.franco);
    await settled();
    expectClearFailure();
  }, 20000);

  it.each(staticPaths)('%s con gli elenchi vuoti: niente pagina bianca, dice che cosa non c’è', async (path) => {
    server.use(
      http.get('*/api/v1/*', ({ request }) => {
        if (KEEP.test(new URL(request.url).pathname)) return undefined;
        return HttpResponse.json({ items: [], total: 0 });
      }),
    );
    renderApp(path, U.franco);
    await settled();
    expectClearFailure();
  }, 20000);
});
