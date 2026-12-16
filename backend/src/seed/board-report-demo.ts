/**
 * Dati dimostrativi del presidio «Relazione al vertice» su un database GIÀ POPOLATO, SENZA azzerarlo
 * (`npm run db:seed:board`). Prima: `npm run db:migrate` (migrazione 0041). Idempotente: se Alfa ha già una relazione
 * non aggiunge nulla. Non cancella nulla e non scrive a mano nel registro: passa dalle stesse funzioni delle rotte
 * (`domain/board-report.ts`), con l'orologio fissato alle date della storia, così la storia e le regole sono quelle vere.
 *
 * Alfa (presidio attivo nel seed):
 * - seduta del 21/9/2026: relazione approvata da Roberto Lombardi, con una decisione e due azioni decise dal vertice
 *   (Franco Serra verificato da Laura Conti; Laura Conti verificata da Franco Serra);
 * - seduta del 22/12/2026: relazione preparata da Laura Conti, in revisione da Franco Serra, con tre messaggi chiave
 *   e due decisioni richieste (Selezione CV; rinnovo del fornitore del modello linguistico). L'attività del seed
 *   «board_report» (…-0006) risulta superata dalla relazione (la sua classificazione non si può cambiare: 0024).
 * Beta: presidio spento, nessun dato. Usa DATABASE_ADMIN_URL (proprietario dello schema, con RLS per tenant).
 */
import 'dotenv/config';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { tenants, users } from '../db/schema.js';
import { withTenant, type Db, type Tx } from '../db/client.js';
import { boardReports } from '../db/schema-board.js';
import { assertDevelopmentEnv } from '../config.js';
import { setReferenceDate } from '../util/dates.js';
import { withFixedClock } from '../util/clock.js';
import type { Principal, Role } from '../auth/types.js';
import { activeModules } from '../domain/modules.js';
import { boardAddRequest, boardApprove, boardCreateReport, boardRecordOutcome, boardReview, boardSaveNotes, boardSubmit } from '../domain/board-report.js';
import { SYSTEM, TENANT, USER } from './ids.js';

async function principal(tx: Tx, id: string): Promise<Principal> {
  const [u] = await tx.select({ id: users.id, name: users.name, role: users.role, tenantId: users.tenantId }).from(users).where(eq(users.id, id));
  if (!u) throw new Error(`persona dimostrativa assente: ${id}`);
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, u.tenantId));
  return { userId: u.id, name: u.name, role: u.role as Role, tenantId: u.tenantId, tenantName: t?.name ?? '', authMethod: 'demo' };
}
const at = (s: string) => new Date(s);

