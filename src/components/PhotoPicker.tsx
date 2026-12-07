import { useRef, useState, type FocusEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { SetCard } from './CardSvg.tsx';
import { FilterRows } from './Selection.tsx';
import { detectCards, detectedIds, type Detected } from '../logic/photo.ts';
import { ATTRS, cardId, describe, VALUES, type Card } from '../logic/set.ts';

const MAX = 1600; // longest side the photo is scaled to before detection
const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const ORDER = [3, 0, 1, 2]; // colour, number, shape, shading: same rows as the filter panel
const LABEL = ['Number', 'Shape', 'Shading', 'Color'];
const NO_ROW = { inc: [] as number[], exc: [] as number[], not: false, rel: null };
const NO_MATCH = ATTRS.map(() => [null, null, null]);

type Found = Detected & { fixed?: boolean }; // fixed: corrected by the user
type Draft = (number | null)[];

const level = (c: number) => (c >= 0.9 ? 'ok' : c >= 0.7 ? 'warn' : 'error');
const WORD = { ok: 'High', warn: 'Medium', error: 'Low' };
const rating = (c: number) => WORD[level(c)];

// Take or upload a photo of the table; detected cards replace the picked cards. Tap an outline to correct it.
// `onFix(from, to)`: a saved correction; `from` is the card id to drop (null when nothing should be dropped).
export default function PhotoPicker({ onCards, onFix }: { onCards: (ids: number[]) => void; onFix: (from: number | null, to: number) => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [shot, setShot] = useState<{ url: string; w: number; h: number; found: Found[] } | null>(null);
  const [msg, setMsg] = useState('');
  const [tip, setTip] = useState<{ d: Found; x: number; y: number } | null>(null); // detection under the pointer
  // Correction panel: the outline being fixed and the unsaved choice. Closing or switching drops the draft.
  const [edit, setEdit] = useState<{ i: number; draft: Draft } | null>(null);

  const showTip = (d: Found) => (e: MouseEvent<SVGPolygonElement> | FocusEvent<SVGPolygonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ d, x: r.right + 8, y: r.top + r.height / 2 });
  };
  const tipProps = (d: Found) => ({ onMouseEnter: showTip(d), onFocus: showTip(d), onMouseLeave: () => setTip(null), onBlur: () => setTip(null) });

  const open = (i: number) => {
    setEdit({ i, draft: shot!.found[i].card ? [...shot!.found[i].card!] : [null, null, null, null] });
    setTip(null);
    requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.current?.querySelector('button'))?.focus());
  };
  const close = () => setEdit(null);
  const save = () => {
    if (!shot || !edit || edit.draft.includes(null)) return;
    const to = edit.draft as unknown as Card;
    const old = shot.found[edit.i].card;
    const found = shot.found.map((d, i) => (i === edit.i ? { ...d, card: to, conf: null, fixed: true } : d));
    // drop the old card only when no other outline still reads it
    const keep = old && found.some((d) => d.card && cardId(d.card) === cardId(old));
    setShot({ ...shot, found });
    onFix(old && !keep ? cardId(old) : null, cardId(to));
    setEdit(null);
  };

  async function read(file: File | undefined) {
    if (!file) return;
    setMsg('Reading photo…');
    setEdit(null);
    try {
      const bmp = await createImageBitmap(file); // applies EXIF orientation
      const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * k);
      canvas.height = Math.round(bmp.height * k);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const found = detectCards(ctx.getImageData(0, 0, canvas.width, canvas.height));
      const ids = detectedIds(found);
      const unread = found.filter((d) => !d.card).length;
      setShot({ url: canvas.toDataURL('image/jpeg', 0.8), w: canvas.width, h: canvas.height, found });
      setMsg(
        `Detected ${found.length} ${found.length === 1 ? 'card' : 'cards'}` +
          (unread ? `, ${unread} unreadable (red)` : '') +
          (ids.length < found.length - unread ? `, ${found.length - unread - ids.length} duplicate` : '') +
          '. Tap an outline to check or fix a card.',
      );
      onCards(ids);
    } catch {
      setMsg('Could not read that image.');
    }
  }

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
    ) : (
      d.card &&
      d.conf && (
        <dl className="conf">
          {ORDER.map((a) => (
            <div key={a}>
              <dt>{VALUES[ATTRS[a]][d.card![a]]}</dt>
              <dd className={level(d.conf![a])}>{rating(d.conf![a])}</dd>
            </div>
          ))}
        </dl>
      )
    );

  const cur = edit && shot ? shot.found[edit.i] : null;
  const changed = !!edit && !!cur && (!cur.card || edit.draft.some((v, a) => v !== cur.card![a]));
  const complete = !!edit && !edit.draft.includes(null);

  return (
    <div className="photo" data-tour="photo">
      <div className="palette">
        {phone && (
          <button type="button" onClick={() => camera.current?.click()}>
            Take photo
          </button>
        )}
        <button type="button" onClick={() => upload.current?.click()}>
          Upload image
        </button>
        <button type="button" onClick={() => void fetch('./example.png').then((r) => r.blob()).then((b) => read(new File([b], 'example.png', { type: b.type })))}>
          Try example photo
        </button>
      </div>
      {input(camera, true, 'Take photo')}
      {input(upload, false, 'Upload image')}
      <p className="hint">Photos are read on this device; no image is uploaded.</p>
      {msg && (
        <p className="photo-status" role="status">
          {msg}
        </p>
      )}
      {shot && (
        <div className="shot">
          <img src={shot.url} alt="Your photo with detected cards outlined" />
          <svg viewBox={`0 0 ${shot.w} ${shot.h}`} className="edit">
            {shot.found.map((d, i) => (
              <polygon
                key={i}
                points={d.quad.join(' ')}
                className={`${d.card ? 'ok' : 'bad'}${d.fixed ? ' fixed' : ''}${edit?.i === i ? ' editing' : ''}`}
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
          }}
        >
          <div className="filter-head">
            <h3>{cur.card ? `Check: ${describe(cur.card)}` : 'Unreadable card: choose its attributes'}</h3>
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
            {complete && <SetCard card={edit.draft as unknown as Card} width={48} />}
            <div className="palette">
              <button type="button" onClick={save} disabled={!complete || !changed}>
                Save
              </button>
              <button type="button" onClick={close}>
                Cancel
              </button>
            </div>
            {!complete && <small>Choose a value in every row to save.</small>}
          </div>
        </div>
      )}
    </div>
  );
}
