/**
 * E5: valutazione di `when` (campo dell'oggetto del percorso, fatto del profilo dell'impiego, modalità del tenant).
 * Funzione pura: legge solo dati già salvati sul server.
 */
import type { When } from './definition-schema.js';

export type WhenScope = {
  subject: Record<string, unknown> | null;
  systemProfile: Record<string, unknown> | null;
  tenantMode: 'light' | 'enterprise';
};

export function evalWhen(w: When | undefined | null, scope: WhenScope): boolean {
  if (!w) return true;
  // MVP 2, tappa 2 (C-ENG-05): tutte le condizioni semplici vere
  if ('all' in w) return w.all.every((x) => evalWhen(x, scope));
  let v: unknown;
  if (w.subjectField !== undefined) v = scope.subject?.[w.subjectField];
  else if (w.systemFact !== undefined) v = scope.systemProfile?.[w.systemFact];
  else v = scope.tenantMode;
  switch (w.op) {
    case 'eq':
      return v === w.value;
    case 'neq':
      return v !== w.value;
    case 'in':
      return Array.isArray(w.value) && w.value.includes(v as never);
    case 'notIn':
      return Array.isArray(w.value) && !w.value.includes(v as never);
    case 'isTrue':
      return v === true;
    case 'isFalse':
      return v === false;
    case 'present':
      return v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
  }
}

export function describeWhen(w: When): string {
  if ('all' in w) return w.all.map(describeWhen).join(' e ');
  const what = w.subjectField ?? w.systemFact ?? 'modalità';
  return `${what} ${w.op}${w.value !== undefined ? ` ${JSON.stringify(w.value)}` : ''}`;
}
