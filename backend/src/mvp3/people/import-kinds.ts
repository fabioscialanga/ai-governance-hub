/** Tipi di importazione da file del presidio «Persone e competenze» (doc 07 §2 riga 0): elenco chiuso di colonne. */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { aiSystems } from '../../db/schema.js';
import { persons, personRoles, roleProfiles } from '../schema.js';
import { normalizeColumn } from '../common/csv.js';
import { registerImportKind } from '../common/imports.js';
import { ITEMS } from './constants.js';
import { createPersonRole, recordParticipation, type NewPerson } from './service.js';

const EMPLOYMENT: Record<string, string> = {
  dipendente: 'employee',
  employee: 'employee',
  somministrato: 'agency_worker',
  somministrata: 'agency_worker',
  interinale: 'agency_worker',
  agency_worker: 'agency_worker',
  collaboratore: 'contractor',
  collaboratrice: 'contractor',
  consulente: 'contractor',
  contractor: 'contractor',
  personale_fornitore: 'vendor_staff',
  personale_di_fornitore: 'vendor_staff',
  fornitore: 'vendor_staff',
  vendor_staff: 'vendor_staff',
};
const BASIS: Record<string, string> = {
  attivita: 'activity',
  activity: 'activity',
  sorveglianza: 'oversight',
  oversight: 'oversight',
  decisione: 'decision',
  decisioni: 'decision',
  decision: 'decision',
  titolarita: 'ownership',
  responsabile: 'ownership',
  owner: 'ownership',
  ownership: 'ownership',
  shadow_ai: 'shadow_ai_use',
  uso_non_autorizzato: 'shadow_ai_use',
  shadow_ai_use: 'shadow_ai_use',
};
const YES = new Set(['si', 'sì', 'yes', 'true', '1', 'x']);
const NO = new Set(['no', 'false', '0']);

export function parseDay(v: string): string | null {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
const dateCheck = (v: string) => (parseDay(v) ? null : 'data non valida (usa AAAA-MM-GG o GG/MM/AAAA)');

async function roleByName(db: Executor, tenantId: string, name: string) {
  const [r] = await db
    .select()
    .from(roleProfiles)
    .where(and(eq(roleProfiles.tenantId, tenantId), sql`lower(${roleProfiles.name}) = lower(${name})`, eq(roleProfiles.status, 'active')));
  return r ?? null;
}
async function systemByCode(db: Executor, tenantId: string, code: string) {
  const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), sql`upper(${aiSystems.code}) = upper(${code})`));
  return s ?? null;
}
async function personByPseudonym(db: Executor, tenantId: string, code: string) {
  const [p] = await db.select().from(persons).where(and(eq(persons.tenantId, tenantId), eq(persons.pseudonymCode, code.toUpperCase())));
  return p ?? null;
}

registerImportKind({
  key: 'person_role',
  label: 'Ruoli delle persone rispetto ai sistemi AI',
  module: 'people',
  purpose: 'qualification_register',
  dataItems: [...ITEMS.person, ...ITEMS.system],
  roles: ['hr'],
  // aggiungere righe alla popolazione non può migliorare la copertura (alza solo il denominatore)
  improvesIndicator: false,
  mappingVersion: 'person_role-1',
  columns: {
    pseudonimo: { aliases: ['pseudonym', 'codice_persona'], required: false, label: 'Pseudonimo', check: (v) => (/^P-[0-9A-Z]{6}$/i.test(v) ? null : 'formato P-XXXXXX') },
    nome: { aliases: ['display_name', 'nominativo', 'nome_e_cognome', 'name'], required: false, label: 'Nome', check: (v) => (v.length <= 200 ? null : 'troppo lungo') },
    tipo_rapporto: { aliases: ['employment_type', 'rapporto'], required: false, label: 'Tipo di rapporto', check: (v) => (EMPLOYMENT[normalizeColumn(v)] ? null : 'valore non previsto') },
    fornitore: { aliases: ['vendor_name', 'vendor'], required: false, label: 'Fornitore' },
    ruolo: { aliases: ['role', 'role_profile', 'ruolo_ai'], required: true, label: 'Ruolo' },
    base: {
      aliases: ['basis', 'motivo'],
      required: true,
      label: 'Base',
      check: (v) => {
        const n = normalizeColumn(v);
        if (n === 'organigramma' || n === 'org_chart') return 'la popolazione si definisce per attività svolta, non per organigramma';
        return BASIS[n] ? null : 'valore non previsto (attività, sorveglianza, decisione, titolarità, shadow_ai)';
      },
    },
    codice_impiego: { aliases: ['system_code', 'impiego', 'codice_sistema'], required: false, label: 'Codice dell’impiego' },
  },
  validateRow: async ({ db, tenantId }, row) => {
    const role = await roleByName(db, tenantId, row.ruolo);
    if (!role) return 'ruolo sconosciuto';
    let systemId: string | null = null;
    if (row.codice_impiego) {
      const s = await systemByCode(db, tenantId, row.codice_impiego);
      if (!s) return 'impiego sconosciuto';
      if (s.lifecycleStatus === 'draft') return 'impiego in bozza';
      systemId = s.id;
    }
    if (row.pseudonimo) {
      const person = await personByPseudonym(db, tenantId, row.pseudonimo);
      if (!person) return 'persona sconosciuta';
      if (person.status !== 'active') return 'persona non più attiva';
      const dup = await db
        .select({ id: personRoles.id })
        .from(personRoles)
        .where(
          and(
            eq(personRoles.tenantId, tenantId),
            eq(personRoles.personId, person.id),
            eq(personRoles.roleProfileId, role.id),
            systemId ? eq(personRoles.systemId, systemId) : isNull(personRoles.systemId),
            isNull(personRoles.endedOn),
          ),
        );
      if (dup.length) return 'la persona ha già questo ruolo';
      return null;
    }
    if (!row.nome || !row.tipo_rapporto) return 'per una persona nuova servono nome e tipo di rapporto (oppure lo pseudonimo)';
    if (EMPLOYMENT[normalizeColumn(row.tipo_rapporto)] === 'vendor_staff' && !row.fornitore) return 'per il personale di un fornitore serve il fornitore';
    return null;
  },
  applyRow: async ({ db, tenantId, batch, actor, rowNo }, row) => {
    const role = (await roleByName(db, tenantId, row.ruolo))!;
    const system = row.codice_impiego ? await systemByCode(db, tenantId, row.codice_impiego) : null;
    const person = row.pseudonimo ? await personByPseudonym(db, tenantId, row.pseudonimo) : null;
    const employmentType = (row.tipo_rapporto ? EMPLOYMENT[normalizeColumn(row.tipo_rapporto)] : 'employee') as NewPerson['employmentType'];
    const { row: pr } = await createPersonRole(db, actor, {
      ...(person
        ? { personId: person.id }
        : { newPerson: { displayName: row.nome, employmentType, ...(employmentType === 'vendor_staff' ? { vendorName: row.fornitore } : {}) } }),
      roleProfileId: role.id,
      systemId: system?.id ?? null,
      basis: BASIS[normalizeColumn(row.base)] as 'activity',
      rationale: `Importata dal file «${batch.filename}», riga ${rowNo}`,
      source: 'csv_import',
    });
    return pr.id;
  },
});

