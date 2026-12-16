import { t } from './i18n';

export interface NavItem {
  to: string;
  label: string;
  /** Icona della voce nel menu. */
  icon?: string;
  /** Presidio da cui dipende la voce: se non è attivo per l'organizzazione la voce non compare. */
  module?: string;
  /**
   * Funzione che il server deve dichiarare nel presidio (GET /modules, campo `features`): un backend che conosce il
   * presidio ma non le sue rotte non la dichiara, e la voce non compare (report-0.1.0).
   */
  feature?: string;
  /** Voce riservata al CAIO. */
  caioOnly?: boolean;
  /** Voce riservata all'amministratore degli accessi (sessione vera con ruolo admin). */
  adminOnly?: boolean;
  /** Voce riservata a questi ruoli. */
  roles?: string[];
  /** Con `roles`: la vede anche l'amministratore (sessione vera con ruolo admin), qualunque sia il ruolo. */
  orAdmin?: boolean;
  /** Ruoli a cui la voce non serve (per esempio il vertice non usa gli strumenti né ha qualificazioni da seguire). */
  notRoles?: string[];
  /** Voci senza schermata in questo slice: portano alla pagina "In arrivo". */
  comingSoon?: { module: string; release: string };
}

export interface NavGroup {
  /** Titolo breve (una o due parole): dice il lavoro, non il modulo. */
  label: string;
  /** Icona del titolo del gruppo (diversa da quelle delle voci). */
  icon?: string;
  items: NavItem[];
}

/** Il Wizard è la funzione di punta: nel menu è il pulsante principale, non una voce tra le altre. */
export const WIZARD_ITEM: NavItem = { to: '/wizard', label: t('Nuovo progetto'), icon: 'spark', roles: ['system_owner', 'compliance', 'caio'] };

const GOVERNING = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr'];

