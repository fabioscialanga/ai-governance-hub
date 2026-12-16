// Verifica puntuale della regola K-02 (CHK-DAT): utente che dichiara persone ma «nessun dato su persone».
import { buildCases3 } from "./cases3.ts";
import { Session3 } from "./session3.ts";
const c = buildCases3().find((x) => x.id === "C03")!;
const r = new Session3({ ...c, E: { ...c.E, "system.personalData": false } }, "collaborativo").run();
console.log(r.cards.join(" "), "| personalData:", r.F["system.personalData"], "| ignoto:", r.ignoti.includes("system.personalData"), "| GDPR-30:", r.e.requirements.find((q: any) => q.code === "GDPR-30")?.status);
