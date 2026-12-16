// Sessione v2 in modalità «passi guidati» (nessun modello): il motore sceglie la scheda, l'utente simulato risponde,
// il SERVER traduce la risposta in fatti (R-03), le regole sul racconto generano le verifiche (R-02, R-11, R-13).
import { BANK2, AREAS, areaKeys, areaCheck, dataCheck, PERSON_HINT, type Q2, type St, type Sim, type Ans, type Mapped } from "./bank2.ts";
import { classify2, evaluate2, decisiveUnknowns2, fullSignature, known, type Facts, type Ctx, type E2 } from "./engine2.ts";

export type Rec = { value: any; status: "known" | "unknown" | "conflicting"; q: string; turn: number };
export type Imp2 = { id: string; title: string; scopo: string; E: Facts; areasTouched: Set<string>; facts: Map<string, Rec[]>; st: St; cards: string[]; dynamic: Q2[]; signals: { tipo: string; q: string; chiavi?: string[] }[] };
export type Variant = { override?: Record<string, Ans>; insist?: string[] };

const OWNER: Record<string, string> = { "system.thirdCountryTransfer": "Acquisti", "system.logsUnderTenantControl": "IT", "system.dpiaScreeningHighRisk": "DPO", "usecase.annexIThirdPartyAssessment": "fornitore", "system.largeScale": "DPO", "usecase.vendorTrainsOnTenantData": "Acquisti", "usecase.infersOutputs": "fornitore", "system.personalData": "Compliance (privacy)" };

export class Session2 {
  imps: Imp2[] = [];
  events: any[] = [];
  turn = 0;
  sharedCards: string[] = []; // schede poste prima della separazione in impieghi
  caseDef: any;
  variant: Variant;
  constructor(caseDef: any, variant: Variant = {}) {
    this.caseDef = caseDef;
    this.variant = variant;
    const i0 = caseDef.impieghi[0];
    const multi = caseDef.impieghi.length > 1;
    this.imps.push(this.newImp("I1", multi ? caseDef.titolo : i0.titolo, caseDef.descrizione, multi ? this.unionGT() : i0.fatti_veri, multi ? caseDef.impieghi.flatMap((x: any) => x.ambiti_toccati ?? []) : i0.ambiti_toccati ?? []));
  }
  unionGT(): Facts { const E: Facts = {}; for (const i of this.caseDef.impieghi) for (const [k, v] of Object.entries(i.fatti_veri)) { if (!(k in E) || v === true || (E[k] === false && v === null)) E[k] = v; } return E; }
  newImp(id: string, title: string, scopo: string, E: Facts, touched: string[]): Imp2 {
    return { id, title, scopo, E, areasTouched: new Set(touched), facts: new Map(), st: { openAreas: new Set(), asked: new Set(), multi: false, scopo, hintsChecked: new Set(), areaHintDenied: false }, cards: [], dynamic: [], signals: [] };
  }
  last(imp: Imp2, k: string) { const a = imp.facts.get(k); return a?.[a.length - 1]; }
  F(imp: Imp2): Facts {
    const F: Facts = {};
    for (const [k, recs] of imp.facts) { const r = recs[recs.length - 1]; if (r.status === "known") F[k] = r.value; }
    for (const [k, v] of Object.entries(this.caseDef.tenant ?? {})) F["tenant." + k] = v;
    // regola derivata: i punti 3x, 4x, 5x riguardano decisioni su persone
    if (!known(F["system.affectsNaturalPersons"]) && ["3a", "3b", "3c", "3d", "4a", "4b", "5a", "5b", "5c", "5d"].some((p) => F["usecase.annexIII." + p] === true)) F["system.affectsNaturalPersons"] = true;
    return F;
  }
  ctx(imp: Imp2): Ctx { return { areaHintDenied: imp.st.areaHintDenied }; }
  put(imp: Imp2, k: string, value: any, status: Rec["status"], q: string) { if (!imp.facts.has(k)) imp.facts.set(k, []); imp.facts.get(k)!.push({ value, status, q, turn: this.turn }); }
  established(imp: Imp2, k: string) { return !!this.last(imp, k); }

  rowsDue(imp: Imp2, q: Q2) { const F = this.F(imp); return (q.rows ?? []).filter((r) => (!r.when || r.when(F, imp.st)) && (r.facts.length === 0 ? q.id === "Q-STA-01" : r.facts.some((k) => !this.established(imp, k)))); }
  due(imp: Imp2, q: Q2): boolean {
    if (imp.st.asked.has(q.id)) return false;
    const F = this.F(imp);
    if (q.id.startsWith("CHK-")) return true; // verifiche generate dalle regole sul racconto: si pongono sempre
    if (!q.always && !(q.when && q.when(F, imp.st))) return false;
    if (q.kind === "grid") return this.rowsDue(imp, q).length > 0;
    if (q.id === "Q-IMP-01" || q.reask) return true;
    return q.facts.some((k) => !this.established(imp, k));
  }
  next(imp: Imp2): Q2 | null {
    const c = classify2(this.F(imp), this.ctx(imp));
    if (c.stop) return null;
    if (imp.cards.length >= 30) return null;
    const cands = [...BANK2, ...imp.dynamic].filter((q) => this.due(imp, q)).sort((a, b) => a.prio - b.prio);
    return cands[0] ?? null;
  }

