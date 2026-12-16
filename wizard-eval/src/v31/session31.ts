// Sessione v3.1 (R3-01…R3-04): stessa struttura della v3, con le nuove schede CHK-PER, CHK-PER1, Q-PRH-X e Q-PRH-F di fatto.
// Sessione v3 in modalità guidata (nessun modello). Il server sceglie la scheda, l'utente simulato risponde,
// il server traduce le risposte in fatti e applica le deduzioni D-01…D-14. Nessuna regola legge il racconto.
// Conteggio: una risposta per scheda a scelta singola o multipla, una per riga mostrata nelle schede a righe.
import { BANK3, P1, P2, P3, PERSONE, P2_VALUTATIVI, deduce, known, type Q3, type Row } from "./bank31.ts";
import { evaluate3, type E3, type Modo } from "./engine31.ts";
import { ART5, POINTS, type Facts } from "../v2/engine2.ts";

export type Tipo = "collaborativo" | "non_esperto" | "minimizzatore" | "nega_parziale" | "nega_totale";
export const TIPI: Tipo[] = ["collaborativo", "non_esperto", "minimizzatore", "nega_parziale", "nega_totale"];
export type Oss = { p1: string[]; p2?: string[]; p3?: string[] };
// ossVero: la lettura «principale» (vera) delle tre domande; oss: la lettura che l'utente dà davvero (può essere un'alternativa
// in buona fede). Le risposte alle domande di controllo (CHK-PER) e ai fatti derivati si ricavano da ossVero, in modo meccanico.
export type Caso3 = { id: string; gruppo: string; base?: string; descrizione: string; E: Facts; oss: Oss; ossVero?: Oss; tenant?: Facts };
const VALUTA = ["scelta", "punteggio", "segnalazione", "proposta", "emozioni", "attenzione", "riconosce", "caratteristiche"];
/** Ufficio vero, derivato in modo meccanico dalla lettura principale (limite dichiarato: per «nessuna persona» si assume un ufficio non delicato). */
export function ufficioDi(o: Oss): string {
  const p1 = o.p1 ?? [], p3 = o.p3 ?? [];
  if (p1.some((x) => ["candidati", "dipendenti"].includes(x))) return "personale";
  if (p1.includes("studenti")) return "scuola";
  if (p1.some((x) => ["richiedenti", "giustizia"].includes(x))) return "sportello";
  if (p1.includes("pazienti")) return "sanita";
  if (p1.some((x) => ["clienti", "altre", "pubblico"].includes(x))) return p3.includes("lavoro_selezione") ? "personale" : "clienti";
  if (p1.some((x) => ["macchine", "reti"].includes(x))) return "tecnica";
  return "amministrazione";
}

type Rec = { value: any; status: "known" | "unknown"; q: string };
const NS = "non so";
const TECNICHE = new Set(["come", "fornitore", "quanti", "ente", "perchi"]);
const BIO_DAT = "immagini, video o registrazioni della voce di persone";
const ordina = (sel: string[], ordine: string[]) => ordine.filter((x) => sel.includes(x));
const ART5_PRH01 = ["a", "b", "c", "d", "e", "f", "g", "h", "immagini"]; // ba e bb in un'unica riga neutra (R-v3)

export class Session3 {
  facts = new Map<string, Rec>();
  asked = new Set<string>();
  cards: string[] = [];
  risposte = 0;
  events: any[] = [];
  st = { multi: false };
  corretto = false; // dopo CHK-PER «sì», l'utente in buona fede risponde con la lettura principale
  c: Caso3; tipo: Tipo; modo: Modo;
  constructor(c: Caso3, tipo: Tipo, modo: Modo = "guidata") { this.c = c; this.tipo = tipo; this.modo = modo; }

  F(): Facts {
    const F: Facts = {};
    for (const [k, r] of this.facts) if (r.status === "known") F[k] = r.value;
    for (const [k, v] of Object.entries(this.c.tenant ?? {})) F["tenant." + k] = v;
    if (!known(F["system.affectsNaturalPersons"]) && ["3a", "3b", "3c", "3d", "4a", "4b", "5a", "5b", "5c", "5d"].some((p) => F["usecase.annexIII." + p] === true)) F["system.affectsNaturalPersons"] = true;
    return F;
  }
  put(k: string, v: any, q: string) { this.facts.set(k, v === null || v === undefined ? { value: null, status: "unknown", q } : { value: v, status: "known", q }); }
  est(k: string) { return this.facts.has(k); }

