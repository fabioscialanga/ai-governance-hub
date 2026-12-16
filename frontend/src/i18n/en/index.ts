/**
 * Catalogo inglese dell'interfaccia: unione dei cataloghi per area. Chiave = testo italiano esatto, valore = inglese.
 * Una chiave presente in due aree deve avere la stessa traduzione (lo controlla i18n.test.ts).
 */
import { shell } from './shell';
import { common } from './common';
import { auth } from './auth';
import { dashboard } from './dashboard';
import { tasks } from './tasks';
import { wizard } from './wizard';
import { wizardExam } from './wizardExam';
import { registry } from './registry';
import { system } from './system';
import { incidents } from './incidents';
import { vendors } from './vendors';
import { oversight } from './oversight';
import { assurance } from './assurance';
import { board } from './board';
import { risk } from './risk';
import { shadow } from './shadow';
import { people } from './people';
import { thirdphase } from './thirdphase';
import { initiatives } from './initiatives';
import { platform } from './platform';
import { theme } from './theme';
import { ux32 } from './ux32';
import { config } from './config';

export const EN_AREAS: Record<string, Record<string, string>> = {
  shell, common, auth, dashboard, tasks, wizard, wizardExam, registry, system, incidents, vendors, oversight, assurance, board, risk, shadow, people, thirdphase, initiatives, platform, theme, ux32, config,
};

export const EN: Record<string, string> = Object.assign({}, ...Object.values(EN_AREAS));
