import { useEffect, useRef } from 'react';
import type { PortfolioItem, RiskLevel } from '../../api/types';
import { layoutPortfolio } from '../dashboard/mapLayout';
import { t } from '../../i18n';

/*
 * Mappa ad anelli del pannello di accesso, fedele alla mappa del portafoglio della dashboard:
 * stessi anelli, etichette e colori, stessi tre stati dei cerchi, posizioni calcolate con la stessa
 * logica (layoutPortfolio di mapLayout.ts). È un ESEMPIO ILLUSTRATIVO: prima dell'accesso non si mostrano
 * dati veri, quindi niente API; i cerchi e i codici sono inventati e fissi qui. Decorativa (aria-hidden).
 *
 * I cerchi non si spostano mai. La scena vive di eventi sul posto, uno ogni pochi secondi, in ordine
 * rimescolato a ogni giro: un cerchio nuovo compare in un punto libero; uno da sistemare torna in regola
 * con un lampo verde; uno diventa «attende una tua decisione» e pulsa; una linea sottile collega per un
 * attimo due cerchi. Quando i posti liberi finiscono, dissolvenza generale e si ricomincia.
 * Niente ciclo per fotogramma: un solo timer, fermo a scheda nascosta o pannello fuori schermo.
 * Con «movimento ridotto» resta il primo fotogramma, completo.
 */

type Kind = PortfolioItem['attention'];

/** Posti della mappa d'esempio: quanti per anello (alto, medio, basso). */
const SLOTS: Record<RiskLevel, number> = { high: 3, medium: 7, low: 9 };
/** Stato iniziale per posto (in ordine di layout); null = posto libero, ci arriverà un cerchio nuovo. */
const INITIAL: (Kind | null)[] = [
  'decision', 'ok', null, // alto
  'attention', 'ok', 'ok', 'attention', null, 'ok', null, // medio
  'ok', 'ok', null, 'ok', 'attention', 'ok', null, 'ok', null, // basso
];

/** Riquadri delle etichette degli anelli (come nella dashboard): nessun cerchio ci finisce sopra. */
const LABEL_BOXES = [
  { x1: 40, x2: 60, y1: 31, y2: 34.4 }, // RISCHIO ALTO
  { x1: 45.5, x2: 54.5, y1: 16.2, y2: 19.4 }, // MEDIO
  { x1: 45.5, x2: 54.5, y1: 2.4, y2: 5.4 }, // BASSO
];

interface Slot {
  x: number;
  y: number;
  r: number;
  code: string;
}

function buildSlots(): Slot[] {
  const fake: PortfolioItem[] = [];
  (['high', 'medium', 'low'] as RiskLevel[]).forEach((risk) => {
    for (let i = 0; i < SLOTS[risk]; i++) {
      fake.push({ systemId: `${risk}-${i}`, code: '', name: '', riskLevel: risk, attention: 'ok', ownerName: null, note: null });
    }
  });
  const { nodes, size } = layoutPortfolio(fake);
  const r = size / 2;
  return nodes
    .filter((n) => !LABEL_BOXES.some((b) => n.x + r > b.x1 && n.x - r < b.x2 && n.y + r > b.y1 && n.y - r < b.y2))
    .map((n, i) => ({ x: n.x, y: n.y, r, code: String(i + 1).padStart(3, '0') }));
}

const NS = 'http://www.w3.org/2000/svg';
const EVENT_EVERY: [number, number] = [2400, 3800];
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(list: T[]): T | undefined => list[Math.floor(Math.random() * list.length)];

