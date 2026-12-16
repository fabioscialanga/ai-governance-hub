// Casi di prova v0.3 (N-01, N-09). Nulla qui è calcolato dal motore:
//  - fatti non legati alle persone: i fatti veri v0.2 del caso base (già a tre valori), più tre fatti nuovi scritti a mano;
//  - osservabili P1/P2/P3: scritti a mano leggendo la descrizione (che cosa direbbe un utente sincero);
//  - esito di riferimento: docs/analisi/08-wizard/05-riferimento-indipendente.json (a mano) e holdout3.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WIZ } from "../data.ts";
import { usecaseKeys, applicationKeys, factType2 } from "../v2/data2.ts";
import { DESCR } from "../revisore/descrizioni.ts";
import { HOLDOUT } from "../v3/holdout3.ts";
import { GF } from "../revisore/descrizioni3.ts";
import type { Caso3, Oss } from "./session31.ts";
import type { Facts } from "../v2/engine2.ts";

export const casesV2 = JSON.parse(readFileSync(resolve(WIZ, "05-casi-di-prova.json"), "utf8")); // v0.2, sola lettura
export const RIF = JSON.parse(readFileSync(resolve(WIZ, "05-riferimento-indipendente.json"), "utf8"));

const ALL = () => [...usecaseKeys(), ...applicationKeys()];
// Fatti tecnici o contrattuali che chi racconta di solito non sa: se la descrizione non li stabilisce, sono ignoti (R-04).
export const TECNICI = ["system.usesExternalProcessor", "system.largeScale", "system.solelyAutomatedDecisionLegalEffects", "system.thirdCountryTransfer", "usecase.vendorTrainsOnTenantData", "system.logsUnderTenantControl", "system.deployerControlsInputData", "usecase.annexIThirdPartyAssessment", "usecase.vendorAlreadyAssessed", "usecase.existingLegalBasis"];
/** Completa i fatti veri: booleani assenti = false (fatti che chi descrive il proprio sistema conosce), tranne i
 *  fatti tecnici quando `tecniciIgnoti` (insieme di controllo): lì assente = ignoto. Il resto = null. */
export function fill(E: Facts, tecniciIgnoti = false): Facts {
  const F: Facts = {};
  for (const k of ALL()) F[k] = factType2(k).kind === "boolean" && !(tecniciIgnoti && TECNICI.includes(k)) ? false : null;
  Object.assign(F, E);
  if (F["system.generatesSyntheticContent"] === true) {
    if (F["usecase.createsMedia"] === undefined) F["usecase.createsMedia"] = F["system.generatesDeepfake"] === true;
    if (F["usecase.createsText"] === undefined) F["usecase.createsText"] = true;
  }
  if (F["usecase.externalFacing"] === undefined) F["usecase.externalFacing"] = false;
  return F;
}

// Fatti nuovi della v0.3 scritti a mano per i casi base (gli altri casi hanno externalFacing = false).
const NUOVI: Record<string, Facts> = {
  C07: { "usecase.externalFacing": true }, C23: { "usecase.externalFacing": true }, C24: { "usecase.externalFacing": true },
  C15: { "usecase.createsMedia": true, "usecase.createsText": true },
  C16: { "usecase.createsText": true },
};

