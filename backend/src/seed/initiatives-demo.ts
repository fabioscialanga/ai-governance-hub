/**
 * Dati dimostrativi di «Iniziative e valore» (contratto ini-0.1.0) su un database GIÀ POPOLATO, SENZA azzerarlo
 * (`npm run db:seed:initiatives`). Prima: `npm run db:migrate` (migrazione 0045). Idempotente: se l'organizzazione ha già
 * iniziative non aggiunge nulla. Non scrive a mano nel registro: tutto passa dalle stesse funzioni delle rotte
 * (`domain/initiatives-service.ts`), con le loro regole (punto unico, SoD-INI) e i loro eventi; solo l'attivazione del
 * presidio è scritta qui, con il suo evento, come negli altri script dimostrativi.
 *
 * Alfa (enterprise), presidio «Iniziative e valore» attivo:
 *  - INI-2026-01 «Lettura automatica delle pratiche» (Analisi Documenti), proposta da Marco Bianchi, approvata da Roberto
 *    Lombardi il 14/1/2026; prima misura (Laura Conti, 15/10/2026): 31 minuti contro 40 del gruppo di controllo, il 75%
 *    dell'obiettivo; il beneficio economico non è stato misurato; riesame aperto per il vertice.
 *  - INI-2026-02 «Selezione CV più rapida» (Selezione CV), proposta da Giulia, rinviata dal vertice il 20/11/2026.
 *  - INI-2026-03 «Assistente interno per le richieste» (SmartHub), proposta da Chiara (Acquisti), in attesa del vertice.
 *  - Capacità condivisa 2026: 38.000 €.
 * Beta (light): una bozza su Chatbot Spedizioni.
 * Nomi e organizzazioni sono di fantasia. Usa DATABASE_ADMIN_URL (proprietario dello schema, con RLS per tenant).
 */
import 'dotenv/config';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, sql } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { tenantModules, tenants, users } from '../db/schema.js';
import { withTenant, type Db, type Tx } from '../db/client.js';
import { assertDevelopmentEnv } from '../config.js';
import { setReferenceDate } from '../util/dates.js';
import type { Principal, Role } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { activeModules } from '../domain/modules.js';
import { MODULE as VALUE_MODULE } from '../domain/initiatives-rules.js';
import {
  addCapacityCost,
  addInitiativeBenefit,
  addInitiativeCost,
  createInitiative,
  decideInitiativeApproval,
  loadInitiative,
  patchInitiativeDraft,
  putInitiativeZeroReason,
  recordBenefitMeasurement,
  recordBenefitNotMeasured,
  recordInitiativeBaseline,
  refreshInitiatives,
  submitInitiative,
  type BenefitBody,
  type CostBody,
} from '../domain/initiatives-service.js';
import type { CostCategory } from '../domain/initiatives-rules.js';
import { SYSTEM, TENANT, USER } from './ids.js';

async function principal(tx: Tx, id: string): Promise<Principal> {
  const [u] = await tx.select({ id: users.id, name: users.name, role: users.role, tenantId: users.tenantId }).from(users).where(eq(users.id, id));
  if (!u) throw new Error(`persona dimostrativa assente: ${id}`);
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, u.tenantId));
  return { userId: u.id, name: u.name, role: u.role as Role, tenantId: u.tenantId, tenantName: t?.name ?? '', authMethod: 'demo' };
}

async function activate(tx: Tx, tenantId: string, actorId: string, log: string[], label: string) {
  if ((await activeModules(tx, tenantId)).has(VALUE_MODULE)) return;
  const actor = await principal(tx, actorId);
  const [row] = await tx.select().from(tenantModules).where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.module, VALUE_MODULE)));
  if (row) await tx.update(tenantModules).set({ active: true, changedAt: new Date(), changedBy: actorId }).where(eq(tenantModules.id, row.id));
  else await tx.insert(tenantModules).values({ tenantId, module: VALUE_MODULE, active: true, changedBy: actorId });
  await recordEvent(tx, actor, tenantId, {
    action: 'module.activated',
    entityType: 'tenant_module',
    summary: 'Presidio "Iniziative e valore" attivato (dati dimostrativi)',
    rationale: 'Attivazione per i dati dimostrativi delle iniziative.',
    before: { module: VALUE_MODULE, active: false },
    after: { module: VALUE_MODULE, active: true },
  });
  log.push(`${label}: presidio «Iniziative e valore» attivato`);
}

const planned = (category: CostCategory, period: string, amountEur: number, over: Partial<CostBody> = {}): CostBody => ({
  category,
  nature: 'recurring',
  kind: 'planned',
  period,
  amountEur,
  isEstimate: true,
  afterRetirement: false,
  source: 'estimate',
  ...over,
});

