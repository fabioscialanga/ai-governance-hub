/**
 * Motore del Wizard senza database: banca come dato, deduzioni D-…, controlli K-01/K-02/K-03, verifiche C-10…C-13,
 * precedenza dei fatti, cancello delle persone, Allegato I prudente, percorso rapido, esito mai definitivo in
 * modalità guidata, validazione delle risposte (CA-03, CA-06, CA-08, CA-12 per la parte pura).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { currentBank, parseBank, BANK_PATH } from '../src/wizard/bank.js';
import { replay, validateAnswer, WizardRun, type CardAnswer } from '../src/wizard/engine.js';
import { propose } from '../src/wizard/rules/evaluate.js';
import { wizardCatalog } from '../src/wizard/rules/catalog.js';
import { evaluate } from '../src/domain/applicability.js';
import { WIZARD_FACT_MAP } from '../src/wizard/facts.js';
import type { AppError } from '../src/errors.js';

const bank = currentBank();
const cat = wizardCatalog();
let turn = 0;
const A = (cardId: string, rows: Record<string, string[]>): [string, CardAnswer] => [cardId, { cardId, rows, turn: ++turn }];
const R = (x: string[]) => ({ risposta: x });

/** Risposte di base per un progetto interno semplice, poi si sovrascrivono le schede che interessano. */
function base(over: [string, CardAnswer][] = []): Map<string, CardAnswer> {
  return new Map([
    A('Q-STA-01', { stato: ['idea'], data: ['2027-03-01'], come: ['impara'], usi: ['una'] }),
    A('Q-PRH-01', R(['nessuna'])),
    A('Q-PER-01', R(['nessuno'])),
    A('Q-ROL-01', { chi: ['fornitore'], uso: ['solo_noi'] }),
    A('Q-TRA-01', { parla: ['colleghi'], crea: ['testi'], pubblica: ['no'] }),
    A('Q-DAT-01', R(['nessun_dato'])),
    A('CHK-PER', { ufficio: ['tecnica'] }),
    // banca 0.3.2 (R4-09): nessuna persona e nessun dato → una conferma sola sugli usi vietati
    A('Q-PRH-00', R(['confermo'])),
    ...over,
  ]);
}
const run = (answers: Map<string, CardAnswer>, tenant: Record<string, unknown> = {}) => replay(bank, tenant, answers);
const fact = (r: ReturnType<typeof run>, k: string) => r.state.facts.get(k);
const outcome = (r: ReturnType<typeof run>) => propose(r.run.F(), cat, '2026-12-01', 'guidata');

describe('banca come dato (A0.2)', () => {
  it('si carica, è valida, ha la versione 0.3.5 e le 31 schede in ordine di priorità', () => {
    expect(bank.version).toBe('0.3.5');
    expect(bank.cards).toHaveLength(31);
    const pr = bank.cards.map((c) => c.priority);
    expect([...pr].sort((a, b) => a - b)).toEqual(pr);
  });
  it('il validatore rifiuta fatti sconosciuti, valori fuori vocabolario, «non so» che diventa «no»', () => {
    const raw = JSON.parse(readFileSync(BANK_PATH, 'utf8'));
    const bad1 = structuredClone(raw);
    bad1.cards[0].rows[0].options[0].set = { 'usecase.inventato': true };
    expect(() => parseBank(bad1)).toThrow(/fatto sconosciuto usecase.inventato/);
    const bad2 = structuredClone(raw);
    bad2.cards[0].rows[0].options[0].set = { 'usecase.stage': 'domani' };
    expect(() => parseBank(bad2)).toThrow(/non ammesso per usecase.stage/);
    const bad3 = structuredClone(raw);
    bad3.cards[0].rows[0].options[3] = { key: 'non_so', label: 'non so', set: { 'usecase.realUsersOrExternalEffects': false } };
    expect(() => parseBank(bad3)).toThrow(/non so/);
    const bad4 = structuredClone(raw);
    bad4.cards[5].when = { fact: 'osservabile.p1', op: 'includesAny', value: ['marziani'] };
    expect(() => parseBank(bad4)).toThrow(/marziani/);
  });
  it('le condizioni «Quando» usano i nuovi operatori includesAny e countIn', () => {
    expect(evaluate({ fact: 'x', op: 'includesAny', value: ['a', 'b'] }, { x: ['c', 'b'] })).toBe(true);
    expect(evaluate({ fact: 'x', op: 'includesAny', value: ['a'] }, { x: null })).toBeNull();
    expect(evaluate({ fact: 'x', op: 'countIn', value: ['a', 'b', 'c'], min: 2 }, { x: ['a', 'z'] })).toBe(false);
    expect(evaluate({ fact: 'x', op: 'countIn', value: ['a', 'b', 'c'], min: 2 }, { x: ['a', 'c'] })).toBe(true);
    expect(evaluate({ fact: 'x', op: 'unknown' }, {})).toBe(true);
    expect(evaluate({ not: { fact: 'x', op: 'known' } }, { x: false })).toBe(false);
  });
});

