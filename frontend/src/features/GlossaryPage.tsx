import { Link } from 'react-router';
import { StatusHeader } from '../components/StatusHeader';
import { GLOSSARY } from '../lib/glossary';
import { getLang, t } from '../i18n';
import { tx } from '../i18n/rich';

/** «Parole usate»: il glossario unico della piattaforma, una riga per parola. */
export function GlossaryPage() {
  const entries = Object.values(GLOSSARY);
  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Parole usate')}
        status={t('Le {count} parole che la piattaforma usa, ciascuna spiegata in una riga. Dove c’entra una norma, il significato è da verificare con un legale.', { count: entries.length })}
        actor={{ who: 'none', label: t('Niente da fare: è un promemoria'), meanwhile: tx('torna a <tasks>Le mie attività</tasks> quando vuoi.', { tasks: (c) => <Link to="/attivita">{c}</Link> }) }}
      />
      <section className="card">
        <dl className="glossary">
          {entries.map((e) => (
            <div key={e.term} className="glossary__row">
              <dt><strong>{e.term}</strong></dt>
              <dd>
                {e.meaning}
                {e.instead?.length && getLang() === 'it' ? <span className="small muted" data-plain-exempt="vecchi sinonimi citati apposta">{t(' Al posto di: {words}.', { words: e.instead.join(', ') })}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
