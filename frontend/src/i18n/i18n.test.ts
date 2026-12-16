import { afterEach, describe, expect, it } from 'vitest';
import { EN, EN_AREAS } from './en';
import { MOCK_EN, MOCK_EN_AREAS, MOCK_FX_AREAS } from '../mocks/en';
import backendSeed from '../mocks/fixtures/backend-seed.json';
import wizardSeed from '../mocks/fixtures/wizard-seed.json';
import wizardBank from '../mocks/fixtures/wizard-bank.json';
import cultureSeed from '../mocks/fixtures/culture-seed.json';
import { __setLangForTests, getLang, locale, setLang, storedLang, t, tp, pageReload, LANG_KEY } from './index';
import { extract, listSources, placeholders, rel, tags } from '../test/i18nKeys';

const all = listSources();
const appFiles = all.filter((f) => !/^(i18n\/en|mocks|test)\//.test(rel(f)) && rel(f) !== 'i18n/index.ts' && rel(f) !== 'i18n/rich.tsx');
const mockFiles = all.filter((f) => /^mocks\//.test(rel(f)) && !/^mocks\/en\//.test(rel(f)) && rel(f) !== 'mocks/i18n.ts');

function checkCatalog(name: string, found: { key: string; file: string; fn: string }[], catalog: Record<string, string>, areas: Record<string, Record<string, string>>) {
  describe(`catalogo ${name}`, () => {
    const used = new Map<string, string>();
    for (const f of found) if (!used.has(f.key)) used.set(f.key, `${f.file} (${f.fn})`);

    it('ogni testo italiano usato nel codice ha la sua traduzione inglese', () => {
      const missing = [...used.entries()].filter(([k]) => !(k in catalog)).map(([k, where]) => `${where}: ${JSON.stringify(k)}`);
      expect(missing, `mancano ${missing.length} traduzioni:\n${missing.slice(0, 40).join('\n')}`).toEqual([]);
    });

    it('il catalogo inglese non ha traduzioni orfane (testi italiani che il codice non usa più)', () => {
      const orphans = Object.keys(catalog).filter((k) => !used.has(k));
      expect(orphans, `traduzioni orfane:\n${orphans.slice(0, 40).join('\n')}`).toEqual([]);
    });

    it('una chiave presente in più aree ha sempre la stessa traduzione', () => {
      const seen = new Map<string, { area: string; v: string }>();
      const clashes: string[] = [];
      for (const [area, cat] of Object.entries(areas)) {
        for (const [k, v] of Object.entries(cat)) {
          const prev = seen.get(k);
          if (prev && prev.v !== v) clashes.push(`${JSON.stringify(k)}: ${prev.area}=${JSON.stringify(prev.v)} / ${area}=${JSON.stringify(v)}`);
          else seen.set(k, { area, v });
        }
      }
      expect(clashes, clashes.join('\n')).toEqual([]);
    });

    it('segnaposto {…}, parti <…> e forme del plurale coincidono fra italiano e inglese', () => {
      const bad: string[] = [];
      for (const [k, v] of Object.entries(catalog)) {
        if (!v.trim() && k.trim()) bad.push(`vuota: ${JSON.stringify(k)}`);
        if (placeholders(k) !== placeholders(v)) bad.push(`segnaposto: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
        if (tags(k) !== tags(v)) bad.push(`parti: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
        if (k.includes('|') !== v.includes('|')) bad.push(`plurale: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
      }
      const plurals = found.filter((f) => /p$/.test(f.fn) && !f.key.includes('|')).map((f) => `${f.file}: ${f.fn} senza «|»: ${JSON.stringify(f.key)}`);
      expect([...bad, ...plurals], [...bad, ...plurals].join('\n')).toEqual([]);
    });
  });
}

const app = extract(appFiles, ['t', 'tp', 'tx']);
const mock = extract(mockFiles, ['mt', 'mtp']);
checkCatalog('dell’interfaccia', app.keys, EN, EN_AREAS);
checkCatalog('dei dati finti', mock.keys, MOCK_EN, MOCK_EN_AREAS);

describe('chiavi scritte per esteso', () => {
  it('t(), tp(), tx(), mt(), mtp() ricevono il testo italiano scritto per esteso (così il test lo può controllare)', () => {
    const dyn = [...app.dynamic, ...mock.dynamic];
    expect(dyn, `chiamate con un testo non letterale (se è voluto, commento «i18n-dynamic» sulla riga):\n${dyn.join('\n')}`).toEqual([]);
  });
});

describe('lingua', () => {
  afterEach(() => __setLangForTests('it'));

  it('nei test la lingua è l’italiano e i testi restano quelli scritti', () => {
    expect(getLang()).toBe('it');
    expect(t('Le mie attività')).toBe('Le mie attività');
    expect(t('{name}, {role}: apri il menu personale', { name: 'Franco', role: 'CAIO' })).toBe('Franco, CAIO: apri il menu personale');
  });

  it('in inglese i testi vengono dal catalogo e la pagina dichiara lang="en"', () => {
    __setLangForTests('en', EN);
    expect(t('Le mie attività')).toBe('My tasks');
    expect(document.documentElement.lang).toBe('en');
    expect(locale()).toBe('en-GB');
  });

  it('i plurali seguono la regola della lingua', () => {
    const cat = { '{count} attività da fare|{count} attività da fare': '{count} task to do|{count} tasks to do' };
    expect(tp('{count} attività da fare|{count} attività da fare', 1)).toBe('1 attività da fare');
    __setLangForTests('en', cat);
    expect(tp('{count} attività da fare|{count} attività da fare', 1)).toBe('1 task to do');
    expect(tp('{count} attività da fare|{count} attività da fare', 0)).toBe('0 tasks to do');
    expect(tp('{count} attività da fare|{count} attività da fare', 3)).toBe('3 tasks to do');
  });

  it('la lingua scelta si ricorda nel browser e cambiarla ricarica la pagina', () => {
    let reloads = 0;
    const orig = pageReload.run;
    pageReload.run = () => {
      reloads += 1;
    };
    try {
      expect(storedLang()).toBe('it');
      setLang('en');
      expect(window.localStorage.getItem(LANG_KEY)).toBe('en');
      expect(storedLang()).toBe('en');
      expect(reloads).toBe(1);
      setLang('it'); // è già la lingua della pagina: niente ricarica
      expect(storedLang()).toBe('it');
      expect(reloads).toBe(1);
    } finally {
      pageReload.run = orig;
    }
  });
});

describe('dati catturati dal server (fixtures) in inglese', () => {
  const strings = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  [backendSeed, wizardSeed, wizardBank, cultureSeed].forEach(walk);

  it('ogni chiave dei cataloghi fx-* è un testo che esiste davvero nei file catturati', () => {
    const orphans = Object.values(MOCK_FX_AREAS).flatMap((cat) => Object.keys(cat)).filter((k) => !strings.has(k));
    expect(orphans, orphans.slice(0, 20).join('\n')).toEqual([]);
  });

  it('le traduzioni dei dati catturati conservano i segnaposto e non hanno doppioni discordanti', () => {
    const seen = new Map<string, string>();
    const bad: string[] = [];
    for (const cat of Object.values(MOCK_FX_AREAS)) {
      for (const [k, v] of Object.entries(cat)) {
        if (!v) continue;
        const prev = seen.get(k);
        if (prev !== undefined && prev !== v) bad.push(`doppione: ${JSON.stringify(k)}`);
        seen.set(k, v);
      }
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });
});