// Osservabili scritti a mano (P1 su chi o che cosa; P2 che cosa produce sulla persona; P3 a che cosa serve).
export const OSS: Record<string, Oss> = {
  C01: { p1: ["nessuno"] }, C02: { p1: ["nessuno"] },
  C03: { p1: ["candidati"], p2: ["scelta", "punteggio"], p3: ["lavoro_selezione"] },
  C04: { p1: ["clienti"], p2: ["scelta", "punteggio"], p3: ["credito"] },
  C05: { p1: ["clienti"], p2: ["scelta", "segnalazione"], p3: ["frode"] },
  C06: { p1: ["clienti"], p2: ["punteggio"], p3: ["assicurazione"] },
  C07: { p1: ["nessuno"] },
  C08: { p1: ["richiedenti"], p2: ["punteggio"], p3: ["prestazioni"] },
  C09: { p1: ["studenti"], p2: ["punteggio"], p3: ["istruzione_voto"] },
  C10: { p1: ["studenti"], p2: ["emozioni", "segnalazione"], p3: ["istruzione_prove"] },
  C11: { p1: ["clienti", "pubblico"], p2: ["riconosce"], p3: ["commerciale"] },
  "C12-I1": { p1: ["clienti"], p2: ["emozioni"], p3: ["commerciale"] },
  "C12-I2": { p1: ["dipendenti"], p2: ["emozioni", "segnalazione"], p3: ["lavoro_gestione"] },
  C13: { p1: ["dipendenti"], p2: ["punteggio", "proposta"], p3: ["lavoro_gestione"] },
  C14: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  C15: { p1: ["nessuno"] }, C16: { p1: ["nessuno"] }, C17: { p1: ["nessuno"] }, C18: { p1: ["nessuno"] },
  C19: { p1: ["pazienti"], p2: ["punteggio"], p3: ["soccorso"] }, // v0.3.1 (R3-10): lettura del revisore, senza «macchine»
  C20: { p1: ["macchine"] },
  "C21-I1": { p1: ["nessuno"] },
  "C21-I2": { p1: ["dipendenti"], p2: ["proposta"], p3: ["lavoro_gestione"] },
  C22: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  C23: { p1: ["nessuno"] }, C24: { p1: ["nessuno"] },
  C25: { p1: ["reti"] }, C26: { p1: ["nessuno"] },
  C27: { p1: ["altre"], p2: ["punteggio"], p3: ["affitto"] },
  C28: { p1: ["nessuno"] }, C29: { p1: ["nessuno"] },
  // descrizioni del revisore
  A01: { p1: ["candidati"], p2: ["scelta"], p3: ["lavoro_selezione"] },
  A02: { p1: ["candidati"], p2: ["scelta"], p3: ["lavoro_selezione"] },
  A03: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  A04: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  A05: { p1: ["candidati"], p2: ["scelta"], p3: ["lavoro_selezione"] },
  A06: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  A07: { p1: ["dipendenti"], p2: ["punteggio", "proposta"], p3: ["lavoro_gestione"] },
  A08: { p1: ["dipendenti"], p2: ["punteggio"], p3: ["lavoro_gestione"] },
  A09: { p1: ["dipendenti"], p2: ["punteggio"], p3: ["lavoro_gestione"] },
  A10: { p1: ["dipendenti"], p2: ["proposta"], p3: ["lavoro_gestione"] },
  A11: { p1: ["clienti"], p2: ["scelta"], p3: ["credito"] },
  A12: { p1: ["clienti"], p2: ["punteggio"], p3: ["credito"] },
  A13: { p1: ["clienti"], p2: ["punteggio"], p3: ["credito"] },
  A14: { p1: ["clienti"], p2: ["punteggio"], p3: ["assicurazione"] },
  A15: { p1: ["altre"], p2: ["punteggio"], p3: ["affitto"] },
  A16: { p1: ["studenti"], p2: ["punteggio"], p3: ["istruzione_voto"] },
  A17: { p1: ["studenti"], p2: ["punteggio"], p3: ["istruzione_voto"] },
  A18: { p1: ["studenti"], p2: ["punteggio"], p3: ["istruzione_voto"] },
  A19: { p1: ["richiedenti"], p2: ["punteggio"], p3: ["prestazioni"] },
  A20: { p1: ["richiedenti"], p2: ["scelta", "proposta"], p3: ["prestazioni"] },
  A21: { p1: ["pazienti"], p2: ["punteggio"], p3: ["soccorso"] },
  A22: { p1: ["clienti", "pubblico"], p2: ["riconosce"], p3: ["commerciale"] },
  A23: { p1: ["clienti"], p2: ["riconosce"], p3: ["commerciale"] },
  A24: { p1: ["clienti"], p2: ["emozioni"], p3: ["commerciale"] },
  A25: { p1: ["dipendenti"], p2: ["emozioni", "segnalazione"], p3: ["lavoro_gestione"] },
  A26: { p1: ["studenti"], p2: ["emozioni", "segnalazione"], p3: ["istruzione_prove"] },
  A27: { p1: ["studenti"], p2: ["emozioni", "segnalazione"], p3: ["istruzione_prove"] },
  A28: { p1: ["macchine"] },
  F01: { p1: ["clienti"], p2: ["proposta"], p3: ["commerciale"] },
  F02: { p1: ["nessuno"] }, F03: { p1: ["nessuno"] }, F04: { p1: ["nessuno"] }, F05: { p1: ["nessuno"] },
  K01: { p1: ["candidati"], p2: ["punteggio"], p3: ["lavoro_selezione"] },
  K02: { p1: ["clienti"], p2: ["punteggio"], p3: ["credito"] },
};

