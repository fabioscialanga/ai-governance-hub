import { initI18n } from './i18n';
import { initTheme } from './theme';

// M21: l'aspetto (nuovo o classico) si applica a <html> prima di disegnare, così non si vede il cambio
initTheme();

// Prima la lingua (e, in inglese, il suo catalogo), poi il resto dell'app: alcune etichette si calcolano all'import
// dei moduli e devono già trovare la lingua giusta. Cambiare lingua ricarica la pagina (src/i18n/index.ts).
void initI18n()
  .then(() => import('./boot'))
  .then((m) => m.boot());
