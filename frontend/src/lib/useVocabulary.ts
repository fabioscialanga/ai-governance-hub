import { useMemo } from 'react';
import { useCatalogFacts } from '../api/hooks';
import type { CatalogFact } from '../api/types';
import { t } from '../i18n';

/**
 * Parole dei fatti, dei valori, delle categorie AI Act e dei ruoli, prese dal catalogo del backend
 * (GET /catalog/profile-facts): sono le stesse ovunque, anche nel Wizard.
 * Finché il catalogo non è arrivato si mostrano la descrizione o il codice, mai testi inventati qui.
 */
export function useVocabulary() {
  const catalog = useCatalogFacts();
  return useMemo(() => {
    const byKey = new Map<string, CatalogFact>((catalog.data ?? []).map((f) => [f.key, f]));
    const fact = (key: string) => byKey.get(key) ?? byKey.get(`system.${key}`);

    /** Domanda, etichetta breve e a chi chiedere, per un fatto (chiave con o senza "system."). */
    function factText(key: string) {
      const f = fact(key);
      return {
        question: f?.question ?? f?.description ?? key.replace(/^system\./, ''),
        label: f?.label ?? f?.question ?? key.replace(/^system\./, ''),
        askWho: f?.askWho ?? 'Compliance',
      };
    }

    /** Un valore di un fatto in parole (sì/no, scelte, elenchi). */
    function valueText(key: string, v: unknown): string {
      if (v === null || v === undefined) return t('non lo sappiamo');
      if (typeof v === 'boolean') return v ? t('sì') : t('no');
      const labels = fact(key)?.valueLabels ?? null;
      if (Array.isArray(v)) return v.length ? v.map((x) => labels?.[String(x)] ?? String(x)).join(t(' e ')) : t('nessuno');
      return labels?.[String(v)] ?? String(v);
    }

    const categoryLabels = byKey.get('classification.aiActCategory')?.valueLabels ?? {};

    return {
      ready: !!catalog.data,
      factText,
      valueText,
      /** Valori possibili della categoria AI Act, con la loro etichetta. */
      categoryOptions: Object.entries(categoryLabels) as [string, string][],
      aiActCategoryLabel(c: string | null | undefined, status?: string | null): string {
        if (!c) return t('da classificare');
        return `${categoryLabels[c] ?? c}${status === 'proposed' ? t(' (da confermare)') : ''}`;
      },
      rolesLabel(roles: string[] | null | undefined): string {
        if (!roles) return t('da accertare');
        return valueText('system.aiActRoles', roles);
      },
      highRiskRouteLabel(route: string | null | undefined): string | null {
        return route ? (byKey.get('classification.highRiskRoute')?.valueLabels?.[route] ?? route) : null;
      },
    };
  }, [catalog.data]);
}

export type Vocabulary = ReturnType<typeof useVocabulary>;