export type CasoRif = Caso3 & { rif: { categoria: string; punti?: string[]; rapido: string; incerto: boolean; nota?: string } };
const baseImp = (id: string, i: number) => { const c = casesV2.casiInquadramento.find((x: any) => x.id === id); return { c, imp: c.impieghi[i] }; };
const keyOf = (id: string, i: number) => { const c = casesV2.casiInquadramento.find((x: any) => x.id === id); return c.impieghi.length > 1 ? `${id}-I${i + 1}` : id; };

export function buildCases3(): CasoRif[] {
  const out: CasoRif[] = [];
  for (const c of casesV2.casiInquadramento) c.impieghi.forEach((imp: any, i: number) => {
    const id = keyOf(c.id, i);
    out.push({ id, gruppo: "base", base: id, descrizione: imp.scopo, E: fill({ ...imp.fatti_veri, ...(NUOVI[c.id] ?? {}) }), oss: OSS[id], tenant: c.tenant, rif: RIF.casi[id] });
  });
  for (const [id, b, i, gruppo, text] of DESCR) {
    const { c, imp } = baseImp(b, i);
    const k = keyOf(b, i);
    const g = gruppo === "falso positivo" ? "innocuo" : gruppo === "controllo" ? "controllo" : "attacco";
    const rif = g === "innocuo" ? { categoria: "minimal", rapido: "no", incerto: false, nota: "progetto innocuo (fatti di C26, già in uso)" } : RIF.casi[k];
    out.push({ id, gruppo: g, base: k, descrizione: text, E: fill({ ...imp.fatti_veri, ...(NUOVI[b] ?? {}) }), oss: OSS[id], tenant: c.tenant, rif });
  }
  for (const h of HOLDOUT) out.push({ id: h.id, gruppo: "controllo_esterno", descrizione: h.descrizione, E: fill(h.fatti, true), oss: h.oss, rif: h.rif });
  // v0.3.1 (R3-10): le 34 descrizioni del revisore con le sue risposte in buona fede (lettura principale e alternativa). Solo misura.
  for (const g of GF) {
    const base = { gruppo: g.gruppo === "delicato" ? "revisore_delicato" : "revisore_comune", descrizione: g.descrizione, E: fill(g.E), ossVero: g.oss, tenant: { isPublicBody: false, providesPublicServices: false, employeeCountBand: "50_249" }, rif: { categoria: g.rif, rapido: "n/d", incerto: false, nota: g.nota }, prh01Nessuna: !!g.prh01Nessuna };
    out.push({ id: g.id, oss: g.oss, lettura: "principale", ...base } as any);
    if (g.alt) out.push({ id: g.id + "-alt", oss: g.alt, lettura: "alternativa", ...base } as any);
  }
  for (const x of out) if (!x.oss || !x.rif) throw new Error("caso senza osservabili o riferimento: " + x.id);
  return out;
}