/**
 * Menu per lavori (M20): sette gruppi brevi, al massimo cinque voci ciascuno. Le voci più usate da ciascun ruolo
 * salgono in vista (PRIMARY_BY_ROLE) e non si ripetono nei gruppi. Le etichette stanno su una riga: il titolo lungo
 * resta nella pagina (per esempio «Collegamenti» → «Collegamenti con altri sistemi»).
 * Ogni voce ha un'icona sua, diversa da tutte le altre e da quelle dei gruppi.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    // sempre in vista per tutti i ruoli (PRIMARY_BY_ROLE): il gruppo resta vuoto e non compare
    label: t('Per te'),
    items: [
      { to: '/', label: t('Dashboard'), icon: 'home' },
      { to: '/attivita', label: t('Le mie attività'), icon: 'check' },
    ],
  },
  {
    label: t('Impieghi e rischio'),
    icon: 'layers',
    items: [
      { to: '/sistemi', label: t('Impieghi AI'), icon: 'grid', module: 'registry' },
      // viste trasversali per chi governa (bozza rischio-0.1.0); il vertice ha il quadro sintetico, non controlli e documenti
      { to: '/rischio', label: t('Rischio e conformità'), icon: 'scale', module: 'classification' },
      { to: '/controlli', label: t('Controlli e prove'), icon: 'chain', module: 'evidence', roles: GOVERNING },
      { to: '/documentazione', label: t('Documentazione'), icon: 'doc', module: 'evidence', roles: GOVERNING },
    ],
  },
  {
    label: t('Incidenti e azioni'),
    icon: 'bolt',
    items: [
      { to: '/incidenti', label: t('Incidenti'), icon: 'alert', module: 'incidents' },
      // registro unico delle azioni: c'è quando è attivo almeno un presidio che crea azioni (oggi solo Incidenti)
      { to: '/azioni', label: t('Azioni'), icon: 'flag', module: 'incidents' },
      // la panoramica degli usi non autorizzati è per tutti: ciascuno vede ciò che il server gli manda
      { to: '/shadow-ai', label: t('Usi non autorizzati'), icon: 'lens', module: 'shadow_ai', feature: 'shadow_cases' },
    ],
  },
  {
    label: t('Controllo'),
    icon: 'target',
    items: [
      // HR e Procurement non hanno la panoramica della sorveglianza né le verifiche (bozze sorv-0.1.0, audit-0.1.0)
      { to: '/sorveglianza', label: t('Sorveglianza umana'), icon: 'eye', module: 'oversight', roles: ['caio', 'system_owner', 'compliance', 'security', 'auditor', 'board'] },
      { to: '/verifiche', label: t('Verifiche indipendenti'), icon: 'shield', module: 'assurance', roles: ['caio', 'system_owner', 'compliance', 'security', 'auditor', 'board'] },
      { to: '/wizard/campione', label: t('Campione degli esami'), icon: 'search', roles: ['auditor', 'compliance', 'caio'] },
      // la leggono CAIO, Compliance, auditor e vertice (bozza report-0.1.0)
      { to: '/board', label: t('Relazione al vertice'), icon: 'report', module: 'board_reporting', feature: 'board_reports', roles: ['caio', 'compliance', 'auditor', 'board'] },
    ],
  },
  {
    label: t('Persone e fornitori'),
    icon: 'id',
    items: [
      { to: '/persone', label: t('Persone e competenze'), icon: 'people', module: 'people' },
      { to: '/mie-qualificazioni', label: t('Le mie qualificazioni'), icon: 'badge', module: 'people', notRoles: ['board'] },
      // catalogo degli strumenti autorizzati, per tutti (bozza shadow-0.1.0); titolo nella pagina: «Strumenti che puoi usare»
      { to: '/strumenti', label: t('Strumenti autorizzati'), icon: 'tools', module: 'shadow_ai', feature: 'shadow_cases', notRoles: ['board'] },
      // HR non vede i fornitori (contratto 0.9.0, AF.1)
      { to: '/fornitori', label: t('Fornitori'), icon: 'vendor', module: 'vendors', roles: ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'board'] },
    ],
  },
  {
    label: t('Valore e cultura'),
    icon: 'sprout',
    items: [
      { to: '/iniziative', label: t('Iniziative e valore'), icon: 'coins', module: 'value', feature: 'initiatives' },
      // conf-0.1.0: confronto interno (mai per persona), per chi governa
      { to: '/confronto', label: t('Confronto'), icon: 'bars', module: 'benchmark', feature: 'internal_comparison', roles: ['caio', 'compliance', 'auditor', 'board'] },
      // cul-0.1.2: esperienze d'uso (per tutti) e risultati aggregati del questionario
      { to: '/esperienze', label: t('Esperienze d’uso'), icon: 'quote', module: 'culture', feature: 'experiences' },
      { to: '/cultura', label: t('Cultura e adesione'), icon: 'heart', module: 'culture', feature: 'survey_import', roles: ['caio', 'hr', 'compliance', 'auditor', 'board'] },
    ],
  },
  {
    label: t('Registri'),
    icon: 'archive',
    items: [
      // titolo nella pagina: «Storia dell'organizzazione»
      { to: '/storia', label: t('Storia'), icon: 'clock', roles: ['caio', 'auditor'] },
      // 0.9.8: catena delle impronte del registro e oggetti non elaborati dal giro automatico
      { to: '/registro', label: t('Registro non alterabile'), icon: 'lock', roles: ['caio', 'auditor'], orAdmin: true },
      // eventi di sicurezza in parole, per CAIO, Security e amministratore
      { to: '/sicurezza', label: t('Sicurezza degli accessi'), icon: 'login', roles: ['caio', 'security'], orAdmin: true },
      // contratto 0.31.0: lista di controllo dell'avvio (amministratori degli accessi, CAIO, vertice); in evidenza la
      // porta il riquadro in Dashboard finché l'organizzazione non è avviata, qui resta raggiungibile senza invadere
      { to: '/primi-passi', label: t('Primi passi'), icon: 'steps', roles: ['caio', 'board', 'access_admin'], orAdmin: true },
      { to: '/giro-automatico', label: t('Giro automatico'), icon: 'repeat', roles: ['caio'], orAdmin: true },
    ],
  },
  {
    label: t('Impostazioni'),
    icon: 'gear',
    items: [
      { to: '/presidi', label: t('Presidi attivi'), icon: 'toggle', caioOnly: true },
      { to: '/utenti', label: t('Utenti e accessi'), icon: 'key', roles: ['board'], orAdmin: true },
      // col-0.1.0: avvisi in uscita verso la chat aziendale; titolo nella pagina: «Collegamenti con altri sistemi»
      { to: '/collegamenti', label: t('Collegamenti'), icon: 'plug', module: 'integrations', feature: 'outbound_chat', roles: ['caio', 'security', 'compliance', 'board'], orAdmin: true },
      { to: '/wizard/assistente', label: t('Assistente del Wizard'), icon: 'bot', roles: ['compliance', 'caio'] },
      // contratto 0.34.0: la chiave dell'assistente del Wizard e la posta in uscita, solo per chi amministra l'installazione
      { to: '/configurazione', label: t('Configurazione'), icon: 'sliders', adminOnly: true },
    ],
  },
];

/** Al massimo cinque voci per gruppo, meno di otto gruppi: oltre, il menu torna difficile da leggere. */
export const MAX_GROUP_ITEMS = 5;
export const MAX_GROUPS = 7;