/** Restituisce l'elenco di ciò che ha creato. */
export async function seedBoardDemo(db: Db): Promise<string[]> {
  const log: string[] = [];
  const done = await withTenant(db, TENANT.alfa, async (tx) => {
    if (!(await activeModules(tx, TENANT.alfa)).has('board_reporting')) {
      log.push('Alfa: presidio «Relazione al vertice» spento, nessun dato aggiunto');
      return true;
    }
    const [exists] = await tx.select({ id: boardReports.id }).from(boardReports).where(eq(boardReports.tenantId, TENANT.alfa)).limit(1);
    if (exists) {
      log.push('Alfa: relazioni già presenti, nessun dato aggiunto');
      return true;
    }
    return false;
  });
  if (done) return log;

  /* 1. Seduta del 21/9/2026: preparata a inizio settembre, approvata in seduta */
  setReferenceDate('2026-09-08');
  try {
    await withTenant(db, TENANT.alfa, async (tx) => {
      const laura = await principal(tx, USER.laura);
      const fserra = await principal(tx, USER.fserra);
      const roberto = await principal(tx, USER.roberto);
      const r = await withFixedClock(at('2026-09-08T08:00:00Z'), () => boardCreateReport(tx, laura, { meetingDate: '2026-09-21', periodFrom: '2026-06-23', periodTo: '2026-09-20' }));
      const { q } = await withFixedClock(at('2026-09-08T09:00:00Z'), () =>
        boardAddRequest(tx, laura, r.id, {
          question: 'Approvare la policy di uso dell’AI v2.0 e completare il censimento degli strumenti in uso',
          context: 'La policy in vigore non copre gli strumenti generativi usati nelle funzioni di staff; il censimento è parziale.',
          contextNature: 'fact',
          alternatives: [
            { label: 'Approvare la policy e completare il censimento entro novembre', cost: 'circa 10 giornate interne', risksAccepted: 'Nessuno di rilievo', consequences: 'Regole chiare per tutti; censimento completo' },
            { label: 'Rinviare entrambe all’anno prossimo', cost: 'nessuno', risksAccepted: 'Usi non autorizzati non censiti', consequences: 'Il rischio resta senza responsabile' },
          ],
          recommendation: { alternativeKey: 'A', rationale: 'Senza policy aggiornata gli usi non autorizzati non si possono contestare.' },
          resources: 'Circa 10 giornate interne',
          resourcesNature: 'estimate',
          consequenceIfNotDecided: 'Gli strumenti generativi restano senza regole scritte.',
          decideBy: '2026-09-21',
        }),
      );
      await withFixedClock(at('2026-09-08T10:00:00Z'), () =>
        boardSaveNotes(tx, laura, r.id, { authorNotes: [], keyMessages: [{ text: 'La policy di uso dell’AI va aggiornata agli strumenti generativi.', nature: 'fact' }] }),
      );
      await withFixedClock(at('2026-09-10T08:00:00Z'), () => boardSubmit(tx, laura, r.id));
      await withFixedClock(at('2026-09-15T08:00:00Z'), () => boardReview(tx, fserra, r.id, { decision: 'issue' }));
      setReferenceDate('2026-09-21');
      await withFixedClock(at('2026-09-21T10:00:00Z'), () =>
        boardRecordOutcome(tx, roberto, q.id, {
          outcome: 'decided',
          chosenAlternative: 'A',
          rationale: 'Approvata la policy v2.0; il censimento va completato entro novembre.',
          actions: [
            { title: 'Pubblicare la policy di uso dell’AI v2.0', ownerId: USER.fserra, verifierId: USER.laura, dueDate: '2026-10-20', closureCriterion: 'Policy v2.0 pubblicata nella intranet e comunicata a tutte le funzioni.' },
            { title: 'Completare il censimento degli strumenti AI in uso nelle funzioni di staff', ownerId: USER.laura, verifierId: USER.fserra, dueDate: '2026-11-30', closureCriterion: 'Registro degli impieghi aggiornato con tutti gli strumenti delle funzioni di staff.' },
          ],
        }),
      );
      await withFixedClock(at('2026-09-21T11:00:00Z'), () => boardApprove(tx, roberto, r.id, { note: 'Seduta del 21 settembre chiusa.' }));
      log.push('Alfa: relazione della seduta del 21/9/2026 approvata, con due azioni decise dal vertice');
    });
  } finally {
    setReferenceDate(process.env.REFERENCE_DATE?.trim() || null);
  }

  /* 2. Seduta del 22/12/2026: preparata da Laura, in revisione da Franco */
  await withTenant(db, TENANT.alfa, async (tx) => {
    const laura = await principal(tx, USER.laura);
    const r = await boardCreateReport(tx, laura, { meetingDate: '2026-12-22', periodFrom: '2026-10-01', periodTo: '2026-12-21' });
    await boardSaveNotes(tx, laura, r.id, {
      authorNotes: [{ sectionKey: 'score', text: 'Il calo dell’indicatore dipende dal perimetro allargato agli strumenti delle funzioni di staff.', nature: 'opinion' }],
      keyMessages: [
        { text: 'Selezione CV è ad alto rischio e non è ancora in regola con gli adempimenti.', nature: 'fact' },
        { text: 'La disponibilità misurata del fornitore del modello linguistico è sotto il livello promesso.', nature: 'fact' },
        { text: 'Per mettere in regola Selezione CV servono circa 25 giornate interne.', nature: 'estimate' },
      ],
    });
    await boardAddRequest(tx, laura, r.id, {
      question: 'Confermare l’alto rischio di Selezione CV e decidere come usarla fino agli adempimenti',
      context: 'La classificazione è stata riaperta a novembre: i requisiti dell’alto rischio non sono ancora tutti in regola.',
      contextNature: 'fact',
      alternatives: [
        { label: 'Mantenere l’uso attuale', cost: 'nessuno', risksAccepted: 'Esclusioni automatiche non riesaminate', consequences: 'Nessun lavoro in più; il rischio resta' },
        { label: 'Sospendere l’esclusione automatica sotto soglia', cost: 'circa 25 giornate interne', risksAccepted: 'Tempi di selezione più lunghi', consequences: 'Ogni esclusione la decide una persona' },
        { label: 'Dismettere l’impiego', cost: 'da stimare', risksAccepted: 'Ritorno al processo manuale', consequences: 'Il rischio sparisce con l’impiego' },
      ],
      recommendation: { alternativeKey: 'B', rationale: 'Toglie il rischio maggiore senza fermare il servizio.' },
      resources: 'Circa 25 giornate interne',
      resourcesNature: 'estimate',
      consequenceIfNotDecided: 'Le esclusioni automatiche continuano senza riesame umano.',
      decideBy: '2027-01-31',
      links: [{ label: 'Impiego Selezione CV', href: `/sistemi/${SYSTEM.selezioneCv}` }],
    });
    await boardAddRequest(tx, laura, r.id, {
      question: 'Come impostare il rinnovo del contratto con il fornitore del modello linguistico in scadenza il 30 giugno 2027',
      context: 'Disponibilità misurata 99,1% contro il 99,7% promesso; il fornitore dichiara 99,6%.',
      contextNature: 'third_party',
      alternatives: [
        { label: 'Rinnovare chiedendo livelli di servizio sulla qualità e una prova di esportazione dei dati', cost: 'da negoziare', risksAccepted: 'Dipendenza dallo stesso fornitore', consequences: 'Contratto più tutelante; trattativa più lunga' },
        { label: 'Valutare un’alternativa prima di trattare', cost: 'circa 10 giornate interne', risksAccepted: 'Tempi stretti sul rinnovo', consequences: 'Più potere negoziale; serve una prova comparativa' },
        { label: 'Rinnovare alle condizioni attuali', cost: 'invariato', risksAccepted: 'Livelli di servizio già sotto soglia', consequences: 'Nessun lavoro in più; i problemi restano' },
      ],
      recommendation: { alternativeKey: 'A', rationale: 'Le misure di novembre sono sotto il livello promesso: servono tutele nel nuovo contratto.' },
      resources: 'Nessuna risorsa in più oltre alla trattativa',
      resourcesNature: 'estimate',
      consequenceIfNotDecided: 'Il contratto si rinnova o scade senza una posizione decisa dal vertice.',
      decideBy: '2027-03-31',
    });
    await boardSubmit(tx, laura, r.id);
    log.push('Alfa: relazione della seduta del 22/12/2026 in revisione da Franco Serra, con due decisioni richieste');
  });
  return log;
}

export async function upgradeBoard(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = await db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, TENANT.alfa)));
    if (!all.length) return ['Organizzazione dimostrativa Alfa assente: nessun dato dimostrativo aggiunto'];
    return await seedBoardDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'board-report-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeBoard(url)
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