registerImportKind({
  key: 'training_participation',
  label: 'Partecipazione ai percorsi (non vale come qualificazione)',
  module: 'people',
  purpose: 'qualification_register',
  dataItems: ITEMS.participation,
  roles: ['hr'],
  improvesIndicator: false,
  mappingVersion: 'training_participation-1',
  note: 'La partecipazione non qualifica: serve una verifica superata e la decisione di concessione.',
  columns: {
    pseudonimo: { aliases: ['pseudonym', 'codice_persona'], required: true, label: 'Pseudonimo', check: (v) => (/^P-[0-9A-Z]{6}$/i.test(v) ? null : 'formato P-XXXXXX') },
    ruolo: { aliases: ['role', 'role_profile'], required: true, label: 'Ruolo' },
    codice_impiego: { aliases: ['system_code', 'impiego'], required: false, label: 'Codice dell’impiego' },
    percorso: { aliases: ['learning_path', 'corso'], required: true, label: 'Percorso' },
    iscritto_il: { aliases: ['enrolled_on', 'data_iscrizione'], required: true, label: 'Data di iscrizione', check: dateCheck },
    frequentato: {
      aliases: ['attended', 'presenza'],
      required: true,
      label: 'Frequentato',
      check: (v) => (YES.has(v.toLowerCase()) || NO.has(v.toLowerCase()) ? null : 'usa sì o no'),
    },
    completato_il: { aliases: ['completed_on', 'data_completamento'], required: false, label: 'Data di completamento', check: dateCheck },
  },
  validateRow: async ({ db, tenantId }, row) => {
    const person = await personByPseudonym(db, tenantId, row.pseudonimo);
    if (!person) return 'persona sconosciuta';
    const role = await roleByName(db, tenantId, row.ruolo);
    if (!role) return 'ruolo sconosciuto';
    const system = row.codice_impiego ? await systemByCode(db, tenantId, row.codice_impiego) : null;
    if (row.codice_impiego && !system) return 'impiego sconosciuto';
    const [pr] = await db
      .select({ id: personRoles.id })
      .from(personRoles)
      .where(
        and(
          eq(personRoles.tenantId, tenantId),
          eq(personRoles.personId, person.id),
          eq(personRoles.roleProfileId, role.id),
          system ? eq(personRoles.systemId, system.id) : isNull(personRoles.systemId),
          isNull(personRoles.endedOn),
        ),
      );
    if (!pr) return 'nessuna riga della popolazione per questa persona e questo ruolo';
    return null;
  },
  applyRow: async ({ db, tenantId, batch, actor }, row) => {
    const person = (await personByPseudonym(db, tenantId, row.pseudonimo))!;
    const role = (await roleByName(db, tenantId, row.ruolo))!;
    const system = row.codice_impiego ? await systemByCode(db, tenantId, row.codice_impiego) : null;
    const [pr] = await db
      .select({ id: personRoles.id })
      .from(personRoles)
      .where(
        and(
          eq(personRoles.tenantId, tenantId),
          eq(personRoles.personId, person.id),
          eq(personRoles.roleProfileId, role.id),
          system ? eq(personRoles.systemId, system.id) : isNull(personRoles.systemId),
          isNull(personRoles.endedOn),
        ),
      );
    const r = await recordParticipation(
      db,
      actor,
      pr.id,
      {
        learningPathLabel: row.percorso,
        enrolledOn: parseDay(row.iscritto_il)!,
        attended: YES.has(row.frequentato.toLowerCase()),
        completedOn: row.completato_il ? parseDay(row.completato_il) : null,
      },
      'csv_import',
      batch.id,
    );
    return r.id;
  },
});
