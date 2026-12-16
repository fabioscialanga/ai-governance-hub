import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { confirmMyEmail } from '../../api/auth';
import { ApiError, errorMessage } from '../../api/client';
import { useMe, useStrictAccess } from '../../api/hooks';
import { useSession } from '../../session/SessionContext';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

/**
 * auth-0.1.15: «Questo è il tuo indirizzo e-mail?». Solo con un accesso vero e finché l'indirizzo non è confermato dalla
 * persona (`GET /me` → `emailConfirmed: false`). Con 409 EMAIL_NOT_CONFIRMABLE si dice perché e il pulsante sparisce.
 */
export function EmailConfirmBanner() {
  const { account } = useSession();
  const me = useMe();
  const strict = useStrictAccess();
  const qc = useQueryClient();
  const [notMine, setNotMine] = useState(false);
  const [hidden, setHidden] = useState(false);
  const m = useMutation({
    mutationFn: confirmMyEmail,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['me'] }),
  });
  if (m.isSuccess && !hidden) return <p className="notice email-confirm" role="status">{t('Grazie: indirizzo confermato.')}</p>;
  // la conferma dell'indirizzo serve solo con la doppia conferma accesa; con la doppia conferma spenta la riga informativa sta in «Il mio accesso»
  if (!account || !strict || me.data?.emailConfirmed !== false || hidden) return null;
  const refused = m.error instanceof ApiError && m.error.code === 'EMAIL_NOT_CONFIRMABLE';
  // il server ha già detto che da questo accesso non si può: una cosa sola e vera, senza la domanda
  if (refused) {
    return (
      <section className="notice email-confirm" aria-labelledby="email-confirm-h">
        <h2 id="email-confirm-h" className="email-confirm__title">{t('Indirizzo e-mail non ancora confermato')}</h2>
        <p className="email-confirm__line" role="alert">
          {tx('<b>{email}</b>: l’ha scritto chi ha creato il tuo accesso. Da questo accesso non si può confermare: le tue credenziali le conosceva anche un’altra persona. Si conferma dopo un collegamento consegnato a te di persona.', { b: (c) => <strong>{c}</strong>, email: account.user.email })}
        </p>
        <div className="email-confirm__actions">
          <button type="button" className="btn btn--sm" onClick={() => setHidden(true)}>{t('Ho capito')}</button>
        </div>
      </section>
    );
  }
  return (
    <section className="notice email-confirm" aria-labelledby="email-confirm-h">
      <h2 id="email-confirm-h" className="email-confirm__title">{t('Questo è il tuo indirizzo e-mail?')}</h2>
      <p className="email-confirm__line">
        {tx('<b>{email}</b>: l’ha scritto chi ha creato il tuo accesso. Confermalo se è tuo e lo leggi solo tu.', { b: (c) => <strong>{c}</strong>, email: account.user.email })}
      </p>
      {notMine ? (
        <p className="email-confirm__line">{t('Allora avvisa subito l’amministratore degli accessi della tua organizzazione: l’indirizzo va corretto prima che ti arrivino collegamenti o avvisi.')}</p>
      ) : (
        <div className="email-confirm__actions">
          <button type="button" className="btn btn--sm btn--primary" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? t('Invio…') : t('Sì, è il mio')}</button>
          <button type="button" className="btn btn--sm" onClick={() => setNotMine(true)}>{t('No, non è il mio')}</button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => setHidden(true)}>{t('Più tardi')}</button>
        </div>
      )}
      {m.isError && <p className="email-confirm__line" role="alert">{errorMessage(m.error)}</p>}
    </section>
  );
}
