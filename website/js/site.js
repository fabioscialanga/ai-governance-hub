/*
 * AI Governance Hub — sito di presentazione (aspetto «viola»).
 *
 * CONFIGURAZIONE: è l'unico punto da cambiare. Un valore vuoto vuol dire «non c'è ancora»:
 * il collegamento corrispondente non compare, così il sito non ha mai collegamenti morti.
 *
 *  APP_URL     indirizzo PUBBLICO dell'app (https://…). Se c'è, l'invito principale diventa «Prova il Wizard» e
 *              porta al Wizard dell'app al posto di «Guarda il Wizard», che porta alla dimostrazione in pagina.
 *              Un indirizzo locale (localhost, 127.0.0.1) è ignorato: da fuori non funzionerebbe.
 *  REPO_URL    indirizzo del deposito pubblico del codice (https://…), dove il README spiega come provarla.
 *              Se è vuoto, la sezione «Open source» dice che il codice sarà pubblicato a breve.
 *  CONTACT_URL contatto (https://… oppure mailto:…). Se è vuoto, «Scrivici» non compare.
 *
 * Unica eccezione: l'immagine d'anteprima per LinkedIn (og:image, twitter:image nelle pagine). Chi legge l'anteprima
 * non esegue questo file, quindi quell'indirizzo completo va scritto direttamente nell'HTML (vedi il commento lì).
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

  // Video su YouTube: il riquadro del lettore si crea solo al clic (dominio senza cookie di tracciamento).
  document.querySelectorAll("[data-yt]").forEach((box) => {
    const link = box.querySelector(".video__start");
    if (!link) return;
    link.addEventListener("click", (ev) => {
      const id = box.getAttribute("data-yt") || "";
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return;
      ev.preventDefault();
      const frame = document.createElement("iframe");
      frame.src = "https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1&rel=0";
      frame.title = box.getAttribute("data-yt-title") || "Video";
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.allowFullscreen = true;
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      box.replaceChildren(frame);
    });
  });

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Lingua ---------- */
  // Progetti di esempio della mappa (stessi numeri nell'apertura e nella sezione «La mappa di Sofi»).
  // state: 'review' da valutare · 'fix' da sistemare · 'ok' in regola
  const TEXT = {
    it: {
      menu: 'Menu', close: 'Chiudi menu',
      stop: 'Ferma l’animazione', resume: 'Riprendi l’animazione',
      state: { review: 'Da valutare', fix: 'Da sistemare', ok: 'In regola' },
      owner: 'Responsabile', risk: 'Rischio interno', next: 'Che cosa fare',
      level: { high: 'Alto', mid: 'Medio', low: 'Basso' },
      node: (code, name, state, risk) => `${code}, ${name}: ${state}, rischio interno ${risk.toLowerCase()}`,
      nodes: [
        ['01', 'Selezione dei candidati', 'Risorse umane', 'high', 'review', 'decidere sull’inquadramento proposto dal Wizard.'],
        ['02', 'Analisi dei documenti', 'Ufficio legale', 'mid', 'fix', 'completare la valutazione d’impatto.'],
        ['03', 'Traduzione dei testi', 'Comunicazione', 'low', 'ok', 'nessuna azione richiesta adesso.'],
        ['04', 'Assistente per i clienti', 'Servizio clienti', 'mid', 'fix', 'classificare una segnalazione arrivata da un cliente.'],
        ['05', 'Previsione degli ordini', 'Logistica', 'low', 'ok', 'nessuna azione richiesta adesso.'],
        ['06', 'Ricerca nei documenti interni', 'Sistemi informativi', 'low', 'ok', 'nessuna azione richiesta adesso.'],
        ['07', 'Smistamento delle richieste', 'Servizio clienti', 'mid', 'ok', 'nessuna azione richiesta adesso.'],
      ],
    },
    en: {
      menu: 'Menu', close: 'Close menu',
      stop: 'Stop the animation', resume: 'Resume the animation',
      state: { review: 'To review', fix: 'Needs attention', ok: 'On track' },
      owner: 'Owner', risk: 'Internal risk', next: 'What to do',
      level: { high: 'High', mid: 'Medium', low: 'Low' },
      node: (code, name, state, risk) => `${code}, ${name}: ${state.toLowerCase()}, ${risk.toLowerCase()} internal risk`,
      nodes: [
        ['01', 'Candidate screening', 'Human resources', 'high', 'review', 'decide on the classification proposed by the Wizard.'],
        ['02', 'Document analysis', 'Legal office', 'mid', 'fix', 'complete the impact assessment.'],
        ['03', 'Text translation', 'Communications', 'low', 'ok', 'no action needed right now.'],
        ['04', 'Customer assistant', 'Customer service', 'mid', 'fix', 'classify a report received from a customer.'],
        ['05', 'Order forecasting', 'Logistics', 'low', 'ok', 'no action needed right now.'],
        ['06', 'Internal document search', 'IT systems', 'low', 'ok', 'no action needed right now.'],
        ['07', 'Request routing', 'Customer service', 'mid', 'ok', 'no action needed right now.'],
      ],
    },
  };
  const T = TEXT[document.documentElement.lang === 'en' ? 'en' : 'it'];
  const NODES = T.nodes.map(([code, name, owner, risk, state, next]) => ({ code, name, owner, risk: T.level[risk], state, next }));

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
  wire('[data-repo-link]', repoUrl);
  wire('[data-contact-link]', contactUrl);
  // un solo invito principale: con l'app online «Prova il Wizard», altrimenti la dimostrazione in pagina
  wire('[data-app-wizard-link]', appUrl ? new URL('wizard', appUrl.endsWith('/') ? appUrl : `${appUrl}/`).href : '');
  document.querySelectorAll('[data-watch-link]').forEach((el) => { el.hidden = Boolean(appUrl); });
  document.querySelectorAll('[data-repo-missing]').forEach((el) => { el.hidden = Boolean(repoUrl); });
  document.querySelectorAll('[data-repo-ready]').forEach((el) => { el.hidden = !repoUrl; });

  /* ---------- Intestazione e menu compatto ---------- */
  const topbar = document.getElementById('topbar');
  const onScroll = () => topbar.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  const navToggle = document.getElementById('nav-toggle');
  const navLabel = document.getElementById('nav-toggle-label');
  const navList = document.getElementById('topnav-list');
  function setNav(open) {
    navList.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    navLabel.textContent = open ? T.close : T.menu;
  }
  navToggle.addEventListener('click', () => {
    const open = !navList.classList.contains('is-open');
    setNav(open);
    if (open) { const first = navList.querySelector('a'); if (first) first.focus(); }
  });
  navList.addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
  [navList, navToggle].forEach((el) => el.addEventListener('focusout', (e) => {
    if (!navList.classList.contains('is-open')) return;
    const to = e.relatedTarget;
    if (to && (navList.contains(to) || to === navToggle)) return;
    if (to) setNav(false);
  }));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navList.classList.contains('is-open')) { setNav(false); navToggle.focus(); }
  });

  function swap(el) { el.classList.remove('is-swap'); void el.offsetWidth; el.classList.add('is-swap'); }

  /* ---------- Apertura: i numeri sul tavolo di Leo e Sofi ---------- */
  const stage = document.getElementById('stage');
  if (stage) {
    const toks = [...stage.querySelectorAll('.tok')];
    const card = document.getElementById('stage-card');
    const meta = document.getElementById('stage-meta');
    const name = document.getElementById('stage-name');
    const pauseBtn = document.getElementById('stage-pause');
    const ORDER = [0, 3, 1, 6, 2, 4, 5];
    let pos = 0;
    let timer = null;
    let stopped = reduceMotion;
    let visible = true;

    function show(i, animate) {
      const n = NODES[i];
      toks.forEach((t) => t.classList.toggle('is-on', t.dataset.code === n.code));
      meta.textContent = `${n.code} · ${T.state[n.state]}`;
      meta.classList.toggle('is-ok', n.state === 'ok');
      name.textContent = n.name;
      if (animate) swap(card);
    }
    function start() {
      if (stopped || timer || !visible) return;
      timer = setInterval(() => { pos = (pos + 1) % ORDER.length; show(ORDER[pos], true); }, 3200);
    }
    function halt() { clearInterval(timer); timer = null; }
    function setStopped(s) {
      stopped = s;
      pauseBtn.setAttribute('aria-pressed', String(s));
      pauseBtn.setAttribute('aria-label', s ? T.resume : T.stop);
      pauseBtn.querySelector('use').setAttribute('href', s ? '#i-play' : '#i-pause');
      if (s) halt(); else start();
    }
    pauseBtn.addEventListener('click', () => setStopped(!stopped));
    show(0, false);
    setStopped(stopped);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) start(); else halt(); }, { threshold: 0.2 }).observe(stage);
    }
  }

  /* ---------- Schede a passi (Wizard) e a ruoli: stessa logica di «tablist» ---------- */
  function tablist(tabs, opts) {
    const panels = tabs.map((t) => document.getElementById(t.getAttribute('aria-controls')));
    function select(i, focus) {
      tabs.forEach((t, j) => {
        const on = i === j;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        panels[j].hidden = !on;
        if (on && opts.onShow) opts.onShow(panels[j], j);
      });
      if (focus) tabs[i].focus();
    }
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(i));
      t.addEventListener('keydown', (e) => {
        const L = tabs.length;
        let n = null;
        if (e.key === 'ArrowRight' || (opts.vertical && e.key === 'ArrowDown')) n = (i + 1) % L;
        if (e.key === 'ArrowLeft' || (opts.vertical && e.key === 'ArrowUp')) n = (i - 1 + L) % L;
        if (e.key === 'Home') n = 0;
        if (e.key === 'End') n = L - 1;
        if (n === null) return;
        e.preventDefault();
        select(n, true);
      });
    });
    select(0);
    return { select, panels };
  }

  const demo = document.getElementById('demo');
  if (demo) {
    const done = document.getElementById('done');
    const steps = tablist([...demo.querySelectorAll('[role="tab"]')], {
      onShow: (p) => { if (!reduceMotion) swap(p); },
    });
    // «Avanti» e «Indietro»: cambiano passo e portano il fuoco sul nuovo pannello
    demo.querySelectorAll('[data-go]').forEach((b) => {
      b.addEventListener('click', () => {
        const n = Number(b.getAttribute('data-go')) - 1;
        steps.select(n);
        done.classList.remove('is-on');
        steps.panels[n].focus({ preventScroll: true });
        const top = demo.getBoundingClientRect().top;
        if (top < 0) demo.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      });
    });
    document.getElementById('send-btn').addEventListener('click', () => done.classList.add('is-on'));
  }

  const roleTabs = [...document.querySelectorAll('.roles__tabs [role="tab"]')];
  if (roleTabs.length) tablist(roleTabs, { vertical: true, onShow: (p) => { if (!reduceMotion) swap(p); } });

  /* ---------- La mappa di Sofi ---------- */
  const mapNodes = [...document.querySelectorAll('.rings .node')];
  if (mapNodes.length) {
    const mc = document.getElementById('mapcard');
    const set = (id, txt) => { document.getElementById(id).textContent = txt; };
    function pick(i, animate) {
      const n = NODES[i];
      mapNodes.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
      set('mapcard-meta', `${n.code} · ${T.state[n.state]}`);
      document.getElementById('mapcard-meta').classList.toggle('is-ok', n.state === 'ok');
      set('mapcard-name', n.name);
      set('mapcard-owner', `${T.owner} · ${n.owner}`);
      set('mapcard-risk', `${T.risk} · ${n.risk}`);
      set('mapcard-next', `${T.next}: ${n.next}`);
      if (animate && !reduceMotion) swap(mc);
    }
    mapNodes.forEach((b, i) => {
      const n = NODES[i];
      b.setAttribute('aria-label', T.node(n.code, n.name, T.state[n.state], n.risk));
      b.addEventListener('click', () => pick(i, true));
    });
    pick(0, false);
  }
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
