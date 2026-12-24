import { findCards } from './grow.ts';
import { rate } from './confidence.ts';
import { CARDS } from './params.ts';
import { readQuad } from './photo.ts';
// Streams the read: the outlines first, then each card as it is read, then all of them rated together (same output as detectCards).
self.onmessage = (e: MessageEvent<ImageData>) => {
  const quads = findCards(e.data, CARDS);
  postMessage({ quads });
  const found = quads.map((quad, i) => {
    const d = readQuad(e.data, quad, CARDS);
    postMessage({ i, d });
    return d;
  });
  postMessage({ done: rate(found, CARDS) });
};
