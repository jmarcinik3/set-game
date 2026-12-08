import { outlines } from './outline.ts';
import { readQuad } from './photo.ts';
// Streams the read: the outlines first, then each card as it is read (same output as detectCards).
self.onmessage = (e: MessageEvent<ImageData>) => {
  const quads = outlines(e.data);
  postMessage({ quads });
  quads.forEach((quad, i) => postMessage({ i, d: readQuad(e.data, quad) }));
  postMessage({ done: true });
};
