/**
 * Dati dimostrativi di «Cultura e adesione» (contratto cul-0.1.0, §13) su un database GIÀ POPOLATO, senza azzerarlo
 * (`npm run db:seed:culture`). Prima: `npm run db:migrate` (migrazione 0047). Idempotente: se Alfa ha già esperienze
 * non aggiunge nulla. Nomi, aree e racconti sono di fantasia; nessun marchio reale.
 *
 * Alfa (enterprise): presidio `culture` attivo; scheda di rilevazione `culture_survey` attiva (firme di Davide Ruggiero,
 * HR, e Laura Conti, DPO); caricamento dei risultati acceso (chiesto da Franco, validato da Laura); aree del registro
 * condiviso con «Usi non autorizzati» (se manca, prima i dati di quel presidio) più «Operations» e «Staff»; semestre
 * 2026-S1 pubblicato, 2026-S2 caricato da Davide e da pubblicare (attività a Franco); 22 esperienze pubblicate nel semestre
 * (7 andate male, una scritta per conto di altri), 2 in controllo assegnate a Laura, una restituita all'autore.
 * Beta (light): presidio attivo solo per le esperienze, 3 esperienze pubblicate.
 *
 * Le impronte d'autore si calcolano con la chiave del server (`resolveMfaKey`): con un'altra chiave le esperienze
 * restano pubblicate ma non compaiono in «Le mie esperienze». Usa DATABASE_ADMIN_URL (RLS per tenant con `app.tenant_id`).
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import type { Db, Executor } from '../db/client.js';
import { assertDevelopmentEnv, loadConfig } from '../config.js';
import { resolveMfaKey } from '../auth/crypto.js';
import { recordEvent } from '../audit/audit.js';
import { setReferenceDate } from '../util/dates.js';
import { authorRefOf, configureCultureKey, cultureKeyConfigured } from '../domain/culture-service.js';
import { QUESTIONS } from '../domain/culture-rules.js';
import { SHADOW_IDS, seedShadowDemo } from './shadow-demo.js';
import { SYSTEM, TENANT, USER, fid } from './ids.js';

export const CULTURE_IDS = {
  ou: { ops: fid('9', 9601), staff: fid('9', 9602) },
  collection: fid('9', 9611),
  s1: fid('9', 9621),
  s2: fid('9', 9622),
};
const OU = { ...SHADOW_IDS.ou, ...CULTURE_IDS.ou };

const asTenant = async <T>(db: Db, tenantId: string, fn: (tx: Executor) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
const j = (v: unknown) => JSON.stringify(v);
const PERSON = (id: string, name: string, role: string) => ({ userId: id, name, role, tenantId: '', tenantName: '', authMethod: 'demo' }) as never;

/** Scheda `culture_survey` attiva, con le due firme (HR e DPO) sul contenuto corrente. Usata anche dai test. */
export async function insertActiveCultureCollection(tx: Executor, tenantId: string, o: { id?: string; hr: string; dpo: string; code?: string }) {
  const hash = crypto.createHash('sha256').update(`culture_survey|${tenantId}|demo`).digest('hex');
  await tx.execute(sql`insert into worker_data_collections (id, tenant_id, code, purpose, title, description, data_items, legal_basis_note, notice_reference, notice_given_on, statute_art4_assessment,
      retention_months, individual_visibility, status, content_hash, hr_signed_by, hr_signed_at, hr_signed_hash, dpo_signed_by, dpo_signed_at, dpo_signed_hash, activated_at, review_due_on, created_by)
    values (${o.id ?? crypto.randomUUID()}, ${tenantId}, ${o.code ?? 'SCH-CUL-1'}, 'culture_survey', 'Questionario su cultura e adesione',
      'Risultati semestrali del questionario esterno, già sommati per area e sopra la soglia di anonimato: nessuna risposta individuale entra nella piattaforma.',
      ${j(['org_unit', 'survey_answers_aggregated'])}::jsonb, 'Legittimo interesse a migliorare strumenti e regole; da verificare con il DPO.', 'Informativa al personale sul questionario (versione 2026)', '2026-05-15',
      'not_applicable', 24, ${j([])}::jsonb, 'active', ${hash}, ${o.hr}, '2026-05-20T09:00:00Z', ${hash}, ${o.dpo}, '2026-05-21T09:00:00Z', ${hash}, '2026-05-21T09:00:00Z', '2027-05-21', ${o.hr})`);
}