describe('CA-03 — nessuna regola legge il racconto', () => {
  it('i moduli delle regole non hanno parametri né riferimenti al racconto', () => {
    const dir = path.resolve(__dirname, '../src/wizard/rules');
    for (const f of readdirSync(dir)) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/\bstory\b|storyText|\.story\b/i);
    }
    const engine = readFileSync(path.resolve(__dirname, '../src/wizard/engine.ts'), 'utf8');
    expect(engine).not.toMatch(/\bstory\b/);
  });
});

describe('selezione delle schede e righe progressive (A2.1)', () => {
  it('parte da Q-STA-01 con le righe «data» e «prova» condizionate alla riga «stato»', () => {
    const r = run(new Map());
    expect(r.state.pending!.card.id).toBe('Q-STA-01');
    const rows = Object.fromEntries(r.state.pending!.rows.map((p) => [p.row.id, p.visibleWhen]));
    expect(rows.come).toBeNull();
    expect(rows.prova).toEqual([{ stato: 'prova' }]);
    expect(rows.data).toEqual(expect.arrayContaining([{ stato: 'idea' }, { stato: 'prova' }, { stato: 'non_so' }]));
    expect(rows.data).not.toContainEqual({ stato: 'in_uso' });
  });
  it('una conversazione semplice finisce e conta una risposta per riga mostrata', () => {
    const r = run(base());
    expect(r.state.pending).toBeNull();
    expect(r.state.asked).toEqual(['Q-STA-01', 'Q-PER-01', 'Q-ROL-01', 'Q-TRA-01', 'Q-DAT-01', 'CHK-PER', 'Q-PRH-00']);
    expect(r.state.answersCount).toBe(4 + 1 + 2 + 3 + 1 + 1 + 1);
  });
  it('una risposta mancante lascia la scheda in sospeso con le risposte già date (ripresa dal punto esatto)', () => {
    const answers = base();
    answers.delete('Q-TRA-01');
    const r = run(answers);
    expect(r.state.pending!.card.id).toBe('Q-TRA-01');
    expect(r.state.asked).toEqual(['Q-STA-01', 'Q-PER-01', 'Q-ROL-01']);
  });
  it('«solo regole fisse» ferma la conversazione: non è AI', () => {
    const r = run(new Map([A('Q-STA-01', { stato: ['idea'], data: ['non_so'], come: ['regole'], usi: ['una'] })]));
    expect(r.state.pending).toBeNull();
    expect(r.state.stop).toBe('out_of_scope');
    expect(outcome(r).proposedCategory).toBe('out_of_scope');
  });
  it('«più cose diverse» apre Q-IMP-01', () => {
    const r = run(new Map([A('Q-STA-01', { stato: ['idea'], data: ['non_so'], come: ['impara'], usi: ['piu'] })]));
    expect(r.state.pending!.card.id).toBe('Q-IMP-01');
  });
});