/** Un passo alla volta, ciascuno nella sua transazione e alla sua data: se un passo fallisce, gli altri restano. */
async function step<T>(db: Db, tenantId: string, day: string, log: string[], label: string, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  setReferenceDate(day);
  try {
    return await withTenant(db, tenantId, fn);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    log.push(`${label}: non riuscito (${err.code ?? ''} ${err.message ?? String(e)})`);
    return null;
  }
}

async function initiativeOne(db: Db, log: string[]) {
  const id = await step(db, TENANT.alfa, '2026-01-07', log, 'INI-2026-01', async (tx) => {
    const marco = await principal(tx, USER.marco);
    const ini = await createInitiative(tx, marco, {
      title: 'Lettura automatica delle pratiche',
      objectiveText: 'Ridurre il tempo di lavorazione di una pratica nell’ufficio pratiche da 42 a 30 minuti',
      processName: 'Lavorazione delle pratiche in ingresso',
      origin: 'planned',
      systemIds: [SYSTEM.analisiDocumenti],
    });
    await patchInitiativeDraft(tx, marco, ini.id, { withoutAi: 'Assumere due persone a tempo determinato per smaltire l’arretrato delle pratiche', version: ini.version });
    // otto voci, 182.000 € in tre anni
    await addInitiativeCost(tx, marco, ini.id, planned('compute', '2026', 30000, { note: 'Calcolo per Lumenra Docs, tre anni' }));
    await addInitiativeCost(tx, marco, ini.id, planned('licences_services', '2026', 36000, { source: 'contract', isEstimate: false, note: 'Licenze Altavela AI' }));
    await addInitiativeCost(tx, marco, ini.id, planned('data', '2026', 12000, { nature: 'one_off', note: 'Pulizia dell’archivio delle pratiche' }));
    await addInitiativeCost(tx, marco, ini.id, { ...planned('people_consulting', '2026', 0), amountEur: undefined, internalDays: 60, nature: 'one_off', note: 'Tempo dell’ufficio per la messa a punto' });
    await addInitiativeCost(tx, marco, ini.id, planned('integration', '2026', 28000, { nature: 'one_off', note: 'Collegamento al protocollo su Cirrolux Cloud' }));
    await addInitiativeCost(tx, marco, ini.id, planned('operations', '2026', 30000));
    await addInitiativeCost(tx, marco, ini.id, planned('decommissioning', '2028', 4000, { nature: 'one_off', source: 'exit_plan' }));
    await addInitiativeCost(tx, marco, ini.id, planned('decommissioning', '2029', 2000, { nature: 'one_off', source: 'exit_plan', afterRetirement: true, note: 'Conservazione dei dati dopo lo spegnimento' }));
    await addInitiativeCost(tx, marco, ini.id, planned('compliance', '2026', 16000));
    await addInitiativeBenefit(tx, marco, ini.id, {
      family: 'operational',
      metric: 'Tempo medio di lavorazione di una pratica',
      unit: 'minuti',
      definition: 'Minuti medi dalla presa in carico alla chiusura, dal registro delle pratiche',
      direction: 'decrease',
      targetValue: 30,
      comparisonMethod: 'control_group',
      comparisonNote: 'L’ufficio di Verona non usa ancora il sistema',
      firstMeasureOn: '2026-10-01',
      measuredOnStaff: false,
      isPrimary: true,
    } satisfies BenefitBody);
    await addInitiativeBenefit(tx, marco, ini.id, {
      family: 'economic',
      metric: 'Ore di straordinario dell’ufficio pratiche',
      unit: 'ore al mese',
      definition: 'Ore di straordinario autorizzate al mese nell’ufficio pratiche, dalle buste paga',
      direction: 'decrease',
      targetValue: 80,
      comparisonMethod: 'adjusted_periods',
      comparisonNote: 'Stesso trimestre dell’anno prima, corretto per il numero di pratiche',
      firstMeasureOn: '2026-10-01',
      measuredOnStaff: false,
      realisingDecision: 'Il responsabile dell’ufficio riduce gli straordinari autorizzati',
      isPrimary: false,
    } satisfies BenefitBody);
    return ini.id;
  });
  if (!id) return;
  await step(db, TENANT.alfa, '2026-01-09', log, 'INI-2026-01 (valori di partenza)', async (tx) => {
    const laura = await principal(tx, USER.laura);
    const bens = await tx.execute(sql`select id, family from initiative_benefits where tenant_id = ${TENANT.alfa} and initiative_id = ${id}`);
    for (const b of bens.rows as { id: string; family: string }[]) {
      const v = b.family === 'operational' ? { value: 42, period: '2025-Q4', source: 'Registro delle pratiche' } : { value: 120, period: '2025-Q4', source: 'Buste paga dell’ufficio' };
      await recordInitiativeBaseline(tx, laura, id, b.id, v);
    }
  });
  await step(db, TENANT.alfa, '2026-01-12', log, 'INI-2026-01 (invio)', async (tx) => {
    const marco = await principal(tx, USER.marco);
    const ini = (await loadInitiative(tx, TENANT.alfa, id))!;
    await submitInitiative(tx, marco, id, ini.version);
  });
  const ok = await step(db, TENANT.alfa, '2026-01-14', log, 'INI-2026-01 (approvazione)', async (tx) => {
    const roberto = await principal(tx, USER.roberto);
    await decideInitiativeApproval(tx, roberto, id, { decision: 'approve', rationale: 'Il caso è completo e il confronto con l’ufficio di Verona è credibile' });
    return true;
  });
  if (!ok) return;
  // costi sostenuti nel 2026 (Acquisti): 41.280 €
  await step(db, TENANT.alfa, '2026-09-30', log, 'INI-2026-01 (costi sostenuti)', async (tx) => {
    const chiara = await principal(tx, USER.chiara);
    const actual = (category: CostCategory, amountEur: number): CostBody => ({ ...planned(category, '2026', amountEur), kind: 'actual', isEstimate: false, source: 'contract' });
    await addInitiativeCost(tx, chiara, id, actual('compute', 7480));
    await addInitiativeCost(tx, chiara, id, actual('licences_services', 12000));
    await addInitiativeCost(tx, chiara, id, actual('integration', 21800));
  });
  await step(db, TENANT.alfa, '2026-10-15', log, 'INI-2026-01 (prima misura)', async (tx) => {
    await refreshInitiatives(tx, TENANT.alfa);
    const laura = await principal(tx, USER.laura);
    const bens = await tx.execute(sql`select id, family from initiative_benefits where tenant_id = ${TENANT.alfa} and initiative_id = ${id}`);
    for (const b of bens.rows as { id: string; family: string }[]) {
      if (b.family === 'operational') {
        await recordBenefitMeasurement(tx, laura, id, b.id, {
          period: '2026-Q3',
          measuredOn: '2026-10-12',
          observedValue: 31,
          comparisonValue: 40,
          provenance: 'fact',
          aggregation: 'org_unit',
          eligibleCases: 1840,
          treatedCases: 1510,
          source: 'Registro delle pratiche',
        });
      } else {
        await recordBenefitNotMeasured(tx, laura, id, b.id, 'Le buste paga del trimestre non erano ancora chiuse alla data della misura');
      }
    }
  });
  log.push('INI-2026-01: approvata, misurata al 75% dell’obiettivo, riesame aperto per il vertice');
}

