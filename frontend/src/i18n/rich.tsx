import { Fragment, type ReactNode } from 'react';
import { lookup } from './index';

type RichVars = Record<string, ReactNode | ((chunk: ReactNode) => ReactNode)>;

/**
 * Testo con parti in JSX. Nel testo: `{nome}` è un valore (anche un elemento), `<tag>…</tag>` avvolge una parte con la
 * funzione `tag`. Esempio:
 *   tx('ricarica la pagina, oppure <link>entra con il tuo account</link>.', { link: (c) => <Link to="/accedi">{c}</Link> })
 * La chiave (testo italiano) va scritta come stringa letterale, come per `t`.
 */
export function tx(key: string, vars: RichVars = {}): ReactNode {
  return <>{render(lookup(key), vars)}</>;
}

function render(s: string, vars: RichVars): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /<(\w+)>([\s\S]*?)<\/\1>|\{(\w+)\}/g;
  let last = 0;
  let i = 0;
  for (const m of s.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push(s.slice(last, at));
    if (m[1] !== undefined) {
      const fn = vars[m[1]];
      const inner = render(m[2] ?? '', vars);
      out.push(<Fragment key={i++}>{typeof fn === 'function' ? fn(<>{inner}</>) : inner}</Fragment>);
    } else {
      const v = vars[m[3]!];
      out.push(<Fragment key={i++}>{typeof v === 'function' ? m[0] : v === undefined ? m[0] : v}</Fragment>);
    }
    last = at + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