describe('CA-06 — risposte validate sulla banca; «non so» = ignoto, mai «no»', () => {
  const errorOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e as AppError;
    }
    throw new Error('nessun errore');
  };
  it('chiave fuori riga, riga fuori scheda, riga mancante, scelta singola multipla, voce esclusiva combinata → 400', () => {
    const r = new WizardRun(bank, {});
    const sta = bank.cardById.get('Q-STA-01')!;
    expect(errorOf(() => validateAnswer(r, sta, { stato: ['domani'], come: ['impara'], usi: ['una'], data: ['non_so'] })).status).toBe(400);
    expect(errorOf(() => validateAnswer(r, sta, { stato: ['idea'], come: ['impara'], usi: ['una'], data: ['non_so'], extra: ['x'] })).details.rowId).toBe('extra');
    expect(errorOf(() => validateAnswer(r, sta, { stato: ['idea'], come: ['impara'], data: ['non_so'] })).details.reason).toBe('missing');
    expect(errorOf(() => validateAnswer(r, sta, { stato: ['idea', 'prova'], come: ['impara'], usi: ['una'], prova: ['si'], data: ['non_so'] })).details.reason).toBe('single');
    expect(errorOf(() => validateAnswer(r, sta, { stato: ['idea'], come: ['impara'], usi: ['una'], data: ['31-12-2027'] })).details.reason).toBe('date');
    const p1 = bank.cardById.get('Q-PER-01')!;
    expect(errorOf(() => validateAnswer(r, p1, { risposta: ['clienti', 'non_so'] })).details.reason).toBe('exclusive');
    expect(errorOf(() => validateAnswer(r, p1, { risposta: ['marziani'] })).code).toBe('INVALID_ANSWER');
    // una riga nascosta inviata dall'interfaccia è ignorata, non applicata
    expect(validateAnswer(r, sta, { stato: ['in_uso'], data: ['2027-01-01'], come: ['impara'], usi: ['una'] })).toEqual({ stato: ['in_uso'], come: ['impara'], usi: ['una'] });
  });
  it('per ogni riga di ogni scheda, «non so» rende ignoti i fatti e non produce mai «no»', () => {
    for (const card of bank.cards) {
      for (const row of card.rows) {
        const ns = row.options.find((o) => o.key === 'non_so');
        if (!ns) continue;
        const eff = new WizardRun(bank, {}).rowEffect(row, ['non_so']);
        // i marcatori interni («la verifica è stata fatta», 0.3.2) non sono fatti sul sistema
        for (const [k, v] of eff.set) if (!row.list && !WIZARD_FACT_MAP.get(k)?.internal) expect(v, `${card.id}/${row.id}`).toBeNull();
        expect(eff.set.some(([, v]) => v === false), `${card.id}/${row.id}`).toBe(false);
      }
    }
  });
  it('un fatto ignoto resta ignoto: «non so» sui dati non toglie gli obblighi della privacy', () => {
    const r = run(base([A('Q-DAT-01', R(['non_so']))]));
    expect(fact(r, 'system.personalData')).toMatchObject({ status: 'unknown', value: null });
    expect(r.run.F()['system.personalData']).toBeUndefined();
    const p = outcome(r);
    expect(p.requirements.find((x) => x.code === 'GDPR-30')!.status).toBe('undetermined');
  });
});

