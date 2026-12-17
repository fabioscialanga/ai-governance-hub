/*
 * AI Governance Hub — sito di presentazione.
 *
 * CONFIGURAZIONE: è l'unico punto da cambiare. Un valore vuoto vuol dire «non c'è ancora»:
 * il collegamento corrispondente non compare, così il sito non ha mai collegamenti morti.
 *
 *  APP_URL     indirizzo PUBBLICO dell'app (https://…). Se c'è, l'invito principale diventa «Prova il Wizard» e
 *              porta al Wizard dell'app (intestazione, apertura, sezione «Provala», piè di pagina) al posto di
 *              «Guarda il Wizard in 60 secondi», che porta alla dimostrazione in pagina.
 *              Un indirizzo locale (localhost, 127.0.0.1) è ignorato: da fuori non funzionerebbe.
 *  REPO_URL    indirizzo del deposito pubblico del codice (https://…), dove il README spiega come provarla.
 *              Se è vuoto, la sezione «Provala» dice che il codice sarà pubblicato a breve.
 *  CONTACT_URL contatto (https://… oppure mailto:…). Se è vuoto, «Scrivici» non compare.
 *
 * Unica eccezione: l'immagine d'anteprima per LinkedIn (og:image, twitter:image in index.html). Chi legge l'anteprima
 * non esegue questo file, quindi quell'indirizzo completo va scritto direttamente in index.html (vedi il commento lì).
 *
 * LINGUE: il testo delle pagine sta nell'HTML (index.html in italiano, en/index.html in inglese); i pochi testi scritti
 * qui sotto stanno nel dizionario TEXT, scelto da <html lang>. Il selettore IT/EN salva la scelta in 'agh.site.lang'.
 */
const SITE_CONFIG = {
  APP_URL: 'https://demo.aigovernancehub.it/',
  REPO_URL: 'https://github.com/fabioscialanga/ai-governance-hub',
  CONTACT_URL: '',
};

