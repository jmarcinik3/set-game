import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Desktop "Take photo": a webcam preview in a dialog (phones use the file input's `capture` instead).
// `onShot` gets the frame as a PNG file; the stream stops when the dialog closes.
export function Webcam({ onShot, onClose }: { onShot: (f: File) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const shoot = useRef<HTMLButtonElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null;
    let live = true;
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } })
      .then((s) => {
        if (!live) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
        shoot.current?.focus();
      })
      .catch(() => setErr('No camera found, or camera access was blocked.'));
    return () => {
      live = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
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
        role="dialog"
        aria-modal="true"
        aria-label="Take photo"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        {err ? <p>{err}</p> : <video ref={video} autoPlay playsInline muted />}
        <div className="palette">
          <button ref={shoot} type="button" onClick={take} disabled={!!err}>
            Take photo
          </button>
          <button type="button" onClick={onClose} autoFocus={!!err}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
