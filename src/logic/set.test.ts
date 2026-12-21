import { describe as suite, expect, it } from 'vitest';
import { ATTRS, DECK, cardId, describe, explain, failingAttrs, findSets, isSet, third, type Card } from './set.ts';

// Small seeded generator so the statistics below are repeatable.
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const brute = (cards: readonly Card[]) => {
  let n = 0;
  for (let i = 0; i < cards.length; i++)
    for (let j = i + 1; j < cards.length; j++) for (let k = j + 1; k < cards.length; k++) if (isSet(cards[i], cards[j], cards[k])) n++;
  return n;
};

suite('deck', () => {
  it('has 81 distinct cards whose index is their id', () => {
    expect(DECK).toHaveLength(81);
    DECK.forEach((c, i) => expect(cardId(c)).toBe(i));
  });
});

suite('third / isSet', () => {
  it('third completes every pair into a set, uniquely', () => {
    for (const a of DECK)
      for (const b of DECK) {
        if (a === b) continue;
        const c = third(a, b);
        expect(isSet(a, b, c)).toBe(true);
        expect(DECK.filter((x) => isSet(a, b, x))).toEqual([c]);
      }
  });
  it('rejects repeated cards and two-alike attributes', () => {
    expect(isSet(DECK[0], DECK[0], DECK[0])).toBe(false);
    expect(isSet([0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 1])).toBe(false);
  });
  it('there are 1080 sets in the deck', () => {
    expect(brute(DECK)).toBe(1080);
    expect(findSets(DECK)).toHaveLength(1080);
  });
});

suite('explain', () => {
  it('names the failing attribute', () => {
    const a: Card = [0, 0, 0, 0];
    const b: Card = [1, 1, 1, 1];
    const c: Card = [2, 2, 2, 0]; // colour: red, green, red
    expect(failingAttrs(a, b, c)).toEqual(['colour']);
    expect(explain(a, b, c)).toContain('colour (red, green, red)');
    expect(explain(a, b, third(a, b))).toMatch(/^Set/);
    expect(explain(a, a, b)).toContain('same card');
    expect(ATTRS).toHaveLength(4);
  });
  it('describes a card', () => {
    expect(describe([1, 1, 1, 2])).toBe('2 purple striped ovals');
    expect(describe([0, 0, 0, 0])).toBe('1 red solid diamond');
  });
});

suite('findSets', () => {
  it('agrees with brute force on random layouts of 12', () => {
    const rng = seeded(7);
    for (let t = 0; t < 300; t++) {
      const layout = shuffle(DECK, rng).slice(0, 12);
      expect(findSets(layout)).toHaveLength(brute(layout));
    }
  });
  it('returns ordered index triples that are sets', () => {
    const layout = shuffle(DECK, seeded(3)).slice(0, 12);
    for (const [i, j, k] of findSets(layout)) {
      expect(i < j && j < k).toBe(true);
      expect(isSet(layout[i], layout[j], layout[k])).toBe(true);
    }
  });
  it('handles repeated cards: copies count apart, identical cards never make a set', () => {
    expect(findSets([DECK[0], DECK[0], DECK[0]])).toEqual([]);
    expect(findSets([DECK[0], DECK[1], DECK[2], DECK[2]])).toEqual([
      [0, 1, 2],
      [0, 1, 3],
    ]);
  });
});

suite('known facts', () => {
  it('about 1 in 30 random 12-card layouts holds no set', () => {
    const rng = seeded(11);
    const trials = 20000;
    let none = 0;
    for (let t = 0; t < trials; t++) if (!findSets(shuffle(DECK, rng).slice(0, 12)).length) none++;
    const share = none / trials;
    expect(share).toBeGreaterThan(0.01);
    expect(share).toBeLessThan(0.06);
  });

  it('a set-free layout of 20 cards exists', () => {
    // Depth-first search: add the lowest card that completes no set with the cards already chosen.
    const search = (chosen: Card[], from: number): Card[] | null => {
      if (chosen.length === 20) return chosen;
      for (let x = from; x < 81; x++) {
        const next = [...chosen, DECK[x]];
        if (findSets(next).length) continue;
        const found = search(next, x + 1);
        if (found) return found;
      }
      return null;
    };
    const cap = search([], 0);
    expect(cap).not.toBeNull();
    expect(findSets(cap!)).toHaveLength(0);
  }, 60000);
});
