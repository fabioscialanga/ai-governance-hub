/**
 * Testi che il backend NON fornisce (contratto 0.4.0).
 * Domande, etichette dei fatti, valori, categorie AI Act e ruoli arrivano dal catalogo
 * (GET /catalog/profile-facts) e si leggono con useVocabulary(); qui restano solo:
 * - le spiegazioni dell'interfaccia (impiego/applicativo, categoria/rischio);
 * - lo scopo dei presidi in parole semplici (il backend ha solo una descrizione tecnica);
 * - i nomi dei tipi di documento (EVT-…), che il contratto non traduce.
 */

import { t } from '../i18n';

/** Spiegazione unica della differenza tra categoria AI Act e rischio organizzativo. */
export const CATEGORY_VS_RISK = t(
  'La categoria AI Act dice quali obblighi di legge valgono per questo uso; il rischio organizzativo è la nostra valutazione interna di quanto un problema peserebbe sull’azienda. Sono indipendenti: un uso a rischio minimo per la legge può essere critico per noi, e viceversa.',
);

export const USE_VS_APP = t(
  'Un impiego è un uso preciso dell’AI (a che cosa serve e in quale contesto). L’applicativo è il software che lo ospita: lo stesso applicativo può avere più impieghi, ciascuno con i suoi obblighi.',
);

/** Tipi di documento del catalogo (EVT-…) con un nome leggibile. */
export const EVIDENCE_KIND: Record<string, string> = {
  'EVT-CLASSIFICATION-MEMO': t('nota di classificazione'),
  'EVT-REGISTRY-RECORD': t('scheda di registro'),
  'EVT-LITERACY-PLAN': t('piano di formazione sull’AI'),
  'EVT-OVERSIGHT-LOG': t('registro degli interventi di sorveglianza'),
  'EVT-TEST-REPORT': t('report dei test'),
  'EVT-PROHIBITED-SCREENING': t('verifica delle pratiche vietate'),
  'EVT-RISK-ASSESSMENT': t('valutazione del rischio'),
  'EVT-ROLE-ASSESSMENT': t('verifica del ruolo AI Act'),
  'EVT-LEGAL-BASIS-ASSESSMENT': t('verifica della base giuridica'),
  'EVT-BREACH-PROCEDURE': t('procedura per le violazioni di dati'),
  'EVT-DPA': t('accordo sul trattamento dati (DPA)'),
  'EVT-PRIVACY-NOTICE': t('informativa privacy'),
  'EVT-PRIVACY-BY-DESIGN': t('misure di privacy fin dalla progettazione'),
  'EVT-ROPA-ENTRY': t('voce del registro dei trattamenti'),
  'EVT-SECURITY-ASSESSMENT': t('valutazione di sicurezza'),
  'EVT-AFFECTED-PERSON-NOTICE': t('avviso alle persone interessate'),
  'EVT-INPUT-DATA-CHECK': t('verifica dei dati in ingresso'),
  'EVT-EXPLANATION-PROCEDURE': t('procedura per spiegare le decisioni'),
  'EVT-FRIA': t('valutazione d’impatto sui diritti fondamentali (FRIA)'),
  'EVT-DPIA': t('valutazione d’impatto privacy (DPIA)'),
  'EVT-OVERSIGHT-ASSIGNMENT': t('nomina dei supervisori'),
  'EVT-LOG-RETENTION': t('conservazione dei log'),
  'EVT-MONITORING-REPORT': t('report di monitoraggio'),
  'EVT-INSTRUCTIONS-FOR-USE': t('istruzioni per l’uso'),
  'EVT-UI-NOTICE': t('avviso nell’interfaccia'),
  'EVT-CONTENT-MARKING-TEST': t('prova della marcatura dei contenuti'),
};

export function evidenceKindLabel(k: string | null | undefined): string | null {
  if (!k) return null;
  return EVIDENCE_KIND[k] ?? k.replace(/^EVT-/, '').toLowerCase().replace(/-/g, ' '); // i18n-ok
}

/** Presidi: nome e una riga su a che cosa servono, in parole semplici. */
export const MODULE_TEXT: Record<string, { label: string; purpose: string }> = {
  registry: { label: t('Registro degli impieghi'), purpose: t('L’elenco di tutti gli usi dell’AI e il percorso per metterli in uso.') },
  classification: { label: t('Classificazione e obblighi'), purpose: t('Stabilisce categoria AI Act e ruolo, e da lì quali obblighi valgono. Il quadro d’insieme è in «Rischio e conformità».') },
  evidence: { label: t('Controlli e prove'), purpose: t('Per ogni obbligo una misura, un documento che la prova e l’approvazione di una seconda persona. Le viste sono «Controlli e prove» e «Documentazione».') },
  change_management: { label: t('Modifiche importanti'), purpose: t('Quando un impiego cambia (modello, fornitore, finalità, dati) apre un percorso di nuova approvazione.') },
  incidents: { label: t('Incidenti'), purpose: t('Per gestire un problema: contenerlo, capirne le cause e correggerlo.') },
  shadow_ai: { label: t('Usi non autorizzati'), purpose: t('Per raccogliere, anche in forma anonima, gli usi di strumenti AI non autorizzati, capire di che cosa c’è bisogno e offrire un’alternativa sicura, senza nomi di persone.') },
  vendors: { label: t('Fornitori'), purpose: t('Per seguire contratti, rinnovi e affidabilità dei fornitori di AI.') },
  board_reporting: { label: t('Relazione al vertice'), purpose: t('Per preparare ogni trimestre la relazione al vertice con i numeri presi dai registri, chiedere le decisioni che servono e seguire le azioni che ne nascono.') },
  people: { label: t('Persone e competenze'), purpose: t('Per seguire formazione e qualifiche di chi usa o controlla l’AI.') },
  assurance: { label: t('Verifiche indipendenti'), purpose: t('Per pianificare ogni anno le verifiche, farle condurre da chi non ha costruito né gestito i sistemi, e seguire i rilievi fino alla chiusura verificata.') },
  oversight: { label: t('Sorveglianza umana'), purpose: t('Per decidere dove una persona controlla le decisioni dell’AI sulle persone, e verificare ogni mese che il controllo sia reale.') },
  navigator: { label: t('Assistente'), purpose: t('L’assistente che propone bozze e suggerimenti; non decide mai da solo.') },
};
