import { useEffect, useRef, useState } from 'react';
import type {
  AnnotationCategory,
  LaserPayload,
  NormalizedPoint,
  SavedAnnotation,
  Stroke,
} from '@fauve/shared';
import {
  clientToNormalized,
  computeContentRect,
  normalizedToCanvas,
  type ContentRect,
} from '../lib/contentRect.js';
import type { DrawTool, StageMode } from '../stores/roomStore.js';

interface LaserTrailPoint {
  x: number;
  y: number;
  ts: number;
  color: string;
  label?: string;
}

interface Props {
  containerRef: React.RefObject<HTMLDivElement | null>;
  mediaWidth: number;
  mediaHeight: number;
  stageMode: StageMode;
  canDraw: boolean;
  drawTool: DrawTool;
  drawColor: string;
  drawWidth: number;
  liveStrokes: Stroke[];
  savedAnnotations?: SavedAnnotation[];
  showSavedAnnotations?: boolean;
  highlightedAnnotationId?: string | null;
  onSelectSavedAnnotation?: (annotation: SavedAnnotation) => void;
  remoteLasers: Record<string, LaserPayload>;
  onLaserMove: (pt: NormalizedPoint) => void;
  onLaserEnd: () => void;
  onCommitStroke: (stroke: Stroke) => void;
}

const LASER_TRAIL_TTL_MS = 1200;

const CATEGORY_PIN_BADGE: Record<AnnotationCategory, { icon: string; bg: string }> = {
  question: { icon: '?', bg: 'bg-[var(--media-blue-fill)] border-white/40 text-white' },
  feedback: { icon: '!', bg: 'bg-[var(--accent-fill)] border-white/40 text-white' },
  issue: { icon: '×', bg: 'bg-[var(--media-red-fill)] border-white/40 text-white' },
  highlight: { icon: '★', bg: 'bg-[var(--media-amber)] border-white/40 text-black' },
};