async function initiativeTwo(db: Db, log: string[]) {
  const id = await step(db, TENANT.alfa, '2026-11-10', log, 'INI-2026-02', async (tx) => {
    const giulia = await principal(tx, USER.giulia);
    const ini = await createInitiative(tx, giulia, {
      title: 'Selezione CV più rapida',
      objectiveText: 'Arrivare al primo colloquio in 14 giorni dalla chiusura dell’annuncio invece di 21',
      processName: 'Prima selezione delle candidature',
      origin: 'planned',
      systemIds: [SYSTEM.selezioneCv],
    });
    await patchInitiativeDraft(tx, giulia, ini.id, { withoutAi: 'Affidare la prima selezione a un’agenzia esterna nei periodi di picco', version: ini.version });
    await addInitiativeCost(tx, giulia, ini.id, planned('compute', '2027', 8000));
    await addInitiativeCost(tx, giulia, ini.id, planned('licences_services', '2027', 24000, { source: 'contract', isEstimate: false }));
    await addInitiativeCost(tx, giulia, ini.id, { ...planned('people_consulting', '2027', 0), amountEur: undefined, internalDays: 30, nature: 'one_off' });
    await addInitiativeCost(tx, giulia, ini.id, planned('integration', '2027', 10000, { nature: 'one_off' }));
    await addInitiativeCost(tx, giulia, ini.id, planned('operations', '2027', 9000));
    await addInitiativeCost(tx, giulia, ini.id, planned('decommissioning', '2029', 3000, { nature: 'one_off', source: 'exit_plan' }));
    await addInitiativeCost(tx, giulia, ini.id, planned('compliance', '2027', 12000));
    await putInitiativeZeroReason(tx, giulia, ini.id, 'data', 'Le candidature sono già nel sistema del personale, non servono dati nuovi');
    await addInitiativeBenefit(tx, giulia, ini.id, {
      family: 'operational',
      metric: 'Giorni dalla chiusura dell’annuncio al primo colloquio',
      unit: 'giorni',
      definition: 'Giorni di calendario fra la chiusura dell’annuncio e il primo colloquio fissato',
      direction: 'decrease',
      targetValue: 14,
      comparisonMethod: 'adjusted_periods',
      comparisonNote: 'Annunci dello stesso semestre dell’anno prima',
      firstMeasureOn: '2027-06-01',
      measuredOnStaff: false,
      isPrimary: true,
    });
    return ini.id;
  });
  if (!id) return;
  await step(db, TENANT.alfa, '2026-11-11', log, 'INI-2026-02 (valore di partenza)', async (tx) => {
    const laura = await principal(tx, USER.laura);
    const [b] = (await tx.execute(sql`select id from initiative_benefits where tenant_id = ${TENANT.alfa} and initiative_id = ${id}`)).rows as { id: string }[];
    await recordInitiativeBaseline(tx, laura, id, b.id, { value: 21, period: '2026-H1', source: 'Calendario dei colloqui' });
  });
  await step(db, TENANT.alfa, '2026-11-12', log, 'INI-2026-02 (invio)', async (tx) => {
    const giulia = await principal(tx, USER.giulia);
    await submitInitiative(tx, giulia, id, (await loadInitiative(tx, TENANT.alfa, id))!.version);
  });
  const ok = await step(db, TENANT.alfa, '2026-11-20', log, 'INI-2026-02 (rinvio)', async (tx) => {
    const roberto = await principal(tx, USER.roberto);
    await decideInitiativeApproval(tx, roberto, id, {
      decision: 'defer',
      rationale: 'Prima di decidere voglio vedere i tempi di assunzione',
      missingElement: 'Manca la stima dei tempi di assunzione con e senza AI',
      deferUntil: '2027-01-15',
    });
    return true;
  });
  if (ok) log.push('INI-2026-02: rinviata dal vertice (manca la stima dei tempi di assunzione), entro il 15/1/2027');
}