/** Distribuzione 1–5 di `answered` risposte con somma `target` (spostamenti di un passo da una forma di partenza). */
function distribution(answered: number, target: number): number[] {
  const n = [0.06, 0.14, 0.3, 0.34, 0.16].map((x) => Math.floor(x * answered));
  n[2] += answered - n.reduce((s, x) => s + x, 0);
  let cur = n.reduce((s, x, i) => s + x * (i + 1), 0);
  while (cur < target) {
    const i = n.findIndex((x, k) => k < 4 && x > 0);
    n[i]--;
    n[i + 1]++;
    cur++;
  }
  while (cur > target) {
    const i = 4 - [...n].reverse().findIndex((x, k) => k < 4 && x > 0);
    n[i]--;
    n[i - 1]++;
    cur--;
  }
  return n;
}
const OFFSETS = [-4, 2, 11, -2, 0, -6, -3, 2];
function byQuestion(respondents: number, perception: number) {
  const out: Record<string, { n: number[]; na: number }> = {};
  QUESTIONS.forEach((q, i) => {
    const na = i % 3 === 0 ? 2 : 1;
    const answered = respondents - na;
    const t = Math.min(100, Math.max(0, perception + OFFSETS[i]));
    out[q.code] = { n: distribution(answered, Math.round(answered * (1 + (4 * t) / 100))), na };
  });
  return out;
}
// [area, invitati, risposte S2, percezioni S2, risposte S1, percezioni S1]
const AREAS: [string, number, number, number, number, number][] = [
  [OU.cc, 88, 64, 63, 50, 57],
  [OU.ops, 120, 61, 55, 70, 53],
  [OU.it, 52, 38, 66, 30, 64],
  [OU.staff, 82, 34, 57, 30, 55],
  [OU.sales, 70, 41, 61, 45, 52],
];

