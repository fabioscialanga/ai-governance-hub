/** Dati finti in inglese: unione dei cataloghi per area. Chiave = testo italiano esatto, valore = inglese. */
import { core } from './core';
import { wizard } from './wizard';
import { tasks } from './tasks';
import { registry } from './registry';
import { auth } from './auth';
import { incidents } from './incidents';
import { vendors } from './vendors';
import { oversight } from './oversight';
import { assurance } from './assurance';
import { board } from './board';
import { shadow } from './shadow';
import { people } from './people';
import { other } from './other';

export const MOCK_EN_AREAS: Record<string, Record<string, string>> = {
  core, wizard, tasks, registry, auth, incidents, vendors, oversight, assurance, board, shadow, people, other,
};

export const MOCK_EN: Record<string, string> = Object.assign({}, ...Object.values(MOCK_EN_AREAS));

import { fxTasks } from './fx-tasks';
import { fxSystems } from './fx-systems';
import { fxCatalog } from './fx-catalog';
import { fxTenants } from './fx-tenants';
import { fxWizard } from './fx-wizard';
import { fxCulture } from './fx-culture';

/** Testi dei file catturati dal server (fixtures/*.json). Valore vuoto = non ancora tradotto. */
export const MOCK_FX_AREAS: Record<string, Record<string, string>> = { fxTasks, fxSystems, fxCatalog, fxTenants, fxWizard, fxCulture };

export const MOCK_FX: Record<string, string> = Object.fromEntries(
  Object.values(MOCK_FX_AREAS).flatMap((cat) => Object.entries(cat).filter(([, v]) => v !== '')),
);
