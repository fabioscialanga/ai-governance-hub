import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { PT } from '../../mocks/oversight';
import { renderApp } from '../../test/render';
import { hasNarrative, plainSignal, taskNarrative, type NarrativeTask } from './taskText';
import { imperative } from './taskStoryKit';
import { MORE_STORIES } from './taskStories';

/** G1 · «Le mie attività» di Giulia: una storia per attività, un solo pulsante, un elenco e un dettaglio che non stanno più affiancati. */

const base = {
  id: 't1', kind: 'action', title: 'Titolo del server', summaryTitle: null, context: null, summary: null, dueDate: null, systemId: 's1', systemName: 'Selezione CV',
  currentStep: null, totalSteps: null, unmetConditions: 0, assigneeName: null, outcome: null, module: null, category: null, requestedByName: null, wizardSessionId: null,
  dueAt: null, incidentId: null, actionId: null, vendorId: null, vendorAssessmentId: null, vendorDisputeId: null, contractId: null, decisionPointId: 'p1',
} as unknown as NarrativeTask;

describe('G1 · la tabella delle storie (taskText)', () => {
  it('compone titolo, perché, storia, «Cosa devi fare», verbo e pagina a partire dal tipo di attività', () => {
    const n = taskNarrative({ ...base, category: 'oversight_alarm', context: 'Sorveglianza umana · Selezione CV · Scarto automatico dei candidati' })!;
    expect(n.title).toBe('Selezione CV: decidi se fermare «Scarto automatico dei candidati»');
    expect(n.verb).toBe('Guarda i numeri e decidi');
    expect(n.href).toBe('/sorveglianza/punti/p1');
    expect(n.minutes).toBe(5);
    expect(n.why).toMatch(/di facciata/);
    expect(n.todo).toMatch(/Guardare i numeri/);
  });

  it('il mese si ricava dal titolo del server e dà il verbo («Carica i dati di novembre»)', () => {
    const n = taskNarrative({ ...base, category: 'oversight_metrics', title: 'Caricare i dati di sorveglianza di novembre 2026' })!;
    expect(n.title).toBe('Selezione CV: carica i numeri di novembre 2026');
    expect(n.verb).toBe('Carica i dati di novembre');
    expect(n.href).toBe('/sorveglianza/punti/p1?carica=1');
  });

  it('chi aspetta un altro legge che cosa deve fare l’altro, non un ordine a sé', () => {
    const n = taskNarrative({ ...base, category: 'incident_triage', incidentId: 'i1' }, { waiting: true })!;
    expect(n.title).toBe('Selezione CV: classificare la gravità dell’incidente e nominare chi lo segue');
    const mine = taskNarrative({ ...base, category: 'incident_triage', incidentId: 'i1' })!;
    expect(mine.title).toBe('Selezione CV: classifica la gravità dell’incidente e scegli chi lo segue');
  });

  it('un tipo che non è in tabella resta col testo del server', () => {
    expect(hasNarrative({ category: 'perimeter' })).toBe(false);
    expect(taskNarrative({ ...base, category: 'perimeter' })).toBeNull();
    expect(taskNarrative({ ...base, category: null })).toBeNull();
  });

  it('nessun titolo porta un codice interno', () => {
    for (const category of ['oversight_alarm', 'oversight_metrics', 'oversight_identify', 'oversight_design', 'onboarding', 'action_todo', 'wizard_review', 'incident_triage']) {
      const n = taskNarrative({ ...base, category, title: 'PD-2026-003 · Titolo', summaryTitle: null })!;
      expect(`${n.title} ${n.verb} ${n.story ?? ''} ${n.todo ?? ''}`, category).not.toMatch(/\b[A-Z]{2,5}-\d{4}-\d+\b/);
    }
  });
});

