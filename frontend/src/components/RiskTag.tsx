import type { RiskLevel } from '../api/types';
import { riskLabel } from '../lib/format';

/** Livello di rischio con forma + testo (non solo colore). */
export function RiskTag({ level }: { level: RiskLevel | null }) {
  const label = riskLabel(level);
  return (
    <span className={`risk risk--${level ?? 'none'}`}>
      <span className="risk__dot" aria-hidden="true" />
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  );
}
