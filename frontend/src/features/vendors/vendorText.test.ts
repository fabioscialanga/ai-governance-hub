import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { assessmentCellLabel, actionHref, termKey, termLabel, termText, vendorError } from './vendorText';
import { vendorTaskHref } from './VendorLinks';

describe('Fornitori: errori del contratto 0.9.1 in parole semplici', () => {
  it('proroga oltre il tetto (400 newDueDate con maxDueDate)', () => {
    const t = vendorError(new ApiError(400, 'VALIDATION_ERROR', 'x', { field: 'newDueDate', finalDueDate: '2027-03-31', maxDueDate: '2027-06-29' }));
    expect(t).toMatch(/^La proroga non può andare oltre il 29 giugno 2027/);
  });

  it('invio anteriore alla registrazione (400 sentAt con createdAt)', () => {
    expect(vendorError(new ApiError(400, 'VALIDATION_ERROR', 'x', { field: 'sentAt', createdAt: '2026-12-01T09:30:00.000Z' }))).toMatch(/^La data di invio non può essere precedente alla registrazione della contestazione \(1 dicembre 2026/);
  });

  it('409 del presidio: penale chiesta, fascicolo congelato, prova già registrata, verifica chiusa', () => {
    expect(vendorError(new ApiError(409, 'PENALTY_PROVIDED', 'x'))).toMatch(/penale/i);
    expect(vendorError(new ApiError(409, 'RENEWAL_DOSSIER_FROZEN', 'x'))).toMatch(/fascicolo/i);
    expect(vendorError(new ApiError(409, 'OWN_TEST_RESULTS_RECORDED', 'x'))).toMatch(/risultati/);
    expect(vendorError(new ApiError(409, 'ASSESSMENT_NOT_EDITABLE', 'x'))).toMatch(/verifica/i);
  });

  it('403 segregazione dei ruoli: la frase lo dice', () => {
    expect(vendorError(new ApiError(403, 'SEGREGATION_OF_DUTIES', 'x'))).toMatch(/^Non puoi farlo tu, per la separazione dei compiti/);
  });
});

describe('Fornitori: azioni e link', () => {
  it('le chiavi d’azione del backend portano alla pagina giusta; le chiavi inventate non esistono più', () => {
    expect(actionHref({ kind: 'copy_letter', label: 'Copia', disputeId: 'd1' } as never, 'v1')).toBe('/fornitori/v1/contestazioni/d1');
    expect(actionHref({ kind: 'open_task', label: 'Apri', taskId: 't1' } as never, 'v1')).toBe('/attivita/t1');
    expect(actionHref({ kind: 'record_reply', label: 'x', disputeId: 'd1' } as never, 'v1')).toBeNull();
  });

  it('attività senza vendorId (contestazione, verifica, contratto): link alla rotta che lo ricava', () => {
    expect(vendorTaskHref({ vendorId: null, vendorDisputeId: 'd1', vendorAssessmentId: null, contractId: 'c1' } as never)).toEqual({ to: '/fornitori/apri/contestazione/d1', label: 'Apri la contestazione' });
    expect(vendorTaskHref({ vendorId: null, vendorDisputeId: null, vendorAssessmentId: 'a1', contractId: null } as never)).toEqual({ to: '/fornitori/apri/verifica/a1', label: 'Apri la verifica' });
  });

  it('stato della verifica (0.9.2): si usa lo stato esplicito del server, non si deduce', () => {
    expect(assessmentCellLabel({ assessmentState: 'in_decision', assessmentStateLabel: 'In decisione', assessmentLabel: 'Da fare' })).toBe('In decisione');
    expect(assessmentCellLabel({ assessmentState: 'decided', assessmentStateLabel: 'Decisa e valida', assessmentLabel: 'Adeguata con condizioni' })).toBe('Adeguata con condizioni');
    expect(assessmentCellLabel({ assessmentState: 'expired', assessmentStateLabel: 'Scaduta', assessmentLabel: 'Da fare' })).toBe('Scaduta');
    // impiego di un altro responsabile (T-148): nessuno stato, nessun esito dedotto
    expect(assessmentCellLabel({ assessmentState: null, assessmentStateLabel: null, assessmentLabel: 'Da fare' })).toBe('Non è un tuo impiego');
  });
});

describe('Fornitori: errori dei moduli 0.9.2 in parole semplici', () => {
  it('prova su nostri casi e accordo sui dati (409)', () => {
    expect(vendorError(new ApiError(409, 'CRITERIA_FROZEN', 'x'))).toMatch(/^I criteri della prova sono già bloccati/);
    expect(vendorError(new ApiError(409, 'CRITERIA_NOT_FROZEN', 'x'))).toMatch(/^Prima blocca i criteri/);
    expect(vendorError(new ApiError(409, 'DPA_MISSING', 'x'))).toMatch(/non ha ancora un accordo sul trattamento dei dati/);
  });

  it('esigibilità diversa dalla proposta: dice la proposta e la famiglia', () => {
    const t = vendorError(new ApiError(400, 'VALIDATION_ERROR', 'x', { field: 'enforceableRationale', family: 'change_notice', proposed: false }));
    expect(t).toBe('La piattaforma propone «non si può far valere» per «Preavviso delle modifiche». Se scegli diversamente, scrivi perché (almeno 10 caratteri), oppure lascia decidere alla piattaforma.');
  });

  it('allegati di un altro fornitore', () => {
    expect(vendorError(new ApiError(400, 'VALIDATION_ERROR', 'x', { field: 'documentIds' }))).toMatch(/non è un documento di questo fornitore/);
  });
});

describe('Fornitori: termini delle clausole in italiano (niente chiavi tecniche)', () => {
  it('chiavi note con etichetta; sconosciute con un ripiego leggibile; ritorno alla chiave quando si salva', () => {
    expect(termLabel('noticeDays')).toBe('Giorni di preavviso');
    expect(termText('noticeDays', 30)).not.toMatch(/noticeDays/);
    expect(termLabel('maxDowntimeHours')).not.toMatch(/[A-Z]/);
    expect(termText('maxDowntimeHours', 4)).toMatch(/ore: 4$/i);
    expect(termLabel('penalty_cap_eur')).not.toContain('_');
    expect(termKey('Giorni di preavviso')).toBe('noticeDays');
    expect(termKey('Penale per ora')).toBe('Penale per ora');
  });
});
