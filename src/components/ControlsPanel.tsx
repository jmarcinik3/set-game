import { createPortal } from 'react-dom';

export const KeyboardIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <path d="M6 10h0M10 10h0M14 10h0M18 10h0M7 14h10" />
  </svg>
);

export const TourIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14" />
    <circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export function ControlsPanel({ items, onClose }: { items: [string, string][]; onClose: () => void }) {
  return createPortal(
    <div
      role="dialog"
      aria-label="Controls"
      style={{
        position: 'fixed', right: 16, bottom: 16, zIndex: 40, maxWidth: 'min(420px, calc(100vw - 32px))', maxHeight: '70vh',
        overflow: 'auto', boxSizing: 'border-box', background: '#1b1d2e', color: '#eee', border: '1px solid #556',
        borderRadius: 10, padding: '10px 14px', boxShadow: '0 6px 24px #000a',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <b>Controls</b>
        <button type="button" aria-label="Close controls" style={{ margin: 0, padding: '2px 8px' }} onClick={onClose}>
          ×
        </button>
      </div>
      {/* one column: control as a header, its description under it, a line of space between entries */}
      <dl style={{ margin: '8px 0 0', fontSize: 14 }}>
        {items.map(([k, v]) => (
          <div key={k} style={{ marginBottom: '1.4em' }}>
            <dt style={{ fontWeight: 700 }}>{k}</dt>
            <dd style={{ margin: '2px 0 0', color: '#c8cbe0' }}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>,
    document.body,
  );
}