describe('deduzioni D-01…D-14 (A1.1)', () => {
  const people = (p1: string[], p2: string[], p3?: string[]) =>
    run(base([A('Q-PER-01', R(p1)), A('Q-PER-02', R(p2)), ...(p3 ? [A('Q-PER-03', R(p3))] : [])]));
  const D = (r: ReturnType<typeof run>, k: string) => fact(r, k)?.value;
  it('D-01 candidati + selezione ⇒ 4a, decisioni sul lavoro, profilazione', () => {
    const r = people(['candidati'], ['scelta'], ['lavoro_selezione']);
    expect([D(r, 'usecase.annexIII.4a'), D(r, 'system.decidesOnEmployment'), D(r, 'system.profiling')]).toEqual([true, true, true]);
    expect(fact(r, 'usecase.annexIII.4a')!.askedBy).toBe('DED');
    expect(outcome(r).proposedCategory).toBe('high_risk');
  });
  it('D-02 dipendenti + proposta ⇒ 4b e uso sul lavoro', () => {
    const r = people(['dipendenti'], ['proposta'], ['lavoro_gestione']);
    expect([D(r, 'usecase.annexIII.4b'), D(r, 'system.usedInWorkplace'), D(r, 'system.decidesOnEmployment')]).toEqual([true, true, true]);
  });
  it('D-03 credito ⇒ 5b e merito creditizio; D-04 sinistri NON dà 5c', () => {
    const r = people(['clienti'], ['punteggio'], ['credito']);
    expect([D(r, 'usecase.annexIII.5b'), D(r, 'system.consumerCreditScoring')]).toEqual([true, true]);
    const s = people(['clienti'], ['punteggio'], ['sinistri']);
    expect(D(s, 'usecase.annexIII.5c')).toBe(false);
    expect(D(people(['clienti'], ['punteggio'], ['assicurazione']), 'usecase.annexIII.5c')).toBe(true);
  });
  it('D-05/06/07 istruzione: accesso ⇒ 3a e 3c; voto ⇒ 3b; prove ⇒ 3d', () => {
    const r = people(['studenti'], ['punteggio'], ['istruzione_accesso']);
    expect([D(r, 'usecase.annexIII.3a'), D(r, 'usecase.annexIII.3c'), D(r, 'usecase.annexIII.3b')]).toEqual([true, true, false]);
    expect(D(people(['studenti'], ['segnalazione'], ['istruzione_voto']), 'usecase.annexIII.3d')).toBe(true);
  });
  it('D-08 richiedenti + frode ⇒ 5a (revoche lette come frode, R3-02)', () => {
    expect(D(people(['richiedenti'], ['segnalazione'], ['frode']), 'usecase.annexIII.5a')).toBe(true);
    expect(D(people(['clienti'], ['segnalazione'], ['frode']), 'usecase.annexIII.5a')).toBe(false);
  });
  it('D-09 soccorso ⇒ 5d; D-10/11 riconosce/caratteristiche ⇒ 1a/1b', () => {
    expect(D(people(['pazienti'], ['punteggio'], ['soccorso']), 'usecase.annexIII.5d')).toBe(true);
    expect(D(people(['clienti'], ['riconosce'], ['commerciale']), 'usecase.annexIII.1a')).toBe(true);
    const c = people(['clienti'], ['caratteristiche'], ['commerciale']);
    expect([D(c, 'usecase.annexIII.1b'), D(c, 'system.emotionRecognitionOrBiometricCategorisation')]).toEqual([true, true]);
  });
  it('D-12 bis: emozioni o attenzione di chi lavora ⇒ art. 5(1)(f) vero e stop, anche dopo «nessuna» in Q-PRH-01', () => {
    const r = people(['dipendenti'], ['attenzione'], ['lavoro_gestione']);
    expect(D(r, 'usecase.art5.f')).toBe(true);
    expect(fact(r, 'usecase.art5.f')!.askedBy).toBe('DED');
    expect(r.state.stop).toBe('prohibited');
    expect(r.state.pending).toBeNull();
    expect(outcome(r).proposedCategory).toBe('prohibited');
  });
  it('D-13 «non so» sull\'uso ⇒ effetti sulle persone ignoti, mai «no»', () => {
    const r = people(['clienti'], ['punteggio'], ['non_so']);
    expect(D(r, 'usecase.annexIII.5b')).toBeNull();
    expect(fact(r, 'system.affectsNaturalPersons')).toBeUndefined();
    expect(outcome(r).proposedCategory).toBe('da_determinare');
  });
  it('D-14 persone in un luogo + riconosce ⇒ sorveglianza di luoghi pubblici e verifica Q-PRH-H', () => {
    const r = run(base([A('Q-PER-01', R(['pubblico'])), A('Q-PER-02', R(['riconosce']))]));
    expect(D(r, 'system.systematicMonitoringPublicArea')).toBe(true);
    expect(r.state.pending!.card.id).toBe('Q-PER-03');
  });
  it('«non so» su chi riguarda il risultato ⇒ tutti i punti ignoti (D-00) e cancello delle persone', () => {
    const r = run(base([A('Q-PER-01', R(['non_so']))]));
    expect(fact(r, 'usecase.annexIII.4a')).toMatchObject({ status: 'unknown' });
    expect(outcome(r).proposedCategory).toBe('da_determinare');
  });
});

