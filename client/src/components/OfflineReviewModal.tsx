import { useEffect, useRef, useState } from 'react';
import { Clock, WifiOff, X } from 'lucide-react';
import type { CachedAnnotationRecord } from '../lib/offlineCache.js';
import { computeContentRect, normalizedToCanvas } from '../lib/contentRect.js';

interface Props {
  roomName: string;
  annotations: CachedAnnotationRecord[];
  onClose: () => void;
}

function formatTs(sec: number | null): string {
  if (sec === null) return 'Khung hình đã lưu';
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function OfflineReviewModal({ roomName, annotations, onClose }: Props) {
  const [selected, setSelected] = useState<CachedAnnotationRecord | null>(
    annotations[0] ?? null
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgDim, setImgDim] = useState<{ w: number; h: number }>({ w: 480, h: 270 });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas || !selected) return;

    const draw = () => {
      const box = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(box.width * dpr));
      canvas.height = Math.max(1, Math.floor(box.height * dpr));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.width, box.height);
      const rect = computeContentRect(box.width, box.height, imgDim.w, imgDim.h);

      for (const stroke of selected.annotation.strokes) {
        if (stroke.points.length === 0) continue;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = stroke.color;
        ctx.fillStyle = stroke.color;
        ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.38 : 0.95;
        ctx.lineWidth = stroke.tool === 'highlighter' ? 12 : 3.5;

        const pts = stroke.points.map((p) => normalizedToCanvas(p, rect));
        if (stroke.tool === 'rect') {
          const p0 = pts[0];
          const p1 = pts[pts.length - 1];
          ctx.strokeRect(
            Math.min(p0.x, p1.x),
            Math.min(p0.y, p1.y),
            Math.max(2, Math.abs(p1.x - p0.x)),
            Math.max(2, Math.abs(p1.y - p0.y))
          );
          ctx.restore();
          continue;
        }
        if (stroke.tool === 'arrow') {
          const p0 = pts[0];
          const p1 = pts[pts.length - 1];
          const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
          const headLen = 12;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p1.x - headLen * Math.cos(angle - Math.PI / 6), p1.y - headLen * Math.sin(angle - Math.PI / 6));
          ctx.lineTo(p1.x - headLen * Math.cos(angle + Math.PI / 6), p1.y - headLen * Math.sin(angle + Math.PI / 6));
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
        ctx.restore();
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(container);
    return () => ro.disconnect();
  }, [selected, imgDim]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className="apple-scrim" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="offline-review-title"
        className="apple-sheet sm:apple-card relative z-10 flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden"
      >
        <div className="apple-sheet-grabber sm:hidden" />
        <div className="flex items-center justify-between border-b border-[var(--separator)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <WifiOff className="h-4 w-4 text-[var(--amber-text)]" />
            <div>
              <h3 id="offline-review-title" className="text-[16px] font-bold text-[var(--label)]">
                Xem ngoại tuyến — {roomName}
              </h3>
              <p className="text-[12px] text-[var(--label-2)]">
                Hiển thị ghi chú và ảnh xem trước có vòng khoanh đã lưu trong bộ nhớ PWA.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại xem ngoại tuyến"
            className="apple-icon-btn"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 gap-4 overflow-y-auto p-4 md:grid-cols-[1fr_290px]">
          <div
            ref={containerRef}
            className="relative flex aspect-video items-center justify-center overflow-hidden rounded-[16px] border border-[var(--separator)] bg-black"
          >
            {selected?.previewDataUrl ? (
              <img
                src={selected.previewDataUrl}
                alt={selected.annotation.message}
                onLoad={(e) => {
                  setImgDim({
                    w: e.currentTarget.naturalWidth,
                    h: e.currentTarget.naturalHeight,
                  });
                }}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <p className="text-xs text-[var(--media-label-2)]">
                Không có ảnh xem trước cho ghi chú này.
              </p>
            )}
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          </div>

          <div className="space-y-2 overflow-y-auto">
            {annotations.length === 0 ? (
              <p className="text-[13px] text-[var(--label-2)]">
                Chưa có ghi chú nào được cache cho phòng này.
              </p>
            ) : (
              annotations.map((rec) => (
                <button
                  key={rec.id}
                  type="button"
                  onClick={() => setSelected(rec)}
                  className={`w-full rounded-[14px] border p-3 text-left text-xs transition ${
                    selected?.id === rec.id
                      ? 'border-[var(--accent)] bg-[var(--accent-tint)]'
                      : 'border-[var(--separator)] bg-[var(--fill-2)] hover:bg-[var(--fill)]'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--accent-text)]">
                    <span className="flex items-center gap-1 font-mono">
                      <Clock className="h-3 w-3" />
                      {formatTs(rec.annotation.timestampSec)}
                    </span>
                    <span className="text-[var(--label-2)]">{rec.annotation.authorName}</span>
                  </div>
                  <p className="mt-1 text-[13px] font-medium text-[var(--label)]">
                    {rec.annotation.message}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
