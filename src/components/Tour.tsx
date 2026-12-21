import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TourStep {
  target: string; // value of a data-tour attribute on the page
  title: string;
  text: string;
}

// Step-by-step walkthrough: dims the page except the target element and shows a card beside it.
export function Tour({ steps, onClose }: { steps: TourStep[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [back] = useState(() => document.activeElement as HTMLElement | null); // before the Next button's autoFocus
  // Target box in page coordinates, so scrolling moves the spotlight and card with the page and the
  // CSS transition only animates step changes.
  // `at`: the card's place: below or above the target, or (no room either side, e.g. the tall picker) a sheet at the foot of the screen
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number; at: 'below' | 'above' | 'sheet'; floor: number } | null>(null);
  const step = steps[i];
  const card = useRef<HTMLDivElement>(null);

  // the page behind is inert while the tour runs (keyboard and screen readers stay in the card); focus returns on close
  useEffect(() => {
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    return () => {
      root?.removeAttribute('inert');
      // started from Help: that button is gone, so focus goes to the Help button
      (back?.isConnected ? back : document.querySelector<HTMLElement>('[data-help]'))?.focus();
    };
  }, [back]);

  useLayoutEffect(() => {
    // `scroll`: bring the target into view (on a step change only: a scroll of yours is not undone)
    const measure = (scroll = false) => {
      // the first match on screen: the Sets list, or on a phone's other tab the Sets nav button
      const all = [...document.querySelectorAll(`[data-tour="${step.target}"]`)];
      const el = all.find((e) => e.getClientRects().length); // none on screen yet: its tab is still switching, keep the last box
      if (!el) {
        if (!all.length) setBox(null); // no such target at all: the card goes to the middle
        return;
      }
      // Phone: the fixed bottom nav covers the viewport's foot
      const nav = document.querySelector('.app-nav');
      const floor = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight;
      let r = el.getBoundingClientRect();
      const ceil = 0;
      // scroll the target clear of both; one taller than the gap starts at its top
      const dy = r.top < ceil + 8 || r.height > floor - ceil - 16 ? r.top - ceil - 8 : Math.max(0, r.bottom + 8 - floor);
      if (scroll && dy) window.scrollBy(0, dy);
      r = el.getBoundingClientRect();
      const top = Math.max(r.top, ceil + 4), bottom = Math.min(r.bottom, floor - 4); // the part of it on screen
      // the card below the target if it fits above the nav, else above it, else over its foot (height of the card as last shown)
      const h = (card.current?.offsetHeight ?? 190) + 16;
      const at = bottom + h < floor ? 'below' : top - h > ceil ? 'above' : 'sheet';
      if (bottom <= top) setBox(null); else setBox({ left: r.left + window.scrollX, top: top + window.scrollY, width: r.width, height: bottom - top, at, floor: floor + window.scrollY }); // scrolled off screen: no spotlight, card to the middle
    };
    dispatchEvent(new CustomEvent('set-tour-step', { detail: step.target })); // Solver shows the tab / input that holds the target
    measure(true);
    // again once the page settles: folding the last step's picker shortens it and the browser moves the scroll a little later
    const again = setTimeout(() => measure(true), 60);
    const place = () => measure();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true }); // a sticky target moves with the scroll
    return () => {
      clearTimeout(again);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
    };
  }, [step.target]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        // keep Tab inside the card
        const bs = [...(card.current?.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"])') ?? [])];
        const at = bs.indexOf(document.activeElement as HTMLElement); bs[at < 0 ? (e.shiftKey ? bs.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + bs.length) % bs.length]?.focus(); // focus off the card (-1, e.g. on the dimmed page): Tab takes the first, Shift+Tab the last
      } else if (e.key === 'Escape') onClose();
      else if (e.key === 'Enter' && e.target instanceof HTMLButtonElement) return; // Enter activates the focused button (Skip, Back)
      else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        if (i < steps.length - 1) setI(i + 1);
        else onClose();
      }
      else if (e.key === 'ArrowLeft' && i > 0) setI(i - 1);
      else return;
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true); // capture: the editor's own shortcuts must not fire meanwhile
    return () => window.removeEventListener('keydown', onKey, true);
  }, [i, steps.length, onClose]);

  const pad = 6;
  const cardW = Math.min(300, window.innerWidth - 24);
  let left = window.scrollX + 12;
  let top = window.scrollY + window.innerHeight / 2 - 80;
  let transform: string | undefined;
  if (box) {
    left = Math.max(window.scrollX + 12, Math.min(box.left, window.scrollX + window.innerWidth - cardW - 12));
    if (box.at === 'below') top = box.top + box.height + pad + 10;
    else {
      top = box.at === 'above' ? box.top - pad - 10 : box.floor - 12;
      transform = 'translateY(-100%)'; // anchor by its bottom edge, whatever its height
    }
  }
  const move = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : 'left 0.35s ease, top 0.35s ease, width 0.35s ease, height 0.35s ease, transform 0.35s ease';

  // Portal to <body> so styles of wherever the tour is mounted (e.g. .palette) do not leak in.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {/* blocks clicks on the page while the tour is open */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 50 }} />
      {/* spotlight: the huge shadow dims everything outside the target */}
      <div
        style={
          box
            ? {
                position: 'absolute', zIndex: 50, transition: move, left: box.left - pad, top: box.top - pad, width: box.width + 2 * pad, height: box.height + 2 * pad,
                borderRadius: 10, boxShadow: '0 0 0 9999px rgba(0,0,0,0.62)', outline: '2px solid var(--accent)', pointerEvents: 'none',
              }
            : { position: 'fixed', zIndex: 50, inset: 0, background: 'rgba(0,0,0,0.62)' }
        }
      />
      <div
        ref={card}
        style={{
          position: 'absolute', zIndex: 51, transition: move, transform, left, top, width: cardW, boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)',
          border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px', boxShadow: '0 6px 24px var(--shadow)',
        }}
      >
        {/* the steps as numbers: the current one filled, any one jumps there; one Tab stop (the arrow keys move between steps) */}
        <ol className="tour-steps" aria-label="Tour steps">
          {steps.map((s, k) => (
            <li key={s.target}>
              <button type="button" aria-label={`Step ${k + 1} of ${steps.length}: ${s.title}`} title={s.title} aria-current={k === i ? 'step' : undefined} tabIndex={k === i ? 0 : -1} onClick={() => setI(k)}>
                {k + 1}
              </button>
            </li>
          ))}
        </ol>
        <h3 id="tour-title" style={{ margin: '2px 0 6px', fontSize: 16 }}>{step.title}</h3>
        <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.4 }}>{step.text}</p>
        <div className="palette" style={{ justifyContent: 'flex-end' }}>
          <button type="button" style={{ marginRight: 'auto' }} onClick={onClose}>
            Skip
          </button>
          <button type="button" disabled={i === 0} onClick={() => setI(i - 1)}>
            Back
          </button>
          <button type="button" className="primary" autoFocus onClick={() => (i < steps.length - 1 ? setI(i + 1) : onClose())}>
            {i < steps.length - 1 ? 'Next' : 'Done'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
