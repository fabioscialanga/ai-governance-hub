import { describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { U } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { renderApp } from '../../test/render';
import { expectPlain, visibleText } from '../../test/plainWords';
import { RETIRED } from '../../lib/glossary';

/**
 * Passata finale sul Wizard (le pagine che la prova sulle rotte non apre con un id): casa, sessione nei suoi stati,
 * esame, campione, impostazioni dell'assistente. Il Wizard tiene la sua intestazione a passi, ma ogni pagina deve dire
 * subito chi deve fare che cosa (anche «niente»), con parole semplici.
 */
const sessionOf = (author: string) => () => [...wizardDb.sessions.values()].find((s) => s.authorId === author)!.id;
const sara = sessionOf(U.sara);
const luca = sessionOf(U.luca);

const cases: [string, () => string, string][] = [
  ['casa del Wizard, autrice con una sessione interrotta', () => '/wizard', U.sara],
  ['casa del Wizard, Compliance', () => '/wizard', U.laura],
  ['casa del Wizard, CAIO', () => '/wizard', U.franco],
  ['casa del Wizard, chi non ha mai iniziato', () => '/wizard', U.paolo],
  ['sessione in corso, autrice (scheda)', () => `/wizard/${sara()}`, U.sara],
  ['sessione in corso, Compliance (sola lettura)', () => `/wizard/${sara()}`, U.laura],
  ['sessione inviata, autore', () => `/wizard/${luca()}`, U.luca],
  ['sessione inviata, Compliance che esamina', () => `/wizard/${luca()}`, U.marta],
  ['esame, Compliance', () => `/wizard/${luca()}/esame`, U.marta],
  ['campione degli esami, CAIO', () => '/wizard/campione', U.franco],
  ['campione degli esami, verifica', () => '/wizard/campione', U.elena],
  ['impostazioni dell’assistente, CAIO', () => '/wizard/assistente', U.franco],
];

async function settled() {
  await waitFor(
    () => {
      expect(document.querySelector('h1')).not.toBeNull();
      expect(document.querySelector('.skeleton')).toBeNull();
      expect(document.body.textContent).not.toMatch(/Sto leggendo|Caricamento|Preparo/);
    },
    { timeout: 8000 },
  );
  await new Promise((r) => setTimeout(r, 50));
}

describe('Wizard: passata finale sulle parole e sul «che cosa faccio»', () => {
  it.each(cases)('%s', async (_label, path, user) => {
    renderApp(path(), user);
    await settled();
    const text = visibleText();
    expectPlain(text);
    for (const r of RETIRED) {
      const at = text.search(r.word);
      expect(at, `parola vecchia in «…${text.slice(Math.max(0, at - 60), at + 40)}…»: si dice «${r.use}»`).toBe(-1);
    }
    // chi deve fare che cosa: la riga dell'intestazione comune o quella a passi del Wizard
    // (nella casa del Wizard senza niente in sospeso la fascia non c'è più: il «che cosa fare» è il racconto stesso)
    const actor = document.querySelector('.sh__actor, .wz-actor') ?? document.querySelector('.wz-hero');
    expect(actor, 'manca la riga «chi deve fare che cosa»').not.toBeNull();
    expect(actor!.textContent!.trim().length).toBeGreaterThan(8);
    // mai «inviata» su una sessione che non lo è
    if (path().endsWith(sara())) expect(text).not.toMatch(/Proposta inviata/);
  }, 20000);
});

describe('Wizard: chi guarda è chi deve agire', () => {
  it('la persona di Compliance che esamina legge «Tocca a te», non il proprio nome', async () => {
    const s = wizardDb.sessions.get(luca())!;
    renderApp(`/wizard/${s.id}`, s.review!.assigneeId);
    await settled();
    expect(document.querySelector('.wz-actor')!.textContent).toMatch(/^Tocca a te: leggere il racconto e decidere/);
  });
});