type Story = [title: string, activity: string, done: string, outcome: 'success' | 'failure' | 'workaround', advice: string, tool: string | null];
const SYS = (s: keyof typeof SYSTEM) => SYSTEM[s];
const STORIES: Story[] = [
  ['Risposte ai reclami più ordinate', 'Dovevo rispondere a una ventina di reclami simili sullo stesso ritardo di consegna.', 'Ho chiesto all’assistente una bozza per tipo di reclamo e l’ho adattata caso per caso.', 'success', 'Rileggi sempre la bozza: il tono va bene, ma i dettagli della consegna li conosci solo tu.', null],
  ['Il riassunto ha saltato una clausola', 'Dovevo preparare la sintesi di un contratto di fornitura per il mio responsabile.', 'Ho chiesto un riassunto del documento e l’ho girato quasi senza modifiche.', 'failure', 'Confronta il riassunto con l’indice del documento: a me mancava la clausola sulle penali.', null],
  ['Scadenze estratte in pochi minuti', 'Dovevo trovare tutte le scadenze in un gruppo di documenti interni.', 'Ho chiesto l’elenco delle date con la pagina di provenienza e ho controllato le prime cinque.', 'success', 'Chiedi sempre la pagina da cui viene ogni dato: il controllo diventa veloce.', null],
  ['Traduzione troppo letterale', 'Dovevo tradurre una comunicazione per un gruppo di clienti all’estero.', 'Ho usato lo strumento autorizzato e ho mandato il testo così com’era.', 'failure', 'Fai rileggere la traduzione a chi conosce la lingua: alcune frasi suonavano scortesi.', 'Traduttore interno'],
  ['Una tabella di confronto tra offerte', 'Dovevo confrontare tre offerte di manutenzione con voci diverse.', 'Ho chiesto di mettere le voci in una tabella comune e ho aggiunto io i costi mancanti.', 'workaround', 'Lo strumento non capisce le voci scritte in modo diverso: uniformale prima tu.', null],
  ['Bozza del verbale di riunione', 'Dovevo scrivere il verbale di una riunione di reparto di un’ora.', 'Ho dato gli appunti allo strumento e ho chiesto un verbale con decisioni e azioni.', 'success', 'Togli dagli appunti i nomi prima di incollarli: il verbale si completa dopo.', null],
  ['Previsione di vendita da rivedere', 'Dovevo preparare la previsione del trimestre per una linea di prodotti nuova.', 'Ho usato il modello di previsione senza dati storici sufficienti.', 'failure', 'Su prodotti nuovi la previsione non regge: usala solo dove ci sono almeno due anni di dati.', null],
  ['Domande frequenti per il nuovo servizio', 'Dovevo preparare le domande frequenti per il lancio di un servizio.', 'Ho chiesto venti domande tipiche e ho scritto io le risposte.', 'success', 'Lo strumento è utile per le domande, meno per le risposte: quelle scrivile tu.', null],
  ['Ricerca nella base di conoscenza', 'Dovevo trovare la procedura giusta per un caso raro di rimborso.', 'Ho fatto la domanda in parole semplici invece di cercare per parole chiave.', 'success', 'Scrivi la domanda come la diresti a un collega: trova la procedura più in fretta.', null],
  ['Sintesi di un questionario aperto', 'Dovevo riassumere le risposte libere di un sondaggio sui servizi interni.', 'Ho chiesto i temi principali, ma alcune risposte venivano attribuite al tema sbagliato.', 'workaround', 'Chiedi i temi con tre esempi ciascuno e controlla gli esempi: così vedi gli errori.', null],
  ['Codice di esempio che non funzionava', 'Dovevo scrivere uno script per spostare dei file tra due cartelle condivise.', 'Ho usato il codice proposto senza provarlo su una cartella di prova.', 'failure', 'Prova sempre il codice su copie dei file: il mio ne avrebbe cancellati alcuni.', 'Assistente di programmazione autorizzato'],
  ['Lettere ai fornitori in meno tempo', 'Dovevo chiedere a dieci fornitori lo stesso documento mancante.', 'Ho preparato una lettera tipo con lo strumento e l’ho personalizzata.', 'success', 'Una lettera tipo ben fatta fa risparmiare tempo: controlla nomi e riferimenti uno per uno.', null],
  ['Classificazione dei ticket interni', 'Dovevo smistare un arretrato di richieste di assistenza interna.', 'Ho chiesto una prima classificazione per argomento e l’ho corretta a mano.', 'workaround', 'Va bene per un primo smistamento; le richieste urgenti riconoscile tu.', null],
  ['Riassunto di una norma tecnica', 'Dovevo capire i punti principali di una norma tecnica lunga.', 'Ho chiesto un riassunto e ho trovato un requisito descritto al contrario.', 'failure', 'Per le norme usa il riassunto solo come indice e leggi i punti che ti servono.', null],
  ['Presentazione per la formazione', 'Dovevo preparare dieci slide per spiegare una procedura nuova.', 'Ho chiesto una scaletta e degli esempi pratici, poi ho fatto io le slide.', 'success', 'La scaletta proposta era buona: gli esempi vanno presi dal vostro lavoro, non inventati.', null],
  ['Controllo dei testi del sito', 'Dovevo rivedere i testi di alcune pagine informative.', 'Ho chiesto di trovare frasi poco chiare e ripetizioni.', 'success', 'Utile per la chiarezza; sulle informazioni tecniche decide chi le conosce.', null],
  ['Calcoli sbagliati in una tabella', 'Dovevo sommare i costi di un progetto da più fogli.', 'Ho chiesto allo strumento di fare le somme e ho riportato il totale.', 'failure', 'Non usarlo per i calcoli: fai le somme nel foglio di calcolo.', null],
  ['Risposte standard per la chat', 'Dovevo preparare risposte brevi per le domande più comuni in chat.', 'Ho fatto preparare le risposte e le ho fatte approvare dal mio responsabile.', 'success', 'Fai approvare le risposte prima di usarle: diventano la voce dell’azienda.', null],
  ['Annuncio di lavoro più chiaro', 'Dovevo riscrivere un annuncio interno per una posizione tecnica.', 'Ho chiesto un testo più semplice e senza termini che escludono qualcuno.', 'workaround', 'Lo strumento aiuta con il linguaggio; i requisiti li decide chi conosce il ruolo.', null],
  ['Riassunto delle email di un progetto', 'Dovevo recuperare le decisioni prese in un lungo scambio di email.', 'Ho incollato le email e lo strumento ha inventato una decisione mai presa.', 'failure', 'Chiedi sempre da quale email viene ogni decisione e controllala.', null],
  ['Bozza di procedura operativa', 'Dovevo scrivere la prima versione di una procedura di magazzino.', 'Ho descritto i passi a voce e ho chiesto una procedura numerata.', 'success', 'La struttura è utile; i passi falli rivedere a chi lavora in magazzino.', null],
  ['Report mensile scritto per conto del gruppo', 'Dovevo raccogliere le esperienze del gruppo per il report mensile.', 'Ho scritto io il racconto sulla base di quello che mi hanno detto i colleghi.', 'success', 'Meglio se ognuno racconta la propria esperienza: si capisce di più.', null],
];
const IN_CHECK: Story[] = [
  ['Bozza di risposta a un fornitore', 'Dovevo rispondere a una richiesta di chiarimenti su un ordine.', 'Ho chiesto una bozza cortese e l’ho completata con i dati dell’ordine.', 'success', 'Indica tu i dati dell’ordine: lo strumento non li conosce.', null],
  ['Elenco di controlli per un audit interno', 'Dovevo preparare la lista dei controlli da fare in un reparto.', 'Ho chiesto una lista e ho tolto i controlli che non ci riguardano.', 'workaround', 'La lista è generica: adattala al reparto prima di usarla.', null],
];
const RETURNED: Story = ['Proposta commerciale riscritta', 'Dovevo migliorare una proposta per un cliente importante.', 'Ho incollato la proposta con il nome del cliente e ho chiesto un testo più convincente.', 'success', 'Il testo era migliore, ma attenzione a cosa incolli.', null];
const BETA: Story[] = [
  ['Orari delle consegne più chiari', 'Dovevo spiegare ai clienti i nuovi orari di consegna.', 'Ho chiesto un messaggio breve e chiaro e l’ho controllato.', 'success', 'Messaggi brevi funzionano meglio: chiedi al massimo tre frasi.', null],
  ['Percorso ottimizzato da rivedere', 'Dovevo pianificare il giro di consegne del giorno.', 'Ho seguito il percorso proposto senza guardare le chiusure stradali.', 'failure', 'Controlla sempre le chiusure: il percorso non le conosceva.', null],
  ['Risposte del chatbot da completare', 'Dovevo aggiornare le risposte sul reso dei prodotti.', 'Ho fatto preparare le risposte e ho aggiunto i casi particolari.', 'workaround', 'I casi particolari vanno scritti a mano: lo strumento li salta.', null],
];
const SYSTEMS_CYCLE = [SYS('supportoClienti'), SYS('analisiDocumenti'), SYS('smartHub')];
const AUTHORS = [USER.giulia, USER.sara, USER.marco, USER.paolo, USER.chiara, USER.elena, USER.davide, USER.roberto, USER.fserra];