function drawStrokeOnCtx(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  contentRect: ContentRect,
  alphaScale = 1
): void {
  if (stroke.points.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  const scaleFactor = Math.max(0.6, contentRect.width / 960);
  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.36 * alphaScale;
    ctx.lineWidth = Math.max(10, stroke.width * 3.4 * scaleFactor);
  } else {
    ctx.globalAlpha = 0.95 * alphaScale;
    ctx.lineWidth = Math.max(2, stroke.width * scaleFactor);
  }

  const pts = stroke.points.map((p) => normalizedToCanvas(p, contentRect));

  if (stroke.tool === 'rect') {
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const x = Math.min(p0.x, p1.x);
    const y = Math.min(p0.y, p1.y);
    const w = Math.abs(p1.x - p0.x);
    const h = Math.abs(p1.y - p0.y);
    ctx.save();
    ctx.globalAlpha = 0.1 * alphaScale;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    ctx.strokeRect(x, y, Math.max(2, w), Math.max(2, h));
    ctx.restore();
    return;
  }

  if (stroke.tool === 'arrow') {
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    const headLen = Math.max(11, stroke.width * 3.2 * scaleFactor);
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);

    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    if (dist > 4) {
      ctx.lineTo(p1.x - Math.cos(angle) * headLen * 0.45, p1.y - Math.sin(angle) * headLen * 0.45);
    } else {
      ctx.lineTo(p1.x + 0.01, p1.y + 0.01);
    }
    ctx.stroke();

    if (dist > 4) {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(
        p1.x - headLen * Math.cos(angle - Math.PI / 6),
        p1.y - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.lineTo(
        p1.x - headLen * Math.cos(angle + Math.PI / 6),
        p1.y - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);

  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  ctx.stroke();
  ctx.restore();
}

export function AnnotationCanvas({
  containerRef,
  mediaWidth,
  mediaHeight,
  stageMode,
  canDraw,
  drawTool,
  drawColor,
  drawWidth,
  liveStrokes,
  savedAnnotations = [],
  showSavedAnnotations = true,
  highlightedAnnotationId = null,
  onSelectSavedAnnotation,
  remoteLasers,
  onLaserMove,
  onLaserEnd,
  onCommitStroke,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const contentRectRef = useRef<ContentRect>({ x: 0, y: 0, width: 0, height: 0 });
  const [contentRectState, setContentRectState] = useState<ContentRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const activeStrokeRef = useRef<Stroke | null>(null);
  const pointerDownRef = useRef<boolean>(false);
  const lastLaserEmitRef = useRef<number>(0);

  const invalidate = useRef<() => void>(() => {});

  // Laser trails keyed by memberKey ('local' for own pointer)
  const laserTrailsRef = useRef<Map<string, LaserTrailPoint[]>>(new Map());
  const lastRemoteLaserRef = useRef<Map<string, LaserPayload>>(new Map());

  // Sync incoming remote lasers into trail map
  useEffect(() => {
    const now = Date.now();
    for (const key of Array.from(lastRemoteLaserRef.current.keys())) {
      if (!(key in remoteLasers)) {
        lastRemoteLaserRef.current.delete(key);
      }
    }
    for (const [key, payload] of Object.entries(remoteLasers)) {
      if (lastRemoteLaserRef.current.get(key) === payload) continue;
      lastRemoteLaserRef.current.set(key, payload);
      const trail = laserTrailsRef.current.get(key) ?? [];
      trail.push({
        x: payload.x,
        y: payload.y,
        ts: now,
        color: payload.color,
        label: payload.displayName,
      });
      if (trail.length > 40) trail.shift();
      laserTrailsRef.current.set(key, trail);
    }
    invalidate.current();
  }, [remoteLasers]);

  // Keep canvas DPR & contentRect updated on resize / media dimension changes
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateRect = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      sizeRef.current = { width: rect.width, height: rect.height };
      contentRectRef.current = computeContentRect(
        rect.width,
        rect.height,
        mediaWidth,
        mediaHeight
      );
      setContentRectState(contentRectRef.current);
      invalidate.current();
    };

    updateRect();
    const ro = new ResizeObserver(updateRect);
    ro.observe(container);
    return () => ro.disconnect();
  }, [containerRef, mediaWidth, mediaHeight]);

  // Animation loop rendering live strokes, active stroke, and fading laser trails
  useEffect(() => {
    let rafId = 0;

    const render = () => {
      rafId = 0;
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, sizeRef.current.width, sizeRef.current.height);

          const cRect = contentRectRef.current;
          if (showSavedAnnotations && savedAnnotations.length > 0) {
            for (const ann of savedAnnotations) {
              const isHighlighted = ann.id === highlightedAnnotationId;
              const alpha = highlightedAnnotationId
                ? isHighlighted
                  ? 1
                  : 0.45
                : 0.88;
              for (const stroke of ann.strokes) {
                drawStrokeOnCtx(ctx, stroke, cRect, alpha);
              }
            }
          }
          for (const stroke of liveStrokes) {
            drawStrokeOnCtx(ctx, stroke, cRect);
          }
          if (activeStrokeRef.current) {
            drawStrokeOnCtx(ctx, activeStrokeRef.current, cRect);
          }

          const now = Date.now();
          for (const [key, points] of laserTrailsRef.current.entries()) {
            const fresh = points.filter((p) => now - p.ts <= LASER_TRAIL_TTL_MS);
            if (fresh.length === 0) {
              laserTrailsRef.current.delete(key);
              continue;
            }
            laserTrailsRef.current.set(key, fresh);

            ctx.save();
            for (let i = 1; i < fresh.length; i++) {
              const prev = normalizedToCanvas(fresh[i - 1], cRect);
              const curr = normalizedToCanvas(fresh[i], cRect);
              const ageRatio = 1 - (now - fresh[i].ts) / LASER_TRAIL_TTL_MS;
              ctx.strokeStyle = fresh[i].color;
              ctx.globalAlpha = Math.max(0, ageRatio * 0.85);
              ctx.lineWidth = Math.max(2, 6 * ageRatio);
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(prev.x, prev.y);
              ctx.lineTo(curr.x, curr.y);
              ctx.stroke();
            }

            const head = fresh[fresh.length - 1];
            const headAge = 1 - (now - head.ts) / LASER_TRAIL_TTL_MS;
            if (headAge > 0) {
              const pos = normalizedToCanvas(head, cRect);
              ctx.globalAlpha = headAge;
              ctx.shadowColor = head.color;
              ctx.shadowBlur = 14;
              ctx.fillStyle = '#FFFFFF';
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, 5.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.lineWidth = 3;
              ctx.strokeStyle = head.color;
              ctx.stroke();

              if (head.label) {
                ctx.shadowBlur = 0;
                ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
                ctx.fillStyle = head.color;
                ctx.fillText(head.label, pos.x + 10, pos.y - 8);
              }
            }
            ctx.restore();
          }
        }
      }
      if (laserTrailsRef.current.size) invalidate.current();
    };

    // Coalesce pointer events and leave static frames on the canvas until something changes.
    invalidate.current = () => {
      if (!rafId) rafId = requestAnimationFrame(render);
    };
    invalidate.current();
    return () => cancelAnimationFrame(rafId);
  }, [liveStrokes, savedAnnotations, showSavedAnnotations, highlightedAnnotationId]);

  const toNormalized = (e: React.PointerEvent<HTMLCanvasElement>): NormalizedPoint | null => {
    const container = containerRef.current;
    if (!container) return null;
    const box = container.getBoundingClientRect();
    return clientToNormalized(e.clientX, e.clientY, box, contentRectRef.current);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stageMode !== 'annotate' || !canDraw) return;
    const pt = toNormalized(e);
    if (!pt) return;
    invalidate.current();

    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownRef.current = true;

    if (drawTool === 'laser') {
      const trail = laserTrailsRef.current.get('local') ?? [];
      trail.push({ x: pt.x, y: pt.y, ts: Date.now(), color: drawColor });
      laserTrailsRef.current.set('local', trail);
      onLaserMove(pt);
      return;
    }

    activeStrokeRef.current = {
      id: crypto.randomUUID(),
      tool: drawTool,
      color: drawColor,
      width: drawWidth,
      points: [pt],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stageMode !== 'annotate' || !canDraw || !pointerDownRef.current) return;
    const pt = toNormalized(e);
    if (!pt) return;
    invalidate.current();

    if (drawTool === 'laser') {
      const now = Date.now();
      const trail = laserTrailsRef.current.get('local') ?? [];
      trail.push({ x: pt.x, y: pt.y, ts: now, color: drawColor });
      if (trail.length > 40) trail.shift();
      laserTrailsRef.current.set('local', trail);

      if (now - lastLaserEmitRef.current >= 16) {
        lastLaserEmitRef.current = now;
        onLaserMove(pt);
      }
      return;
    }

    if (activeStrokeRef.current) {
      if (
        activeStrokeRef.current.tool === 'arrow' ||
        activeStrokeRef.current.tool === 'rect'
      ) {
        const origin = activeStrokeRef.current.points[0];
        activeStrokeRef.current.points = [origin, pt];
      } else {
        const pts = activeStrokeRef.current.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 0.002) {
          pts.push(pt);
        }
      }
    }
  };

  const finishPointer = () => {
    if (!pointerDownRef.current) return;
    pointerDownRef.current = false;
    invalidate.current();

    const activeStroke = activeStrokeRef.current;
    if (!activeStroke) {
      if (drawTool === 'laser') {
        onLaserEnd();
      }
      return;
    }

    if (activeStroke.points.length > 0) {
      onCommitStroke(activeStroke);
    }
    activeStrokeRef.current = null;
  };

  useEffect(() => {
    if (stageMode !== 'annotate' || !canDraw) {
      pointerDownRef.current = false;
      activeStrokeRef.current = null;
      invalidate.current();
    }
  }, [stageMode, canDraw]);

  const interactive = stageMode === 'annotate' && canDraw;

  const pinMarkers =
    showSavedAnnotations && contentRectState.width > 0
      ? savedAnnotations
          .map((ann, idx) => {
            const firstPt = ann.strokes[0]?.points[0];
            if (!firstPt) return null;
            const pos = normalizedToCanvas(firstPt, contentRectState);
            return { ann, idx: idx + 1, x: pos.x, y: pos.y };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
      : [];

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="annotation-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        style={{
          touchAction: stageMode === 'annotate' ? 'none' : 'auto',
          pointerEvents: interactive ? 'auto' : 'none',
        }}
        className={`absolute inset-0 z-20 h-full w-full ${
          interactive
            ? drawTool === 'laser'
              ? 'cursor-crosshair'
              : 'cursor-cell'
            : ''
        }`}
      />
      {pinMarkers.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[21] overflow-hidden">
          {pinMarkers.map(({ ann, idx, x, y }) => {
            const badge = CATEGORY_PIN_BADGE[ann.category ?? 'feedback'];
            const active = ann.id === highlightedAnnotationId;
            return (
              <button
                key={ann.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectSavedAnnotation?.(ann);
                }}
                style={{
                  left: `${Math.max(14, x)}px`,
                  top: `${Math.max(8, y)}px`,
                  transform: y < 32 ? 'translate(-50%, 15%)' : 'translate(-50%, -115%)',
                }}
                title={`${ann.authorName}: ${ann.message}`}
                aria-label={`${ann.authorName}: ${ann.message}`}
                className={`${
                  stageMode === 'control' ? 'pointer-events-auto' : 'pointer-events-none opacity-80'
                } absolute flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-bold shadow-lg transition ${badge.bg} ${
                  active ? 'ring-2 ring-white scale-110' : 'hover:scale-105'
                }`}
              >
                <span>#{idx}</span>
                {ann.replies.length > 0 && (
                  <span className="rounded bg-black/35 px-1 text-[11px] text-white">{ann.replies.length}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