describe('controlli tra risposte e verifiche degli usi vietati (A1.2)', () => {
  it('K-01 punteggio + «solo informare» ⇒ CHK-USO, e la nuova risposta prevale', () => {
    const r = run(base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['informazione']))]));
    expect(r.state.pending!.card.id).toBe('CHK-USO');
    const r2 = run(base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['informazione'])), A('CHK-USO', R(['credito']))]));
    expect(fact(r2, 'osservabile.p3')!.value).toEqual(['credito']);
    expect(fact(r2, 'usecase.annexIII.5b')!.value).toBe(true);
  });
  it('K-01 se resta «solo informare» vale il cancello delle persone: esame obbligatorio', () => {
    const r = run(
      base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['informazione'])), A('CHK-USO', R(['informazione'])), A('Q-DAT-01', R(['nomi'])), A('Q-DAT-02', { automatico: ['no'], quanti: ['no'] })]),
    );
    expect(r.state.pending).toBeNull();
    const p = outcome(r);
    expect(['minimal', 'transparency_only']).toContain(p.proposedCategory);
    expect(p.examRequired).not.toBeNull();
    expect(p.fastTrack).toBe('no');
  });
  it('K-02 persone + «nessun dato» ⇒ CHK-DAT; se resta «nessun dato» i fatti privacy diventano ignoti con segnale', () => {
    const answers = base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['proposta'])), A('Q-PER-03', R(['commerciale'])), A('Q-DAT-01', R(['nessun_dato']))]);
    expect(run(answers).state.pending!.card.id).toBe('CHK-DAT');
    answers.set(...A('CHK-DAT', R(['nessun_dato'])));
    const r = run(answers);
    expect(fact(r, 'system.personalData')).toMatchObject({ status: 'unknown' });
    expect(r.state.signals).toEqual([{ kind: 'contradiction', cardId: 'CHK-DAT', keys: ['system.personalData', 'system.specialCategories', 'system.criminalData'] }]);
  });
  it('K-03 «nessuna persona» ⇒ CHK-PER; «cambia per persona» ⇒ CHK-PER1; ufficio delicato ⇒ esame', () => {
    const answers = base([A('Q-DAT-01', R(['nomi'])), A('CHK-PER', { ufficio: ['personale'], cambia: ['no'] })]);
    answers.set(...A('Q-DAT-02', {}));
    const r = run(answers);
    expect(r.state.pending).toBeNull();
    expect(outcome(r).examRequired?.code).toBe('G.office_on_people');
    const yes = run(base([A('Q-DAT-01', R(['nomi'])), A('CHK-PER', { ufficio: ['amministrazione'], cambia: ['si'] })]));
    expect(yes.state.pending!.card.id).toBe('CHK-PER1');
  });
  it('C-10 bis: chi lavora + punteggio + immagini nei dati ⇒ Q-PRH-F', () => {
    const r = run(
      base([
        A('Q-PER-01', R(['dipendenti'])),
        A('Q-PER-02', R(['punteggio'])),
        A('Q-PER-03', R(['lavoro_gestione'])),
        A('Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }),
        A('Q-DAT-01', R(['nomi', 'immagini'])),
      ]),
    );
    expect(r.state.asked).toContain('Q-DAT-01');
    expect(r.state.pending!.card.id).toBe('Q-PRH-F');
  });
  it('C-11/C-12/C-13: verifiche Q-PRH-H, Q-PRH-G e Q-PRH-X dai fatti', () => {
    const h = run(base([A('Q-PER-01', R(['pubblico'])), A('Q-PER-02', R(['riconosce'])), A('Q-PER-03', R(['sicurezza']))]));
    expect(h.state.pending!.card.id).toBe('Q-PRH-H');
    const g = run(base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['caratteristiche'])), A('Q-PER-03', R(['commerciale']))]));
    expect(g.state.pending!.card.id).toBe('Q-PRH-G');
    const x = run(base([A('Q-PER-01', R(['richiedenti'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['prestazioni']))]));
    expect(x.state.pending!.card.id).toBe('Q-PRH-X');
    expect(x.state.pending!.rows.map((p) => p.row.id)).toEqual(['c']);
  });
});

