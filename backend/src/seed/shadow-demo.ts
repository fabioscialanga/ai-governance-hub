/**
 * Dati dimostrativi di «Usi non autorizzati» (contratto shadow-0.1.0, SH.10) su un database GIÀ POPOLATO, senza
 * azzerarlo (`npm run db:seed:shadow`). Prima: `npm run db:migrate` (migrazione 0042). Idempotente: se Alfa ha già il
 * registro delle aree non aggiunge nulla. Non attiva né spegne il presidio (resta la scelta fatta).
 *
 * Sostituisce l'istanza v1 «Usi non autorizzati · 3 casi rilevati»: l'istanza passa a `cancelled` e l'attività di
 * esempio di HR si chiude con esito `superseded` (è l'unico dato esistente che si tocca). Nessun nome di marchio reale.
 * Usa DATABASE_ADMIN_URL (proprietario dello schema: RLS per tenant con `app.tenant_id`).
 */
import 'dotenv/config';
import path from 'node:path';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import type { Db, Executor } from '../db/client.js';
import { assertDevelopmentEnv } from '../config.js';
import { recordEvent } from '../audit/audit.js';
import { setReferenceDate } from '../util/dates.js';
import { codeHash, followUpCode, textArray } from '../domain/shadow-service.js';
import { toolKeyOf } from '../domain/shadow-rules.js';
import { SYSTEM, TASK, TENANT, USER, WORKFLOW, fid } from './ids.js';

/**
 * Codici dimostrativi per provare «Segui la tua segnalazione» (giro 21, T-224): NESSUN codice fisso nel deposito.
 * Si generano a caso a ogni semina (come quelli veri) e compaiono SOLO nell'uscita dello script di semina; questo
 * oggetto li tiene in memoria per i test che seminano nello stesso processo.
 */
export const DEMO_CODES: { sa1: string; sa2: string } = { sa1: '', sa2: '' };
export const SHADOW_IDS = {
  ou: { cc: fid('9', 9001), sales: fid('9', 9002), it: fid('9', 9003), hr: fid('9', 9004), admin: fid('9', 9005), legal: fid('9', 9006), dir: fid('9', 9007), betaOps: fid('9', 9101), betaDir: fid('9', 9102) },
  sa1: fid('9', 9201),
  sa2: fid('9', 9202),
  sa3: fid('9', 9203),
  beta: fid('9', 9301),
  need1: fid('9', 9401),
};
const OU = SHADOW_IDS.ou;