/**
 * Funzioni senza schermata: hanno la loro pagina «In arrivo» (indirizzo stabile) ma NON stanno nel menu, che mostra
 * solo ciò che si può usare (M18).
 */
export const COMING_SOON_ITEMS: NavItem[] = [
  { to: '/impronta', label: t('Impronta ambientale'), comingSoon: { module: t('Impronta ambientale'), release: t('terza fase') } },
];

/**
 * Menu per lavori, non per moduli (M18): per ogni ruolo al massimo cinque voci in vista, nell'ordine in cui si usano;
 * tutto il resto sta nei gruppi di «Tutti i presidi», chiusi finché non li si apre (o finché non ci si trova dentro).
 */
export const PRIMARY_BY_ROLE: Record<string, string[]> = {
  caio: ['/', '/attivita', '/sistemi', '/incidenti', '/board'],
  compliance: ['/', '/attivita', '/sistemi', '/rischio', '/incidenti'],
  system_owner: ['/', '/attivita', '/sistemi', '/incidenti', '/azioni'],
  security: ['/', '/attivita', '/incidenti', '/azioni', '/sicurezza'],
  procurement: ['/', '/attivita', '/fornitori', '/sistemi', '/strumenti'],
  auditor: ['/', '/attivita', '/verifiche', '/sistemi', '/board'],
  hr: ['/', '/attivita', '/persone', '/shadow-ai', '/mie-qualificazioni'],
  // il vertice: l'essenziale (gli accessi da confermare gli arrivano come attività in Dashboard)
  board: ['/', '/board', '/sistemi', '/rischio', '/attivita'],
  // auth-0.1.15/0.1.20: l'amministratore degli accessi senza ruolo di governo usa solo accessi, persone e sicurezza
  // («/» resta nell'elenco per la regola di «Per te», ma per lui non compare: la sua pagina iniziale è «Primi passi»)
  access_admin: ['/', '/primi-passi', '/attivita', '/utenti', '/sicurezza'],
};
/**
 * Le sole pagine che il server apre all'amministratore degli accessi senza ruolo di governo (le altre rotte rispondono
 * 403 ACCESS_ADMIN_ONLY): nel menu non compaiono voci che poi darebbero errore.
 */
export const ACCESS_ADMIN_PAGES = ['/primi-passi', '/attivita', '/utenti', '/sicurezza', '/configurazione'];
const PRIMARY_DEFAULT = ['/', '/attivita', '/sistemi', '/incidenti', '/strumenti'];
export const MAX_PRIMARY = 5;

/** Divide le voci visibili in quelle in vista (al massimo cinque) e il resto, che resta nei suoi gruppi. */
export function splitNav(groups: NavGroup[], role: string | null): { primary: NavItem[]; rest: NavGroup[] } {
  const all = groups.flatMap((g) => g.items);
  const wanted = (role && PRIMARY_BY_ROLE[role]) || PRIMARY_DEFAULT;
  const primary = wanted.map((to) => all.find((i) => i.to === to)).filter((i): i is NavItem => !!i).slice(0, MAX_PRIMARY);
  const rest = groups.map((g) => ({ ...g, items: g.items.filter((i) => !primary.includes(i)) })).filter((g) => g.items.length > 0);
  return { primary, rest };
}

/** La voce è visibile per questo utente? (presidi attivi ancora ignoti → si nascondono le voci legate a un presidio) */
export function isVisible(item: NavItem, active: Set<string> | null, role: string | null, isAdmin = false, features: Set<string> | null = null) {
  if (role === 'access_admin') return ACCESS_ADMIN_PAGES.includes(item.to);
  if (item.adminOnly && !isAdmin) return false;
  if (item.caioOnly && role !== 'caio') return false;
  if (item.notRoles && role && item.notRoles.includes(role) && !isAdmin) return false;
  if (item.roles && (!role || !item.roles.includes(role)) && !(item.orAdmin && isAdmin)) return false;
  if (item.feature && !features?.has(item.feature)) return false;
  if (!item.module) return true;
  return !!active && active.has(item.module);
}