(function () {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Lingua ---------- */
  const TEXT = {
    it: {
      menu: 'Menu', close: 'Chiudi',
      nodes: ['Selezione dei candidati', 'Assistente per i clienti', 'Rilevazione delle frodi', 'Analisi dei documenti',
        'Previsione degli ordini', 'Smistamento delle richieste', 'Valutazione dei fornitori', 'Sintesi delle riunioni',
        'Traduzione dei testi', 'Aiuto alla scrittura del codice', 'Revisione delle bozze', 'Ricerca nei documenti interni'],
      risk: { high: 'alto', medium: 'medio', low: 'basso' },
      meta: (code, risk) => `Impiego ${code} · rischio ${risk}`,
      state: {
        decision: { pill: 'attende una tua decisione', btn: 'Apri la decisione' },
        attention: { pill: 'da sistemare', btn: 'Apri la scheda' },
        ok: { pill: 'in regola', btn: 'Apri la scheda' },
      },
      mapStop: 'Ferma l’animazione', mapResume: 'Riprendi l’animazione',
      qB: 'Che cosa produce su di loro, anche solo come aiuto per chi decide?',
      play: 'Riproduci', pause: 'Pausa',
      playLabel: 'Riproduci la dimostrazione', pauseLabel: 'Metti in pausa la dimostrazione',
    },
    en: {
      menu: 'Menu', close: 'Close',
      nodes: ['Candidate screening', 'Customer assistant', 'Fraud detection', 'Document analysis',
        'Order forecasting', 'Request routing', 'Vendor assessment', 'Meeting summaries',
        'Text translation', 'Coding assistant', 'Draft review', 'Internal document search'],
      risk: { high: 'high', medium: 'medium', low: 'low' },
      meta: (code, risk) => `AI use ${code} · ${risk} risk`,
      state: {
        decision: { pill: 'awaiting your decision', btn: 'Open the decision' },
        attention: { pill: 'needs attention', btn: 'Open the record' },
        ok: { pill: 'on track', btn: 'Open the record' },
      },
      mapStop: 'Stop the animation', mapResume: 'Resume the animation',
      qB: 'What does it produce about them, even if only to help the person who decides?',
      play: 'Play', pause: 'Pause',
      playLabel: 'Play the demo', pauseLabel: 'Pause the demo',
    },
  };
  const T = TEXT[document.documentElement.lang === 'en' ? 'en' : 'it'];
  // Il selettore IT/EN è fatto di link normali (funziona anche senza JavaScript); qui si ricorda la scelta.
  document.querySelectorAll('a[data-lang]').forEach((a) => {
    a.addEventListener('click', () => {
      try { localStorage.setItem('agh.site.lang', a.getAttribute('data-lang')); } catch (e) { /* archivio non disponibile */ }
    });
  });

  /* ---------- Collegamenti configurabili ---------- */
  function cleanUrl(value, allowMail) {
    const v = String(value || '').trim();
    if (!v) return '';
    let u;
    try { u = new URL(v); } catch (e) { return ''; }
    if (allowMail && u.protocol === 'mailto:') return v;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u.hostname)) return '';
    return u.href;
  }
  const appUrl = cleanUrl(SITE_CONFIG.APP_URL, false);
  const repoUrl = cleanUrl(SITE_CONFIG.REPO_URL, false);
  const contactUrl = cleanUrl(SITE_CONFIG.CONTACT_URL, true);

  /** Mostra (con il suo indirizzo) o nasconde ogni elemento marcato; l'elemento può essere il link o chi lo contiene. */
  function wire(selector, url) {
    document.querySelectorAll(selector).forEach((el) => {
      const a = el.matches('a') ? el : el.querySelector('a');
      if (url && a) {
        a.setAttribute('href', url);
        if (/^https?:/i.test(url) && new URL(url).origin !== location.origin) a.setAttribute('rel', 'noopener');
      }
      el.hidden = !url;
    });
  }
  wire('[data-app-link]', appUrl);
  wire('[data-repo-link]', repoUrl);
  wire('[data-contact-link]', contactUrl);
  document.querySelectorAll('[data-try-link]').forEach((el) => { el.hidden = Boolean(appUrl); });
  // un solo invito principale: con l'app online «Prova il Wizard», altrimenti la dimostrazione in pagina
  wire('[data-app-wizard-link]', appUrl ? new URL('wizard', appUrl.endsWith('/') ? appUrl : `${appUrl}/`).href : '');
  document.querySelectorAll('[data-watch-link]').forEach((el) => { el.hidden = Boolean(appUrl); });
  document.querySelectorAll('[data-repo-missing]').forEach((el) => { el.hidden = Boolean(repoUrl); });
  document.querySelectorAll('[data-repo-ready]').forEach((el) => { el.hidden = !repoUrl; });

  /* ---------- Intestazione ---------- */
  const topbar = document.getElementById('topbar');
  const onScroll = () => topbar.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  const navToggle = document.getElementById('nav-toggle');
  const navList = document.getElementById('topnav-list');
  function setNav(open) {
    navList.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    navToggle.textContent = open ? T.close : T.menu;
  }
  navToggle.addEventListener('click', () => {
    const open = !navList.classList.contains('is-open');
    setNav(open);
    // Il menu sta prima del pulsante nella pagina: aperto, il fuoco va sulla prima voce, così il tasto Tab lo percorre.
    if (open) { const first = navList.querySelector('a'); if (first) first.focus(); }
  });
  navList.addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
  // Uscendo con il tasto Tab dal menu (o dal pulsante) il menu si chiude.
  [navList, navToggle].forEach((el) => el.addEventListener('focusout', (e) => {
    if (!navList.classList.contains('is-open')) return;
    const to = e.relatedTarget;
    if (to && (navList.contains(to) || to === navToggle)) return;
    if (to) setNav(false);
  }));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navList.classList.contains('is-open')) { setNav(false); navToggle.focus(); }
  });

  /* ---------- Comparsa allo scorrimento ---------- */
  const reveals = document.querySelectorAll('.reveal');
  reveals.forEach((el) => {
    const sibs = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
    const i = sibs.indexOf(el);
    if (i > 0) el.style.setProperty('--rd', Math.min(i * 0.08, 0.4) + 's');
  });
  if ('IntersectionObserver' in window && !reduceMotion) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) { en.target.classList.add('is-visible'); io.unobserve(en.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-visible'));
  }

  /* ---------- Mappa ad anelli dell'apertura ---------- */
  // nomi nell'ordine di T.nodes
  const NODES = [
    ['01', 'high', 'decision'], ['04', 'high', 'attention'], ['09', 'high', 'ok'],
    ['02', 'medium', 'attention'], ['05', 'medium', 'ok'], ['07', 'medium', 'ok'], ['11', 'medium', 'ok'],
    ['03', 'low', 'ok'], ['06', 'low', 'ok'], ['08', 'low', 'ok'], ['10', 'low', 'ok'], ['12', 'low', 'ok'],
  ].map(([code, risk, state], i) => ({ code, name: T.nodes[i], risk: T.risk[risk], state }));
  const STATE = T.state;
  const ORDER = [0, 1, 4, 7, 3, 9];
  const visual = document.querySelector('.hero__visual');
  const card = document.getElementById('mapcard');
  const selector = document.getElementById('selector');
  const mapPause = document.getElementById('map-pause');
  let mapIdx = 0;
  let mapTimer = null;
  let mapStopped = reduceMotion;

  function showNode(i) {
    const n = NODES[i];
    const g = document.querySelector(`.node[data-i="${i}"] circle:last-of-type`);
    if (g) { selector.setAttribute('cx', g.getAttribute('cx')); selector.setAttribute('cy', g.getAttribute('cy')); }
    document.getElementById('mapcard-meta').textContent = T.meta(n.code, n.risk);
    document.getElementById('mapcard-name').textContent = n.name;
    const pill = document.getElementById('mapcard-pill');
    pill.textContent = STATE[n.state].pill;
    pill.className = `pill pill--${n.state}`;
    document.getElementById('mapcard-btn').textContent = STATE[n.state].btn;
    card.classList.remove('is-swap');
    void card.offsetWidth;
    card.classList.add('is-swap');
  }
  function mapStart() {
    if (mapStopped || mapTimer) return;
    mapTimer = setInterval(() => { mapIdx = (mapIdx + 1) % ORDER.length; showNode(ORDER[mapIdx]); }, 3400);
  }
  function mapStop() { clearInterval(mapTimer); mapTimer = null; }
  function setMapStopped(stopped) {
    mapStopped = stopped;
    visual.classList.toggle('is-still', stopped);
    mapPause.setAttribute('aria-pressed', String(stopped));
    mapPause.textContent = stopped ? T.mapResume : T.mapStop;
    stopped ? mapStop() : mapStart();
  }
  mapPause.addEventListener('click', () => setMapStopped(!mapStopped));
  if (reduceMotion) setMapStopped(true);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([en]) => { en.isIntersecting ? setTimeout(mapStart, 2600) : mapStop(); }, { threshold: 0.2 }).observe(visual);
  } else { mapStart(); }

  /* ---------- Dimostrazione del Wizard ---------- */
  const demo = document.getElementById('demo');
  const tabs = [...demo.querySelectorAll('[role="tab"]')];
  const panels = tabs.map((t) => document.getElementById(t.getAttribute('aria-controls')));
  const progress = document.getElementById('demo-progress');
  const pauseBtn = document.getElementById('demo-pause');
  const typed = document.getElementById('story-typed');
  const STORY = typed.textContent;
  const mic = document.getElementById('mic');
  const listen = document.getElementById('listen');
  const understood = [...document.querySelectorAll('#understood li')];
  const understoodNew = document.getElementById('understood-new');
  const qcard = document.getElementById('qcard');
  const qText = document.getElementById('qcard-q');
  const Q_A = qText.textContent;
  const Q_B = T.qB;
  const optsA = document.getElementById('options-a');
  const optsB = document.getElementById('options-b');
  const prs = [...document.querySelectorAll('#proposal .pr')];
  const sendBtn = document.getElementById('send-btn');
  const done = document.getElementById('done');

  let step = 1;
  let token = 0;
  let playing = false;
  let userPaused = reduceMotion;
  let inView = false;

  const sleep = (ms, t) => new Promise((res, rej) => setTimeout(() => (t === token ? res() : rej(new Error('stop'))), ms));

  function selectStep(n, focus) {
    step = n;
    tabs.forEach((t, i) => {
      const on = i === n - 1;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
      const bar = t.querySelector('.demo__tabbar span');
      bar.style.transition = 'none';
      bar.style.width = '';
    });
    progress.style.width = `${(n / 3) * 100}%`;
    if (focus) tabs[n - 1].focus();
  }
  function runBar(ms) {
    const bar = tabs[step - 1].querySelector('.demo__tabbar span');
    bar.style.transition = 'none';
    bar.style.width = '0%';
    void bar.offsetWidth;
    bar.style.transition = `width ${ms}ms linear`;
    bar.style.width = '100%';
  }

  /** Stato finale e completo di un passo: è ciò che si vede quando la dimostrazione non scorre. */
  function showFinal(n) {
    mic.classList.remove('is-on');
    listen.classList.remove('is-on');
    if (n === 1) typed.textContent = STORY;
    if (n === 2) {
      qText.textContent = Q_A;
      optsA.hidden = false;
      optsB.hidden = true;
      optsA.querySelectorAll('.opt').forEach((o) => o.classList.toggle('is-picked', o.hasAttribute('data-pick')));
    }
    if (n === 3) done.classList.add('is-on');
  }

  function pickIn(list) {
    list.querySelectorAll('.opt').forEach((o) => o.classList.remove('is-in', 'is-picked', 'is-glow'));
  }
  async function stagger(els, gap, t) {
    for (const el of els) { el.classList.add('is-in'); await sleep(gap, t); }
  }

  async function play1(t) {
    selectStep(1);
    runBar(10200);
    typed.textContent = '';
    understood.forEach((li) => li.classList.remove('is-in'));
    mic.classList.add('is-on');
    listen.classList.add('is-on');
    await sleep(700, t);
    for (let i = 1; i <= STORY.length; i++) {
      typed.textContent = STORY.slice(0, i);
      const ch = STORY[i - 1];
      await sleep(ch === '.' || ch === ':' ? 260 : 26, t);
    }
    mic.classList.remove('is-on');
    listen.classList.remove('is-on');
    await sleep(300, t);
    await stagger(understood, 380, t);
    await sleep(1900, t);
  }

  async function play2(t) {
    selectStep(2);
    runBar(9800);
    qcard.classList.remove('is-swap');
    qText.textContent = Q_A;
    optsA.hidden = false;
    optsB.hidden = true;
    pickIn(optsA);
    pickIn(optsB);
    understoodNew.classList.remove('is-in');
    await sleep(400, t);
    await stagger(optsA.querySelectorAll('.opt'), 110, t);
    await sleep(700, t);
    const sugg = optsA.querySelector('[data-pick]');
    sugg.classList.add('is-glow');
    await sleep(1200, t);
    sugg.classList.remove('is-glow');
    sugg.classList.add('is-picked');
    understoodNew.classList.add('is-in');
    await sleep(1500, t);
    qcard.classList.remove('is-swap');
    void qcard.offsetWidth;
    qcard.classList.add('is-swap');
    qText.textContent = Q_B;
    optsA.hidden = true;
    optsB.hidden = false;
    await stagger(optsB.querySelectorAll('.opt'), 110, t);
    await sleep(900, t);
    optsB.querySelector('[data-pick]').classList.add('is-picked');
    await sleep(2100, t);
  }

  async function play3(t) {
    selectStep(3);
    runBar(10500);
    prs.forEach((p) => p.classList.remove('is-in'));
    done.classList.remove('is-on');
    await sleep(400, t);
    await stagger(prs, 300, t);
    await sleep(1500, t);
    sendBtn.classList.add('is-press');
    await sleep(220, t);
    sendBtn.classList.remove('is-press');
    done.classList.add('is-on');
    await sleep(4200, t);
  }

  const PLAYERS = [play1, play2, play3];
  async function play(from) {
    const t = ++token;
    playing = true;
    demo.classList.add('demo--play');
    try {
      let n = from;
      for (;;) {
        await PLAYERS[n - 1](t);
        n = n === 3 ? 1 : n + 1;
      }
    } catch (e) { /* fermata */ }
  }
  function stop() {
    token++;
    playing = false;
    demo.classList.remove('demo--play');
    selectStep(step);
    showFinal(step);
  }
  function setPaused(p) {
    userPaused = p;
    pauseBtn.setAttribute('aria-pressed', String(p));
    pauseBtn.querySelector('use').setAttribute('href', p ? '#i-play' : '#i-pause');
    pauseBtn.querySelector('.window__pause-label').textContent = p ? T.play : T.pause;
    pauseBtn.setAttribute('aria-label', p ? T.playLabel : T.pauseLabel);
    if (p) stop();
    else if (!playing) play(step);
  }

  pauseBtn.addEventListener('click', () => setPaused(!userPaused));
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => {
      // Scegliere un passo ferma la dimostrazione e lo mostra per intero.
      if (!userPaused) setPaused(true);
      selectStep(i + 1);
      showFinal(i + 1);
    });
    tab.addEventListener('keydown', (e) => {
      let n = null;
      if (e.key === 'ArrowRight') n = (i + 1) % 3;
      if (e.key === 'ArrowLeft') n = (i + 2) % 3;
      if (e.key === 'Home') n = 0;
      if (e.key === 'End') n = 2;
      if (n === null) return;
      e.preventDefault();
      if (!userPaused) setPaused(true);
      selectStep(n + 1, true);
      showFinal(n + 1);
    });
  });

  selectStep(1);
  showFinal(1);
  if (userPaused) setPaused(true);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([en]) => {
      inView = en.isIntersecting;
      if (inView && !userPaused && !playing) play(step);
      else if (!inView && playing) stop();
    }, { threshold: 0.35 }).observe(demo);
  }

  // «Guarda il Wizard in 60 secondi»: si arriva alla dimostrazione e riparte dal primo passo (racconto)
  document.querySelectorAll('a[data-watch-link]').forEach((a) => {
    a.addEventListener('click', () => {
      token++;
      playing = false;
      if (userPaused) setPaused(false);
      selectStep(1);
      showFinal(1);
      if (!reduceMotion) window.setTimeout(() => { if (!playing) play(1); }, 450);
    });
  });

  /* ---------- Ruoli ---------- */
  const roleTabs = [...document.querySelectorAll('.roles__tabs [role="tab"]')];
  function selectRole(i, focus) {
    roleTabs.forEach((t, j) => {
      const on = i === j;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const p = document.getElementById(t.getAttribute('aria-controls'));
      p.hidden = !on;
      if (on) { p.classList.remove('is-swap'); void p.offsetWidth; p.classList.add('is-swap'); }
    });
    if (focus) roleTabs[i].focus();
  }
  roleTabs.forEach((t, i) => {
    t.addEventListener('click', () => selectRole(i));
    t.addEventListener('keydown', (e) => {
      const L = roleTabs.length;
      let n = null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % L;
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = (i - 1 + L) % L;
      if (e.key === 'Home') n = 0;
      if (e.key === 'End') n = L - 1;
      if (n === null) return;
      e.preventDefault();
      selectRole(n, true);
    });
  });
  selectRole(0);
})();