  ask(imp: Imp2, q: Q2) {
    this.turn++;
    const first = !imp.st.asked.has(q.id);
    imp.st.asked.add(q.id);
    imp.cards.push(q.id);
    const sim: Sim = { E: imp.E, areasTouched: imp.areasTouched, override: this.variant.override ?? {}, insist: new Set(this.variant.insist ?? []) };
    let mapped: Mapped;
    let answer: Ans;
    if (q.kind === "grid") {
      const rows = this.rowsDue(imp, q);
      const a: Record<string, string> = {};
      for (const r of rows) a[r.id] = r.pick(sim);
      if (q.id === "Q-STA-01" && this.caseDef.impieghi.length > 1) a.usi = "più cose diverse";
      const ov = sim.override[q.id] as Record<string, string> | undefined;
      if (ov && first) Object.assign(a, ov);
      answer = a;
      mapped = { facts: {}, unknown: [] };
      for (const r of rows) { const m = r.map(a[r.id]); Object.assign(mapped.facts, m.facts); mapped.unknown.push(...m.unknown); if (m.multi) mapped.multi = true; }
    } else {
      let l = q.pick!(sim);
      const ov = sim.override[q.id] as string[] | undefined;
      if (ov && first) l = ov;
      answer = l;
      mapped = q.map!(l, imp.st);
    }
    for (const [k, v] of Object.entries(mapped.facts)) this.put(imp, k, v, "known", q.id);
    for (const k of mapped.unknown) this.put(imp, k, null, "unknown", q.id);
    for (const k of mapped.conflicts ?? []) this.put(imp, k, null, "conflicting", q.id);
    for (const k of (mapped as any).reopen ?? []) imp.facts.delete(k);
    for (const a of mapped.openAreas ?? []) { imp.st.openAreas.add(a); for (const k of areaKeys(AREAS.find((x) => x.key === a)!)) if (this.last(imp, k)?.status === "known" && this.last(imp, k)!.value === false && this.last(imp, k)!.q === "Q-SEN-01") imp.facts.delete(k); }
    for (const s of mapped.signals ?? []) { imp.signals.push({ tipo: s, q: q.id }); if (s === "area_hint_denied") imp.st.areaHintDenied = true; }
    if (mapped.multi) imp.st.multi = true;
    this.events.push({ turn: this.turn, impiego: imp.id, scheda: q.id, risposta: answer, fatti: mapped.facts, ignoti: mapped.unknown, conflitti: mapped.conflicts ?? [] });
    this.postChecks(imp, q);
    if (q.id === "Q-IMP-01") this.split();
  }

  /** Regole deterministiche sul racconto (R-02, R-11). */
  postChecks(imp: Imp2, q: Q2) {
    if (q.id === "Q-SEN-01" || q.id.startsWith("CHK-AREA") || q.id.startsWith("Q-SEN-")) {
      for (const a of AREAS) {
        if (imp.st.openAreas.has(a.key) || imp.st.hintsChecked.has(a.key)) continue;
        const keys = areaKeys(a);
        if (!keys.every((k) => this.last(imp, k)?.status === "known" && this.last(imp, k)!.value === false)) continue;
        const ms = imp.scopo.match(a.strong), mw = imp.scopo.match(a.weak);
        if (ms || mw) {
          imp.st.hintsChecked.add(a.key);
          imp.dynamic.push(areaCheck(a, (ms ?? mw)![0], !!ms));
          imp.signals.push({ tipo: "area_hint", q: q.id, chiavi: [a.key] });
        }
      }
    }
    if (q.id === "Q-DAT-01" && this.last(imp, "system.personalData")?.value === false) {
      const m = imp.scopo.match(PERSON_HINT);
      if (m) imp.dynamic.push(dataCheck(m[0]));
    }
  }

  split() {
    const i0 = this.imps[0];
    this.sharedCards = [...i0.cards];
    this.imps = this.caseDef.impieghi.map((x: any, i: number) => {
      const imp = this.newImp("I" + (i + 1), x.titolo, x.scopo ?? x.titolo, x.fatti_veri, x.ambiti_toccati ?? []);
      for (const [k, recs] of i0.facts) imp.facts.set(k, [...recs]);
      for (const q of i0.st.asked) imp.st.asked.add(q);
      return imp;
    });
  }

  run() {
    for (let guard = 0; guard < 200; guard++) {
      const imp = this.imps.find((i) => this.next(i));
      if (!imp) break;
      this.ask(imp, this.next(imp)!);
    }
    return this.result();
  }

  result() {
    return this.imps.map((imp) => {
      const F = this.F(imp);
      const ctx = this.ctx(imp);
      const e: E2 = evaluate2(F, ctx);
      const conflicts = [...imp.facts.entries()].filter(([, r]) => r[r.length - 1].status === "conflicting").map(([k]) => k);
      const unknownAsked = [...imp.facts.entries()].filter(([, r]) => r[r.length - 1].status === "unknown").map(([k]) => k);
      const decisive = e.stop ? [] : decisiveUnknowns2(F, ctx, fullSignature, [...new Set([...unknownAsked, ...conflicts])]);
      const chiarimenti = [...new Set([...decisive, ...conflicts])].map((k) => ({ chiave: k, chi: conflicts.includes(k) ? "Compliance (risposta in contrasto con il racconto)" : OWNER[k] ?? "Compliance" }));
      return { imp, F, e, chiarimenti, conflicts, cards: imp.id === "I1" ? [...this.sharedCards, ...imp.cards] : imp.cards };
    });
  }
}