async function insertExperience(
  tx: Executor,
  tenantId: string,
  o: { story: Story; code: string; author: string; status: string; submittedOn: string; publishedOn?: string | null; checkedBy?: string | null; returnNote?: string | null; systemId?: string | null; onBehalf?: boolean; authorName?: string | null },
): Promise<string> {
  const id = crypto.randomUUID();
  const [title, activity, done, outcome, advice, tool] = o.story;
  await tx.execute(sql`insert into experiences (id, tenant_id, code, title, activity, what_was_done, outcome, advice, system_id, tool_name, author_ref, author_visible, author_name, written_on_behalf, no_confidential_declared, status, return_note, checked_by, submitted_on, published_on)
    values (${id}, ${tenantId}, ${o.code}, ${title}, ${activity}, ${done}, ${outcome}, ${advice}, ${tool ? null : (o.systemId ?? null)}, ${tool}, ${authorRefOf(tenantId, o.author, id)},
            ${!!o.authorName}, ${o.authorName ?? null}, ${!!o.onBehalf}, true, ${o.status}, ${o.returnNote ?? null}, ${o.checkedBy ?? null}, ${o.submittedOn}, ${o.publishedOn ?? null})`);
  return id;
}

export async function seedCultureDemo(db: Db): Promise<string[]> {
  if (!cultureKeyConfigured()) configureCultureKey(resolveMfaKey(loadConfig()));
  const out: string[] = [];
  const done = await asTenant(db, TENANT.alfa, async (tx) => (await tx.execute(sql`select 1 from experiences where tenant_id = ${TENANT.alfa} limit 1`)).rows.length > 0);
  if (done) return ['Cultura e adesione: dati dimostrativi già presenti, nulla da aggiungere'];
  const hasUnits = await asTenant(db, TENANT.alfa, async (tx) => (await tx.execute(sql`select 1 from shadow_org_units where tenant_id = ${TENANT.alfa} limit 1`)).rows.length > 0);
  if (!hasUnits) out.push(...(await seedShadowDemo(db)));

  await asTenant(db, TENANT.alfa, async (tx) => {
    const T = TENANT.alfa;
    await tx.execute(sql`insert into shadow_org_units (id, tenant_id, name) values (${OU.ops}, ${T}, 'Operations'), (${OU.staff}, ${T}, 'Staff') on conflict do nothing`);
    await tx.execute(sql`insert into tenant_modules (tenant_id, module, active, changed_by) values (${T}, 'culture', true, ${USER.fserra}) on conflict (tenant_id, module) do update set active = true`);
    const hasCollection = (await tx.execute(sql`select 1 from worker_data_collections where tenant_id = ${T} and purpose = 'culture_survey' and status = 'active'`)).rows.length > 0;
    if (!hasCollection) await insertActiveCultureCollection(tx, T, { id: CULTURE_IDS.collection, hr: USER.davide, dpo: USER.laura });
    const collectionId = String((await tx.execute(sql`select id from worker_data_collections where tenant_id = ${T} and purpose = 'culture_survey' and status = 'active'`)).rows[0].id);
    // interruttore: chiesto dal CAIO, validato dal DPO (persona diversa: vincolo del database)
    await tx.execute(sql`insert into culture_settings (tenant_id) values (${T}) on conflict do nothing`);
    await tx.execute(sql`update culture_settings set pending = true, requested_by = ${USER.fserra}, requested_on = '2026-06-10', request_rationale = 'Vogliamo leggere i risultati del questionario semestrale per area, senza risposte individuali.', decided_by = null, decision = null, version = version + 1 where tenant_id = ${T}`);
    await tx.execute(sql`update culture_settings set pending = false, decided_by = ${USER.laura}, decided_on = '2026-06-12', decision = 'approved', decision_rationale = 'Scheda di rilevazione firmata, solo aggregati per area sopra la soglia: si può accendere.', survey_import_enabled = true, version = version + 1 where tenant_id = ${T}`);

    // questionari: 2026-S1 pubblicato (Davide carica, Franco pubblica); 2026-S2 caricato da Davide, da pubblicare
    const totals = (i: 2 | 4) => ({ invited: AREAS.reduce((s, a) => s + a[1], 0), respondents: AREAS.reduce((s, a) => s + a[i], 0) });
    const s1 = totals(4);
    const s2 = totals(2);
    await tx.execute(sql`insert into culture_surveys (id, tenant_id, period, question_set_version, collection_id, file_sha256, status, uploaded_by, published_by, k_at_import, invited_total, respondents_total, imported_at, published_at)
      values (${CULTURE_IDS.s1}, ${T}, '2026-S1', 'domande-1.0', ${collectionId}, ${crypto.createHash('sha256').update('demo-2026-S1').digest('hex')}, 'published', ${USER.davide}, ${USER.fserra}, 5, ${s1.invited}, ${s1.respondents}, '2026-07-06T09:00:00Z', '2026-07-08T10:00:00Z')`);
    await tx.execute(sql`insert into culture_surveys (id, tenant_id, period, question_set_version, collection_id, file_sha256, status, uploaded_by, k_at_import, invited_total, respondents_total, imported_at)
      values (${CULTURE_IDS.s2}, ${T}, '2026-S2', 'domande-1.0', ${collectionId}, ${crypto.createHash('sha256').update('demo-2026-S2').digest('hex')}, 'imported', ${USER.davide}, 5, ${s2.invited}, ${s2.respondents}, '2026-11-27T09:00:00Z')`);
    for (const [ou, invited, r2, p2, r1, p1] of AREAS) {
      await tx.execute(sql`insert into culture_survey_results (tenant_id, survey_id, org_unit_id, invited, respondents, k_at_import, by_question) values (${T}, ${CULTURE_IDS.s1}, ${ou}, ${invited}, ${r1}, 5, ${j(byQuestion(r1, p1))}::jsonb)`);
      await tx.execute(sql`insert into culture_survey_results (tenant_id, survey_id, org_unit_id, invited, respondents, k_at_import, by_question) values (${T}, ${CULTURE_IDS.s2}, ${ou}, ${invited}, ${r2}, 5, ${j(byQuestion(r2, p2))}::jsonb)`);
    }
    const task = (
      await tx.execute(sql`insert into tasks (tenant_id, kind, category, module, title, summary_title, context_label, note, facts, due_date, subject_type, subject_id, assignee_id, requested_by, allowed_actions, created_at)
        values (${T}, 'action', 'culture_survey_publish', 'culture', 'Pubblica i risultati del questionario', 'Pubblica i risultati del secondo semestre 2026', 'Cultura e adesione',
                'I risultati sono già sommati per area e sopra la soglia di anonimato. Guardali e pubblicali dalla pagina «Cultura e adesione»: da allora la sintesi la vedono tutti.',
                ${j([{ label: 'Risultati', value: `secondo semestre 2026 · ${s2.respondents} risposte su ${s2.invited}` }, { label: 'Perché tocca a te', value: 'Chi ha caricato i risultati non li pubblica: li pubblica il CAIO o Compliance (SoD-CUL-2).' }])}::jsonb,
                '2026-12-07', 'culture_survey', ${CULTURE_IDS.s2}, ${USER.fserra}, ${USER.davide}, '[]'::jsonb, '2026-11-27T09:00:00Z') returning id`)
    ).rows[0].id as string;
    await tx.execute(sql`update culture_surveys set publish_task_id = ${task}, version = version + 1 where id = ${CULTURE_IDS.s2}`);
    const davide = PERSON(USER.davide, 'Davide Ruggiero', 'hr');
    const fserra = PERSON(USER.fserra, 'Franco Serra', 'caio');
    const laura = PERSON(USER.laura, 'Laura Conti', 'compliance');
    await recordEvent(tx, fserra, T, { action: 'culture.survey_import_requested', entityType: 'culture_settings', entityId: null, summary: 'Chiesto di accendere il caricamento dei risultati del questionario (serve la validazione del DPO)', occurredAt: new Date('2026-06-10T09:00:00Z') });
    await recordEvent(tx, laura, T, { action: 'culture.survey_import_enabled', entityType: 'culture_settings', entityId: null, summary: 'Il DPO ha validato: il caricamento dei risultati aggregati del questionario è acceso', occurredAt: new Date('2026-06-12T09:00:00Z') });
    await recordEvent(tx, davide, T, { action: 'culture.survey_imported', entityType: 'culture_survey', entityId: CULTURE_IDS.s1, summary: `Risultati del primo semestre 2026 caricati: 5 aree, ${s1.respondents} risposte su ${s1.invited}`, occurredAt: new Date('2026-07-06T09:00:00Z') });
    await recordEvent(tx, fserra, T, { action: 'culture.survey_published', entityType: 'culture_survey', entityId: CULTURE_IDS.s1, summary: 'Risultati del primo semestre 2026 pubblicati: la sintesi la vedono tutti', occurredAt: new Date('2026-07-08T10:00:00Z') });
    await recordEvent(tx, davide, T, { action: 'culture.survey_imported', entityType: 'culture_survey', entityId: CULTURE_IDS.s2, summary: `Risultati del secondo semestre 2026 caricati: 5 aree, ${s2.respondents} risposte su ${s2.invited}`, occurredAt: new Date('2026-11-27T09:00:00Z') });

    const saraName = String((await tx.execute(sql`select name from users where id = ${USER.sara}`)).rows[0]?.name ?? 'Sara');
    // esperienze: codici in ordine casuale rispetto alle date (come il rilascio vero)
    const codes = Array.from({ length: STORIES.length + IN_CHECK.length + 1 }, (_, i) => `ESP-${String(i + 1).padStart(3, '0')}`);
    for (let i = codes.length - 1; i > 0; i--) {
      const k = crypto.randomInt(i + 1);
      [codes[i], codes[k]] = [codes[k], codes[i]];
    }
    let c = 0;
    for (const [i, story] of STORIES.entries()) {
      const pub = `2026-${String(7 + Math.floor(i / 5)).padStart(2, '0')}-${String(3 + ((i * 5) % 24)).padStart(2, '0')}`;
      const sub = `${pub.slice(0, 8)}${String(Number(pub.slice(8)) - 2).padStart(2, '0')}`;
      const author = AUTHORS[i % AUTHORS.length];
      const checker = author === USER.davide ? USER.laura : i % 2 ? USER.laura : USER.davide;
      const id = await insertExperience(tx, T, {
        story,
        code: codes[c++],
        author,
        status: 'published',
        submittedOn: sub,
        publishedOn: pub,
        checkedBy: checker,
        systemId: SYSTEMS_CYCLE[i % SYSTEMS_CYCLE.length],
        onBehalf: story[0].startsWith('Report mensile'),
        authorName: author === USER.sara && i === 1 ? saraName : null,
      });
      await recordEvent(tx, checker === USER.laura ? laura : davide, T, { action: 'experience.published', entityType: 'experience', entityId: id, summary: 'Esperienza pubblicata dopo il controllo', occurredAt: new Date(`${pub}T12:00:00Z`) });
    }
    for (const [i, story] of IN_CHECK.entries()) {
      const code = codes[c++];
      const id = await insertExperience(tx, T, { story, code, author: [USER.giulia, USER.paolo][i], status: 'in_check', submittedOn: '2026-11-27', systemId: SYS('supportoClienti') });
      await tx.execute(sql`insert into tasks (tenant_id, kind, category, module, title, summary_title, context_label, note, facts, due_date, subject_type, subject_id, assignee_id, allowed_actions, created_at)
        values (${T}, 'action', 'experience_check', 'culture', 'Controlla un’esperienza', ${`Controlla l’esperienza ${code}`}, 'Esperienze d’uso',
                'Verifica solo che non ci siano dati personali o riservati (nomi di clienti o colleghi, segreti aziendali). Non si respinge per merito e il testo non si modifica: pubblicala com’è o restituiscila all’autore con una nota.',
                ${j([{ label: 'Esperienza', value: `${code} · ${story[0]}` }, { label: 'Perché tocca a te', value: 'Una persona di HR, Compliance o un CAIO, scelta a caso tra chi non l’ha scritta, controlla che non ci siano dati personali o riservati.' }])}::jsonb,
                '2026-12-07', 'experience', ${id}, ${USER.laura}, '[]'::jsonb, '2026-11-30T00:00:00Z')`);
    }
    await insertExperience(tx, T, {
      story: RETURNED,
      code: codes[c++],
      author: USER.marco,
      status: 'returned',
      submittedOn: '2026-11-24',
      checkedBy: USER.davide,
      returnNote: 'Contiene il nome di un cliente: toglilo e rinvia',
      systemId: SYS('analisiDocumenti'),
    });
  });
  out.push('Alfa: presidio «Cultura e adesione» attivo, caricamento dei risultati acceso, 2026-S1 pubblicato, 2026-S2 da pubblicare (attività a Franco), 22 esperienze pubblicate, 2 in controllo (Laura), 1 restituita');

  await asTenant(db, TENANT.beta, async (tx) => {
    const T = TENANT.beta;
    await tx.execute(sql`insert into tenant_modules (tenant_id, module, active, changed_by) values (${T}, 'culture', true, ${USER.anna}) on conflict (tenant_id, module) do update set active = true`);
    const authors = [USER.luca, USER.valeria, USER.irene];
    for (const [i, story] of BETA.entries()) {
      await insertExperience(tx, T, { story, code: `ESP-00${i + 1}`, author: authors[i], status: 'published', submittedOn: `2026-10-${10 + i * 5}`, publishedOn: `2026-10-${12 + i * 5}`, checkedBy: USER.marta, systemId: SYSTEM.betaChatbot });
    }
  });
  out.push('Beta: presidio attivo solo per le esperienze (modalità semplificata), 3 esperienze pubblicate');
  return out;
}

/** File di prova (contratto §13): l'area «Legale e compliance» con 4 risposte, per mostrare il rifiuto sotto soglia. */
export function demoFileWithSmallArea(): string {
  const header = ['area', 'invitati', 'rispondenti', ...QUESTIONS.flatMap((q) => [1, 2, 3, 4, 5].map((n) => `${q.code}_${n}`).concat(`${q.code}_na`))];
  const row = (area: string, invited: number, r: number) => [area, invited, r, ...QUESTIONS.flatMap(() => [0, 0, r, 0, 0, 0])].join(',');
  return [header.join(','), row('Customer care', 88, 64), row('Legale e compliance', 9, 4)].join('\n') + '\n';
}

export async function upgradeCulture(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = (await db.execute(sql`select id from tenants`)).rows.map((r) => String(r.id));
    if (!all.includes(TENANT.alfa) || !all.includes(TENANT.beta)) return ['Organizzazioni dimostrative Alfa/Beta assenti: nessun dato dimostrativo aggiunto'];
    return await seedCultureDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'culture-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeCulture(url)
    .then((lines) => {
      for (const l of lines) console.log(l);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
