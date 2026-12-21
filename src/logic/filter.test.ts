import { describe, expect, it } from 'vitest';
import { DECK, type Card } from './set.ts';
import { matches, parse, serialize, update } from './filter.ts';

const count = (q: string, anyRow = false, picks: Card[] = []) => DECK.filter((c) => matches(c, parse(q), anyRow, picks)).length;

describe('filter language', () => {
  it('round-trips through the text form', () => {
    for (const q of ['red|green -striped ovals', '!1|2 same:color', 'pur -ov|dia', '']) expect(serialize(parse(serialize(parse(q))))).toBe(serialize(parse(q)));
    expect(serialize(parse('ovals red green'))).toBe('oval red|green');
  });
  it('OR within a row, AND across rows, NOT and exclusions', () => {
    expect(count('red')).toBe(27);
    expect(count('red|green')).toBe(54);
    expect(count('red|green oval')).toBe(18);
    expect(count('!red|green')).toBe(27);
    expect(count('-red -striped')).toBe(36);
    expect(count('red oval', true)).toBe(45); // any row: 27 + 27 - 9
    expect(count('-ov')).toBe(54); // loose negative prefix
    expect(count('!ov')).toBe(54); // "!" excludes loose words too
    // "!" beside a positive token of the same row excludes, in either order
    expect(count('red|green !purple')).toBe(54);
    expect(count('red !green')).toBe(27);
    expect(count('!green red')).toBe(27);
    expect(DECK.filter((c) => matches(c, parse('red !green'))).every((c) => c[3] === 0)).toBe(true);
    expect(count('!red !green')).toBe(27); // two "neither" tokens: purple
  });
  it('compares with the picked cards', () => {
    const picks: Card[] = [[0, 0, 0, 0], [1, 1, 1, 0]];
    expect(count('same:color', false, picks)).toBe(27);
    expect(count('diff:shape', false, picks)).toBe(27);
    expect(count('same:color')).toBe(81); // no picks: ignored
  });
  it('keeps the typed order when a row changes', () => {
    const rows = (q: string) => parse(q).rows;
    expect(update('ov striped red', rows('ov striped red|green'))).toBe('ov striped red|green');
    expect(update('purple ov -solid', rows('ov -solid'))).toBe('ov -solid');
    expect(update('ov', rows('ov 2'))).toBe('ov 2');
    expect(update('Purple ov', rows('purple ov'))).toBe('Purple ov'); // unchanged: kept as typed
  });
});
