import { useEffect, useRef, useState, type ReactNode } from 'react';

const load = (k: string, d: number) => {
  try {
    const v = parseFloat(localStorage.getItem(k) ?? '');
    return Number.isFinite(v) ? v : d;
  } catch {
    return d;
  }
};

/** Two panes with a draggable divider (side by side when wide, stacked on narrow screens). */
export default function SplitPane({ left, right, storageKey, initial = 0.42 }: { left: ReactNode; right: ReactNode; storageKey: string; initial?: number }) {
  const [ratio, setRatio] = useState(() => load(storageKey, initial));
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(ratio));
    } catch {
      /* storage unavailable */
    }
  }, [ratio, storageKey]);

  return (
    <div className="split" ref={ref} style={{ ['--split' as string]: `${ratio * 100}%` }}>
      <div className="split-a">{left}</div>
      <div
        className="split-handle"
        role="separator"
        aria-orientation="vertical"
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as Element).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragging.current || !ref.current) return;
          const r = ref.current.getBoundingClientRect();
          setRatio(Math.min(0.75, Math.max(0.22, (e.clientX - r.left) / r.width)));
        }}
        onPointerUp={() => (dragging.current = false)}
        onDoubleClick={() => setRatio(initial)}
      />
      <div className="split-b">{right}</div>
    </div>
  );
}
