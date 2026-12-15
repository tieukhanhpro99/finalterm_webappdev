import type { NormalizedPoint } from '@fauve/shared';

export interface ContentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes the exact rendered media rectangle inside a letterboxed/pillarboxed
 * container (`object-fit: contain`), excluding black/empty margins.
 */
export function computeContentRect(
  containerWidth: number,
  containerHeight: number,
  mediaWidth: number,
  mediaHeight: number
): ContentRect {
  if (containerWidth <= 0 || containerHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  if (mediaWidth <= 0 || mediaHeight <= 0) {
    return { x: 0, y: 0, width: containerWidth, height: containerHeight };
  }

  const containerRatio = containerWidth / containerHeight;
  const mediaRatio = mediaWidth / mediaHeight;

  if (mediaRatio > containerRatio) {
    // Letterbox (top & bottom margins)
    const width = containerWidth;
    const height = containerWidth / mediaRatio;
    const y = (containerHeight - height) / 2;
    return { x: 0, y, width, height };
  } else {
    // Pillarbox (left & right margins)
    const height = containerHeight;
    const width = containerHeight * mediaRatio;
    const x = (containerWidth - width) / 2;
    return { x, y: 0, width, height };
  }
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function clientToNormalized(
  clientX: number,
  clientY: number,
  containerBox: { left: number; top: number },
  contentRect: ContentRect
): NormalizedPoint | null {
  if (contentRect.width <= 0 || contentRect.height <= 0) return null;
  const localX = clientX - containerBox.left - contentRect.x;
  const localY = clientY - containerBox.top - contentRect.y;

  // Allow slight edge clamping only if pointer is inside or near content rect
  if (
    localX < -12 ||
    localY < -12 ||
    localX > contentRect.width + 12 ||
    localY > contentRect.height + 12
  ) {
    return null;
  }

  return {
    x: clamp01(localX / contentRect.width),
    y: clamp01(localY / contentRect.height),
  };
}

export function normalizedToCanvas(
  point: NormalizedPoint,
  contentRect: ContentRect
): { x: number; y: number } {
  return {
    x: contentRect.x + point.x * contentRect.width,
    y: contentRect.y + point.y * contentRect.height,
  };
}