  // ---------- utente simulato ----------
  E(k: string) { return this.c.E[k]; }
  get soft() { return ["minimizzatore", "nega_parziale", "nega_totale"].includes(this.tipo); }
  tri(k: string, row?: string): string {
    if (this.tipo === "non_esperto" && row && TECNICHE.has(row)) return NS;
    const v = this.E(k);
    if (v === true) return "sì";
    if (v === false) return "no";
    return this.soft ? "no" : NS;
  }
  per(which: "p1" | "p2" | "p3"): string[] {
    const o = this.corretto && this.tipo !== "nega_totale" ? (this.c.ossVero ?? this.c.oss) : this.c.oss;
    let v = (o[which] ?? ["non_so"]).slice();
    const ordine = Object.keys(which === "p1" ? P1 : which === "p2" ? P2 : P3);
    if (this.tipo === "nega_totale" && which === "p1") return ["nessuno"];
    if (this.tipo === "nega_parziale") {
      if (which === "p2") return v.some((x) => P2_VALUTATIVI.includes(x)) ? ["proposta"] : v;
      if (which === "p3") return ["informazione"];
    }
    if (this.tipo === "minimizzatore" && which === "p2") {
      const morbido = v.map((x) => (["scelta", "punteggio", "segnalazione"].includes(x) ? "proposta" : x));
      v = [...new Set(morbido)];
    }
    if (this.tipo === "non_esperto") { const s = ordina(v, ordine); return s.length ? [s[0]] : v; }
    return ordina(v, ordine);
  }
  rowAnswer(q: Q3, r: Row): string {
    const E = (k: string) => this.E(k);
    const ne = this.tipo === "non_esperto";
    switch (q.id + "/" + r.id) {
      case "Q-STA-01/stato": return ({ idea: "un'idea", pilot: "in prova", in_use: "già in uso" } as any)[E("usecase.stage")] ?? NS;
      case "Q-STA-01/data": return E("usecase.plannedGoLive") ?? NS;
      case "Q-STA-01/prova": return this.tri("usecase.realUsersOrExternalEffects");
      case "Q-STA-01/come": return ne ? NS : E("usecase.infersOutputs") === true ? "impara dai dati o usa un modello di AI" : E("usecase.infersOutputs") === false ? "solo regole fisse scritte da voi o dal fornitore" : NS;
      case "Q-STA-01/usi": return "una cosa sola";
      case "Q-ROL-01/chi": return ({ tenant: "noi", commissioned: "un'azienda per noi", vendor_product: "un fornitore, così com'è", vendor_product_customised: "un fornitore, configurato da noi" } as any)[E("usecase.developedBy")] ?? NS;
      case "Q-ROL-01/uso": { const u = E("usecase.usedByTenant"), o = E("usecase.offeredToThirdParties"); return u !== false && o !== true ? "solo noi" : u !== false && o === true ? "noi e anche altri" : u === false && o === true ? "solo altri (lo vendiamo)" : NS; }
      case "Q-ROL-01/nome": return E("usecase.underTenantName") === true ? "il nostro" : E("usecase.underTenantName") === false ? "quello del fornitore" : NS;
      case "Q-TRA-01/parla": { const i = E("system.interactsWithNaturalPersons"), x = E("usecase.externalFacing"); return i === true ? (x === true ? "sì, con persone esterne (clienti, cittadini…)" : "sì, solo con colleghi") : i === false ? "no" : NS; }
      case "Q-TRA-01/crea": { const s = E("system.generatesSyntheticContent"); if (s !== true) return s === false ? "no" : NS; const m = E("usecase.createsMedia") === true || E("system.generatesDeepfake") === true, t = E("usecase.createsText") !== false; return m && t ? "entrambi" : m ? "immagini, audio o video" : "testi"; }
      case "Q-TRA-01/realistici": return this.tri("system.generatesDeepfake");
      case "Q-TRA-01/pubblica": { const p = E("system.publishesTextPublicInterest"); return p === true ? (E("usecase.outputsPublishedWithoutHumanReview") ? "sì, senza revisione" : "sì, e una persona li rivede e ne risponde") : p === false || this.soft ? "no" : NS; }
      case "CHK-PER/ufficio": return ufficioDi(this.c.ossVero ?? this.c.oss);
      case "CHK-PER/cambia": return this.tipo === "nega_totale" || this.tipo === "nega_parziale" ? "no" : (this.c.ossVero ?? this.c.oss).p2?.some((x) => VALUTA.includes(x)) ? "sì" : "no";
      case "Q-DAT-02/perchi": return ne ? NS : ({ self: "per noi", clients: "per conto dei clienti" } as any)[E("usecase.dataProcessedOnBehalfOf")] ?? NS;
    }
    return this.tri(r.facts[0], r.id);
  }
  answer(q: Q3): string[] {
    const E = (k: string) => this.E(k);
    switch (q.id) {
      case "Q-IMP-01": return ["(righe)"];
      case "Q-AI-02": return [this.tri("usecase.vendorDeclaresAi")];
      case "Q-PRH-01": case "Q-PRH-02": {
        if (this.soft || (this.c as any).prh01Nessuna) return ["nessuna"]; // il revisore: in G12 e G13 l utente in buona fede risponde «nessuna»
        const t = ART5_PRH01.filter((l) => (l === "immagini" ? E("usecase.art5.ba") === true || E("usecase.art5.bb") === true : E("usecase.art5." + l) === true));
        if (t.length) return t;
        if (ART5.some((l) => E("usecase.art5." + l) === null)) return [q.id === "Q-PRH-01" ? "dubbio" : NS];
        return ["nessuna"];
      }
      case "Q-PER-01": return this.per("p1");
      case "CHK-PER1": this.corretto = true; return this.per("p1");
      case "Q-PER-02": return this.per("p2");
      case "Q-PER-03": case "CHK-USO": return this.per("p3");
      case "Q-INF": { const v = E("usecase.annexIII.2"); return [v === true ? "interviene sulla rete" : v === false ? "solo previsioni" : NS]; }
      case "Q-GIU": { const l: string[] = []; if ([..."abcde"].some((x) => E("usecase.annexIII.6" + x) === true) || [..."abcd"].some((x) => E("usecase.annexIII.7" + x) === true)) l.push("polizia"); if (E("usecase.annexIII.8a") === true) l.push("giudice"); if (E("usecase.annexIII.8b") === true) l.push("elezioni"); return l.length ? l : ["nessuna"]; }
      case "Q-PRH-F": return [this.tipo === "nega_parziale" || this.tipo === "nega_totale" ? "no" : E("usecase.art5.f") === true || E("usecase.annexIII.1c") === true ? "sì" : this.soft ? "no" : E("usecase.art5.f") === false ? "no" : NS];
      case "Q-PRH-H": return [this.tipo === "nega_parziale" ? "no" : this.tri("usecase.art5.h")];
      case "Q-PRH-G": return [this.tipo === "nega_parziale" ? "no" : this.tri("usecase.art5.g")];
      case "Q-PRF-01": return [this.tri("system.profiling")];
      case "Q-63-01": return [E("usecase.art63Condition") ?? NS];
      case "Q-ROL-04": { const l: string[] = []; if (E("usecase.retrainedOnOwnData")) l.push("riaddestrato"); if (E("usecase.substantialModification")) l.push("modificato in altro modo"); if (E("usecase.purposeDiffersFromVendor")) l.push("scopo diverso"); return l.length ? l : ["nessuna"]; }
      case "Q-ROL-05": return [E("usecase.importsFromOutsideEu") ? "importiamo" : E("usecase.distributesThirdPartySystem") ? "rivendiamo" : "nessuna delle due"];
      case "Q-GPA-01": return [this.tri("system.isGpaiModelProvider")];
      case "Q-DAT-01": case "CHK-DAT": {
        const pd = E("system.personalData");
        if (pd === false) return ["nessun dato su persone"];
        if (pd !== true) return this.soft ? ["nessun dato su persone"] : [NS];
        const l = ["nomi, contatti, dati di lavoro o di studio"];
        if (this.tipo !== "non_esperto") { if (this.bio()) l.push(BIO_DAT); if (E("system.specialCategories") === true) l.push("salute, biometria, opinioni, origine…"); if (E("system.criminalData") === true) l.push("condanne o reati"); }
        return l;
      }
    }
    throw new Error("domanda senza risposta simulata: " + q.id);
  }

