/**
 * Dati di esempio di MVP 3 (tappa 0 e fondamenta della tappa 1), chiamati in coda al seed principale (riga `// MVP3`
 * in `src/seed/seed.ts`). Volutamente pochi: nessuna scheda di rilevazione ATTIVA, così la demo mostra che nessuna
 * raccolta parte senza la scheda e spiega che cosa manca. La tabella dimostrativa `role_qualifications` resta quella
 * di MVP 1 (la dashboard la legge ancora): la migrazione verso persone/qualificazioni è il backlog W-01, da fare con
 * il cambio di `domain/governance.ts` (score-2.0.0, decisione D-M3-3).
 */
import type { Db } from '../db/client.js';
import { mvp3Settings, roleProfiles, userQualifiers, workerDataCollections } from './schema.js';
import { contentHash, type CollectionContent } from './common/collections.js';

const T = { alfa: '10000000-0000-4000-8000-000000000001', beta: '10000000-0000-4000-8000-000000000002' };
const U = {
  fserra: '20000000-0000-4000-8000-000000000001',
  laura: '20000000-0000-4000-8000-000000000002',
  davide: '20000000-0000-4000-8000-000000000009',
  roberto: '20000000-0000-4000-8000-000000000010',
  franco: '20000000-0000-4000-8000-000000000108',
  anna: '20000000-0000-4000-8000-000000000101',
  marta: '20000000-0000-4000-8000-000000000103',
};

export async function seedMvp3(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(mvp3Settings).values([
      { tenantId: T.alfa, kMin: 5 },
      { tenantId: T.beta, kMin: 5 },
    ]);
    await tx.insert(userQualifiers).values([
      { tenantId: T.alfa, userId: U.laura, qualifier: 'is_dpo', rationale: 'Designazione del DPO (dati di esempio)', grantedBy: U.fserra, status: 'active', confirmedBy: U.roberto, confirmedAt: new Date('2026-09-01T09:00:00Z') },
      { tenantId: T.beta, userId: U.marta, qualifier: 'is_dpo', rationale: 'Designazione del DPO (dati di esempio)', grantedBy: U.anna, status: 'active', confirmedBy: U.franco, confirmedAt: new Date('2026-09-01T09:00:00Z') },
    ]);
    const roles = [
      { name: 'Revisore delle decisioni', family: 'use', isOversight: false, decidesOnPersons: true, ownsHighRisk: false, criticalBasis: 'decides_on_persons', methods: ['practical', 'observed_on_job', 'case_review'] },
      { name: 'Operatore di sorveglianza', family: 'use', isOversight: true, decidesOnPersons: false, ownsHighRisk: false, criticalBasis: 'oversight_on_persons', methods: ['observed_on_job', 'practical'] },
      { name: 'System owner', family: 'operate', isOversight: false, decidesOnPersons: false, ownsHighRisk: true, criticalBasis: 'owner_high_risk', methods: ['case_review', 'practical', 'test'] },
      { name: 'Valutatore del rischio', family: 'govern', isOversight: false, decidesOnPersons: false, ownsHighRisk: false, criticalBasis: 'tenant_policy', methods: ['case_review', 'test'] },
      { name: 'Amministratore di sistema', family: 'build', isOversight: false, decidesOnPersons: false, ownsHighRisk: false, criticalBasis: 'tenant_policy', methods: ['practical', 'test'] },
    ];
    await tx.insert(roleProfiles).values(
      roles.map((r) => ({
        tenantId: T.alfa,
        name: r.name,
        family: r.family,
        isOversight: r.isOversight,
        decidesOnPersons: r.decidesOnPersons,
        ownsHighRisk: r.ownsHighRisk,
        criticalByPolicy: r.criticalBasis === 'tenant_policy',
        isCritical: true,
        criticalBasis: r.criticalBasis,
        validityMonths: 24,
        allowedMethods: r.methods,
        status: 'active',
        createdBy: U.davide,
      })),
    );
    const content: CollectionContent = {
      purpose: 'qualification_register',
      title: 'Registro delle qualificazioni dei ruoli critici',
      description: 'Chi svolge un ruolo critico sui sistemi AI, la verifica superata, la prova e la validità della qualificazione.',
      dataItems: ['display_name', 'employment_type', 'vendor_name', 'role_profile', 'system', 'basis', 'assessment_method', 'assessment_date', 'assessment_outcome', 'assessor', 'evidence_kind', 'qualification_validity', 'training_participation'],
      legalBasisNote: 'Da completare a cura del DPO.',
      noticeReference: 'Informativa al personale sul registro delle qualificazioni (bozza)',
      noticeGivenOn: null,
      statuteArt4Assessment: 'not_applicable',
      statuteArt4Note: null,
      destinationAdditions: null,
      retentionMonths: 36,
      individualVisibility: ['hr', 'subject'],
    };
    await tx.insert(workerDataCollections).values({ tenantId: T.alfa, code: 'SCH-001', ...content, status: 'draft', contentHash: contentHash(content), createdBy: U.davide });
  });
}
