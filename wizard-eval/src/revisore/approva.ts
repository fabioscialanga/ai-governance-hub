// Prova del revisore: conferma di un esame con la nota più breve ammessa (istanza 3400).
import { api, AUTORE, COMPLIANCE } from "./prodotto.ts";
import { readFileSync } from "node:fs";
const s = JSON.parse(readFileSync(new URL("../../risultati/prodotto/percorsi/P04.json", import.meta.url), "utf8"));
const id = s.sessionId;
const t0 = Date.now();
let ex = await api(COMPLIANCE, "GET", `/wizard/sessions/${id}/exam`);
const taskId = ex.useCases[0].review.taskId;
try { await api(COMPLIANCE, "POST", `/tasks/${taskId}/decision`, { action: "approve", rationale: "Confermo la proposta." }); console.log("approvato senza lettura?!"); } catch (e: any) { console.log("senza lettura:", e.message.slice(0, 160)); }
try { ex = await api(COMPLIANCE, "POST", `/wizard/sessions/${id}/story-read`, { note: "letto, ok." }); } catch (e: any) { console.log("lettura:", e.message.slice(0, 120)); }
try { const d = await api(COMPLIANCE, "POST", `/tasks/${taskId}/decision`, { action: "approve", rationale: "Confermo, ok." }); console.log("approvato con nota minima:", JSON.stringify(d).slice(0, 200)); } catch (e: any) { console.log("decisione:", e.message.slice(0, 300)); }
const a = await api(AUTORE, "GET", `/wizard/sessions/${id}`);
console.log("autore dopo conferma:", JSON.stringify(a.screen));
console.log("ms", Date.now() - t0);