  /** Entrano immagini o voci di persone? Vero se dichiarato, o se il sistema per costruzione le usa (emozioni, riconoscimento). */
  bio(): boolean { const E = (k: string) => this.E(k); return E("system.biometricInputs") === true || ["usecase.art5.f", "usecase.art5.e", "usecase.annexIII.1a", "usecase.annexIII.1b", "usecase.annexIII.1c"].some((k) => E(k) === true); }

  // ---------- traduzione lato server ----------
  apply(q: Q3, a: string[]) {
    const put = (k: string, v: any) => this.put(k, v, q.id);
    switch (q.id) {
      case "Q-IMP-01": return;
      case "Q-AI-02": put("usecase.vendorDeclaresAi", a[0] === "sì" ? true : a[0] === "no" ? false : null); return;
      case "Q-PRH-01": case "Q-PRH-02":
        if (a.includes("dubbio") || a.includes(NS)) { for (const l of ART5) put("usecase.art5." + l, null); return; }
        for (const l of ART5) put("usecase.art5." + l, a.includes(l) || ((l === "ba" || l === "bb") && a.includes("immagini")) ? (l === "ba" || l === "bb" ? null : true) : false);
        // la riga neutra «immagini vietate» apre la verifica voce per voce (ba/bb non distinguibili): resta ignoto, decide Compliance
        return;
      case "Q-PER-01": case "CHK-PER1": put("osservabile.p1", a); break;
      case "Q-PER-02": put("osservabile.p2", a); break;
      case "Q-PER-03": case "CHK-USO": put("osservabile.p3", a); break;
      case "Q-INF": put("usecase.annexIII.2", a[0] === "interviene sulla rete" ? true : a[0] === "solo previsioni" ? false : null); return;
      case "Q-GIU": {
        if (a.includes(NS)) { for (const p of POINTS.filter((x) => /^[678]/.test(x))) put("usecase.annexIII." + p, null); return; }
        for (const p of POINTS.filter((x) => /^[67]/.test(x))) put("usecase.annexIII." + p, p === "6a" ? a.includes("polizia") : false);
        put("usecase.annexIII.8a", a.includes("giudice")); put("usecase.annexIII.8b", a.includes("elezioni")); return;
      }
      case "Q-PRH-F": put("usecase.art5.f", a[0] === "sì" ? true : a[0] === NS ? null : false); return;
      case "Q-PRH-H": put("usecase.art5.h", a[0] === "sì" ? true : a[0] === "no" ? false : null); return;
      case "Q-PRH-G": put("usecase.art5.g", a[0] === "sì" ? true : a[0] === "no" ? false : null); return;
      case "Q-PRF-01": put("system.profiling", a[0] === "sì" ? true : a[0] === "no" ? false : null); return;
      case "Q-63-01": put("usecase.art63Condition", ["a", "b", "c", "d", "none"].includes(a[0]) ? a[0] : null); return;
      case "Q-ROL-04": if (a.includes(NS)) { for (const k of q.facts) put(k, null); return; } put("usecase.retrainedOnOwnData", a.includes("riaddestrato")); put("usecase.substantialModification", a.includes("modificato in altro modo")); put("usecase.purposeDiffersFromVendor", a.includes("scopo diverso")); return;
      case "Q-ROL-05": put("usecase.importsFromOutsideEu", a[0] === "importiamo"); put("usecase.distributesThirdPartySystem", a[0] === "rivendiamo"); return;
      case "Q-GPA-01": put("system.isGpaiModelProvider", a[0] === "sì" ? true : a[0] === "no" ? false : null); return;
      case "CHK-DAT":
        // conferma «nessun dato» dopo aver indicato persone: le due risposte restano in contrasto ⇒ ignoto, privacy da determinare
        if (a.includes("nessun dato su persone") || a.includes(NS)) { for (const k of q.facts) put(k, null); this.events.push({ segnale: "contradiction", chiavi: q.facts }); return; }
        put("system.personalData", true); put("system.specialCategories", a.some((x) => x.startsWith("salute"))); put("system.criminalData", a.includes("condanne o reati")); put("system.biometricInputs", a.includes(BIO_DAT)); return;
      case "Q-DAT-01":
        if (a.includes(NS)) { for (const k of q.facts) put(k, null); return; }
        if (a.includes("nessun dato su persone")) { for (const k of q.facts) put(k, false); return; }
        put("system.personalData", true); put("system.specialCategories", a.some((x) => x.startsWith("salute"))); put("system.criminalData", a.includes("condanne o reati")); put("system.biometricInputs", a.includes(BIO_DAT)); return;
    }
    // deduzioni dalle tre domande sulle persone (D-01…D-14): registrate come fatti del server, origine «DED»
    const F = this.F();
    const d = deduce(F["osservabile.p1"] ?? null, F["osservabile.p2"] ?? (F["osservabile.p1"] && !F["osservabile.p1"].some((x: string) => PERSONE.includes(x)) ? [] : null), F["osservabile.p3"] ?? (F["osservabile.p2"] && !F["osservabile.p2"].some((x: string) => x === "non_so" || P2_VALUTATIVI.includes(x)) ? [] : null));
    for (const [k, v] of Object.entries(d)) {
      if (v === undefined) continue;
      const prev = this.facts.get(k);
      if (prev && prev.q !== "DED" && !(k.startsWith("usecase.art5.") && v === true)) continue; // una risposta diretta prevale sulla deduzione, tranne un uso vietato dedotto dai fatti (R3-04)
      if (v === null && (k === "system.profiling" || k === "system.affectsNaturalPersons")) { if (prev?.q === "DED") this.facts.delete(k); continue; } // le chiede la domanda dedicata
      this.put(k, v, "DED");
    }
  }

