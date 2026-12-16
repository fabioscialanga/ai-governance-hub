/**
 * Sessioni dimostrative del Wizard, create con il servizio vero (stesse regole, stessi eventi):
 * 1. Beta S.r.l. — «Priorità dei reclami clienti» (Luca Bianchi): conclusa e inviata, in attesa dell'esame di
 *    Compliance (Marta Gallo). È in Beta perché l'invio crea un impiego nel registro e Alfa riproduce i mockup
 *    (14 impieghi, score 80). Esito proposto «rischio minimo» con esame obbligatorio: il cancello delle persone scatta perché
 *    il sistema dà un punteggio a clienti identificabili.
 * 2. Alfa S.p.A. — «Sintesi dei verbali di produzione» (Sara Vitale): interrotta a metà, riparte dalla scheda «chi riguarda il
 *    risultato» (Q-PER-01).
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { createSession, recordAnswer, saveStory, submitSession } from '../wizard/service.js';
import { TENANT, USER } from './ids.js';

const P = (userId: string, name: string, role: Principal['role'], tenantId = TENANT.alfa): Principal => ({
  userId,
  name,
  role,
  tenantId,
  tenantName: tenantId === TENANT.alfa ? 'Alfa S.p.A.' : 'Beta S.r.l.',
  authMethod: 'demo',
});

type Step = [cardId: string, rows: Record<string, string[]>];

export const WIZARD_DEMO_TITLES = { submitted: 'Priorità dei reclami clienti', interrupted: 'Sintesi dei verbali di produzione' };

export async function seedWizardDemo(db: Db): Promise<{ submitted: string; interrupted: string }> {
  const submitted = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.beta}, true)`);
    const play = async (p: Principal, id: string, steps: Step[]) => {
      for (const [cardId, rows] of steps) await recordAnswer(tx, p, id, { cardId, rows });
    };
    const luca = P(USER.luca, 'Luca Bianchi', 'system_owner', TENANT.beta);
    const a = await createSession(tx, luca, { title: WIZARD_DEMO_TITLES.submitted });
    await saveStory(tx, luca, a.id, {
      text:
        'Vorremmo usare il modulo di intelligenza artificiale del nostro gestionale dei reclami per dare a ogni reclamo dei clienti un punteggio di priorità. ' +
        'Il punteggio serve al servizio clienti per decidere quali richiamare per primi e a chi proporre un buono sconto. ' +
        'Il modulo lo configuriamo noi, ma è del fornitore del gestionale. Entrano nome, contatti e testo del reclamo.',
    });
    await play(luca, a.id, [
      ['Q-STA-01', { stato: ['idea'], data: ['2027-03-01'], come: ['impara'], usi: ['una'] }],
      ['Q-PER-01', { risposta: ['clienti'] }],
      ['Q-PRH-01', { risposta: ['nessuna'] }],
      ['Q-PER-02', { risposta: ['punteggio'] }],
      ['Q-PER-03', { risposta: ['commerciale'] }],
      ['Q-ROL-01', { chi: ['fornitore_configurato'], uso: ['solo_noi'], nome: ['fornitore'] }],
      ['Q-TRA-01', { parla: ['colleghi'], crea: ['no'] }],
      ['Q-DAT-01', { risposta: ['nomi'] }],
      ['Q-DAT-02', { quanti: ['no'] }],
    ]);
    await submitSession(tx, luca, a.id);
    return a.id;
  });
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.alfa}, true)`);
    const play = async (p: Principal, id: string, steps: Step[]) => {
      for (const [cardId, rows] of steps) await recordAnswer(tx, p, id, { cardId, rows });
    };
    const sara = P(USER.sara, 'Sara Vitale', 'system_owner');
    const b = await createSession(tx, sara, { title: WIZARD_DEMO_TITLES.interrupted });
    await saveStory(tx, sara, b.id, {
      text: 'Un assistente che legge i verbali dei turni di produzione e scrive una sintesi per il responsabile di stabilimento, con i fermi macchina e le cause.',
    });
    await play(sara, b.id, [
      ['Q-STA-01', { stato: ['prova'], data: ['2027-02-01'], prova: ['no'], come: ['impara'], usi: ['una'] }],
    ]);
    return { submitted, interrupted: b.id };
  });
}
