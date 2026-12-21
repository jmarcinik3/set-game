// A SET card is four attribute values, each 0..2, in ATTRS order.
export type V = 0 | 1 | 2;
export type Card = readonly [V, V, V, V];

export const ATTRS = ['number', 'shape', 'shading', 'colour'] as const;
export type Attr = (typeof ATTRS)[number];

export const VALUES: Record<Attr, readonly [string, string, string]> = {
  number: ['1', '2', '3'],
  shape: ['diamond', 'oval', 'squiggle'],
  shading: ['solid', 'striped', 'open'],
  colour: ['red', 'green', 'purple'],
};

export type Triple = readonly [number, number, number];

export const cardId = (c: Card) => c[0] * 27 + c[1] * 9 + c[2] * 3 + c[3];
export const sameCard = (a: Card, b: Card) => cardId(a) === cardId(b);

// All 81 cards; DECK[i] has cardId i.
export const DECK: readonly Card[] = Array.from({ length: 81 }, (_, i) => [
  Math.floor(i / 27) % 3,
  Math.floor(i / 9) % 3,
  Math.floor(i / 3) % 3,
  i % 3,
]) as Card[];

// Three values are all equal or all different exactly when they sum to 0 mod 3.
// The completing value is therefore -(a + b) mod 3.
export const third = (a: Card, b: Card): Card => a.map((v, i) => (6 - v - b[i]) % 3) as unknown as Card;

export const isSet = (a: Card, b: Card, c: Card) =>
  !sameCard(a, b) && !sameCard(b, c) && !sameCard(a, c) && ATTRS.every((_, i) => (a[i] + b[i] + c[i]) % 3 === 0);

// Attributes where the three values are neither all equal nor all different.
export const failingAttrs = (a: Card, b: Card, c: Card): Attr[] => ATTRS.filter((_, i) => (a[i] + b[i] + c[i]) % 3 !== 0);

export function explain(a: Card, b: Card, c: Card): string {
  if (sameCard(a, b) || sameCard(b, c) || sameCard(a, c)) return 'Not a set: the same card is used twice.';
  const bad = failingAttrs(a, b, c);
  if (!bad.length) return 'Set: every attribute is all the same or all different.';
  const part = (attr: Attr) => `${attr} (${[a, b, c].map((x) => VALUES[attr][x[ATTRS.indexOf(attr)]]).join(', ')})`;
  return `Not a set: ${bad.map(part).join('; ')} ${bad.length > 1 ? 'are' : 'is'} two alike and one different.`;
}

// Every set among `cards`, as index triples i < j < k. Looks up each pair's completing card: O(n^2).
// Repeated cards: each copy is its own index, and two identical cards never make a set.
export function findSets(cards: readonly Card[]): Triple[] {
  const at = new Map<number, number[]>();
  cards.forEach((c, i) => at.set(cardId(c), [...(at.get(cardId(c)) ?? []), i]));
  const found: Triple[] = [];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      if (sameCard(cards[i], cards[j])) continue;
      for (const k of at.get(cardId(third(cards[i], cards[j]))) ?? []) if (k > j) found.push([i, j, k]);
    }
  }
  return found;
}

export function describe(c: Card): string {
  const [n, shape, shading, colour] = c;
  return `${n + 1} ${VALUES.colour[colour]} ${VALUES.shading[shading]} ${VALUES.shape[shape]}${n ? 's' : ''}`;
}