/* ---------- Avviso sui cookie: il sito non ne usa. Si mostra una volta, finché non si preme «Ho capito». ---------- */
(function () {
  'use strict';
  const KEY = 'agh.site.cookie-notice';
  try { if (localStorage.getItem(KEY) === 'ok') return; } catch (e) { /* archivio non disponibile: l'avviso si mostra */ }
  const en = (document.documentElement.lang || 'it').toLowerCase().startsWith('en');
  const bar = document.createElement('div');
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', en ? 'Cookie notice' : 'Avviso sui cookie');
  bar.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:1000;max-width:760px;margin:0 auto;display:flex;flex-wrap:wrap;' +
    'align-items:center;gap:12px 16px;padding:14px 18px;border-radius:14px;background:#1a1630;color:#fff;font-size:15px;line-height:1.45;' +
    'box-shadow:0 12px 32px rgba(20,16,48,.28)';
  const text = document.createElement('p');
  text.style.cssText = 'margin:0;flex:1 1 320px';
  text.textContent = en
    ? 'This site uses no tracking cookies, analytics or advertising. Nothing to accept. '
    : 'Questo sito non usa cookie di tracciamento, statistiche né pubblicità. Non c’è niente da accettare. ';
  const link = document.createElement('a');
  link.href = en ? '/en/privacy.html' : '/privacy.html';
  link.textContent = en ? 'Privacy and cookies' : 'Privacy e cookie';
  link.style.cssText = 'color:#fff;text-decoration:underline';
  text.appendChild(link);
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.textContent = en ? 'Got it' : 'Ho capito';
  ok.style.cssText = 'flex:0 0 auto;border:0;border-radius:10px;padding:10px 18px;background:#fff;color:#1a1630;font:inherit;font-weight:700;cursor:pointer';
  ok.addEventListener('click', () => {
    try { localStorage.setItem(KEY, 'ok'); } catch (e) { /* si chiude lo stesso */ }
    bar.remove();
  });
  bar.append(text, ok);
  document.body.appendChild(bar);
})();
