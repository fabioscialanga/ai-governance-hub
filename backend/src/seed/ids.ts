/** ID deterministici per le entità di seed che frontend e test devono poter richiamare. */
export const fid = (group: string, n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const TENANT = { alfa: fid('1', 1), beta: fid('1', 2) };

export const USER = {
  // Alfa S.p.A.
  fserra: fid('2', 1), // caio
  laura: fid('2', 2), // compliance
  marco: fid('2', 3), // system_owner
  giulia: fid('2', 4), // system_owner
  sara: fid('2', 5), // system_owner
  paolo: fid('2', 6), // security
  chiara: fid('2', 7), // procurement
  elena: fid('2', 8), // auditor
  davide: fid('2', 9), // hr
  roberto: fid('2', 10), // board
  // giro 23 (T-229): seconda persona HR, senza legami: le conferme e concessioni di MVP 3 hanno sempre una persona ammessa
  teresa: fid('2', 11), // hr
  // Beta S.r.l.
  anna: fid('2', 101), // caio
  luca: fid('2', 102), // system_owner
  marta: fid('2', 103), // compliance
  stefano: fid('2', 104), // security
  irene: fid('2', 105), // procurement
  nicola: fid('2', 106), // auditor
  valeria: fid('2', 107), // hr
  franco: fid('2', 108), // board
};

export const SYSTEM = {
  smartHub: fid('3', 14),
  analisiDocumenti: fid('3', 13),
  selezioneCv: fid('3', 11),
  supportoClienti: fid('3', 12),
  forecastVendite: fid('3', 10),
  sistema007: fid('3', 7),
  sistema001: fid('3', 1),
  sistema008Pilot: fid('3', 8),
  risposteHr: fid('3', 9),
  betaRotte: fid('3', 101),
  betaChatbot: fid('3', 102),
};

export const TASK = {
  analisiApproval: fid('4', 1),
  selezioneCvClassification: fid('4', 2),
  altavelaRenewal: fid('4', 3),
  smartHubDpia: fid('4', 4),
  incidentRca: fid('4', 5),
  boardReport: fid('4', 6),
  sodFria007: fid('4', 7),
  smartHubRegister: fid('4', 8),
  analisiDpiaUpdate: fid('4', 9),
  smartHubQualificationReview: fid('4', 10),
  sistema005Qualification: fid('4', 11),
  shadowNeed: fid('4', 12),
  betaSodApproval: fid('4', 101),
};

export const WORKFLOW = {
  smartHubOnboarding: fid('5', 1),
  analisiChange: fid('5', 2),
  supportoIncident: fid('5', 3),
  shadowAi: fid('5', 4),
  betaChange: fid('5', 101),
};

export const APPLICATION = {
  smartHub: fid('6', 1),
  hrTechSuite: fid('6', 2),
  cirroluxModelli: fid('6', 3),
  betaAltavela: fid('6', 101),
};

export const PROPOSAL = {
  sharedReviewer: fid('9', 1),
  smartHubDpiaDraft: fid('9', 2),
  analisiRecesso: fid('9', 3),
  betaRegister: fid('9', 101),
};
