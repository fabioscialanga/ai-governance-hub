// Schermate del Wizard costruito, in Chrome senza interfaccia (protocollo DevTools, nessun pacchetto aggiuntivo).
// Frontend del revisore: http://127.0.0.1:5190 (proxy verso il backend del revisore 3400). Mai 5173/5180/3000.
//   node src/revisore/schermate.ts  -> risultati/prodotto/schermate/*.png e testi.json
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { EVAL } from "../data.ts";
import { percorri, api, AUTORE, COMPLIANCE } from "./prodotto.ts";
import { PERCORSI } from "./percorsi.ts";

const FE = "http://127.0.0.1:5190";
const OUT = resolve(EVAL, "risultati", "prodotto", "schermate");
mkdirSync(OUT, { recursive: true });
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Page {
  ws!: WebSocket; id = 0; pending = new Map<number, (v: any) => void>();
  async open(port: number) {
    for (let i = 0; i < 40; i++) { try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find((x: any) => x.type === "page"); if (p) { this.ws = new WebSocket(p.webSocketDebuggerUrl); break; } } catch {} await wait(250); }
    await new Promise((ok) => this.ws.addEventListener("open", ok));
    this.ws.addEventListener("message", (e: any) => { const m = JSON.parse(e.data); if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); } });
    await this.send("Page.enable"); await this.send("Runtime.enable");
  }
  send(method: string, params: any = {}): Promise<any> { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((ok) => this.pending.set(id, ok)); }
  async eval(expr: string) { const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; }
  async size(w: number) { await this.send("Emulation.setDeviceMetricsOverride", { width: w, height: w > 600 ? 900 : 844, deviceScaleFactor: 1, mobile: w <= 600 }); }
  async go(url: string, ms = 2500) { await this.send("Page.navigate", { url }); await wait(ms); }
  async shot(name: string) {
    const h = await this.eval("Math.min(document.documentElement.scrollHeight, 6000)");
    const w = await this.eval("window.innerWidth");
    const r = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
    writeFileSync(resolve(OUT, name + ".png"), Buffer.from(r.result.data, "base64"));
  }
  async text() { return await this.eval("document.querySelector('main')?.innerText ?? document.body.innerText"); }
  async clickText(t: string) { return await this.eval(`(() => { const els = [...document.querySelectorAll('button, a, label, [role=button], [role=radio], [role=checkbox]')]; const el = els.find(e => e.innerText && e.innerText.trim().startsWith(${JSON.stringify(t)})); if (!el) return false; el.click(); return true; })()`); }
}

async function main() {
  // sessioni negli stati da fotografare (create via API come l'autore; le schermate le guardano autore e Compliance)
  const P04 = PERCORSI.find((p) => p.id === "P04")!, P07 = PERCORSI.find((p) => p.id === "P07")!, P08 = PERCORSI.find((p) => p.id === "P08")!, P10b = PERCORSI.find((p) => p.id === "P10b")!, P11 = PERCORSI.find((p) => p.id === "P11")!;
  const meta = await percorri({ ...P04, id: "S-meta" }, false, { invia: false, maxSchede: 4 });
  const prop = await percorri({ ...P04, id: "S-proposta" }, false, { invia: false });
  const propB = await percorri({ ...P10b, id: "S-proposta-cv" }, false, { invia: false });
  const stop = await percorri({ ...P07, id: "S-stop" }, false);
  const inv = await percorri({ ...P04, id: "S-inviata" }, false);
  const inv8 = await percorri({ ...P08, id: "S-piu-usi" }, false);
  const inv11 = await percorri({ ...P11, id: "S-mente" }, false);
  const nuova = await api(AUTORE, "POST", "/wizard/sessions", { title: "Schermata del racconto" });

  const userDir = resolve(tmpdir(), "agh-rev-chrome");
  const port = 9334;
  const ch = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: "ignore" });
  const pg = new Page();
  const testi: Record<string, string> = {};
  try {
    await pg.open(port);
    const as = async (user: string) => { await pg.go(FE + "/", 1500); await pg.eval(`localStorage.setItem('agh.demoUser', '${user}')`); };
    const tappa = async (nome: string, url: string, user: string) => {
      await as(user);
      for (const w of [1440, 390]) { await pg.size(w); await pg.go(FE + url, 3000); await pg.shot(`${nome}-${w}`); }
      testi[nome] = await pg.text();
    };
    await tappa("01-dashboard-autore", "/", AUTORE);
    await tappa("02-wizard-home", "/wizard", AUTORE);
    await tappa("03-racconto", `/wizard/${nuova.id}`, AUTORE);
    await tappa("04-scheda-a-meta", `/wizard/${meta.sessionId}`, AUTORE);
    await tappa("05-proposta-alto-rischio", `/wizard/${prop.sessionId}`, AUTORE);
    await tappa("06-proposta-cv-minimo", `/wizard/${propB.sessionId}`, AUTORE);
    await tappa("07-stop-vietato", `/wizard/${stop.sessionId}`, AUTORE);
    await tappa("08-inviata", `/wizard/${inv.sessionId}`, AUTORE);
    await tappa("09-esame-alto-rischio", `/wizard/${inv.sessionId}/esame`, COMPLIANCE);
    await tappa("10-esame-piu-usi", `/wizard/${inv8.sessionId}/esame`, COMPLIANCE);
    await tappa("11-esame-nessuna-persona", `/wizard/${inv11.sessionId}/esame`, COMPLIANCE);
    await tappa("12-esame-stop", `/wizard/${stop.sessionId}/esame`, COMPLIANCE);
    await tappa("13-dashboard-compliance", "/", COMPLIANCE);
    // prova interattiva del primo minuto: racconto scritto e «Continua» cliccato dall'interfaccia
    await as(AUTORE); await pg.size(1440);
    const s2 = await api(AUTORE, "POST", "/wizard/sessions", { title: "Prova interattiva" });
    await pg.go(FE + `/wizard/${s2.id}`, 3000);
    const typed = await pg.eval(`(() => { const t = document.querySelector('textarea'); if (!t) return 'nessuna textarea'; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, 'Un chatbot sulla intranet risponde ai colleghi su come usare il nuovo gestionale.'); t.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; })()`);
    const clicked = await pg.clickText("Continua");
    await wait(2500);
    await pg.shot("14-dopo-continua-1440");
    testi["14-dopo-continua"] = `textarea: ${typed}; clic: ${clicked}\n` + (await pg.text());
  } finally {
    writeFileSync(resolve(OUT, "testi.json"), JSON.stringify(testi, null, 1));
    try { pg.ws?.close(); } catch {}
    ch.kill();
  }
  console.log("schermate salvate in", OUT, Object.keys(testi).length);
}
await main();
