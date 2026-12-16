/**
 * Vista degli eventi del registro per le persone: il riepilogo diventa una frase in italiano semplice
 * (nomi dei fatti, titoli degli obblighi, decisioni in parole) e i codici tecnici restano a parte
 * (`codes`, `technicalSummary`). Il registro memorizzato non cambia (append-only): la traduzione avviene
 * alla lettura, quindi vale anche per gli eventi già registrati.
 */
import { eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { auditEvents, requirements } from '../db/schema.js';
import { iso } from '../util/dates.js';
import { DECISION_ACTION_TEXT, EVIDENCE_KIND_TEXT, fieldLabel, knownField, participle } from '../domain/vocabulary.js';
import { INTERNAL_CODE, withoutCode } from '../text/glossary.js';
import { ROLE_TEXT as DB_ROLE_TEXT } from '../domain/role-change.js';

type EventRow = typeof auditEvents.$inferSelect;
type Req = { code: string; title: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function readableSummary(summary: string, reqs: Req[]): { text: string; codes: string[] } {
  const codes = new Set<string>();
  let text = summary;
  // decisioni: Decisione "approve" su: X → Approvato: X
  text = text.replace(/Decisione "([a-z_]+)" su:\s*/g, (_m, a: string) => {
    codes.add(a);
    return `${DECISION_ACTION_TEXT[a] ?? a}: `;
  });
  // causa tra parentesi: (decisione approve_with_conditions) → (decisione: Approvato con condizioni)
  text = text.replace(/\(decisione ([a-z_]+)\)/g, (_m, a: string) => {
    codes.add(a);
    return `(decisione: ${(DECISION_ACTION_TEXT[a] ?? a).toLowerCase()})`;
  });
  // accordo del participio per i workflow di genere femminile registrati prima della correzione
  text = text.replace(/^(Modifica rilevante) (completato|sospeso)\b/, (_m, n: string, v: string) => `${n} ${participle(n, v)}`);
  // versione dei criteri di calcolo
  text = text.replace(/\s*\(criteri ([^)]+)\)/g, (_m, v: string) => {
    codes.add(v);
    return '';
  });
  // elenco finale di campi (es. "aggiornata: modelName, profile.profiling")
  const idx = text.lastIndexOf(': ');
  if (idx >= 0) {
    const tail = text.slice(idx + 2);
    const m = /^([A-Za-z.]+(?:, [A-Za-z.]+)*)(.*)$/.exec(tail);
    if (m) {
      const tokens = m[1].split(', ');
      if (tokens.every(knownField)) {
        tokens.forEach((t) => codes.add(t));
        text = `${text.slice(0, idx + 2)}${tokens.map(fieldLabel).join(', ')}${m[2]}`;
      }
    }
  }
  // fatti del profilo citati nel testo
  text = text.replace(/\b(?:profile|system|tenant)\.[A-Za-z]+\b/g, (k) => {
    if (!knownField(k)) return k;
    codes.add(k);
    return fieldLabel(k);
  });
  // tipi di documento
  text = text.replace(/\bEVT-[A-Z-]+[A-Z]\b/g, (k) => {
    if (!EVIDENCE_KIND_TEXT[k]) return k;
    codes.add(k);
    return EVIDENCE_KIND_TEXT[k];
  });
  // codici degli obblighi → titolo
  if (reqs.length) {
    const re = new RegExp(`(?<![A-Za-z0-9-])(${reqs.map((r) => escape(r.code)).sort((a, b) => b.length - a.length).join('|')})(?![A-Za-z0-9-])`, 'g');
    text = text.replace(re, (c) => {
      codes.add(c);
      return `«${reqs.find((r) => r.code === c)!.title}»`;
    });
  }
  // giro 20: le voci scritte dal database per i cambi di ruolo (db.role_or_admin_changed) citano il ruolo col suo codice
  text = text.replace(/^(Cambio registrato dal database per [^:]+: (?:nuova persona con ruolo|ruolo da) )([a-z_]+)(?:( a )([a-z_]+))?/, (_m, head: string, a: string, sep?: string, b?: string) => {
    codes.add(a);
    if (b) codes.add(b);
    return `${head}${DB_ROLE_TEXT[a] ?? a}${sep && b ? `${sep}${DB_ROLE_TEXT[b] ?? b}` : ''}`;
  });
  // T-211: frase di presentazione (mai al posto della voce memorizzata): i codici interni vanno in `codes`, le parole
  // ritirate dei modelli del server («Evidenza caricata») diventano quelle del glossario
  // giro 20 (debito T-211): i codici si tolgono SOLO dalla parte scritta dal modello del server; il testo di una persona
  // (tra virgolette, o il titolo di una prova caricata) resta com'è («ticket INC-2031-007» non diventa «ticket»)
  const kept: string[] = [];
  const protect = (m: string) => `\u0000${kept.push(m) - 1}\u0000`;
  let work = text
    .replace(/«[^»]*»|"[^"]*"|“[^”]*”/g, protect)
    .replace(/^(Prova caricata(?: dal presidio Fornitori)?: )(.+?)(?= \(v\d+\))/, (_m, head: string, title: string) => head + protect(title));
  const found = work.match(new RegExp(INTERNAL_CODE.source, 'g')) ?? [];
  for (const m of found) codes.add(m);
  if (found.length) work = withoutCode(work);
  text = work.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)]);
  text = text.replace(/^Evidenza caricata\b/, 'Prova caricata').replace(/^Evidenza (approvata|respinta|revisionata)\b/, 'Prova $1');
  if (text) text = text.charAt(0).toUpperCase() + text.slice(1);
  return { text: text || summary, codes: [...codes] };
}

/** Eventi il cui autore è riservato (T-106): chi segnala un incidente lo vedono solo CAIO e Compliance. */
export const RESERVED_ACTOR_EVENTS = new Set(['incident.reported']);
export const RESERVED_ACTOR_NAME = 'Una persona dell’organizzazione';
export const canSeeReservedActor = (role: string | null | undefined) => role === 'caio' || role === 'compliance';

export async function auditItemsView(db: Executor, tenantId: string, rows: EventRow[], viewerRole?: string) {
  const reqs = rows.length
    ? await db.select({ code: requirements.code, title: requirements.title }).from(requirements).where(eq(requirements.tenantId, tenantId))
    : [];
  return rows.map((e) => {
    const r = readableSummary(e.summary, reqs);
    // senza un ruolo che può vederlo, l'autore di una segnalazione resta riservato (default prudente)
    const masked = RESERVED_ACTOR_EVENTS.has(e.action) && !canSeeReservedActor(viewerRole);
    return {
      id: e.id,
      seq: e.seq,
      occurredAt: iso(e.occurredAt),
      actorId: masked ? null : e.actorId,
      actorName: masked ? RESERVED_ACTOR_NAME : e.actorName,
      actorRole: masked ? null : e.actorRole,
      authMethod: e.authMethod,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      systemId: e.systemId,
      // T-211: la voce esce identica a quanto memorizzato e firmato dalla catena; la frase in parole semplici è a parte
      summary: e.summary,
      presentation: r.text,
      technicalSummary: e.summary,
      codes: r.codes,
      rationale: e.rationale,
      before: e.before,
      after: e.after,
    };
  });
}