const asTenant = async <T>(db: Db, tenantId: string, fn: (tx: Executor) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
const j = (v: unknown) => JSON.stringify(v);

async function event(tx: Executor, tenantId: string, caseId: string, day: string, actor: { id: string | null; name: string }, action: string, summary: string, rationale: string | null = null, atDayStart = false) {
  await tx.execute(sql`insert into shadow_ai_case_events (tenant_id, case_id, occurred_on, at_day_start, actor_id, actor_name, action, summary, rationale)
    values (${tenantId}, ${caseId}, ${day}, ${atDayStart}, ${actor.id}, ${actor.name}, ${action}, ${summary}, ${rationale})`);
}
async function task(tx: Executor, tenantId: string, o: { category: string; title: string; caseId: string | null; needId?: string; assignee: string; due: string; note: string; created: string; label: string }) {
  await tx.execute(sql`insert into tasks (tenant_id, kind, category, module, title, summary_title, context_label, note, facts, due_date, subject_type, subject_id, assignee_id, allowed_actions, created_at)
    values (${tenantId}, 'action', ${o.category}, 'shadow_ai', ${o.title}, ${o.title}, 'Usi non autorizzati', ${o.note}, ${j([{ label: 'Caso', value: o.label }])}::jsonb, ${o.due},
            ${o.caseId ? 'shadow_ai_case' : 'shadow_ai_need'}, ${o.caseId ?? o.needId}, ${o.assignee}, '[]'::jsonb, ${`${o.created}T00:00:00.000Z`})`);
}
const PERSON = (id: string, name: string) => ({ id, name });
const PLATFORM = { id: null, name: 'Piattaforma' };
const ANON = { id: null, name: 'Segnalazione anonima' };

export async function seedShadowDemo(db: Db): Promise<string[]> {
  const out: string[] = [];
  const names = new Map((await db.execute(sql`select id, name from users`)).rows.map((r) => [String(r.id), String(r.name)]));
  const nm = (id: string) => names.get(id) ?? '—';
  const done = await asTenant(db, TENANT.alfa, async (tx) => (await tx.execute(sql`select 1 from shadow_org_units where tenant_id = ${TENANT.alfa} limit 1`)).rows.length > 0);
  if (done) return ['Usi non autorizzati: dati dimostrativi già presenti, nulla da aggiungere'];
  DEMO_CODES.sa1 = followUpCode();
  DEMO_CODES.sa2 = followUpCode();

  await asTenant(db, TENANT.alfa, async (tx) => {
    const T = TENANT.alfa;
    const units: [string, string, string][] = [
      [OU.cc, 'Customer care', USER.sara], [OU.sales, 'Vendite', USER.marco], [OU.it, 'Sistemi informativi', USER.paolo], [OU.hr, 'Risorse umane', USER.davide],
      [OU.admin, 'Amministrazione e acquisti', USER.chiara], [OU.legal, 'Legale e compliance', USER.laura], [OU.dir, 'Direzione', USER.fserra],
    ];
    for (const [id, name, resp] of units) await tx.execute(sql`insert into shadow_org_units (id, tenant_id, name, responsible_id) values (${id}, ${T}, ${name}, ${resp})`);
    // catalogo: proposta di chi ha l'impiego (o del CAIO), approvazione di Compliance (persona diversa)
    const catalog: [string, string, string[], string, string][] = [
      [SYSTEM.supportoClienti, 'Bozze di risposta ai clienti, riepilogo delle richieste, ricerca nella base di conoscenza.', ['customer_personal_data', 'public_info_only'], 'Rileggi sempre la bozza prima di inviarla. Non inserire dati sanitari o particolari.', 'Dal gestionale dell’assistenza, pulsante «Suggerisci risposta». Accesso già attivo per Customer care.'],
      [SYSTEM.analisiDocumenti, 'Riassunto e confronto di documenti e contratti interni, estrazione di scadenze.', ['confidential_business', 'public_info_only'], 'I risultati vanno controllati da chi conosce il documento. Non usarlo per decisioni su persone.', 'Chiedi l’accesso al tuo responsabile: lo abilita Sistemi informativi in un giorno lavorativo.'],
    ];
    for (const [sys, uses, data, cautions, access] of catalog) {
      const owner = (await tx.execute(sql`select owner_id from ai_systems where tenant_id = ${T} and id = ${sys}`)).rows[0]?.owner_id as string | undefined;
      const proposer = owner && owner !== USER.laura ? owner : USER.fserra;
      await tx.execute(sql`insert into shadow_ai_catalog_entries (tenant_id, system_id, allowed_uses, allowed_data, cautions, how_to_access, status, proposed_by, proposed_on, approved_by, approved_on)
        values (${T}, ${sys}, ${uses}, ${textArray(data)}, ${cautions}, ${access}, 'approved', ${proposer}, '2026-11-10', ${USER.laura}, '2026-11-12')`);
    }

    /* SA-2026-001 · Customer care · anonima · alto · contenuto · bisogno a Sara */
    const tool1 = 'Assistente di scrittura in versione gratuita';
    await tx.execute(sql`insert into shadow_ai_cases (id, tenant_id, code, version, tool_name, tool_key, reported_org_unit_id, org_unit_id, org_unit_confirmed, channel, users_band, step, detected_on, created_on, risk, containment, need)
      values (${SHADOW_IDS.sa1}, ${T}, 'SA-2026-001', 1, ${tool1}, ${toolKeyOf(tool1)}, ${OU.cc}, ${OU.cc}, true, 'anonymous_form', '2_5', 'need', '2026-11-24', '2026-11-24',
        ${j({ dataInvolved: ['customer_personal_data'], outputsUsedFor: ['internal_drafts', 'sent_to_customers'], vendorLocation: 'non_eu', specificRisk: 'high', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: { personalData: 'yes' }, savedOn: '2026-11-25' })}::jsonb,
        ${j({ measure: 'data_restriction', note: 'Divieto di inserire dati dei clienti, comunicato all’area', blockCondition: null, blockRationale: null, alternativeSystemId: null, savedOn: '2026-11-25', blockStatus: null, blockOn: null, blockDecisionRationale: null })}::jsonb,
        ${j({ activity: null, frequency: null, expectedBenefit: null, hrConsulted: true, describedOn: null })}::jsonb)`);
    await tx.execute(sql`insert into shadow_ai_planes (tenant_id, case_id, slot, planes, status, outcome, rationale, assessed_by, assessed_on)
      values (${T}, ${SHADOW_IDS.sa1}, 'personal_data', ${textArray(['personalData'])}, 'assessed', 'breach_not_notifiable', 'Nomi e numeri d’ordine di pochi clienti, nessun dato particolare: rischio per le persone improbabile.', ${USER.laura}, '2026-11-25')`);
    for (const [step, u, d] of [['risk', USER.laura, '2026-11-25'], ['containment', USER.paolo, '2026-11-25']] as const) await tx.execute(sql`insert into shadow_ai_contributions (tenant_id, case_id, step, user_id, on_day) values (${T}, ${SHADOW_IDS.sa1}, ${step}, ${u}, ${d})`);
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-24', ANON, 'shadow_ai.report_received', 'Segnalazione ricevuta', null, true);
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-24', PLATFORM, 'shadow_ai.case_opened', `Caso aperto da una segnalazione: ${tool1} · Customer care`, null, true);
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-25', PERSON(USER.laura, nm(USER.laura)), 'shadow_ai.risk_saved', 'Rischio valutato: rischio alto; area confermata (Customer care)');
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-25', PERSON(USER.laura, nm(USER.laura)), 'shadow_ai.plane_assessed', 'Dati personali: violazione possibile ma non da comunicare (rischio improbabile)', 'Nomi e numeri d’ordine di pochi clienti, nessun dato particolare: rischio per le persone improbabile.');
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-25', PERSON(USER.paolo, nm(USER.paolo)), 'shadow_ai.containment_saved', 'Misura: divieto di inserire certi dati', 'Divieto di inserire dati dei clienti, comunicato all’area');
    await event(tx, T, SHADOW_IDS.sa1, '2026-11-28', PLATFORM, 'shadow_ai.migrated', 'Caso nato dall’istanza «3 casi rilevati»: l’analisi del bisogno passa da HR al responsabile dell’area (HR resta consultata)');
    await task(tx, T, { category: 'shadow_ai_need', title: 'Descrivere di che cosa c’è bisogno', caseId: SHADOW_IDS.sa1, assignee: USER.sara, due: '2026-12-10', created: '2026-11-28', label: `SA-2026-001 · ${tool1} · Customer care`, note: `Nel tuo ufficio si usa ${tool1} per «rispondere più in fretta alle email dei clienti». Descrivi di che cosa c’è bisogno: serve a trovare un’alternativa, non a sanzionare.` });
    await tx.execute(sql`insert into shadow_ai_reports (tenant_id, kind, channel, tool_name, tool_key, org_unit_id, data_entered, outputs_used_for, users_band, need_hint, code_hash, received_on, released, case_id)
      values (${T}, 'use', 'anonymous_form', ${tool1}, ${toolKeyOf(tool1)}, ${OU.cc}, ${textArray(['customer_personal_data'])}, ${textArray(['sent_to_customers'])}, '2_5', 'rispondere più in fretta alle email dei clienti', ${codeHash(DEMO_CODES.sa1)}, '2026-11-24', true, ${SHADOW_IDS.sa1})`);

    /* SA-2026-002 · Vendite · dalle spese · medio · autorizzato con regole · in osservazione */
    const tool2 = 'Estensione di trascrizione delle riunioni';
    await tx.execute(sql`insert into shadow_ai_cases (id, tenant_id, code, version, tool_name, tool_key, reported_org_unit_id, org_unit_id, org_unit_confirmed, channel, users_band, step, detected_on, created_on, risk, containment, need, need_described_by, resolution, resolution_decided_by, monitoring_until)
      values (${SHADOW_IDS.sa2}, ${T}, 'SA-2026-002', 1, ${tool2}, ${toolKeyOf(tool2)}, ${OU.sales}, ${OU.sales}, true, 'expense_claim', '6_20', 'monitoring', '2026-11-20', '2026-11-20',
        ${j({ dataInvolved: ['confidential_business'], outputsUsedFor: ['internal_drafts'], vendorLocation: 'non_eu', specificRisk: 'medium', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: { tradeSecret: 'yes' }, savedOn: '2026-11-21' })}::jsonb,
        ${j({ measure: 'usage_guidance', note: 'Niente riunioni con clienti registrate fino all’accordo sul trattamento dei dati', blockCondition: null, blockRationale: null, alternativeSystemId: null, savedOn: '2026-11-21', blockStatus: null, blockOn: null, blockDecisionRationale: null })}::jsonb,
        ${j({ activity: 'Sintesi delle riunioni commerciali interne e delle azioni da seguire', frequency: 'ogni giorno, 3–4 riunioni', expectedBenefit: 'circa mezz’ora al giorno per venditore, meno dimenticanze', hrConsulted: true, describedOn: '2026-11-24' })}::jsonb, ${USER.marco},
        ${j({ outcome: 'regularised_with_conditions', rationale: 'Il bisogno è reale e ricorrente: si autorizza con regole e si porta lo strumento nel registro.', conditions: ['Niente riunioni con clienti finché non c’è l’accordo sul trattamento dei dati'], alternativeSystemId: null, trialEndsOn: null, needCoveredHow: null, decidedOn: '2026-11-28', reserveReason: null })}::jsonb, ${USER.fserra}, '2027-01-27')`);
    await tx.execute(sql`insert into shadow_ai_planes (tenant_id, case_id, slot, planes, status, outcome, rationale, assessed_by, assessed_on, reserve_reason)
      values (${T}, ${SHADOW_IDS.sa2}, 'ip', ${textArray(['tradeSecret'])}, 'assessed', 'exposure_contained', 'Contenuti di offerte già inviate; nessun progetto riservato.', ${USER.fserra}, '2026-11-21', 'Valuta il CAIO perché manca la funzione proprietà industriale designata')`);
    for (const [step, u, d] of [['risk', USER.laura, '2026-11-21'], ['containment', USER.paolo, '2026-11-21'], ['need', USER.marco, '2026-11-24'], ['resolution', USER.fserra, '2026-11-28']] as const) await tx.execute(sql`insert into shadow_ai_contributions (tenant_id, case_id, step, user_id, on_day) values (${T}, ${SHADOW_IDS.sa2}, ${step}, ${u}, ${d})`);
    await event(tx, T, SHADOW_IDS.sa2, '2026-11-20', PLATFORM, 'shadow_ai.report_received', 'Segnalazione ricevuta (dalle note spese)', null, true);
    await event(tx, T, SHADOW_IDS.sa2, '2026-11-21', PERSON(USER.laura, nm(USER.laura)), 'shadow_ai.risk_saved', 'Rischio valutato: rischio medio; area confermata (Vendite)');
    await event(tx, T, SHADOW_IDS.sa2, '2026-11-24', PERSON(USER.marco, nm(USER.marco)), 'shadow_ai.need_described', 'Bisogno descritto');
    await event(tx, T, SHADOW_IDS.sa2, '2026-11-28', PERSON(USER.fserra, nm(USER.fserra)), 'shadow_ai.resolved', 'Esito: autorizzare con regole', 'Il bisogno è reale e ricorrente: si autorizza con regole e si porta lo strumento nel registro.');
    await event(tx, T, SHADOW_IDS.sa2, '2026-11-28', PLATFORM, 'shadow_ai.migrated', 'Caso nato dall’istanza «3 casi rilevati»: in osservazione fino al 27/01/2027 (dati dimostrativi: l’impiego del progetto non è collegato)');
    await tx.execute(sql`insert into shadow_ai_reports (tenant_id, kind, channel, reporter_id, tool_name, tool_key, org_unit_id, data_entered, outputs_used_for, users_band, code_hash, received_on, released, case_id)
      values (${T}, 'use', 'expense_claim', ${USER.chiara}, ${tool2}, ${toolKeyOf(tool2)}, ${OU.sales}, ${textArray(['confidential_business'])}, ${textArray(['internal_drafts'])}, '6_20', ${codeHash(DEMO_CODES.sa2)}, '2026-11-20', true, ${SHADOW_IDS.sa2})`);

    /* SA-2026-003 · Sistemi informativi · rilevazione tecnica · fermo alla verifica della fonte (conteggi non conservati) */
    const tool3 = 'Assistente di programmazione personale';
    await tx.execute(sql`insert into shadow_ai_cases (id, tenant_id, code, version, tool_name, tool_key, reported_org_unit_id, org_unit_id, channel, users_band, step, detected_on, created_on, migrated, source_status, source_uploaded_by, technical_period, risk, containment, need)
      values (${SHADOW_IDS.sa3}, ${T}, 'SA-2026-003', 1, ${tool3}, ${toolKeyOf(tool3)}, ${OU.it}, ${OU.it}, 'technical_detection', 'dont_know', 'source_check', '2026-11-26', '2026-11-26', true, 'waiting', ${USER.paolo}, '2026-11',
        ${j({ dataInvolved: [], outputsUsedFor: [], vendorLocation: null, specificRisk: null, noMarginChecks: { prohibitedPractice: null, highRiskWithRiskInUse: null }, protectionPlanes: {}, savedOn: null })}::jsonb,
        ${j({ measure: null, note: null, blockCondition: null, blockRationale: null, alternativeSystemId: null, savedOn: null, blockStatus: null, blockOn: null, blockDecisionRationale: null })}::jsonb,
        ${j({ activity: null, frequency: null, expectedBenefit: null, hrConsulted: false, describedOn: null })}::jsonb)`);
    await event(tx, T, SHADOW_IDS.sa3, '2026-11-26', PERSON(USER.paolo, nm(USER.paolo)), 'shadow_ai.report_received', 'Rilevazione tecnica aggregata del periodo 2026-11');
    await event(tx, T, SHADOW_IDS.sa3, '2026-11-28', PLATFORM, 'shadow_ai.migrated', 'Caso nato dall’istanza «3 casi rilevati»: la rilevazione tecnica aspetta la verifica della fonte; i conteggi non sono conservati');
    await task(tx, T, { category: 'shadow_ai_source', title: 'Verificare che la rilevazione tecnica sia legittima', caseId: SHADOW_IDS.sa3, assignee: USER.davide, due: '2026-12-10', created: '2026-11-28', label: `SA-2026-003 · ${tool3} · Sistemi informativi`, note: `${tool3} è stato rilevato da strumenti tecnici in Sistemi informativi. Prima di usare la rilevazione va verificato che sia legittima: manca la scheda di rilevazione attiva, quindi il caso è fermo.` });

    /* Bisogno raccontato (Vendite): risponde il CAIO */
    await tx.execute(sql`insert into shadow_ai_need_requests (id, tenant_id, org_unit_id, need_hint, received_on) values (${SHADOW_IDS.need1}, ${T}, ${OU.sales}, 'Tradurre le offerte in inglese e tedesco senza aspettare l’agenzia', '2026-12-02')`);
    await task(tx, T, { category: 'shadow_ai_need_request', title: 'Rispondere a un bisogno raccontato', caseId: null, needId: SHADOW_IDS.need1, assignee: USER.fserra, due: '2026-12-16', created: '2026-12-02', label: 'Vendite', note: 'Una persona di Vendite racconta: «Tradurre le offerte in inglese e tedesco senza aspettare l’agenzia». Puoi avviare un nuovo progetto, indicare uno strumento già autorizzato o rispondere «non per ora».' });

    // l'istanza v1 «3 casi rilevati» è sostituita dai casi; l'attività di esempio di HR si chiude come superata
    await tx.execute(sql`update workflow_instances set status = 'cancelled' where tenant_id = ${T} and id = ${WORKFLOW.shadowAi} and status = 'active'`);
    await tx.execute(sql`update tasks set status = 'cancelled', outcome = 'superseded', completed_at = now() where tenant_id = ${T} and id = ${TASK.shadowNeed} and status = 'open'`);
    await recordEvent(tx, null, T, { action: 'shadow_ai.demo_seeded', entityType: 'tenant', entityId: T, summary: 'Dati dimostrativi di «Usi non autorizzati»: registro delle aree, catalogo e tre casi; l’istanza «3 casi rilevati» è sostituita' });
  });
  out.push('Alfa: 7 aree, 2 schede del catalogo, 3 casi, 1 bisogno raccontato; istanza v1 sostituita');
  out.push(`Alfa: codici per «Segui la tua segnalazione» (generati ora, non salvati in chiaro): SA-01 ${DEMO_CODES.sa1} · SA-02 ${DEMO_CODES.sa2}`);

  await asTenant(db, TENANT.beta, async (tx) => {
    const T = TENANT.beta;
    await tx.execute(sql`insert into shadow_org_units (id, tenant_id, name, responsible_id) values (${OU.betaOps}, ${T}, 'Operazioni', ${USER.luca}), (${OU.betaDir}, ${T}, 'Direzione', ${USER.anna})`);
    const tool = 'Traduttore online CANARY-BETA-SA';
    await tx.execute(sql`insert into shadow_ai_cases (id, tenant_id, code, version, tool_name, tool_key, reported_org_unit_id, org_unit_id, org_unit_confirmed, channel, users_band, step, detected_on, created_on, risk, containment, need, need_described_by, resolution, resolution_decided_by, closed_on, closed_by)
      values (${SHADOW_IDS.beta}, ${T}, 'SA-2026-001', 1, ${tool}, ${toolKeyOf(tool)}, ${OU.betaOps}, ${OU.betaOps}, true, 'self_report', '2_5', 'closed', '2026-10-10', '2026-10-10',
        ${j({ dataInvolved: ['public_info_only'], outputsUsedFor: ['published'], vendorLocation: 'eu', specificRisk: 'low', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: {}, savedOn: '2026-10-12' })}::jsonb,
        ${j({ measure: 'usage_guidance', note: 'Solo testi già pubblici', blockCondition: null, blockRationale: null, alternativeSystemId: null, savedOn: '2026-10-12', blockStatus: null, blockOn: null, blockDecisionRationale: null })}::jsonb,
        ${j({ activity: 'Tradurre le pagine pubbliche del sito delle spedizioni', frequency: 'una volta al mese', expectedBenefit: 'niente attese per le traduzioni', hrConsulted: false, describedOn: '2026-10-14' })}::jsonb, ${USER.luca},
        ${j({ outcome: 'accepted_low_risk', rationale: 'Solo testi pubblici, rischio basso: si accetta con l’indicazione d’uso.', conditions: [], alternativeSystemId: null, trialEndsOn: null, needCoveredHow: null, decidedOn: '2026-10-20', reserveReason: null })}::jsonb, ${USER.anna}, '2026-10-20', ${USER.anna})`);
    await event(tx, T, SHADOW_IDS.beta, '2026-10-20', PERSON(USER.anna, nm(USER.anna)), 'shadow_ai.resolved', 'Esito: accettare, rischio basso (chiuso all’esito: edizione light)');
  });
  out.push('Beta: 2 aree, 1 caso chiuso (canarino)');
  return out;
}

export async function upgradeShadow(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = (await db.execute(sql`select id from tenants`)).rows.map((r) => String(r.id));
    if (!all.includes(TENANT.alfa) || !all.includes(TENANT.beta)) return ['Organizzazioni dimostrative Alfa/Beta assenti: nessun dato dimostrativo aggiunto'];
    return await seedShadowDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'shadow-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeShadow(url)
    .then((lines) => {
      for (const l of lines) console.log(l);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
