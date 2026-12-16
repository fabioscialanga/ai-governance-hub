/**
 * Giro 23 (T-229): scansione dei sorgenti perché la regola delle origini non si possa più dimenticare.
 * 1. `pickDecider` non accetta id nudi (controllato da `tsc`, qui con @ts-expect-error) e nessuna chiamata passa
 *    `parties: [ … ]` o `new Set(…)`.
 * 2. Ogni rifiuto di segregazione («serve una persona diversa da chi …») deciso confrontando un id sta in una funzione
 *    che passa dalle origini (partyReasonOf, assertNotParty, segregationExcluded, withOrigins, …). Le poche eccezioni
 *    sono scritte qui con il motivo (riguardano la persona stessa, non una seconda persona).
 * 3. Nessuna funzione fuori dal punto unico sceglie «il primo» di un ruolo (vedi anche acts.test.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { SRC } from './person-fields-scan.js';
import { pickDecider } from '../src/domain/policy.js';

type F = { rel: string; text: string; sf: ts.SourceFile };
function load(): F[] {
  const out: F[] = [];
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) {
        const text = fs.readFileSync(p, 'utf8');
        out.push({ rel: path.relative(SRC, p).split(path.sep).join('/'), text, sf: ts.createSourceFile(p, text, ts.ScriptTarget.Latest, true) });
      }
    }
  };
  walk(SRC);
  return out;
}
const isFn = (n: ts.Node) => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);
function nodeAt(sf: ts.SourceFile, pos: number): ts.Node {
  let best: ts.Node = sf;
  const v = (n: ts.Node) => {
    if (pos >= n.getStart(sf) && pos < n.getEnd()) {
      best = n;
      ts.forEachChild(n, v);
    }
  };
  ts.forEachChild(sf, v);
  return best;
}

const REFUSAL = /SEGREGATION_OF_DUTIES|segregationError\(|\bsegregate\(/;
const IDCMP = /(===|!==)\s*[\w.!?]*(userId|UserId|By|Id)\b|[\w.!?]*userId\s*(===|!==)|\.has\(\s*[\w.!?]*userId|\.includes\(\s*[\w.!?]*userId/;
export const ORIGIN_AWARE = /withOrigins|ensureOrigins|partyReasonOf|assertNotParty|actorOrigins|originsOfActor|originsInWorld|excludedWithOrigins|segregationExcluded|partiesInCause|withInheritedParties|linkedByOrigin|systemParties|incidentParties|decideDecisionParty|admittedDecider|verificationPool|expandWithEdges|expandSetWithEdges|decideMvp3Act|partiesInWorld|riskAcceptorsOf|involvementConfirmersOf|engagementCancellersOf|independenceAssessorsOf/;
/** Eccezioni: il rifiuto riguarda la persona STESSA (non una seconda persona che decide), con il motivo. */
const SELF_ONLY: Record<string, string> = {
  'mvp3/common/qualifiers.ts#Nessuno designa sé stesso': 'chi propone non designa sé stesso: la conferma la dà poi una seconda persona scelta con le origini',
  'mvp3/people/linking.ts#Non puoi proporre di collegare a te stesso': 'chi propone non si collega da sé; la conferma della seconda persona passa da partyReasonOf',
};

function unguardedRefusals(files: F[]) {
  const out: string[] = [];
  for (const f of files) {
    const lines = f.text.split('\n');
    lines.forEach((l, i) => {
      if (!REFUSAL.test(l) || /^\s*(\/\/|\*)/.test(l)) return;
      const node = nodeAt(f.sf, f.sf.getPositionOfLineAndCharacter(i, Math.max(0, l.search(/\S/))));
      let fn: ts.Node | undefined = node;
      while (fn && !isFn(fn)) fn = fn.parent;
      if (!fn) return;
      let outer = fn;
      for (let up = fn.parent; up; up = up.parent) if (isFn(up)) outer = up;
      let st: ts.Node | undefined = node;
      while (st && !ts.isIfStatement(st) && st !== fn) st = st.parent;
      const cond = st && ts.isIfStatement(st) ? st.expression.getText(f.sf) : l;
      if (!IDCMP.test(cond)) return;
      if (ORIGIN_AWARE.test(outer.getText(f.sf))) return;
      const key = Object.keys(SELF_ONLY).find((k) => k.startsWith(`${f.rel}#`) && f.text.split('\n').slice(Math.max(0, i - 3), i + 3).join('\n').includes(k.split('#')[1]));
      if (key) return;
      out.push(`${f.rel}:${i + 1}: ${cond.replace(/\s+/g, ' ').slice(0, 160)}`);
    });
  }
  return out;
}

describe('giro 23 (T-229): la regola delle origini non si dimentica', () => {
  const files = load();

  it('pickDecider non accetta id nudi (tipo) e nessuna chiamata passa un elenco o un insieme di id', () => {
    // @ts-expect-error — un elenco di id senza motivo non è più accettato: servono le parti in causa (partiesOf)
    const bad = () => pickDecider(null as any, 't', { roles: ['caio'], parties: ['00000000-0000-4000-8000-000000000001'] });
    expect(typeof bad).toBe('function');
    const naked = files.filter((f) => /pickDecider\([^)]*parties:\s*(\[|new Set)/.test(f.text)).map((f) => f.rel);
    expect(naked).toEqual([]);
  });

  it('ogni rifiuto «serve una persona diversa» basato su un id passa dalle origini (o è un’eccezione scritta sulla persona stessa)', () => {
    expect(unguardedRefusals(files)).toEqual([]);
  });

  it('controllo negativo: un rifiuto fatto a mano, senza origini, è trovato', () => {
    const text = `export async function approve(ctx: any, row: any) {\n  if (row.proposedBy === ctx.actor.userId) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'no');\n}\n`;
    const fake: F = { rel: 'finto/servizio.ts', text, sf: ts.createSourceFile('finto.ts', text, ts.ScriptTarget.Latest, true) };
    expect(unguardedRefusals([fake])).toHaveLength(1);
  });

  it('la scelta di chi decide passa dal punto unico: nessun file fuori da policy.ts espande o filtra gli esclusi a mano prima di pickDecider', () => {
    // chi chiama pickDecider costruisce le parti con partiesOf / le funzioni delle parti; nessuna Set di esclusi
    const offenders: string[] = [];
    for (const f of files) {
      if (f.rel === 'domain/policy.ts') continue;
      const re = /pickDecider\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(f.text))) {
        const call = f.text.slice(m.index, f.text.indexOf(')', m.index) + 1);
        if (/excluded\s*\.filter|\.filter\(\(u\) => !/.test(call)) offenders.push(`${f.rel}:${f.text.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('le scelte delle verifiche (mondo caricato) escludono le parti estese per origine', () => {
    const model = files.find((f) => f.rel === 'assurance/model.ts')!;
    const bodyOf = (name: string) => {
      const i = model.text.indexOf(`export function ${name}(`);
      expect(i, name).toBeGreaterThan(-1);
      const rest = model.text.slice(i);
      return rest.slice(0, rest.search(/\r?\n\}\r?\n/));
    };
    for (const name of ['riskAcceptorsOf', 'involvementConfirmersOf', 'engagementCancellersOf', 'independenceAssessorsOf']) {
      expect(bodyOf(name), name).toMatch(/partiesInWorld|verifiedPartiesOf/);
      expect(bodyOf(name), name).not.toMatch(/u\.id\s*(!==|===)/);
    }
  });
});
