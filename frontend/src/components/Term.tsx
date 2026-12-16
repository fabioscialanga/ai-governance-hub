import type { ReactNode } from 'react';
import { GLOSSARY, meaningOf } from '../lib/glossary';

/** Una parola del glossario, la prima volta che compare in una pagina: al passaggio dice che cosa vuol dire. */
export function Term({ k, children }: { k: keyof typeof GLOSSARY; children?: ReactNode }) {
  return (
    <span className="term" title={meaningOf(k)}>
      {children ?? GLOSSARY[k].term}
    </span>
  );
}