async function initiativeThree(db: Db, log: string[]) {
  const id = await step(db, TENANT.alfa, '2026-11-20', log, 'INI-2026-03', async (tx) => {
    const chiara = await principal(tx, USER.chiara);
    const ini = await createInitiative(tx, chiara, {
      title: 'Assistente interno per le richieste',
      objectiveText: 'Risolvere senza passare dall’helpdesk il 55% delle richieste interne, oggi il 35%',
      processName: 'Richieste interne all’helpdesk',
      origin: 'planned',
      systemIds: [SYSTEM.smartHub],
    });
    await patchInitiativeDraft(tx, chiara, ini.id, { withoutAi: 'Ampliare le pagine di aiuto della intranet e il numero di operatori', version: ini.version });
    await addInitiativeCost(tx, chiara, ini.id, planned('compute', '2027', 15000));
    await addInitiativeCost(tx, chiara, ini.id, planned('licences_services', '2027', 27000, { source: 'contract', isEstimate: false, note: 'Abbonamento Altavela AI' }));
    await addInitiativeCost(tx, chiara, ini.id, planned('data', '2027', 6000, { nature: 'one_off', note: 'Riordino delle pagine di aiuto' }));
    await addInitiativeCost(tx, chiara, ini.id, { ...planned('people_consulting', '2027', 0), amountEur: undefined, internalDays: 25, nature: 'one_off' });
    await addInitiativeCost(tx, chiara, ini.id, planned('integration', '2027', 9000, { nature: 'one_off' }));
    await addInitiativeCost(tx, chiara, ini.id, planned('operations', '2027', 12000));
    await addInitiativeCost(tx, chiara, ini.id, planned('decommissioning', '2029', 2500, { nature: 'one_off', source: 'exit_plan' }));
    await addInitiativeCost(tx, chiara, ini.id, planned('compliance', '2027', 5000));
    await addInitiativeBenefit(tx, chiara, ini.id, {
      family: 'operational',
      metric: 'Richieste interne risolte senza l’helpdesk',
      unit: '%',
      definition: 'Quota delle richieste chiuse dall’assistente senza aprire un ticket, sul totale del mese',
      direction: 'increase',
      targetValue: 55,
      comparisonMethod: 'adjusted_periods',
      comparisonNote: 'Stessi mesi dell’anno prima, corretti per il numero di dipendenti',
      firstMeasureOn: '2027-03-01',
      measuredOnStaff: false,
      isPrimary: true,
    });
    return ini.id;
  });
  if (!id) return;
  await step(db, TENANT.alfa, '2026-11-23', log, 'INI-2026-03 (valore di partenza)', async (tx) => {
    const laura = await principal(tx, USER.laura);
    const [b] = (await tx.execute(sql`select id from initiative_benefits where tenant_id = ${TENANT.alfa} and initiative_id = ${id}`)).rows as { id: string }[];
    await recordInitiativeBaseline(tx, laura, id, b.id, { value: 35, period: '2026-Q3', source: 'Statistiche dell’helpdesk' });
  });
  const ok = await step(db, TENANT.alfa, '2026-11-25', log, 'INI-2026-03 (invio)', async (tx) => {
    const chiara = await principal(tx, USER.chiara);
    await submitInitiative(tx, chiara, id, (await loadInitiative(tx, TENANT.alfa, id))!.version);
    return true;
  });
  if (ok) log.push('INI-2026-03: inviata, in attesa della decisione del vertice');
}

