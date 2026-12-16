import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Descrizione breve letta dagli screen reader all'apertura. */
  description?: ReactNode;
  /** Impedisce la chiusura (es. durante l'invio). */
  busy?: boolean;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Dialoghi aperti, dal più vecchio al più recente: tasti (Esc, Tab) e chiusura valgono solo per quello in cima.
 * Serve quando un dialogo se ne apre sopra un altro (per esempio «Conferma la tua identità» sopra una conferma):
 * Esc chiude quello sopra e lascia intatto quello sotto.
 */
const openStack: object[] = [];

/**
 * Dialogo modale accessibile: focus intrappolato, Esc per chiudere,
 * focus restituito all'elemento che l'ha aperto.
 */
export function Modal({ title, onClose, children, description, busy = false }: ModalProps) {
  const titleId = useId();
  const descId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const token = {};
    openStack.push(token);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const firstField = node?.querySelector<HTMLElement>('textarea, input, select');
    (firstField ?? node)?.focus();

    function onKey(e: KeyboardEvent) {
      if (openStack[openStack.length - 1] !== token) return;
      if (e.key === 'Escape' && !busyRef.current) {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !node) return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      openStack.splice(openStack.indexOf(token), 1);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, []);

  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
      >
        <h2 id={titleId} className="dialog__title">
          {title}
        </h2>
        {description && (
          <div id={descId} className="muted">
            {description}
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}
