import { useSecurityAttention } from '../../api/securityEvents';

import { t } from '../../i18n';
/**
 * 0.21.0 — Per il vertice: c'è qualcosa di insolito negli accessi o nel registro? Solo il conteggio
 * (`GET /security-events/attention`): nomi e dettagli sugli accessi delle persone li segue chi presidia la sicurezza.
 */
export function SecurityAttentionCard({ enabled, show }: { enabled: boolean; /** «attention»: solo se ct('è qualcosa (in vista); «calm»: solo se non c')è niente (ripiegato). */ show: 'attention' | 'calm' }) {
  const q = useSecurityAttention(enabled);
  if (!enabled || !q.data) return null;
  const a = q.data.attention;
  if ((show === 'attention') !== a.count > 0) return null;
  return (
    <section className={`card dash-inc${a.count ? ' is-warn' : ''}`} aria-labelledby="dsec-title">
      <h2 id="dsec-title" className="card__title">{t('Sicurezza degli accessi')}</h2>
      <p style={{ margin: 0 }}>
        <strong>{a.heading}.</strong> {a.sentence}
      </p>
      <p className="small muted" style={{ margin: '4px 0 0' }}>
        {t('Ultimi 7 giorni. I dettagli sugli accessi delle persone li vedono il CAIO e Security: qui c’è solo il conteggio.')}
      </p>
    </section>
  );
}