describe('G1 · Giulia, dall’elenco al dettaglio', () => {
  it('le schede hanno il titolo nuovo, una riga di perché, la scadenza e un verbo preciso (non «Esamina» né «Apri»)', async () => {
    renderApp('/attivita', U.giulia);
    const list = await screen.findByRole('region', { name: 'Elenco attività' });
    const cards = await within(list).findAllByRole('link');
    expect(cards).toHaveLength(4);
    expect(cards[0]).toHaveTextContent('Selezione CV: decidi se fermare «Scarto automatico dei candidati»');
    expect(cards[0]).toHaveTextContent('Scaduta il 3 dic 2026');
    expect(cards[0]).toHaveTextContent(/Guarda i numeri e decidi$/);
    expect(cards[1]).toHaveTextContent(/Carica i dati di novembre$/);
    for (const c of cards) {
      expect(c.textContent).not.toMatch(/Sorveglianza umana|Esamina$|Apri$/);
      expect(c).toHaveTextContent(/Perché:/);
    }
    // il titolo non si ripete: la riga «Tocca a te» in alto dice da dove partire
    const actor = document.querySelector('.sh__actor') as HTMLElement;
    expect(actor).toHaveTextContent('Tocca a te: 1 attività è già scaduta');
    expect(actor.textContent).not.toMatch(/Esclusione automatica/);
  });

  it('il dettaglio è una vista a sé: niente elenco accanto, «← Torna alle 4 attività», una frase di storia e un solo pulsante principale', async () => {
    const { user } = renderApp('/attivita', U.giulia);
    await user.click(await screen.findByRole('link', { name: /decidi se fermare/i }));
    const title = await screen.findByRole('heading', { level: 2, name: 'Selezione CV: decidi se fermare «Scarto automatico dei candidati»' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.queryByRole('region', { name: 'Elenco attività' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Torna alle 4 attività' })).toHaveAttribute('href', '/attivita');
    const detail = screen.getByRole('region', { name: 'Dettaglio attività' });
    expect(detail).toHaveTextContent('Cosa devi fare');
    expect(detail).toHaveTextContent('Circa 5 minuti.');
    expect(detail).toHaveTextContent('i dati di ottobre 2026 dicono');
    const primary = within(detail).getByRole('link', { name: 'Guarda i numeri e decidi' });
    expect(primary).toHaveAttribute('href', `/sorveglianza/punti/${PT.cv01}`);
    // le altre azioni (registrare la valutazione) sono dentro «Altro», chiuso
    const more = detail.querySelector('details.task-more') as HTMLDetailsElement;
    expect(more).not.toBeNull();
    expect(more.open).toBe(false);
    expect(within(more).getByRole('button', { name: 'Registra la valutazione' })).toBeInTheDocument();
    // niente parole interne nella storia
    expect(detail.textContent).not.toMatch(/punto decisionale|Sorveglianza umana|dicono non reale/);
  });

  it('«Carica i dati di novembre» porta alla pagina del punto con il modulo dei numeri già aperto', async () => {
    renderApp(`/sorveglianza/punti/${PT.cv01}?carica=1`, U.giulia);
    expect(await screen.findByRole('dialog', { name: /Carica i dati/ })).toBeInTheDocument();
  });
});

describe('G2 · tutti gli altri tipi di attività', () => {
  it('l’infinito del server diventa un imperativo («Avviare…» → «avvia…»), il resto non si tocca', () => {
    expect(imperative('Avviare la preparazione del rinnovo')).toBe('avvia la preparazione del rinnovo');
    expect(imperative('Decidere sul rilievo: x')).toBe('decidi sul rilievo: x');
    expect(imperative('Scegliere come controllare')).toBe('scegli come controllare');
    expect(imperative('Capire se serve la DPIA')).toBe('capisci se serve la valutazione d’impatto privacy (DPIA)');
    expect(imperative('Dare il parere di sicurezza')).toBe('dai il parere di sicurezza');
    expect(imperative('Il rilievo si è ripresentato')).toBe('il rilievo si è ripresentato');
  });

  it('ogni tipo coperto ha un titolo, una storia e un verbo precisi, senza codici interni né «Esamina»/«Apri»/«Completa» da soli', () => {
    const cats = Object.keys(MORE_STORIES).concat(['oversight_alarm', 'incident_triage']);
    expect(cats.length).toBeGreaterThan(70);
    for (const category of cats) {
      const n = taskNarrative({ ...base, category, title: 'PD-2026-003 · Decidere sul rilievo', summaryTitle: null, vendorId: 'v1', contractId: 'c1' })!;
      const all = `${n.title} ${n.verb} ${n.story ?? ''} ${n.todo ?? ''} ${n.why ?? ''}`;
      expect(all, category).not.toMatch(/\b[A-Z]{2,5}-\d{4}-\d+\b/);
      expect(n.verb, category).not.toMatch(/^(Esamina|Apri|Completa)$/);
      expect(n.title.length, category).toBeGreaterThan(8);
      if (category !== 'replacement_confirmation') expect(n.story, category).toBeTruthy();
    }
  });

  it('nelle decisioni vale la frase del server su che cosa succede se nessuno decide; la nostra è la riserva', () => {
    const withServer = taskNarrative({ ...base, category: 'vendor_assessment_decision', consequenceIfIgnored: 'Se non decidi, SmartHub Assist usa una soluzione non verificata.' })!;
    expect(withServer.why).toBeNull();
    expect(withServer.serverWhyFirst).toBe(true);
    const without = taskNarrative({ ...base, category: 'vendor_assessment_decision' })!;
    expect(without.why).toBe('Finché nessuno decide, l’impiego usa una soluzione non verificata.');
  });

  it('le attività dei fornitori dicono il fornitore e portano alla pagina giusta', () => {
    const n = taskNarrative({ ...base, systemShortName: null, systemName: null, category: 'vendor_renewal', title: 'Avviare la preparazione del rinnovo con Altavela AI', context: 'Fornitore · Altavela AI', vendorId: 'v1', contractId: 'c1' })!;
    expect(n.title).toBe('Avvia la preparazione del rinnovo con Altavela AI');
    expect(n.verb).toBe('Avvia la preparazione');
    expect(n.href).toBe('/fornitori/v1/rinnovo?contratto=c1');
    const dispute = taskNarrative({ ...base, systemShortName: null, systemName: null, category: 'vendor_dispute', title: 'Inviare la contestazione al fornitore entro il termine', vendorId: 'v1', vendorDisputeId: 'd1' })!;
    expect(dispute.verb).toBe('Invia la contestazione');
    expect(dispute.href).toBe('/fornitori/v1/contestazioni/d1');
  });

  it('una decisione non porta a una pagina: si decide nel dettaglio', () => {
    expect(taskNarrative({ ...base, kind: 'decision', category: 'audit_finding_decision', auditFindingId: 'f1' })!.href).toBeNull();
    expect(taskNarrative({ ...base, kind: 'action', category: 'audit_finding_decision', auditFindingId: 'f1' })!.href).toBe('/verifiche/rilievi/f1');
  });

  it('«Cosa dicono i dati» è composto dai numeri della frase del server; se non la riconosce lascia la frase', () => {
    expect(plainSignal('Tempo d’esame: 9 secondi in mediana contro un minimo previsto di 45. Il tempo mediano è inferiore al minimo previsto. Verifica se il controllo è stato svolto in modo adeguato.')).toBe('Un esame dura in media 9 secondi; ne servirebbero almeno 45.');
    expect(plainSignal('Tempo d’esame: 50 secondi in mediana, appena sopra il minimo di 45. Controlla che l’esame resti reale.')).toBe('Un esame dura in media 50 secondi: appena più del minimo di 45.');
    expect(plainSignal('Esiti cambiati dalla persona: 2% dei casi esaminati, contro un errore noto del sistema del 8%. Chi esamina conferma quasi sempre: il controllo rischia di essere solo di facciata.')).toContain('solo nel 2% dei casi');
    expect(plainSignal('Casi senza esame: 12 decisioni prese in automatico senza che una persona le guardasse. Per questa categoria ogni caso va esaminato.')).toContain('12 decisioni sono state prese dal sistema');
    expect(plainSignal('Una frase che non conosciamo.')).toBe('Una frase che non conosciamo.');
  });
});

describe('G3 · gli ultimi tipi di attività hanno la loro storia', () => {
  const G3 = [
    'risk_assessment', 'change', 'test', 'onboarding_approval', 'activation', 'decision_condition', 'training_policy_approval',
    'comparison_reference_lowering', 'integration_approval', 'initiative_approval', 'initiative_baseline', 'benefit_measurement', 'initiative_review',
    'experience_check', 'culture_survey_import_confirm', 'culture_survey_publish', 'audit_verifier_missing', 'shadow_ai_risk', 'shadow_ai_containment',
    'shadow_ai_block', 'shadow_ai_plane_personal_data', 'shadow_ai_plane_ip', 'shadow_ai_resolution', 'shadow_ai_regularisation', 'shadow_ai_closure',
  ];

  it('ogni tipo ha titolo, storia, verbo e anche la variante «in attesa», senza codici interni', () => {
    for (const category of G3) {
      expect(hasNarrative({ category }), category).toBe(true);
      const mine = taskNarrative({ ...base, category, title: 'Decidere qualcosa: x', summaryTitle: null })!;
      const theirs = taskNarrative({ ...base, category, title: 'Decidere qualcosa: x', summaryTitle: null }, { waiting: true })!;
      expect(mine.story, category).toBeTruthy();
      expect(mine.why ?? 'server', category).toBeTruthy();
      expect(mine.verb, category).not.toMatch(/^(Esamina|Apri|Completa)$/);
      expect(`${mine.title} ${mine.story} ${mine.todo ?? ''} ${theirs.title}`, category).not.toMatch(/\b[A-Z]{2,5}-\d{4}-\d+\b|SoD-|workflow|categoria interna/i);
      expect(theirs.title.length, category).toBeGreaterThan(8);
    }
  });

  it('i passi degli usi non autorizzati dicono che cosa fare e portano al caso', () => {
    const n = taskNarrative({ ...base, category: 'shadow_ai_plane_personal_data', kind: 'action', shadowCaseId: 'c1', title: 'Valutare se c’è una violazione di dati personali (entro 4 ore)' })!;
    expect(n.title).toBe('Selezione CV: valuta se sono stati esposti dati personali (entro 4 ore)');
    expect(n.href).toBe('/shadow-ai/casi/c1');
    expect(taskNarrative({ ...base, category: 'shadow_ai_block', kind: 'decision', shadowCaseId: 'c1' })!.href).toBeNull();
  });

  it('le iniziative portano alla loro pagina (o all’elenco), la cultura alla sua pagina', () => {
    expect(taskNarrative({ ...base, category: 'initiative_review', initiativeId: 'i9' } as unknown as NarrativeTask)!.href).toBe('/iniziative/i9');
    expect(taskNarrative({ ...base, category: 'initiative_baseline' })!.href).toBe('/iniziative');
    expect(taskNarrative({ ...base, category: 'experience_check' })!.href).toBe('/cultura');
  });

  it('la condizione dell’approvazione dice quale condizione', () => {
    const n = taskNarrative({ ...base, category: 'decision_condition', title: 'Condizione dell’approvazione: DPIA aggiornata' })!;
    expect(n.title).toBe('Selezione CV: soddisfa la condizione posta all’approvazione: valutazione d’impatto privacy (DPIA) aggiornata');
  });
});
