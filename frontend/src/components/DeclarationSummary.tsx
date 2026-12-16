import type { Declaration, ObligationRef } from '../api/types';
import { mediumDate } from '../lib/format';
import { useVocabulary } from '../lib/useVocabulary';
import { t } from '../i18n';

const ref = (o: ObligationRef) => `${o.reference} — ${o.title}`;

/**
 * Che cosa è stato dichiarato, da chi, e che cosa cambierebbe negli obblighi se confermato.
 * I testi (domande, valori, obblighi) arrivano dal backend; i codici restano nascosti.
 */
export function DeclarationSummary({ d, headingLevel = 3 }: { d: Declaration; headingLevel?: 2 | 3 }) {
  const voc = useVocabulary();
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const o = d.obligations;
  const effects: [string, ObligationRef[]][] = [
    [t('Non varrebbe più'), o.removed],
    [t('Varrebbe più avanti (rinviato)'), o.postponed],
    [t('Varrebbe anche'), o.added],
    [t('Cambierebbe'), o.changed],
  ];
  const anyEffect = effects.some(([, l]) => l.length > 0);
  // Campi diversi dai fatti (es. aiActRoles) usano la stessa chiave del catalogo con il prefisso "system.".
  const key = (field: string) => (field.startsWith('profile.') ? `system.${field.slice(8)}` : `system.${field}`);
  return (
    <div className="decl">
      <H className="decl__title">{t('Che cosa è stato dichiarato')}</H>
      <ul className="decl__changes">
        {d.changes.map((c) => (
          <li key={c.field}>
            <span className="decl__q">{c.question ?? voc.factText(key(c.field)).question}</span>{' '}
            <span className="decl__v">
              {t('da «{before}» a «{after}»', { before: c.beforeText ?? voc.valueText(key(c.field), c.before), after: c.afterText ?? voc.valueText(key(c.field), c.after) })}
            </span>
          </li>
        ))}
      </ul>
      <div className="small muted">
        {t('Dichiarato da {name}', { name: d.declaredByName ?? t('un collega') })}
        {d.declaredAt ? t(' il {date}', { date: mediumDate(d.declaredAt) }) : ''}
        {d.confirmerName ? t(' · deve confermare {name}', { name: d.confirmerName }) : ''}
      </div>
      <H className="decl__title">{t('Se viene confermata')}</H>
      {anyEffect ? (
        <ul className="decl__effects">
          {effects
            .filter(([, l]) => l.length > 0)
            .map(([title, l]) => (
              <li key={title}>
                <strong>{title}:</strong>
                {l.length <= 2 ? (
                  <> {l.map(ref).join('; ')}</>
                ) : (
                  <ul className="decl__list">
                    {l.map((x) => (
                      <li key={x.code}>{ref(x)}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
        </ul>
      ) : (
        <p className="small" style={{ margin: 0 }}>{t('Gli obblighi non cambiano; cambiano solo i dati dell’impiego.')}</p>
      )}
    </div>
  );
}
