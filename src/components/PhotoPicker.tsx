import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Webcam } from './Webcam.tsx';
import { Icon, SetCard } from './CardSvg.tsx';
import { FilterRows } from './Selection.tsx';
import { detectAt, detectedIds, readQuad, warp, type Detected, type Img } from '../logic/photo.ts';
import { findCards } from '../logic/grow.ts';
import type { Pt } from '../logic/geom.ts';
import { ATTRS, cardId, describe, type Card } from '../logic/set.ts';

const READING = 'Reading photo…'; // also dims the old photo meanwhile
const MAX = 1600; // longest side the photo is scaled to before detection
const MAX_BYTES = 50e6; // bigger files take too much memory to decode on a phone
const COARSE = '(pointer: coarse)';
// Touch screen: the camera opens through the file input. Followed live (a tablet can gain or lose its keyboard).
function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia(COARSE).matches);
  useEffect(() => {
    const m = matchMedia(COARSE);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}
// Detection in a worker, so the page stays responsive; inline when workers are unavailable.
// It streams: `onQuads` gets the outlines, `onCard` each card as it is read, in order; the promise ends with all of them.
type Stream = { onQuads: (q: Pt[][]) => void; onCard: (i: number, d: Detected) => void };
const inline = async (pixels: ImageData, s: Stream) => {
  const quads = findCards(pixels);
  s.onQuads(quads);
  const out: Detected[] = [];
  for (const [i, quad] of quads.entries()) {
    await new Promise((r) => setTimeout(r)); // let each card paint
    s.onCard(i, (out[i] = readQuad(pixels, quad)));
  }
  return out;
};
const detect = (pixels: ImageData, s: Stream) =>
  new Promise<Detected[]>((done, fail) => {
    let w: Worker;
    try {
      w = new Worker(new URL('../logic/detect.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      return inline(pixels, s).then(done, fail);
    }
    const out: Detected[] = [];
    let started = false; // a worker that fails before its first message falls back to inline
    const end = () => {
      clearTimeout(stop);
      w.terminate();
    };
    const stop = setTimeout(() => {
      end();
      fail(new Error('timeout'));
    }, 60000);
    w.onmessage = (e: MessageEvent<{ quads?: Pt[][]; i?: number; d?: Detected; done?: true }>) => {
      started = true;
      const m = e.data;
      if (m.quads) s.onQuads(m.quads);
      else if (m.d && m.i !== undefined) s.onCard(m.i, (out[m.i] = m.d));
      else if (m.done) {
        end();
        done(out);
      }
    };
    w.onerror = () => {
      end();
      if (started) fail(new Error('worker failed'));
      else inline(pixels, s).then(done, fail);
    };
    w.postMessage(pixels); // copied: the page keeps its pixels for the correction panel
  });
const ORDER = [3, 0, 1, 2]; // colour, number, shape, shading: same rows as the filter panel
const LABEL = ['Number', 'Shape', 'Shading', 'Color'];
const NO_ROW = { inc: [] as number[], exc: [] as number[], not: false, rel: null };
const NO_MATCH = ATTRS.map(() => [null, null, null]);

type Found = Detected & { fixed?: boolean; checked?: boolean }; // fixed: corrected by the user; checked: confirmed as read
type Draft = (number | null)[];

const level = (c: number) => (c >= 0.9 ? 'ok' : c >= 0.7 ? 'warn' : 'error');
const WORD = { ok: 'High', warn: 'Medium', error: 'Low' };
const rating = (c: number) => WORD[level(c)];

// Take or upload a photo of the table; detected cards replace the picked cards. Tap an outline to correct it.
// `onFix(from, to)`: a saved correction; `from` is the card id to drop (null when nothing should be dropped).
// Medium or low confidence in some attribute, and not corrected by the user.
const unsure = (d: Found) => !d.fixed && !d.checked && !!d.conf && Math.min(...d.conf) < 0.9;

// Outlines in reading order: rows top to bottom (a row = centres within half a card height), left to right in a row.
function readingOrder(found: Found[]) {
  const c = found.map((d) => [d.quad.reduce((a, q) => a + q[0], 0) / 4, d.quad.reduce((a, q) => a + q[1], 0) / 4]);
  const hs = found.map((d) => Math.hypot(d.quad[3][0] - d.quad[0][0], d.quad[3][1] - d.quad[0][1])).sort((a, b) => a - b);
  const band = (hs[hs.length >> 1] || 1) / 2;
  const byY = found.map((_, i) => i).sort((a, b) => c[a][1] - c[b][1]);
  const rows: number[][] = [];
  for (const i of byY) {
    const row = rows[rows.length - 1];
    if (row && c[i][1] - c[row[0]][1] < band) row.push(i);
    else rows.push([i]);
  }
  return rows.flatMap((r) => r.sort((a, b) => c[a][0] - c[b][0]));
}
// Cards not yet checked or corrected: the only ones prev/next step through.
const toCheck = (d: Found) => !d.checked && !d.fixed;

// `tools`: Undo / Redo / Clear all, in the head row. `lit`: card ids of the hovered set (their outlines light up); `tray`: the picked cards, shown under the photo.
// The photo as read: kept by the parent in the undo history with the picks. `pixels` feed the correction panel's crop.
export type Shot = { url: string; w: number; h: number; found: Found[]; pixels: ImageData; example?: boolean }; // example: loaded by the tour
// `onCards`: a new photo was read; `onShot`: the photo changed (checked / corrected), picks unchanged;
// `onRemove(from)`: an outline was dropped as not a card, `from` the card id to drop (or null).
// `epoch`: bumped by the parent on Clear all / undo / redo; a photo still being read is then dropped.
export default function PhotoPicker({ shot, epoch, onCards, onFix, onShot, onRemove, onToast, tools, lit, tray, count, picked, onOpen, trash }: { shot: Shot | null; epoch: number; onCards: (ids: number[], shot: Shot) => void; onFix: (from: number | null, to: number, shot: Shot) => void; onShot: (shot: Shot | null) => void; onRemove: (from: number | null, shot: Shot) => void; onToast: (text: string, undo?: boolean) => void; tools: ReactNode; lit: number[]; tray: ReactNode; count: number; picked: ReadonlySet<number>; onOpen?: () => void; trash?: ReactNode }) {
  const phone = usePhone();
  const webcam = !phone && !!navigator.mediaDevices?.getUserMedia; // desktop: take the photo with the webcam
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState('');
  // The photo being read, shown at once; outlines and cards fill in as they are read. Locked until the read ends.
  const [pending, setPending] = useState<{ url: string; w: number; h: number; found: (Found & { wait?: boolean })[] } | null>(null); // wait: outlined, not read yet
  const [tip, setTip] = useState<{ d: Found; x: number; y: number } | null>(null); // detection under the pointer
  // Correction panel: the outline being fixed and the unsaved choice. Closing or switching drops the draft.
  const [edit, setEdit] = useState<{ i: number; draft: Draft } | null>(null);
  const [drag, setDrag] = useState(false);
  const [cam, setCam] = useState(false); // desktop webcam dialog
  // Undo / redo / Clear all swap the photo or its reads: drop a panel or tooltip that belongs to another one.
  // The shots this component hands up itself (a save, a check) keep the panel, which has moved to the next card.
  const mine = useRef<Shot | null>(null);
  const seq = useRef(0); // only the latest photo counts when several are read at once
  const cards = useRef(onCards); // a read finishes later: hand its cards to the latest picks, not those at its start
  cards.current = onCards;
  const up = (s: Shot) => (mine.current = s);
  useEffect(() => {
    if (shot === mine.current) return void (mine.current = null); // consumed: a later redo to this same shot is a swap
    setEdit(null);
    setTip(null);
  }, [shot]);
  useEffect(() => {
    if (!tip) return;
    const off = () => setTip(null); // the outline moved away under a fixed tooltip
    addEventListener('scroll', off, { capture: true, passive: true });
    return () => removeEventListener('scroll', off, { capture: true });
  }, [tip]);
  useEffect(() => {
    seq.current++;
    setMsg('');
    setPending(null);
  }, [epoch]);
  // Paste an image anywhere on the page (not while typing).
  const readRef = useRef<(f: File | undefined, example?: boolean) => Promise<void>>(async () => {});
  const hasTable = useRef(false); // a photo or picked cards: the tour then keeps them instead of loading the example
  hasTable.current = !!shot || !!pending || count > 0; // a photo being read counts too: the tour must not replace it
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target instanceof Element && e.target.closest('input, textarea')) || document.querySelector('[aria-modal="true"]')) return;
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) void readRef.current(f);
    };
    // The tour shows the example photo (App dispatches `set-example` when the tour opens).
    const onExample = () =>
      !hasTable.current &&
      void fetch('./example.png')
        .then((r) => r.blob())
        .then((b) => readRef.current(new File([b], 'example.png', { type: b.type }), true));
    // a photo dropped anywhere is read (the drop zone handles its own drops); without this the browser opens the file and the picks are lost
    const onDragOver = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && e.preventDefault();
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
      if (document.querySelector('[aria-modal="true"]')) return e.preventDefault(); // not behind the tour or webcam
      e.preventDefault();
      void readRef.current([...e.dataTransfer.files].find((f) => f.type.startsWith('image/')));
    };
    addEventListener('paste', onPaste);
    addEventListener('set-example', onExample);
    addEventListener('dragover', onDragOver);
    addEventListener('drop', onDrop);
    return () => {
      removeEventListener('dragover', onDragOver);
      removeEventListener('drop', onDrop);
      removeEventListener('paste', onPaste);
      removeEventListener('set-example', onExample);
    };
  }, []);

  const showTip = (d: Found) => (e: MouseEvent<SVGPolygonElement> | FocusEvent<SVGPolygonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ d, x: r.right + 8, y: r.top + r.height / 2 });
  };
  const tipProps = (d: Found) => ({ onMouseEnter: showTip(d), onFocus: showTip(d), onMouseLeave: () => setTip(null), onBlur: () => setTip(null) });

  const open = (i: number, found = shot!.found) => {
    onOpen?.(); // a set shown in the photo gives way to the card being corrected
    setEdit({ i, draft: found[i].card ? [...found[i].card!] : [null, null, null, null] });
    setTip(null);
    requestAnimationFrame(() => {
      (panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.current?.querySelector('button'))?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  };
  // closing the panel puts focus back on the outline it was opened from
  const outlines = useRef<SVGSVGElement>(null);
  const close = () => {
    const i = edit?.i;
    setEdit(null);
    if (i !== undefined) requestAnimationFrame(() => outlines.current?.querySelectorAll<SVGPolygonElement>(':scope > polygon')[i]?.focus());
  };
  // A tap on the photo outside every outline: look for a missed card there, add it and open it for checking.
  const findAt = (e: MouseEvent<SVGSVGElement>) => {
    if (!shot || (e.target as Element).closest('[role="button"]')) return;
    const m = e.currentTarget.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const d = detectAt(shot.pixels, p.x, p.y, shot.found.map((f) => f.quad));
    if (!d) return onToast('No card there. Tap the middle of a card.');
    const found = [...shot.found, d], next = up({ ...shot, found });
    const id = d.card && cardId(d.card);
    if (id !== null && !picked.has(id)) {
      onFix(null, id, next);
      onToast(`Added ${describe(d.card!)}.`, true);
    } else onShot(next);
    open(found.length - 1, found);
  };
  // Previous/next card for the panel (`dir` -1 or 1, wraps): every card in reading order; the panel stays open until its X.
  const steps = (found: Found[], _i: number) => readingOrder(found);
  const step = (dir: number, found = shot!.found, from = edit!.i) => {
    const list = steps(found, from);
    if (list.length < 2) return; // no other card: keep the draft
    open(list[(list.indexOf(from) + dir + list.length) % list.length], found);
  };
  // After Save or Correct: the next card, looping round (back through all cards once each is checked).
  const done = (found: Found[], from: number) => step(1, found, from);
  const save = () => {
    if (!shot || !edit || edit.draft.includes(null)) return;
    const to = edit.draft as unknown as Card;
    const old = shot.found[edit.i].card;
    const found = shot.found.map((d, i) => (i === edit.i ? { ...d, card: to, conf: null, fixed: true } : d));
    // drop the old card only when no other outline still reads it
    const keep = old && found.some((d) => d.card && cardId(d.card) === cardId(old));
    onFix(old && !keep ? cardId(old) : null, cardId(to), up({ ...shot, found }));
    done(found, edit.i);
  };
  // Not a card (glare, a box, a hand): drop the outline, and its card unless another outline reads it.
  const remove = () => {
    if (!shot || !edit) return;
    const old = shot.found[edit.i].card;
    const found = shot.found.filter((_, i) => i !== edit.i);
    const keep = old && found.some((d) => d.card && cardId(d.card) === cardId(old));
    onRemove(old && !keep ? cardId(old) : null, up({ ...shot, found }));
    onToast('Outline removed.', true);
    // the next card to check after this one in reading order; indices after the removed one shift down
    const list = steps(shot.found, edit.i), at = list[(list.indexOf(edit.i) + 1) % list.length];
    if (at !== edit.i) return open(at > edit.i ? at - 1 : at, found);
    const i = Math.min(edit.i, found.length - 1);
    setEdit(null);
    // the nearest outline, or with none left the new photo buttons
    requestAnimationFrame(() => (outlines.current?.querySelectorAll<SVGPolygonElement>(':scope > polygon')[i] ?? document.querySelector<HTMLElement>('.photo-tools button'))?.focus());
  };

  // The read is right: keep the card (adding it when it is not in your cards), mark the outline as checked.
  const confirm = () => {
    if (!shot || !edit) return;
    const card = shot.found[edit.i].card;
    if (shot.found[edit.i].checked && (!card || picked.has(cardId(card)))) return done(shot.found, edit.i); // already checked: just the next card
    const found = shot.found.map((d, i) => (i === edit.i ? { ...d, checked: true } : d));
    const next = up({ ...shot, found });
    if (card && !picked.has(cardId(card))) onFix(null, cardId(card), next);
    else onShot(next);
    done(found, edit.i);
  };

  async function read(file: File | undefined, example = false) {
    const my = ++seq.current; // also drops a read still running when a non-image arrives
    setPending(null);
    if (!file) return setMsg('That is not an image: use a JPG or PNG photo.');
    if (file.size > MAX_BYTES) return setMsg('That image is too large (over 50 MB). Try a smaller photo.');
    setMsg(READING);
    setEdit(null);
    try {
      // let "Reading photo…" paint before detection blocks the page
      await new Promise((r) => setTimeout(r, 30));
      const bmp = await createImageBitmap(file); // applies EXIF orientation
      if (my !== seq.current) return bmp.close();
      const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bmp.width * k)); // a 0-px side would make getImageData throw
      canvas.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff'; // transparent screenshots: white, not black ink
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close(); // the decoded phone photo is large: free it now, not at GC
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', 0.8);
      const { width: w, height: h } = canvas;
      setPending({ url, w, h, found: [] });
      setTip(null);
      const found: Found[] = await detect(pixels, {
        onQuads: (q) => my === seq.current && setPending({ url, w, h, found: q.map((quad) => ({ quad, card: null, conf: null, wait: true })) }),
        onCard: (i, d) => my === seq.current && setPending((p) => p && { ...p, found: p.found.map((f, j) => (j === i ? d : f)) }),
      });
      if (my !== seq.current) return;
      setPending(null);
      // nothing found: keep the photo and cards you had
      if (!found.length) return setMsg('No cards found. Try a closer, brighter photo, or pick by hand.');
      const ids = detectedIds(found);
      setMsg('');
      cards.current(ids, up({ url, w, h, found, pixels, example }));
      if (!example) open(readingOrder(found)[0], found); // check the cards from the first one (not in the tour's example)
    } catch {
      if (my !== seq.current) return;
      setPending(null);
      setMsg('Could not read that image. Try a JPG or PNG photo.');
    }
  }

  readRef.current = read;

  const input = (ref: RefObject<HTMLInputElement | null>, capture: boolean, label: string) => (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      capture={capture ? 'environment' : undefined}
      hidden
      aria-label={label}
      data-photo-input={capture ? 'camera' : 'upload'}
      onChange={(e) => {
        void read(e.target.files?.[0]);
        e.target.value = ''; // let the same file be picked again
      }}
    />
  );

  // One line under the card: who checked it, or which attributes are not a sure read.
  const confLine = (d: Found) => {
    if (d.fixed) return 'Corrected by you';
    if (d.checked) return 'Checked by you';
    if (!d.card || !d.conf) return "Can't read it. Tap to set it.";
    const weak = ORDER.filter((a) => d.conf![a] < 0.9).map((a) => LABEL[a].toLowerCase());
    return weak.length ? `Unsure of ${weak.join(' and ')}` : 'All sure';
  };

  const cur = edit && shot ? shot.found[edit.i] : null;
  const cls = (d: Found & { wait?: boolean }, i: number) => pending ? (d.wait ? 'waiting' : `${d.card ? 'ok' : 'bad'}${unsure(d) ? ' unsure' : ''}`) : `${d.card ? 'ok' : 'bad'}${d.fixed ? ' fixed' : ''}${d.checked ? ' checked' : ''}${!d.card || !picked.has(cardId(d.card)) ? ' unpicked' : ''}${unsure(d) ? ' unsure' : ''}${d.card && lit.includes(cardId(d.card)) ? ' lit' : ''}${edit?.i === i ? ' editing' : ''}`; // outline state classes
  // Previous / position / next arrows in the header. Unsaved edits are dropped, as on Cancel.
  const pager = () => {
    if (!edit || !shot) return null;
    const list = steps(shot.found, edit.i);
    if (list.length < 2) return null; // no other card to check
    const pos = `${list.indexOf(edit.i) + 1} / ${list.length}`;
    return (
      <div className="fix-pager head" role="group" aria-label="Go to another card">
        <button type="button" aria-label="Previous card" title="Previous card" onClick={() => step(-1)}>
          <Icon name="chevron-left" />
        </button>
        <span aria-live="polite" style={{ minWidth: `${2 * String(list.length).length + 3}ch` }}>{pos}</span>
        <button type="button" aria-label="Next card" title="Next card" onClick={() => step(1)}>
          <Icon name="chevron-right" />
        </button>
      </div>
    );
  };
  // The card as the detector saw it: cut from the photo and straightened (see `warp`).
  const crop = useMemo(() => (cur && shot ? toUrl(warp(shot.pixels, cur.quad)) : ''), [cur, shot]);
  const changed = !!edit && !!cur && (!cur.card || edit.draft.some((v, a) => v !== cur.card![a]));
  const complete = !!edit && !edit.draft.includes(null);

  const takePhoto = () => (phone ? camera.current?.click() : setCam(true));
  const canTake = phone || webcam;

  // One chip for the cards worth a look (unreadable, read twice, unsure); it opens the worst first.
  const view = pending ?? shot; // the photo on screen: the one being read, else the last read
  // Turn the photo a quarter to match the layout: portrait under 900px, landscape from 900px.
  const shotBox = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => innerWidth < 900);
  useEffect(() => {
    const mq = matchMedia('(max-width: 899px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const rot = !!view && view.w !== view.h && narrow === view.w > view.h; // a square photo never turns
  const found = shot?.found ?? [];
  const firstRead = (d: Found) => found.findIndex((e) => e.card && cardId(e.card) === cardId(d.card!));
  const worst = found
    .map((d, i) => [d, i, !d.card ? -2 : firstRead(d) < i ? -1 : unsure(d) ? Math.min(...d.conf!) : 1] as const)
    .filter(([d, , k]) => k < 1 && toCheck(d))
    .sort((a, b) => a[2] - b[2]);
  const allDone = found.length > 0 && found.every((d) => !toCheck(d));
  const summary = allDone ? (
    <span className="chip-btn done">All checked</span>
  ) : worst.length > 0 && (
    <button type="button" className={`chip-btn ${worst[0][2] < 0.7 ? 'error' : 'warn'}`} title="Open the least sure card" onClick={() => open(worst[0][1])}>
      {worst.length} to check
    </button>
  );

  return (
    <div className={`photo${msg === READING && !pending ? ' reading' : ''}`} data-tour="photo">
      {input(camera, true, 'Take photo')}
      {input(upload, false, 'Upload image')}
      <div className="view-head">
        {view && !pending && summary}
        <div className="photo-tools">
          {tools}
          {view && (
            <div className="iconbar" role="group" aria-label="New photo">
              {canTake && (
                <button type="button" onClick={takePhoto} aria-label="Take photo" title="Take photo">
                  <Icon name="camera" />
                </button>
              )}
              <button type="button" onClick={() => upload.current?.click()} aria-label="Upload image" title="Upload image">
                <Icon name="upload" />
              </button>
            </div>
          )}
          {view && trash /* removes the photo only: the rightmost icon */}
        </div>
      </div>
      {!view && (
        <div
          className={`dropzone${drag ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void read([...e.dataTransfer.files].find((f) => f.type.startsWith('image/')));
          }}
        >
          <Icon name="camera" className="drop-icon" />
          <p>{phone ? 'Add a photo of your cards' : 'Drop or paste a photo'}</p>
          <div className="palette">
            {canTake && (
              <button type="button" onClick={takePhoto}>
                Take photo
              </button>
            )}
            <button type="button" onClick={() => upload.current?.click()}>
              Upload image
            </button>
          </div>
        </div>
      )}
      {/* always mounted, so each message is announced */}
      <p className="photo-status" role="status">
        {msg}
      </p>
      <div className="shot-row">
      {view && (
        <div className={`shot${pending ? ' busy' : ''}`} aria-busy={!!pending} ref={shotBox} data-rot={rot ? (view.w >= view.h ? 'cw' : 'ccw') : undefined /* a portrait photo shown landscape turns counter-clockwise, so its top is on the left as on a turned phone */} style={{ '--ar': view.w / view.h } as CSSProperties /* width:height, for the size caps in index.css */}>
          <div className="shot-in" /* turned a quarter in CSS when that shows the photo bigger (see `rot`) */>
          <img src={view.url} alt="Your photo with detected cards outlined" />
          <svg ref={outlines} viewBox={`0 0 ${view.w} ${view.h}`} className={pending ? undefined : 'edit'} onClick={pending ? undefined : findAt}>
            {/* thin black edge outside each outline: a wider black copy, its inner half masked off by the card areas */}
            <mask id="set-photo-edge" maskUnits="userSpaceOnUse" x={0} y={0} width={view.w} height={view.h}>
              <rect width={view.w} height={view.h} fill="#fff" />
              {view.found.map((d, i) => (
                <polygon key={i} points={d.quad.join(' ')} style={{ fill: '#000', stroke: 'none' }} /* inline: the .shot polygon rules set fill: none */ />
              ))}
            </mask>
            <g className="edge" mask="url(#set-photo-edge)" aria-hidden="true">
              {view.found.map((d, i) => (
                <polygon key={i} points={d.quad.join(' ')} className={cls(d, i)} />
              ))}
            </g>
            {view.found.map((d, i) => (
              <polygon
                key={i}
                points={d.quad.join(' ')}
                className={cls(d, i)}
                {...(!pending && {
                  tabIndex: 0,
                  role: 'button',
                  'aria-label': `Check or fix ${d.card ? describe(d.card) : 'unreadable card'}${d.fixed ? ', corrected' : d.checked ? ', checked' : d.conf ? `, confidence ${rating(Math.min(...d.conf))}` : ''}`,
                  'aria-expanded': edit?.i === i,
                  ...tipProps(d),
                  onClick: () => open(i),
                  onKeyDown: (e: KeyboardEvent<SVGPolygonElement>) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      open(i);
                    }
                  },
                })}
              />
            ))}
          </svg>
          </div>
          {tip &&
            !phone && // a tap opens the panel at once: no tooltip on touch screens
            createPortal(
              <div className="photo-tip" role="tooltip" style={{ left: Math.min(tip.x, innerWidth - 168), top: Math.max(8, Math.min(tip.y - 70, innerHeight - 150)) }}>
                {tip.d.card && <SetCard card={tip.d.card} width={56} />}
                <small>{confLine(tip.d)}</small>
              </div>,
              document.body,
            )}
        </div>
      )}

      {edit && cur && (
        <div
          className="tool fix-panel"
          ref={panel}
          role="group"
          aria-label="Correct this card"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault(); // the controls panel stays open
              close();
            }
            if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              step(e.key === 'ArrowLeft' ? -1 : 1);
            }
          }}
        >
          <div className="filter-head">
            {pager()}
            {!cur.card && <h3>Can't read this card. Choose its values.</h3>}
            <button type="button" className="clear-filters" aria-label="Close without saving" title="Close without saving" onClick={close}>
              <Icon name="close" />
            </button>
          </div>
          <FilterRows
            order={ORDER}
            verb="Card"
            rows={edit.draft.map((v) => ({ ...NO_ROW, inc: v === null ? [] : [v] }))}
            implied={[null, null, null, null]}
            matched={NO_MATCH}
            // one value per attribute: the newly pressed one wins; pressing the chosen one clears it
            onChange={(rows) => setEdit({ ...edit, draft: rows.map((r, a) => (r.inc.length ? (r.inc.find((v) => v !== edit.draft[a]) ?? r.inc[0]) : null)) })}
            aside={(a) =>
              cur.fixed ? null : cur.card && cur.conf && edit.draft[a] === cur.card[a] ? (
                <span className={`conf-cell ${level(cur.conf[a])}`} title={`Confidence that the ${LABEL[a].toLowerCase()} is read right`}>
                  {rating(cur.conf[a])}
                </span>
              ) : cur.card ? (
                <span className="conf-cell edited">Edited</span>
              ) : null
            }
          />
          <div className="fix-foot">
            {crop && <img className="fix-crop" src={crop} width={48} alt="The card in the photo, straightened" />}
            {complete && <span className="fix-preview"><SetCard card={edit.draft as unknown as Card} width={48} /></span>}
            <div className="palette fix-actions">
              {/* icons: Correct = check, Add / Remove from your cards = plus / minus on a card, Remove from photo = trash */}
              <button type="button" className={cur.checked || cur.fixed ? "primary" : undefined /* purple once this card is checked or corrected */} onClick={changed ? save : confirm} disabled={changed ? !complete : !cur.card} aria-label={changed ? 'Save' : 'Correct'} title={changed ? 'Save' : 'Correct'}>
                <Icon name="check" />
                <span className="fix-label">Correct</span>
              </button>
              {/* the outline's card into or out of your cards; the outline stays (dashed when out) */}
              <button type="button" onClick={() => cur.card && onFix(null, cardId(cur.card), shot!)} disabled={changed || !cur.card || picked.has(cardId(cur.card))} aria-label="Add to your cards" title={changed ? 'Save your edit first' : 'Add to your cards'}>
                <Icon name="card-add" />
                <span className="fix-label">Add</span>
              </button>
              <button type="button" onClick={() => cur.card && onRemove(cardId(cur.card), shot!)} disabled={changed || !cur.card || !picked.has(cardId(cur.card))} aria-label="Remove from your cards" title={changed ? 'Save your edit first' : 'Remove from your cards'}>
                <Icon name="card-remove" />
                <span className="fix-label">Remove</span>
              </button>
              <button type="button" onClick={remove} aria-label="Remove from photo" title="Not a card (glare, a box, a hand): remove this outline from the photo">
                <Icon name="trash" />
                <span className="fix-label">Not a card</span>
              </button>
            </div>
            {changed && !complete && <small className="fix-hint">Choose a value in every row.</small>}
          </div>
        </div>
      )}
      </div>
      {count > 0 && tray}
      {cam && (
        <Webcam
          onClose={() => setCam(false)}
          onShot={(f) => {
            setCam(false);
            void read(f);
          }}
        />
      )}
    </div>
  );
}

function toUrl(img: Img) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c.toDataURL();
}
