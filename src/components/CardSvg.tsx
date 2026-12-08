import type { SVGProps } from 'react';
import { describe, type Card } from '../logic/set.ts';

// Static art lives in src/assets/*.svg. Each file becomes a <symbol> (id "set-<file name>") and its own <defs> are
// hoisted, so every id exists exactly once on the page (rendered by SharedDefs in App, never inside a card's <svg>).
const FILES = import.meta.glob<string>('../assets/*.svg', { query: '?raw', import: 'default', eager: true });

const SYMBOLS = Object.entries(FILES)
  .map(([path, raw]) => {
    const id = `set-${path.replace(/^.*\/|\.svg$/g, '')}`;
    const defs = raw.match(/<defs>([\s\S]*?)<\/defs>/)?.[1] ?? '';
    if (id === 'set-card-defs') return defs; // defs only, no symbol
    const viewBox = raw.match(/viewBox="([^"]+)"/)![1];
    const body = raw.replace(/<defs>[\s\S]*?<\/defs>/, '').replace(/^\s*<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
    return `<symbol id="${id}" viewBox="${viewBox}">${body}</symbol>`;
  })
  .join('');

// A button icon from src/assets/icon-<name>.svg; stroke and size come from the surrounding CSS or the props
export const Icon = ({ name, ...p }: { name: string } & SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" {...p}>
    <use href={`#set-icon-${name}`} />
  </svg>
);

export function SharedDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
      <defs dangerouslySetInnerHTML={{ __html: SYMBOLS }} />
    </svg>
  );
}

export const INK = ['#d6293e', '#12935a', '#6f3fd1'] as const; // red, green, purple
const STRIPE = ['url(#set-stripe-red)', 'url(#set-stripe-green)', 'url(#set-stripe-purple)'] as const;
const STRIPE_WIDE = ['url(#set-stripe-red-wide)', 'url(#set-stripe-green-wide)', 'url(#set-stripe-purple-wide)'] as const; // half as many stripes
const SHAPE = ['diamond', 'oval', 'squiggle'] as const;
const LETTER = ['R', 'G', 'P'] as const;
const ROWS = [[75], [52.5, 97.5], [30, 75, 120]] as const; // vertical centres of each shape, by count (75 x 37.5 shapes, 7.5 apart)

// One card: a 100 x 150 face with 1-3 shapes. `letters` adds a colour letter in the corners for colour-blind viewers.
// `small`: for cards drawn about 60 px wide or less, fewer stripes so striped does not read as a light solid.
export function SetCard({ card, letters = false, width = 100, small = false }: { card: Card; letters?: boolean; width?: number; small?: boolean }) {
  const [count, shape, shading, colour] = card;
  const fill = shading === 0 ? INK[colour] : shading === 1 ? (small ? STRIPE_WIDE : STRIPE)[colour] : 'none';
  return (
    <svg className="set-card" viewBox="0 0 100 150" width={width} height={width * 1.5} role="img" aria-label={describe(card)}>
      <rect x="1" y="1" width="98" height="148" rx="9" fill="#f7f6f1" stroke="#9a9ab0" />
      {ROWS[count].map((cy) => (
        <use key={cy} href={`#set-shape-${SHAPE[shape]}`} x="12.5" y={cy - 18.75} width="75" height="37.5" fill={fill} stroke={INK[colour]} strokeWidth="3" />
      ))}
      {letters && (
        <g fontSize="13" fontWeight="700" fill={INK[colour]} fontFamily="system-ui, sans-serif">
          <text x="7" y="17">{LETTER[colour]}</text>
          <text x="93" y="143" textAnchor="end">{LETTER[colour]}</text>
        </g>
      )}
    </svg>
  );
}