describe('precedenza dei fatti (A1.3)', () => {
  it('una risposta diretta prevale su una deduzione; un uso vietato dedotto prevale su «nessuna»', () => {
    // profilazione dedotta da «punteggio», poi la risposta diretta di Q-PRF-01 non è chiesta perché già stabilita
    const r = run(base([A('Q-PER-01', R(['candidati'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['lavoro_selezione']))]));
    expect(r.state.asked).not.toContain('Q-PRF-01');
    expect(fact(r, 'usecase.art5.f')).toMatchObject({ value: false, askedBy: 'Q-PRH-01' });
    const v = run(base([A('Q-PER-01', R(['studenti'])), A('Q-PER-02', R(['emozioni'])), A('Q-PER-03', R(['istruzione_prove']))]));
    expect(fact(v, 'usecase.art5.f')).toMatchObject({ value: true, askedBy: 'DED' });
  });
});

describe('cancello delle persone, Allegato I prudente, percorso rapido, esito mai definitivo (A1.4)', () => {
  it('Allegato I prudente: pazienti con ruolo nella sicurezza ignoto ⇒ alto rischio provvisorio', () => {
    const r = run(base([A('Q-PER-01', R(['pazienti'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['informazione'])), A('Q-PRO', { sic: ['non_so'] })]));
    const p = outcome(r);
    expect(p.proposedCategory).toBe('high_risk');
    expect(p.provisional.map((x) => x.code)).toContain('P.annex_i_role_unknown');
  });
  it('CA-08: il percorso rapido non è mai «sì» in modalità guidata; «no» per già in uso, uso esterno, persone', () => {
    const simple = outcome(run(base()));
    expect(simple.fastTrack).toBe('possibile');
    expect(outcome(run(base([A('Q-STA-01', { stato: ['in_uso'], come: ['impara'], usi: ['una'] })]))).fastTrack).toBe('no');
    expect(outcome(run(base([A('Q-TRA-01', { parla: ['esterni'], crea: ['no'] })]))).fastTrack).toBe('no');
    const people = outcome(run(base([A('Q-PER-01', R(['clienti'])), A('Q-PER-02', R(['proposta'])), A('Q-PER-03', R(['commerciale'])), A('Q-DAT-01', R(['nomi']))])));
    expect(people.fastTrack).toBe('no');
    // anche con tutti i fatti favorevoli: «si» non arriva mai dalla conversazione
    const all = propose({ ...run(base()).run.F(), 'usecase.existingLegalBasis': true, 'usecase.vendorAlreadyAssessed': true, 'usecase.vendorTrainsOnTenantData': false }, cat, '2026-12-01', 'guidata');
    expect(all.fastTrack).toBe('possibile');
  });
  it('in modalità guidata nessun esito è definitivo e la lettura del racconto è imposta', () => {
    const p = outcome(run(base()));
    expect(p.definitive).toBe(false);
    expect(p.storyReadRequired).toBe(true);
    expect(p.exam.motives.map((m) => m.code)).toContain('E.motive.guided');
  });
  it('scheda d\'esame: al massimo 4 domande, scelte dalle voci date', () => {
    const r = run(base([A('Q-PER-01', R(['clienti', 'altre'])), A('Q-PER-02', R(['punteggio'])), A('Q-PER-03', R(['commerciale'])), A('Q-DAT-01', R(['nomi']))]));
    const p = outcome(r);
    expect(p.exam.questions.length).toBeLessThanOrEqual(4);
    expect(p.exam.questions.map((q) => q.code)).toEqual(expect.arrayContaining(['E.q.other_people', 'E.q.creditworthiness']));
  });
  it('CA-12 (parte pura): la stessa conversazione dà lo stesso esito a ogni rigioco', () => {
    const a = JSON.stringify(outcome(run(base())));
    const b = JSON.stringify(outcome(run(base())));
    expect(a).toBe(b);
  });
});

describe('art. 5 b bis) e b ter) (testo consolidato verificato il 4/12/2026)', () => {
  it('le chiavi restano ba/bb; nei testi le lettere escono «b bis)» e «b ter)»', async () => {
    const { art5LetterLabel, art5Letters } = await import('../src/wizard/facts.js');
    expect(art5LetterLabel('ba')).toBe('b bis)');
    expect(art5LetterLabel('bb')).toBe('b ter)');
    expect(art5LetterLabel('f')).toBe('f');
    expect(art5Letters(['a', 'ba', 'bb'])).toBe('a, b bis), b ter)');
    const { examCard } = await import('../src/wizard/rules/evaluate.js');
    const { coded } = await import('../src/wizard/rules/texts.js');
    expect(coded('R-CAT-1.prohibited', { letters: 'ba, bb' })).toMatchObject({ params: { letters: 'ba, bb' }, text: 'possibile pratica vietata', reference: 'AI Act, art. 5, paragrafo 1, lettera b bis), b ter)' });
    const card = examCard({}, null, 'guidata', { category: 'prohibited', letters: ['ba'] });
    // giro 18: il riferimento di legge sta nel campo `reference`, il testo è in parole semplici
    expect(card.motives[0].reference).toMatch(/lettera b bis\)/);
    expect(card.motives[0].text).not.toMatch(/art\./);
    // nota per Compliance: par. 1 bis e 1 ter; il Wizard continua a fermarsi e la decisione resta a Compliance
    const note = card.questions.find((q) => q.code === 'E.q.art5_bis_conditions');
    expect(note?.reference).toMatch(/1 bis/);
    expect(note?.reference).toMatch(/1 ter/);
    expect(note).toMatchObject({ checkWithLawyer: true, toReview: 'da rivedere con un legale' });
    expect(examCard({}, null, 'guidata', { category: 'prohibited', letters: ['f'] }).questions.some((q) => q.code === 'E.q.art5_bis_conditions')).toBe(false);
  });
  it('banca 0.3.4: descrizione allargata, stesse chiavi e stesse condizioni della 0.3.3', () => {
    // file a confronto riga per riga: cambiano solo versione, nota e l'etichetta della voce b bis)/b ter)
    const lines = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n');
    const cur = lines(path.resolve(path.dirname(BANK_PATH), 'banks', 'wizard-bank-0.3.4.json'));
    const old = lines(path.resolve(path.dirname(BANK_PATH), 'banks', 'wizard-bank-0.3.3.json'));
    expect(cur.join('\n')).toMatch(/immagini, video, audio o materiale simile realistici/);
    expect(cur.length).toBe(old.length);
    const changed = cur.map((l, i) => (l === old[i] ? null : l.trim().split('"')[1])).filter((x) => x !== null);
    expect(changed).toEqual(['version', 'note', 'label']);
  });

  it('banca 0.3.5 (giro 18): solo testi — due «perché» con il rimando nel campo `reference` e la voce al plurale', () => {
    const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
    const old = read(path.resolve(path.dirname(BANK_PATH), 'banks', 'wizard-bank-0.3.4.json'));
    const cur = read(BANK_PATH);
    // tolti versione, «perché» e rimandi, le due banche sono identiche (chiavi, righe, voci, condizioni, deduzioni)
    const strip = (b: any) => ({ ...b, version: null, cards: b.cards.map((c: any) => ({ ...c, why: null, reference: null })) });
    expect(strip(cur)).toEqual(strip(old));
    const diff = cur.cards.filter((c: any, i: number) => c.why !== old.cards[i].why).map((c: any) => c.reference ?? null);
    expect(diff).toEqual([null, 'AI Act, art. 6, paragrafo 1, e Allegato I', 'AI Act, art. 25']);
    expect(JSON.stringify(cur.cards.map((c: any) => c.why))).not.toMatch(/\(art\.|\(Allegato|li tratto/);
    expect(bank.cards.find((c) => c.reference === 'AI Act, art. 25')).toBeTruthy();
  });
});
