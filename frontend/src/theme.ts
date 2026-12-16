import { useSyncExternalStore } from 'react';

/**
 * Aspetto dell'applicazione (M21): `viola` (nuovo, con Leo e Sofi) e `classico` (il verde-blu di prima).
 *
 * - L'aspetto sta in `<html data-theme="…">`: i fogli di stile del nuovo aspetto (`styles/theme-viola/*.css`) valgono
 *   solo con `data-theme="viola"`; quelli di prima restano com'erano e sono l'aspetto «classico».
 * - La scelta si ricorda nel browser (localStorage `agh.theme`) e si cambia dal menu «⋯» in fondo al menu laterale,
 *   senza ricaricare la pagina.
 * - Il predefinito è `viola`; chi installa può cambiarlo con `VITE_THEME=classico` (vedi frontend/README.md).
 * - Nei test il predefinito è `classico`, così i test scritti per l'impianto di prima restano com'erano; i test del
 *   nuovo aspetto lo scelgono con `setTheme('viola')`.
 * - Il movimento: `data-motion="off"` su `<html>` ferma le animazioni (scelta nel menu «⋯», ricordata come il tema);
 *   `prefers-reduced-motion` del sistema vale sempre.
 */
export type Theme = 'viola' | 'classico';
export const THEMES: Theme[] = ['viola', 'classico'];
export const THEME_KEY = 'agh.theme';
export const MOTION_KEY = 'agh.motion';

const IS_TEST = import.meta.env.MODE === 'test';

function isTheme(v: unknown): v is Theme {
  return v === 'viola' || v === 'classico';
}

/** Il predefinito dell'installazione: `VITE_THEME` se valido, altrimenti il nuovo aspetto (nei test il classico). */
export function defaultTheme(): Theme {
  const env = (import.meta.env.VITE_THEME as string | undefined)?.trim();
  if (isTheme(env)) return env;
  return IS_TEST ? 'classico' : 'viola';
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* archivio non disponibile: la scelta vale finché la pagina resta aperta */
  }
}

/** L'aspetto salvato nel browser, o il predefinito. */
export function storedTheme(): Theme {
  const v = read(THEME_KEY);
  return isTheme(v) ? v : defaultTheme();
}

let current: Theme = storedTheme();
let motionOff = read(MOTION_KEY) === 'off';
const listeners = new Set<() => void>();

/** Icona della scheda e colore della barra del browser per ciascun aspetto (M21). */
export const THEME_ICONS: Record<Theme, { svg: string; ico: string | null; apple: string | null; color: string }> = {
  viola: { svg: '/favicon.svg', ico: '/favicon.ico', apple: '/apple-touch-icon.png', color: '#6229CF' },
  classico: { svg: '/favicon-classico.svg', ico: null, apple: null, color: '#0A7A6E' },
};

function setLink(rel: string, selector: string, href: string | null, attrs: Record<string, string> = {}) {
  let el = document.head.querySelector<HTMLLinkElement>(selector);
  if (!href) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.head.appendChild(el);
  }
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
}

function applyIcon() {
  const ic = THEME_ICONS[current];
  setLink('icon', 'link[rel="icon"][type="image/svg+xml"]', ic.svg, { type: 'image/svg+xml' });
  setLink('icon', 'link[rel="icon"]:not([type])', ic.ico, { sizes: '32x32' });
  setLink('apple-touch-icon', 'link[rel="apple-touch-icon"]', ic.apple);
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = ic.color;
}

function apply() {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = current;
  applyIcon();
  if (motionOff) document.documentElement.dataset.motion = 'off';
  else delete document.documentElement.dataset.motion;
}

/** Da chiamare prima di montare l'app (e utile nei test dopo aver cambiato il localStorage). */
export function initTheme(): Theme {
  current = storedTheme();
  motionOff = read(MOTION_KEY) === 'off';
  apply();
  return current;
}

export function getTheme(): Theme {
  return current;
}

/** Cambia l'aspetto subito (senza ricaricare) e lo ricorda nel browser. */
export function setTheme(theme: Theme) {
  write(THEME_KEY, theme);
  const changed = theme !== current;
  current = theme;
  apply();
  if (!changed) return;
  listeners.forEach((l) => l());
}

export function getMotionOff() {
  return motionOff;
}

/** Ferma (o riaccende) le animazioni dell'interfaccia; si ricorda nel browser. */
export function setMotionOff(off: boolean) {
  write(MOTION_KEY, off ? 'off' : 'on');
  motionOff = off;
  apply();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** L'aspetto attuale, aggiornato quando cambia. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, getTheme);
}

export function useMotionOff(): boolean {
  return useSyncExternalStore(subscribe, getMotionOff, getMotionOff);
}

/** Solo per i test: torna al predefinito senza toccare il localStorage. */
export function __resetThemeForTests() {
  current = defaultTheme();
  motionOff = false;
  apply();
  listeners.forEach((l) => l());
}

apply();