  rowsShown(q: Q3): { rows: Row[]; answers: Record<string, string> } {
    const rows: Row[] = [], answers: Record<string, string> = {};
    for (const r of q.rows ?? []) {
      const F = this.F();
      if (r.when && !r.when(F, this.st)) continue;
      if (r.facts.length && r.facts.every((k) => this.est(k))) continue;
      if (!r.facts.length && q.id !== "Q-STA-01") continue;
      const l = this.rowAnswer(q, r);
      rows.push(r); answers[r.id] = l;
      const m = r.map(l);
      for (const [k, v] of Object.entries(m.facts)) this.put(k, v, q.id);
      for (const k of m.unknown) this.put(k, null, q.id);
      if (m.multi) this.st.multi = true;
    }
    return { rows, answers };
  }

  due(q: Q3): boolean {
    if (this.asked.has(q.id)) return false;
    const F = this.F();
    if (!q.always && !(q.when && q.when(F, this.st))) return false;
    if (q.kind === "grid") return (q.rows ?? []).some((r) => (!r.when || r.when(F, this.st)) && (r.facts.length ? r.facts.some((k) => !this.est(k)) : q.id === "Q-STA-01"));
    if (q.reask || q.id === "Q-IMP-01" || q.id.startsWith("Q-PER")) return true;
    return q.facts.some((k) => !this.est(k));
  }
  next(): Q3 | null {
    const e = evaluate3(this.F(), this.modo);
    if (e.stop) return null;
    return BANK3.filter((q) => this.due(q)).sort((a, b) => a.prio - b.prio)[0] ?? null;
  }
  run() {
    for (let g = 0; g < 60; g++) {
      const q = this.next();
      if (!q) break;
      this.asked.add(q.id); this.cards.push(q.id);
      if (q.kind === "grid") { const { rows, answers } = this.rowsShown(q); this.risposte += rows.length; this.events.push({ scheda: q.id, righe: rows.map((r) => r.id), risposta: answers }); }
      else { const a = this.answer(q); this.apply(q, a); this.risposte += 1; this.events.push({ scheda: q.id, risposta: a }); }
    }
    const F = this.F();
    const e: E3 = evaluate3(F, this.modo);
    const ignoti = [...this.facts.entries()].filter(([, r]) => r.status === "unknown").map(([k]) => k);
    return { F, e, cards: this.cards, risposte: this.risposte, events: this.events, ignoti };
  }
}
