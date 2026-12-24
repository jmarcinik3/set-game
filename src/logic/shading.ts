// Shading of one symbol from the tone of its middle. Values: 0 solid, 1 striped, 2 open (set.ts order). Only the tone
// counts, so stripes too fine or too blurred to see still read as striped: they tint the inside.
import type { Params } from './params.ts';

// All three as darkness, 1 = card white, 0 = black. tint: how much darker the inside is than the paper round the symbol
// (0 = the same). level: the inside on a scale from card white (0) to the symbol's ink (1), so ink strength and light cancel.
export const tone = (inside: number, paper: number, ink: number, par: Params['shading']) => ({ tint: paper - inside, level: (1 - inside) / Math.max(par.minInk, 1 - ink) });

// Cuts set on 1620 labelled single-card pictures and 658 cards of our own photos, checked on 11,529 others
export const shadeOf = ({ tint, level }: { tint: number; level: number }, par: Params['shading']) => (level > par.solid ? 0 : tint > par.open ? 1 : 2);
// the card's tone: the mean over its symbols
export const cardTone = (tones: { tint: number; level: number }[]) => { const m = (k: 'tint' | 'level') => tones.reduce((s, t) => s + t[k], 0) / tones.length; return { tint: m('tint'), level: m('level') }; };
