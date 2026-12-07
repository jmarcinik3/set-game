import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TourStep {
  target: string; // value of a data-tour attribute on the page
  title: string;
  text: string;
}

// Step-by-step walkthrough: dims the page except the target element and shows a card beside it.
export function Tour({ steps, onClose }: { steps: TourStep[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  // Target box in page coordinates, so scrolling moves the spotlight and card with the page and the
  // CSS transition only animates step changes.
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number; below: boolean } | null>(null);
  const step = steps[i];

  useLayoutEffect(() => {
    const measure = () => {
      const el = document.querySelector(`[data-tour="${step.target}"]`);
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (!el) return setBox(null);
      // Phone: the fixed bottom nav covers the viewport's foot, so scroll the target clear of it.
      const nav = document.querySelector('.app-nav');
      const floor = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight;
      const over = el.getBoundingClientRect().bottom + 8 - floor;
      if (over > 0) window.scrollBy(0, Math.min(over, el.getBoundingClientRect().top - 8));
      const r = el.getBoundingClientRect();
      // Card goes below the target if there is room above the nav, else above.
      const below = r.bottom + 186 < floor || r.top < 186;
      setBox({ left: r.left + window.scrollX, top: r.top + window.scrollY, width: r.width, height: r.height, below });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step.target]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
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
    if (box.below) top = box.top + box.height + pad + 10;
    else {
      top = box.top - pad - 10;
      transform = 'translateY(-100%)'; // anchor by its bottom edge, whatever its height
    }
  }
  const move = 'left 0.35s ease, top 0.35s ease, width 0.35s ease, height 0.35s ease, transform 0.35s ease';

  // Portal to <body> so styles of wherever the tour is mounted (e.g. .palette) do not leak in.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Controls tour">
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
        style={{
          position: 'absolute', zIndex: 51, transition: move, transform, left, top, width: cardW, boxSizing: 'border-box', background: '#1b1d2e', color: '#eee',
          border: '1px solid #556', borderRadius: 10, padding: '12px 14px', boxShadow: '0 6px 24px #000a',
        }}
      >
        <div style={{ fontSize: 12, color: '#9aa' }}>
          {i + 1} / {steps.length}
        </div>
        <h3 style={{ margin: '2px 0 6px', fontSize: 16 }}>{step.title}</h3>
        <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.4 }}>{step.text}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" style={{ margin: 0, marginRight: 'auto' }} onClick={onClose}>
            Skip
          </button>
          <button type="button" style={{ margin: 0 }} disabled={i === 0} onClick={() => setI(i - 1)}>
            Back
          </button>
          <button type="button" style={{ margin: 0 }} autoFocus onClick={() => (i < steps.length - 1 ? setI(i + 1) : onClose())}>
            {i < steps.length - 1 ? 'Next' : 'Done'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