export function RingMap({ className = '' }: { className?: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const svg = svgRef.current;
    if (!wrap || !svg) return;
    const layer = svg.querySelector<SVGGElement>('.authmap__nodes')!;
    const link = svg.querySelector<SVGLineElement>('.authmap__link')!;
    const slots = buildSlots();

    interface Node {
      slot: Slot;
      el: SVGGElement;
      kind: Kind;
    }
    const nodes = new Map<number, Node>();

    function setKind(n: Node, kind: Kind) {
      n.kind = kind;
      n.el.classList.remove('authmap__node--ok', 'authmap__node--attention', 'authmap__node--decision');
      n.el.classList.add(`authmap__node--${kind}`);
    }

    function show(index: number, kind: Kind, delayMs: number, fresh: boolean) {
      const slot = slots[index];
      const el = document.createElementNS(NS, 'g');
      el.setAttribute('class', `authmap__node${fresh ? ' is-new' : ''}`);
      el.style.animationDelay = `${delayMs}ms`;
      const halo = document.createElementNS(NS, 'circle');
      halo.setAttribute('class', 'authmap__halo');
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('class', 'authmap__dot');
      for (const c of [halo, dot]) {
        c.setAttribute('cx', slot.x.toFixed(2));
        c.setAttribute('cy', slot.y.toFixed(2));
        c.setAttribute('r', slot.r.toFixed(2));
      }
      const label = document.createElementNS(NS, 'text');
      label.setAttribute('class', 'authmap__code');
      label.setAttribute('x', slot.x.toFixed(2));
      label.setAttribute('y', (slot.y + 1).toFixed(2));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-size', '2.8');
      label.textContent = slot.code;
      el.append(halo, dot, label);
      layer.append(el);
      const n: Node = { slot, el, kind };
      setKind(n, kind);
      nodes.set(index, n);
    }

    function populate() {
      layer.querySelectorAll('.authmap__node').forEach((e) => e.remove());
      nodes.clear();
      layer.classList.remove('is-resetting');
      let order = 0;
      INITIAL.forEach((kind, i) => {
        if (kind && i < slots.length) show(i, kind, 700 + order++ * 110, false);
      });
    }
    populate();

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduced) {
      return () => layer.querySelectorAll('.authmap__node').forEach((e) => e.remove());
    }

    /* ---------- Eventi sul posto ---------- */
    const list = () => [...nodes.values()];
    const flash = (n: Node) => {
      n.el.classList.remove('is-flash');
      void n.el.getBoundingClientRect?.();
      n.el.classList.add('is-flash');
    };
    let resetting = false;

    const EVENTS: Record<string, () => void> = {
      spawn() {
        const free = slots.map((_, i) => i).filter((i) => !nodes.has(i));
        const where = pick(free);
        if (where === undefined) {
          // posti finiti: dissolvenza generale, poi si ricomincia (nessuno spostamento)
          resetting = true;
          layer.classList.add('is-resetting');
          window.setTimeout(() => {
            populate();
            resetting = false;
          }, 1200);
          return;
        }
        show(where, Math.random() < 0.4 ? 'attention' : 'ok', 0, true);
      },
      decide() {
        // una decisione presa (il blu torna in regola), un'altra arriva
        list().filter((n) => n.kind === 'decision').forEach((n) => setKind(n, 'ok'));
        const next = pick(list().filter((n) => n.kind !== 'decision'));
        if (next) setKind(next, 'decision');
      },
      resolve() {
        const n = pick(list().filter((x) => x.kind === 'attention'));
        if (!n) return EVENTS.spawn();
        setKind(n, 'ok');
        flash(n);
      },
      connect() {
        const all = list();
        const a = pick(all);
        const b = pick(all.filter((n) => n !== a));
        if (!a || !b) return;
        link.setAttribute('x1', a.slot.x.toFixed(2));
        link.setAttribute('y1', a.slot.y.toFixed(2));
        link.setAttribute('x2', b.slot.x.toFixed(2));
        link.setAttribute('y2', b.slot.y.toFixed(2));
        link.classList.add('is-on');
        window.setTimeout(() => link.classList.remove('is-on'), 1900);
      },
    };
    let deck: string[] = [];
    const draw = () => {
      if (deck.length === 0) deck = ['spawn', 'resolve', 'decide', 'connect', 'spawn', 'resolve'].sort(() => Math.random() - 0.5);
      return deck.pop()!;
    };

    let timer = 0;
    let running = false;
    let visible = document.visibilityState !== 'hidden';
    let onScreen = true;
    const schedule = (first = false) => {
      timer = window.setTimeout(
        () => {
          if (!resetting) EVENTS[draw()]();
          schedule();
        },
        first ? 2600 : rand(...EVENT_EVERY),
      );
    };
    const sync = () => {
      const should = visible && onScreen;
      if (should && !running) {
        running = true;
        schedule(true);
      } else if (!should && running) {
        running = false;
        window.clearTimeout(timer);
      }
      wrap.classList.toggle('is-paused', !should);
    };
    const onVisibility = () => {
      visible = document.visibilityState !== 'hidden';
      sync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        onScreen = entries.some((e) => e.isIntersecting);
        sync();
      });
      io.observe(wrap);
    }
    sync();

    /* ---------- Il cerchio vicino al puntatore si accende (solo mouse; nulla si sposta) ---------- */
    const fine = window.matchMedia?.('(pointer: fine)').matches ?? false;
    const onMove = (e: PointerEvent) => {
      const b = svg.getBoundingClientRect();
      if (!b.width) return;
      const px = ((e.clientX - b.left) / b.width) * 100;
      const py = ((e.clientY - b.top) / b.height) * 100;
      for (const n of nodes.values()) n.el.classList.toggle('is-lit', Math.hypot(n.slot.x - px, n.slot.y - py) < n.slot.r + 1.5);
    };
    const onLeave = () => nodes.forEach((n) => n.el.classList.remove('is-lit'));
    if (fine) {
      svg.addEventListener('pointermove', onMove);
      svg.addEventListener('pointerleave', onLeave);
    }

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      io?.disconnect();
      if (fine) {
        svg.removeEventListener('pointermove', onMove);
        svg.removeEventListener('pointerleave', onLeave);
      }
      layer.querySelectorAll('.authmap__node').forEach((e) => e.remove());
    };
  }, []);

  return (
    <div ref={wrapRef} className={`authmap ${className}`} aria-hidden="true">
      <div className="authmap__glow" />
      <div className="authmap__sweep" />
      <svg ref={svgRef} className="authmap__svg" viewBox="0 0 100 100" focusable="false">
        <defs>
          <linearGradient id="am-a3" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#FFFFFF" />
            <stop offset="1" stopColor="#F1F8FC" />
          </linearGradient>
          <linearGradient id="am-a2" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#D3F0E9" />
            <stop offset="1" stopColor="#D2E4FA" />
          </linearGradient>
          <linearGradient id="am-a1" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#A5E2D6" />
            <stop offset="1" stopColor="#A9C9F5" />
          </linearGradient>
          <linearGradient id="am-node" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#0A7A6E" />
            <stop offset="1" stopColor="#1D5FD0" />
          </linearGradient>
        </defs>
        {/* Stessi anelli, colori ed etichette della mappa della dashboard */}
        <g className="authmap__rings">
          <circle className="authmap__ring authmap__ring--3" cx="50" cy="50" r="49.5" fill="url(#am-a3)" stroke="#C5D8E6" strokeWidth="0.3" />
          <circle className="authmap__ring authmap__ring--2" cx="50" cy="50" r="37" fill="url(#am-a2)" />
          <circle className="authmap__ring authmap__ring--1" cx="50" cy="50" r="22" fill="url(#am-a1)" />
        </g>
        <g className="authmap__labels" textAnchor="middle" fontSize="2.5" fontWeight="600">
          <text x="50" y="33.5" fill="#12384F">{t('RISCHIO ALTO')}</text>
          <text x="50" y="18.6" fill="#12384F">{t('MEDIO')}</text>
          <text x="50" y="4.6" fill="#3D5466">{t('BASSO')}</text>
        </g>
        <g className="authmap__nodes">
          <line className="authmap__link" x1="50" y1="50" x2="50" y2="50" />
        </g>
      </svg>
    </div>
  );
}
