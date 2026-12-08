import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './CardSvg.tsx';

// app-bar icons (art in src/assets/icon-keyboard.svg, icon-tour.svg)
const BAR = { width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' } as const;
export const KeyboardIcon = () => <Icon name="keyboard" {...BAR} />;
export const TourIcon = () => <Icon name="tour" {...BAR} />;

// The controls list. Opens under the keyboard button in the app bar.
// Its right edge lines up with the button's when the panel fits there.
const right = () => {
  const btn = document.querySelector('[data-help]')?.getBoundingClientRect();
  const w = document.documentElement.clientWidth; // without the scrollbar, as `right` counts
  return Math.max(8, Math.min(btn ? w - btn.right : 8, w - 8 - Math.min(380, innerWidth - 16)));
};
export function ControlsPanel({ items, onClose }: { items: [string, string][]; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // focus moves into the panel on open and back on close; Escape closes it
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && closeRef.current(); // another panel's Escape wins
    // a press anywhere else closes it (the ? button toggles it itself)
    const onDown = (e: PointerEvent) => !(e.target instanceof Element && e.target.closest('#controls-panel, [data-help]')) && closeRef.current();
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', onDown);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('pointerdown', onDown);
      // back to the keyboard button only when focus was in the panel (a click or Tab elsewhere keeps its target)
      if (!document.activeElement || document.activeElement === document.body) back?.focus();
    };
  }, []);
  return createPortal(
    <div
      role="dialog"
      id="controls-panel"
      onKeyDown={(e) => e.key === 'Tab' && !e.shiftKey && onClose()} // the close button is its only stop: Tab moves on past the panel
      onBlur={(e) => !(e.relatedTarget instanceof Element && e.relatedTarget.closest('#controls-panel, [data-help]')) && e.relatedTarget && onClose()} // Tab out closes it
      aria-label="Controls"
      style={{
        position: 'fixed', right: right(), top: 64, zIndex: 40, width: 'min(380px, calc(100vw - 16px))', maxHeight: 'calc(100vh - 72px - var(--float-bottom, 0px))',
        overflow: 'auto', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--line)',
        borderRadius: 10, padding: '10px 14px', boxShadow: '0 6px 24px var(--shadow)',
      }}
    >
      <div className="palette" style={{ alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>Controls</h2>
        <button ref={close} type="button" aria-label="Close controls" title="Close" style={{ marginLeft: 'auto' }} onClick={onClose}>
<Icon name="close" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        </button>
      </div>
      {/* one column: control as a header, its description under it, a line of space between entries */}
      <dl style={{ margin: '8px 0 0', fontSize: 14 }}>
        {items.map(([k, v]) => (
          <div key={k} style={{ marginBottom: '0.9em' }}>
            <dt style={{ fontWeight: 700 }}>{k}</dt>
            <dd style={{ margin: '2px 0 0', color: 'var(--muted)' }}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>,
    document.body,
  );
}
