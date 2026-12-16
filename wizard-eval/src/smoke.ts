// Prova di fumo: gli strumenti del progetto (strict) sono accettati dall'API? Quanti token pesa il prefisso?
// Uso: node --env-file=../backend/.env src/smoke.ts [interview|documents]
import { callMessages } from "./api.ts";
import { SYSTEM_ORIGINAL, interviewTools, documentTools } from "./agent.ts";

const mode = process.argv[2] ?? "interview";
const tools = mode === "documents" ? documentTools() : interviewTools();
const body = {
  model: "claude-opus-5-5",
  max_tokens: 1500,
  system: [{ type: "text", text: SYSTEM_ORIGINAL, cache_control: { type: "ephemeral", ttl: "1h" } }],
  tools,
  tool_choice: { type: "auto" },
  thinking: { type: "adaptive" },
  output_config: { effort: "low" },
  fallbacks: "default",
  messages: [
    { role: "user", content: "[messaggio m1] Ciao, vorrei solo capire come funziona." },
    { role: "system", content: "STATO (turno 1, prova di fumo)\nImpieghi: [I1] \"(da definire)\"\nDa fare in questo turno: rispondi in una frase, senza chiamare strumenti." },
  ],
};
try {
  const { res, ms, usd } = await callMessages(body, "smoke-" + mode, ["server-side-fallback-2026-07-01"]);
  console.log(JSON.stringify({ ms, usd, model: res.model, stop: res.stop_reason, usage: res.usage, text: res.content.filter((b: any) => b.type === "text").map((b: any) => b.text) }, null, 1));
} catch (e: any) {
  console.log("ERRORE:", e.message);
}
