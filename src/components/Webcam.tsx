import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Desktop "Take photo": a webcam preview in a dialog (phones use the file input's `capture` instead).
// `onShot` gets the frame as a PNG file; the stream stops when the dialog closes.
export function Webcam({ onShot, onClose }: { onShot: (f: File) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const shoot = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState('');
  const [ready, setReady] = useState(false); // the first frame has arrived
  const [back] = useState(() => document.activeElement as HTMLElement | null); // before any autoFocus inside
  // the page behind is inert while the dialog is open; focus returns to what opened it
  useEffect(() => {
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    box.current?.focus(); // the dialog, not Cancel: an Enter pressed right away does not close it
    return () => {
      root?.removeAttribute('inert');
      back?.focus();
    };
  }, [back]);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let live = true;
    Promise.resolve() // no mediaDevices (not https): rejects into the error message
      .then(() => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } }))
      .then((s) => {
        if (!live) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setErr('No camera, or access is blocked. Use Upload image instead.'));
    return () => {
      live = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  useEffect(() => {
    if (ready) shoot.current?.focus();
  }, [ready]);
  const take = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    c.toBlob((b) => b && onShot(new File([b], 'camera.png', { type: 'image/png' })));
  };
  return createPortal(
    <div className="webcam-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="webcam"
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Take photo"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        {err ? <p>{err}</p> : <video ref={video} autoPlay playsInline muted onLoadedData={() => setReady(true)} />}
        {!err && !ready && <p className="hint">Starting camera… Allow access if asked.</p>}
        <div className="palette">
          <button ref={shoot} type="button" onClick={take} disabled={!!err || !ready}>
            Take photo
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
