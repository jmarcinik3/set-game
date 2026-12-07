import { useEffect, useMemo, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Webcam } from './Webcam.tsx';
import { SetCard } from './CardSvg.tsx';
import { FilterRows } from './Selection.tsx';
import { detectAt, detectCards, detectedIds, warp, type Detected, type Img } from '../logic/photo.ts';
import { ATTRS, cardId, describe, VALUES, type Card } from '../logic/set.ts';

const MAX = 1600; // longest side the photo is scaled to before detection
const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const webcam = !phone && !!navigator.mediaDevices?.getUserMedia; // desktop: take the photo with the webcam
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

// `lit`: card ids of the hovered set (their outlines light up); `tray`: the picked cards, shown in the Cards view.
// The photo as read: kept by the parent in the undo history with the picks. `pixels` feed the correction panel's crop.
export type Shot = { url: string; w: number; h: number; found: Found[]; pixels: ImageData };
// `onCards`: a new photo was read; `onShot`: the photo changed (checked / corrected), picks unchanged.
export default function PhotoPicker({ shot, onCards, onFix, onShot, lit, tray, count, picked, onAdd, tools }: { shot: Shot | null; onCards: (ids: number[], shot: Shot) => void; onFix: (from: number | null, to: number, shot: Shot) => void; onShot: (shot: Shot | null) => void; lit: number[]; tray: ReactNode; count: number; picked: ReadonlySet<number>; onAdd: (id: number) => void; tools?: ReactNode }) {
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState('');
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  const [tip, setTip] = useState<{ d: Found; x: number; y: number } | null>(null); // detection under the pointer
  // Correction panel: the outline being fixed and the unsaved choice. Closing or switching drops the draft.
  const [edit, setEdit] = useState<{ i: number; draft: Draft } | null>(null);
  const [view, setView] = useState<'photo' | 'cards'>('photo');
  const [drag, setDrag] = useState(false);
  const [cam, setCam] = useState(false); // desktop webcam dialog
  // Undo / redo can swap the photo: drop a panel or tooltip that belongs to another one.
  useEffect(() => {
    setEdit(null);
    setTip(null);
    if (!shot) setView('photo'); // cleared: back to the drop zone
  }, [shot?.url]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the photo is swapped
  // Paste an image anywhere on the page (not while typing).
  const readRef = useRef<(f: File | undefined) => Promise<void>>(async () => {});
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.target instanceof Element && e.target.closest('input, textarea')) return;
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) void readRef.current(f);
    };
    // The tour shows the example photo (App dispatches `set-example` when the tour opens).
    const onExample = () =>
      void fetch('./example.png')
        .then((r) => r.blob())
        .then((b) => readRef.current(new File([b], 'example.png', { type: b.type })));
    addEventListener('paste', onPaste);
    addEventListener('set-example', onExample);
    return () => {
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
    setEdit({ i, draft: found[i].card ? [...found[i].card!] : [null, null, null, null] });
    setTip(null);
    requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.current?.querySelector('button'))?.focus());
  };
  const close = () => setEdit(null);
  // A tap on the photo outside every outline: look for a missed card there, add it and open it for checking.
  const findAt = (e: MouseEvent<SVGSVGElement>) => {
    if (!shot || (e.target as Element).closest('[role="button"]')) return;
    const m = e.currentTarget.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const d = detectAt(shot.pixels, p.x, p.y, shot.found.map((f) => f.quad));
    if (!d) { setToast('No card found there. Tap the middle of the card.'); return; }
    setToast('');
    const found = [...shot.found, d], next = { ...shot, found };
    const id = d.card && cardId(d.card);
    if (id !== null && !picked.has(id)) onFix(null, id, next);
    else onShot(next);
    open(found.length - 1, found);
  };
  // Previous/next card for the panel (`dir` -1 or 1, wraps); only through unchecked cards (and the open one).
  const steps = (found: Found[], i: number) => readingOrder(found).filter((j) => j === i || toCheck(found[j]));
  const step = (dir: number, found = shot!.found, from = edit!.i) => {
    const list = steps(found, from);
    open(list[(list.indexOf(from) + dir + list.length) % list.length], found);
  };
  // After Save or Card is correct: the next card, looping round; closes once every card is checked or corrected.
  const done = (found: Found[], from: number) => {
    if (found.every((d) => d.checked || d.fixed)) setEdit(null);
    else step(1, found, from);
  };
  const save = () => {
    if (!shot || !edit || edit.draft.includes(null)) return;
    const to = edit.draft as unknown as Card;
    const old = shot.found[edit.i].card;
    const found = shot.found.map((d, i) => (i === edit.i ? { ...d, card: to, conf: null, fixed: true } : d));
    // drop the old card only when no other outline still reads it
    const keep = old && found.some((d) => d.card && cardId(d.card) === cardId(old));
    onFix(old && !keep ? cardId(old) : null, cardId(to), { ...shot, found });
    done(found, edit.i);
  };

  // The read is right: keep the card, mark the outline as checked (no longer unsure).
  const confirm = () => {
    if (!shot || !edit) return;
    const found = shot.found.map((d, i) => (i === edit.i ? { ...d, checked: true } : d));
    onShot({ ...shot, found });
    done(found, edit.i);
  };

  async function read(file: File | undefined) {
    if (!file) return;
    setMsg('Reading photo…');
    setEdit(null);
    setView('photo');
    try {
      const bmp = await createImageBitmap(file); // applies EXIF orientation
      const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * k);
      canvas.height = Math.round(bmp.height * k);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = detectCards(pixels);
      const ids = detectedIds(found);
      setMsg('');
      onCards(ids, { url: canvas.toDataURL('image/jpeg', 0.8), w: canvas.width, h: canvas.height, found, pixels });
    } catch {
      setMsg('Could not read that image.');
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

  // Confidence per attribute, in the filter rows' order.
  const confList = (d: Found) =>
    d.fixed ? (
      <small>Corrected by you</small>
    ) : d.checked ? (
      <small>Checked by you</small>
    ) : (
      d.card &&
      d.conf && (
        <dl className="conf">
          {[0, 3, 2, 1].map((a) => ( // number, colour, shading, shape
            <div key={a}>
              <dt>{VALUES[ATTRS[a]][d.card![a]]}</dt>
              <dd className={level(d.conf![a])}>{rating(d.conf![a])}</dd>
            </div>
          ))}
        </dl>
      )
    );

  const cur = edit && shot ? shot.found[edit.i] : null;
  const cls = (d: Found, i: number) => `${d.card ? 'ok' : 'bad'}${d.fixed ? ' fixed' : ''}${d.checked ? ' checked' : ''}${!d.card || !picked.has(cardId(d.card)) ? ' unpicked' : ''}${unsure(d) ? ' unsure' : ''}${d.card && lit.includes(cardId(d.card)) ? ' lit' : ''}${edit?.i === i ? ' editing' : ''}`; // outline state classes
  // Previous / position / next arrows in the header. Unsaved edits are dropped, as on Cancel.
  const pager = () => {
    if (!edit || !shot) return null;
    const list = steps(shot.found, edit.i);
    if (list.length < 2) return null; // no other card to check
    const pos = `${list.indexOf(edit.i) + 1} / ${list.length} to check`;
    return (
      <div className="fix-pager head" role="group" aria-label="Go to another card">
        <button type="button" aria-label="Previous card" title="Previous card" onClick={() => step(-1)}>
          ‹
        </button>
        <span aria-live="polite" style={{ minWidth: `${2 * String(list.length).length + 3}ch` }}>{pos}</span>
        <button type="button" aria-label="Next card" title="Next card" onClick={() => step(1)}>
          ›
        </button>
      </div>
    );
  };
  // The card as the detector saw it: cut from the photo and straightened (see `warp`).
  const crop = useMemo(() => (cur && shot ? toUrl(warp(shot.pixels, cur.quad)) : ''), [cur, shot]);
  const changed = !!edit && !!cur && (!cur.card || edit.draft.some((v, a) => v !== cur.card![a]));
  const complete = !!edit && !edit.draft.includes(null);

  const pickButtons = (
    <>
      {(phone || webcam) && (
        <button type="button" onClick={() => (phone ? camera.current?.click() : setCam(true))}>
          Take photo
        </button>
      )}
      <button type="button" onClick={() => upload.current?.click()}>
        Upload image
      </button>
    </>
  );

  // Detection summary: counts, and a button to the least sure read (lowest confidence first).
  const found = shot?.found ?? [];
  const unread = found.filter((d) => !d.card).length;
  const doubt = found
    .map((d, i) => [d, i] as const)
    .filter(([d]) => unsure(d))
    .sort(([a], [b]) => Math.min(...a.conf!) - Math.min(...b.conf!));
  const dup = found.length - unread - new Set(found.filter((d) => d.card).map((d) => cardId(d.card!))).size;
  const summary = shot && (
    <p className="photo-summary">
      {unread > 0 && <span className="error">{unread} unreadable</span>}
      {dup > 0 && <span>{dup} duplicate</span>}
      {doubt.length > 0 && (
        <button
          type="button"
          className="chip-btn warn"
          title="Check the least sure card"
          onClick={() => {
            setView('photo');
            open(doubt[0][1]);
          }}
        >
          {doubt.length} unsure
        </button>
      )}
    </p>
  );

  return (
    <div className="photo" data-tour="photo">
      {input(camera, true, 'Take photo')}
      {input(upload, false, 'Upload image')}
      {!shot && tools && <div className="photo-tools">{tools}</div>}
      {!shot ? (
        <div
          className={`dropzone${drag ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void read([...e.dataTransfer.files].find((f) => f.type.startsWith('image/')));
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="drop-icon">
            <path d="M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7" />
          </svg>
          <p>{phone ? 'Take a photo of the table' : 'Drop or paste a photo'}</p>
          <div className="palette">{pickButtons}</div>
          <small className="hint">Photos are read on this device; no image is uploaded.</small>
        </div>
      ) : (
        <div className="view-head">
          <div className="segmented" role="group" aria-label="Show">
            <button type="button" aria-pressed={view === 'photo'} onClick={() => setView('photo')}>
              Photo
            </button>
            <button type="button" aria-pressed={view === 'cards'} onClick={() => setView('cards')}>
              Cards ({count})
            </button>
          </div>
          {tools && <div className="photo-tools">{tools}</div>}
          {summary}
        </div>
      )}
      {msg && (
        <p className="photo-status" role="status">
          {msg}
        </p>
      )}
      {(!shot || view === 'cards') && count > 0 && tray}
      {shot && view === 'photo' && (
        <div className="shot">
          <img src={shot.url} alt="Your photo with detected cards outlined" />
          <svg viewBox={`0 0 ${shot.w} ${shot.h}`} className="edit" onClick={findAt}>
            {/* thin black edge outside each outline: a wider black copy, its inner half masked off by the card areas */}
            <mask id="set-photo-edge" maskUnits="userSpaceOnUse" x={0} y={0} width={shot.w} height={shot.h}>
              <rect width={shot.w} height={shot.h} fill="#fff" />
              {shot.found.map((d, i) => (
                <polygon key={i} points={d.quad.join(' ')} style={{ fill: '#000', stroke: 'none' }} /* inline: the .shot polygon rules set fill: none */ />
              ))}
            </mask>
            <g className="edge" mask="url(#set-photo-edge)" aria-hidden="true">
              {shot.found.map((d, i) => (
                <polygon key={i} points={d.quad.join(' ')} className={cls(d, i)} />
              ))}
            </g>
            {shot.found.map((d, i) => (
              <polygon
                key={i}
                points={d.quad.join(' ')}
                className={cls(d, i)}
                tabIndex={0}
                role="button"
                aria-label={`Check or fix ${d.card ? describe(d.card) : 'unreadable card'}`}
                aria-expanded={edit?.i === i}
                {...tipProps(d)}
                onClick={() => open(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    open(i);
                  }
                }}
              />
            ))}
          </svg>
          {tip &&
            createPortal(
              <div className="photo-tip" role="tooltip" style={{ left: Math.min(tip.x, innerWidth - 150), top: Math.max(8, tip.y - 110) }}>
                {tip.d.card ? <SetCard card={tip.d.card} width={80} /> : <span>Unreadable</span>}
                <small>{tip.d.card ? describe(tip.d.card) : 'Tap to set it'}</small>
                {confList(tip.d)}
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
            if (e.key === 'Escape') close();
            if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              step(e.key === 'ArrowLeft' ? -1 : 1);
            }
          }}
        >
          <div className="filter-head">
            {pager()}
            {!cur.card && <h3>Unreadable card: choose its attributes</h3>}
            <button type="button" className="clear-filters" aria-label="Close without saving" title="Close without saving" onClick={close}>
              ✕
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
                <span className="conf-cell edited">edited</span>
              ) : null
            }
          />
          <div className="fix-foot">
            {crop && <img className="fix-crop" src={crop} width={48} alt="The card in the photo, straightened" />}
            {complete && <SetCard card={edit.draft as unknown as Card} width={48} small />}
            <div className="iconbar" role="toolbar" aria-label="Save or discard">
              {/* one check mark: saves your edits, or confirms the card as read when nothing changed */}
              <button
                type="button"
                onClick={changed ? save : confirm}
                disabled={changed ? !complete : !cur.card}
                aria-pressed={!changed && !!cur.checked}
                aria-label={changed ? 'Save' : cur.checked ? 'Checked' : 'Card is correct'}
                title={changed ? (complete ? 'Save your edits' : 'Choose a value in every row to save') : cur.checked ? 'Checked' : 'Card is correct'}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
              </button>
              {(() => {
                const id = complete ? cardId(edit.draft as unknown as Card) : null, have = id !== null && picked.has(id);
                const label = have ? 'Already in your cards' : 'Add to my cards';
                return (
                  <button type="button" disabled={id === null || have} aria-label={label} title={label} onClick={() => id !== null && onAdd(id)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                  </button>
                );
              })()}
              <button type="button" onClick={close} aria-label="Cancel" title="Cancel">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2" /></svg>
              </button>
            </div>
            {!complete && <small>Choose a value in every row to save.</small>}
          </div>
        </div>
      )}
      {toast &&
        createPortal(
          <div className="toast" role="alert">
            {toast}
          </div>,
          document.body,
        )}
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