async function betaDraft(db: Db, log: string[]) {
  const id = await step(db, TENANT.beta, '2026-11-18', log, 'Beta INI-2026-01', async (tx) => {
    const luca = await principal(tx, USER.luca);
    const ini = await createInitiative(tx, luca, {
      title: 'Meno chiamate sullo stato delle spedizioni',
      objectiveText: 'Ridurre le chiamate per lo stato della spedizione da 1.200 a 800 al mese',
      processName: 'Assistenza clienti sulle spedizioni',
      origin: 'planned',
      systemIds: [SYSTEM.betaChatbot],
    });
    await putInitiativeZeroReason(tx, luca, ini.id, 'data', 'I dati delle spedizioni sono già nel gestionale e non vanno preparati');
    await putInitiativeZeroReason(tx, luca, ini.id, 'integration', 'Il chatbot legge già lo stato delle spedizioni dal gestionale');
    await addInitiativeBenefit(tx, luca, ini.id, {
      family: 'operational',
      metric: 'Chiamate per lo stato della spedizione',
      unit: 'chiamate al mese',
      definition: 'Chiamate al centralino con motivo «dov’è la mia spedizione», dal sistema telefonico',
      direction: 'decrease',
      targetValue: 800,
      comparisonMethod: 'adjusted_periods',
      comparisonNote: 'Stessi mesi dell’anno prima, corretti per il numero di spedizioni',
      firstMeasureOn: '2027-04-01',
      measuredOnStaff: false,
      isPrimary: true,
    });
    return ini.id;
  });
  if (id) log.push('Beta: bozza «Meno chiamate sullo stato delle spedizioni» (1.200 chiamate al mese di partenza, da rilevare)');
}

/** Restituisce l'elenco di ciò che ha creato. */
export async function seedInitiativesDemo(db: Db): Promise<string[]> {
  const log: string[] = [];
  const has = async (tenantId: string) =>
    withTenant(db, tenantId, async (tx) => ((await tx.execute(sql`select 1 from initiatives where tenant_id = ${tenantId} limit 1`)).rows.length > 0));
  try {
    if (await has(TENANT.alfa)) log.push('Alfa: iniziative già presenti, nessun dato aggiunto');
    else {
      await withTenant(db, TENANT.alfa, (tx) => activate(tx, TENANT.alfa, USER.fserra, log, 'Alfa'));
      await initiativeOne(db, log);
      await initiativeTwo(db, log);
      await initiativeThree(db, log);
      await step(db, TENANT.alfa, '2026-11-30', log, 'Capacità 2026', async (tx) => {
        const fserra = await principal(tx, USER.fserra);
        await addCapacityCost(tx, fserra, { ...planned('compute', '2026', 38000), kind: 'actual', isEstimate: false, source: 'contract', note: 'Piattaforma condivisa dei modelli su Cirrolux Cloud' });
        log.push('Alfa: capacità condivisa 2026, 38.000 €');
      });
    }
    if (await has(TENANT.beta)) log.push('Beta: iniziative già presenti, nessun dato aggiunto');
    else {
      await withTenant(db, TENANT.beta, (tx) => activate(tx, TENANT.beta, USER.anna, log, 'Beta'));
      await betaDraft(db, log);
    }
  } finally {
    setReferenceDate(process.env.REFERENCE_DATE?.trim() || null);
  }
  return log;
}

export async function upgradeInitiatives(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, TENANT.alfa));
    if (!all.length) return ['Organizzazione dimostrativa Alfa assente: nessun dato dimostrativo aggiunto'];
    return await seedInitiativesDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'initiatives-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeInitiatives(url)
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
