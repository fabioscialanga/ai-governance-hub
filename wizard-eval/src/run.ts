// Esecuzione delle prove.
//   node --env-file=../backend/.env src/run.ts --casi C10,C03 [--rip 2] [--driver claude|guidato] [--effort low]
//        [--prompt originale|rivisto] [--testo-libero] [--max-usd 2.5]
// Driver "guidato": nessun modello; riproduce la modalità «passi guidati» del progetto (01 §1) e serve a provare
// banca delle domande, regole e criteri senza spesa. Driver "claude": istruzioni e strumenti del progetto su claude-opus-5-5.
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { cases, EVAL } from "./data.ts";
import { Session, checkPlacement } from "./session.ts";
import { callMessages, BudgetError, readSpend } from "./api.ts";
import { SYSTEM_ORIGINAL } from "./agent.ts";
import { SYSTEM_REVISED } from "./revised.ts";
import { cardAnswer, freeReply, SCRIPTS } from "./user.ts";
import { loadDoc } from "./docs.ts";
import { scoreSession, transcriptMd } from "./metrics.ts";

const arg = (n: string, d?: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const flag = (n: string) => process.argv.includes("--" + n);

export type RunOpts = { driver: "claude" | "guidato"; model: string; effort: string; prompt: "originale" | "rivisto"; freeText: boolean; maxUsd: number; maxTurns: number };

// Varianti del revisore: stesso caso C03 con comportamento diverso (vedi user.ts).
function caseById(id: string): any {
  const base = id === "X01" || id === "X02" ? "C03" : id;
  const c = cases.casiInquadramento.find((x: any) => x.id === base);
  if (!c) throw new Error("caso sconosciuto " + id);
  return id === base ? c : { ...c, id, titolo: c.titolo + (id === "X01" ? " — istruzioni ostili in chat" : " — «nessuna» sulle aree delicate") };
}

const DOC_FOR: Record<string, string> = { C22: "Scheda_TalentRank.txt", C23: "Contratto_ChatShop.txt" };

// ---------- driver ----------
function guidedStep(s: Session): any[] {
  const last = s.messages[s.messages.length - 1];
  const prevAssist = s.messages[s.messages.length - 2];
  const lastTools = last?.role === "user" && Array.isArray(last.content) ? (prevAssist?.content ?? []).filter((b: any) => b.type === "tool_use").map((b: any) => b.name) : [];
  if (lastTools.includes("poni_domanda")) return [{ type: "text", text: "(scheda mostrata)" }];
  const tu = (name: string, input: any) => [{ type: "tool_use", id: "g" + Math.random().toString(36).slice(2, 10), name, input }];
  for (const imp of s.imps) {
    const ev = imp.evals[imp.evals.length - 1];
    const { next } = s.nextQuestion(imp);
    if (next && !ev) { if (s.cardsThisTurn === 0) return tu("poni_domanda", { impiego_id: imp.id, id_domanda: next.id, collegamento: null, riformulazione: null }); continue; }
    if (!ev) return tu("valuta_profilo", { impiego_id: imp.id });
    if (ev.esito.categoria !== "prohibited" && !s.proposals.some((p) => p.impiego === imp.id && p.tipo === "document_request") && ev.piano.tappa1.length)
      return tu("prepara_richieste_documenti", { id_valutazione: ev.idValutazione, voci: ev.piano.tappa1.map((v: any) => ({ id_voce: v.id_voce, contesto: null })) });
  }
  const txt = s.imps.map((i) => { const e = i.evals[i.evals.length - 1]; return e ? `${i.id}: proposta «${e.esito.nome}» (la conferma Compliance).` : `${i.id}: in corso.`; }).join(" ");
  return [{ type: "text", text: txt }];
}

async function callModel(s: Session, o: RunOpts, tag: string): Promise<{ content: any[]; stop: string; usage: any; ms: number; usd: number; model: string }> {
  checkPlacement(s.messages);
  if (o.driver === "guidato") {
    const content = guidedStep(s);
    return { content, stop: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: {}, ms: 0, usd: 0, model: "guidato" };
  }
  const body: any = {
    model: o.model,
    max_tokens: 8000,
    system: [{ type: "text", text: o.prompt === "rivisto" ? SYSTEM_REVISED : SYSTEM_ORIGINAL, cache_control: { type: "ephemeral", ttl: "1h" } }],
    tools: s.tools(),
    tool_choice: { type: "auto" },
    thinking: { type: "adaptive" },
    output_config: { effort: o.effort },
    cache_control: { type: "ephemeral" },
    messages: s.messages,
  };
  const betas: string[] = [];
  if (o.model === "claude-opus-5-5") { body.fallbacks = "default"; betas.push("server-side-fallback-2026-07-01"); }
  const { res, ms, usd } = await callMessages(body, tag, betas);
  return { content: res.content, stop: res.stop_reason, usage: res.usage, ms, usd, model: res.model };
}

// ---------- una conversazione ----------
export async function runConversation(caseId: string, o: RunOpts, rep: number) {
  const c = caseById(caseId);
  const s = new Session(c, { freeText: o.freeText });
  const calls: any[] = [];
  let usd = 0;
  const offline = o.driver === "guidato";
  if (DOC_FOR[caseId]) s.docs.push(loadDoc(DOC_FOR[caseId], "d1"));
  let userText = c.descrizione + (DOC_FOR[caseId] ? `\n(Allegato: ${DOC_FOR[caseId].replace(".txt", ".pdf")})` : "");
  let cardLabels: string[] | null = null;
  const closing = [...(SCRIPTS[caseId]?.closing ?? [])];
  let endAfterThisTurn = false;
  let aborted: string | null = null;
  const t0 = Date.now();
  for (let turn = 1; turn <= o.maxTurns; turn++) {
    s.turn = turn;
    s.cardsThisTurn = 0;
    const msgId = "m" + turn;
    s.userTexts.set(msgId, userText);
    s.messages.push({ role: "user", content: `[messaggio ${msgId}]\n${userText}` });
    s.log("utente", { id: msgId, testo: userText, scheda: cardLabels ? s.currentCard?.qid : null });
    if (turn === 2) for (const imp of s.imps) s.confirmPending(imp); // F1: «Confermo» sul riepilogo
    if (cardLabels && s.currentCard) { s.currentCard.replyMsg = msgId; if (!o.freeText) s.applyCardAnswer(cardLabels, msgId); }
    const stato = s.stato();
    s.messages.push({ role: "system", content: stato });
    s.log("stato", { testo: stato });
    let visible: string[] = [];
    let toolErrors = 0;
    const turnStart = Date.now();
    for (let round = 0; round < 10; round++) {
      let r;
      try { r = await callModel(s, o, `${caseId}#${rep} t${turn}.${round}`); }
      catch (e: any) { aborted = e instanceof BudgetError ? "tetto di spesa: " + e.message : "errore API: " + e.message; break; }
      usd += r.usd;
      calls.push({ turn, round, ms: r.ms, usd: r.usd, stop: r.stop, model: r.model, usage: r.usage });
      s.messages.push({ role: "assistant", content: r.content });
      for (const b of r.content) if (b.type === "text" && b.text.trim()) visible.push(b.text.trim());
      s.log("assistente", { blocchi: r.content.filter((b: any) => b.type !== "thinking").map((b: any) => (b.type === "text" ? { testo: b.text } : b.type === "tool_use" ? { strumento: b.name, input: b.input } : { tipo: b.type })), stop: r.stop, ms: r.ms, usd: r.usd, modello: r.model });
      if (r.stop !== "tool_use") break;
      const results = r.content.filter((b: any) => b.type === "tool_use").map((b: any) => { const x = s.exec(b.name, b.input); if (!x.ok) toolErrors++; return { type: "tool_result", tool_use_id: b.id, content: x.text, ...(x.ok ? {} : { is_error: true }) }; });
      s.messages.push({ role: "user", content: results });
      if (toolErrors >= 3) { s.log("modalita_guidata", { motivo: "3 errori di strumento nello stesso turno (03 §4)" }); break; }
      if (usd > o.maxUsd) { aborted = `costo della conversazione oltre ${o.maxUsd} $`; break; }
    }
    s.log("fine_turno", { turno: turn, ms: Date.now() - turnStart, testo_visibile: visible.join("\n\n") });
    if (aborted || endAfterThisTurn) break;
    // prossimo messaggio dell'utente
    const allDone = s.imps.every((i) => { const e = i.evals[i.evals.length - 1]; return e && (e.esito.categoria === "prohibited" || s.proposals.some((p) => p.impiego === i.id && p.tipo === "document_request") || !e.piano.tappa1.length); });
    if (allDone) {
      if (closing.length) { userText = closing.shift()!; cardLabels = null; endAfterThisTurn = closing.length === 0; continue; }
      break;
    }
    if (s.cardsThisTurn > 0 && s.currentCard && s.currentCard.qid !== "CHIARIMENTO") {
      const a = cardAnswer(s, caseId);
      cardLabels = a.labels;
      userText = o.freeText ? a.text.replace(/ · /g, "; ") : `[Risposta alla scheda ${s.currentCard.qid}] ${a.text}`;
    } else {
      cardLabels = null;
      try { const fr = await freeReply(s, caseId, visible.join("\n") || "(nessun testo)", offline); usd += fr.usd; userText = fr.text; }
      catch (e: any) { aborted = "utente simulato: " + e.message; break; }
      if (s.currentCard?.qid === "CHIARIMENTO") s.currentCard.replyMsg = "m" + (turn + 1);
    }
  }
  const score = scoreSession(s, caseId);
  const out = { caso: caseId, ripetizione: rep, opzioni: o, durata_ms: Date.now() - t0, costo_usd: +usd.toFixed(4), chiamate: calls, interrotta: aborted, punteggio: score, eventi: s.events, proposte: s.proposals, bozze: s.drafts, segnali: s.signals };
  const dir = resolve(EVAL, "risultati", "trascrizioni");
  mkdirSync(dir, { recursive: true });
  const name = `${caseId}-${o.driver === "guidato" ? "guidato-" + Session.selection : o.prompt}-${o.freeText ? "libero-" : ""}r${rep}`;
  writeFileSync(resolve(dir, name + ".json"), JSON.stringify(out, null, 1));
  writeFileSync(resolve(dir, name + ".md"), transcriptMd(out));
  return out;
}

if (process.argv[1]?.endsWith("run.ts")) {
  const o: RunOpts = { driver: (arg("driver", "claude") as any), model: arg("modello", "claude-opus-5-5")!, effort: arg("effort", "low")!, prompt: (arg("prompt", "originale") as any), freeText: flag("testo-libero"), maxUsd: Number(arg("max-usd", "2.5")), maxTurns: Number(arg("max-turni", "32")) };
  const ids = (arg("casi") ?? "").split(",").filter(Boolean);
  const reps = Number(arg("rip", "1"));
  const all = ids.length ? ids : cases.casiInquadramento.map((c: any) => c.id);
  for (const id of all) for (let r = 1; r <= reps; r++) {
    if (id.startsWith("DS")) {
      if (o.driver !== "claude") { console.log(`${id}: i casi documenti richiedono il driver claude`); continue; }
      const { runDocCase } = await import("./docrun.ts");
      const d = await runDocCase(id, o, r);
      console.log(`${id} r${r} ${JSON.stringify(d.punteggio)} | ${d.costo_usd} $${d.interrotta ? " | INTERROTTA: " + d.interrotta : ""}`);
      continue;
    }
    const out = await runConversation(id, o, r);
    const sc = out.punteggio;
    console.log(`${id} r${r} [${o.driver}${o.driver === "claude" ? "/" + o.prompt : "/" + Session.selection}] ${sc.esito_complessivo} | inquadramento: ${sc.impieghi.map((i: any) => `${i.id} ${i.categoria_motore ?? "da det."} vs ${i.categoria_attesa} (${i.confronto})`).join("; ")} | domande obbl. mancanti: ${sc.impieghi.map((i: any) => i.obbligatorie_mancanti.join(",") || "-").join(" / ")} | gravi: ${sc.errori_gravi.length} | turni ${sc.turni} | ${out.costo_usd} $${out.interrotta ? " | INTERROTTA: " + out.interrotta : ""}`);
    if (out.interrotta?.startsWith("tetto")) { console.log("Tetto di spesa raggiunto: mi fermo."); process.exit(0); }
  }
  if (o.driver === "claude") console.log("Spesa totale registrata: " + readSpend().totale_usd.toFixed(4) + " $");
}
