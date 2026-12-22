import { useEffect, useState } from 'react';

// Whether a media query matches, followed live.
export function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const change = () => setOn(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// The page behind a dialog is inert while it is open (keyboard and screen readers stay in the dialog); focus returns to
// what opened it, or to the Help button when that is gone (a tour started from Help).
export function useInert() {
  const [back] = useState(() => document.activeElement as HTMLElement | null); // before any autoFocus inside
  useEffect(() => {
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    return () => {
      root?.removeAttribute('inert');
      (back?.isConnected ? back : document.querySelector<HTMLElement>('[data-help]'))?.focus();
    };
  }, [back]);
}
