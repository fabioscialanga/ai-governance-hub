import { useEffect, useRef, type ReactNode } from 'react';
import { revealElement } from '../lib/reveal';

/**
 * L'esito di un'azione («Fatto: …»). Quando cambia lo si porta in vista e ci si mette il fuoco: i pulsanti spesso stanno
 * in fondo a una pagina lunga e, senza questo, chi ha appena agito non vede la conferma (soprattutto sul telefono).
 */
export function Announce({ text, className = 'inc-announce', children }: { text: string; className?: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (text) revealElement(ref.current); }, [text]);
  return (
    <div role="status" aria-live="polite" className={className} ref={ref}>
      {children ?? text}
    </div>
  );
}
