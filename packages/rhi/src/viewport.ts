import type { Insets, ViewportMetrics } from './contract.js';

/** Safe drawable rectangle in logical (CSS) pixels inside the viewport. */
export interface SafeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A rectangle in the game's design coordinates. */
export interface DesignRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A rectangle in logical viewport pixels, suitable for native overlays. */
export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Fitted stage rectangle in backing-store (device) pixels plus scale factor. */
export interface ViewportCanvasLayout {
  readonly scale: number;
  readonly wpx: number;
  readonly hpx: number;
  readonly offX: number;
  readonly offY: number;
}

export interface ViewportFitOptions {
  /** 'integer' preserves integer pixel-art scaling; 'contain' smoothly fills the safe area (default 'contain'). */
  readonly scaling?: 'integer' | 'contain';
  /** Horizontal alignment within the safe area (default 'center'). */
  readonly alignX?: 'center' | 'left';
  /** Vertical alignment within the safe area (default 'center'). */
  readonly alignY?: 'center' | 'top';
  /** When scaling === 'contain' and continuous scale < minContainScale, fall back to integer layout (default 1). */
  readonly minContainScale?: number;
}

export interface RawSafeAreaRect {
  readonly top?: number;
  readonly left?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly width?: number;
  readonly height?: number;
}

function cleanInset(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positiveFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Normalizes four-sided safe-area insets to finite non-negative logical pixels. */
export function sanitizeInsets(insets?: Partial<Insets> | null): Insets {
  if (!insets) return { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    top: cleanInset(insets.top),
    right: cleanInset(insets.right),
    bottom: cleanInset(insets.bottom),
    left: cleanInset(insets.left),
  };
}

/** Component-wise maximum of two safe-area inset objects (never propagates NaN or negatives). */
export function mergeInsets(base?: Partial<Insets> | null, extra?: Partial<Insets> | null): Insets {
  const a = sanitizeInsets(base);
  if (!extra) return a;
  const b = sanitizeInsets(extra);
  return {
    top: Math.max(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
    left: Math.max(a.left, b.left),
  };
}

/** Returns the logical safe drawable area inside the viewport (at least 1×1). */
export function computeSafeRect(metrics: Pick<ViewportMetrics, 'width' | 'height' | 'insets'>): SafeRect {
  const si = sanitizeInsets(metrics.insets);
  const w = positiveFinite(metrics.width) ?? 1;
  const h = positiveFinite(metrics.height) ?? 1;
  return {
    x: si.left,
    y: si.top,
    width: Math.max(1, w - si.left - si.right),
    height: Math.max(1, h - si.top - si.bottom),
  };
}

/**
 * Fits a logical design stage (`design.w × design.h`) inside `metrics`'s safe area,
 * similar to Unity's CanvasScaler + SafeAreaFitter.
 */
export function fitViewportCanvas(
  metrics: ViewportMetrics,
  design: { readonly w: number; readonly h: number },
  options: ViewportFitOptions = {},
): ViewportCanvasLayout {
  const dpr = positiveFinite(metrics.dpr) ?? 1;
  const si = sanitizeInsets(metrics.insets);
  const safe = computeSafeRect(metrics);
  const scaling = options.scaling ?? 'contain';
  const alignX = options.alignX ?? 'center';
  const alignY = options.alignY ?? 'center';
  const minContainScale = options.minContainScale ?? 1;

  const integerFit = (): ViewportCanvasLayout => {
    const scale = Math.max(1, Math.floor(Math.min((safe.width * dpr) / design.w, (safe.height * dpr) / design.h) + 1e-6));
    const wpx = design.w * scale;
    const hpx = design.h * scale;
    return {
      scale,
      wpx,
      hpx,
      offX: Math.round(si.left * dpr) + (alignX === 'left' ? 0 : Math.floor((safe.width * dpr - wpx) / 2)),
      offY: Math.round(si.top * dpr) + (alignY === 'top' ? 0 : Math.floor((safe.height * dpr - hpx) / 2)),
    };
  };

  if (scaling === 'integer') return integerFit();

  const awPx = safe.width * dpr;
  const ahPx = safe.height * dpr;
  const sx = awPx / design.w;
  const sy = ahPx / design.h;
  if (Math.min(sx, sy) < minContainScale) return integerFit();

  let scale: number;
  let wpx: number;
  let hpx: number;
  if (sx <= sy) {
    scale = sx;
    wpx = Math.round(awPx);
    hpx = Math.round(design.h * sx);
  } else {
    scale = sy;
    wpx = Math.round(design.w * sy);
    hpx = Math.round(ahPx);
  }

  const awRoundPx = Math.round(awPx);
  const ahRoundPx = Math.round(ahPx);
  return {
    scale,
    wpx,
    hpx,
    offX: Math.round(si.left * dpr) + (alignX === 'left' ? 0 : Math.max(0, Math.floor((awRoundPx - wpx) / 2))),
    offY: Math.round(si.top * dpr) + (alignY === 'top' ? 0 : Math.max(0, Math.floor((ahRoundPx - hpx) / 2))),
  };
}

/** Extra drawable logical height between the bottom of the fitted stage and the bottom safe edge. */
export function computeExtraBottom(
  metrics: ViewportMetrics,
  layout: ViewportCanvasLayout,
  design: { readonly w: number; readonly h: number },
  drawY = layout.offY,
): number {
  if (design.h <= design.w || layout.scale <= 0) return 0;
  const dpr = positiveFinite(metrics.dpr) ?? 1;
  const si = sanitizeInsets(metrics.insets);
  const safeBottomPx = Math.max(0, Math.round((metrics.height - si.bottom) * dpr));
  const extraPx = safeBottomPx - (drawY + layout.hpx);
  return extraPx > 0 ? Math.floor(extraPx / layout.scale) : 0;
}

/** Converts a logical viewport pointer coordinate into an unclamped floor-rounded design coordinate. */
export function toDesignPoint(
  clientX: number,
  clientY: number,
  layout: ViewportCanvasLayout,
  dpr: number,
): { readonly x: number; readonly y: number } {
  return {
    x: Math.floor((clientX * dpr - layout.offX) / layout.scale),
    y: Math.floor((clientY * dpr - layout.offY) / layout.scale),
  };
}

/** Inverts the pointer transform, retaining fractional logical pixels until the host rounds them. */
export function fromDesignRect(rect: DesignRect, layout: ViewportCanvasLayout, dpr: number): ViewportRect {
  const safeDpr = positiveFinite(dpr) ?? 1;
  const left = (layout.offX + rect.x * layout.scale) / safeDpr;
  const top = (layout.offY + rect.y * layout.scale) / safeDpr;
  // An invalid origin must not turn into a clickable control at the viewport corner.
  if (!Number.isFinite(left) || !Number.isFinite(top)) return { left: 0, top: 0, width: 0, height: 0 };
  return {
    left: Math.max(0, left),
    top: Math.max(0, top),
    width: cleanInset((rect.w * layout.scale) / safeDpr),
    height: cleanInset((rect.h * layout.scale) / safeDpr),
  };
}

/**
 * Normalizes a minigame `safeArea` rect into logical (CSS) four-sided insets.
 * Automatically detects hosts that mistakenly return physical pixels (e.g. high-DPR Android/iOS shells)
 * by comparing `right`/`bottom` against the logical window dimensions.
 */
export function normalizeMinigameSafeArea(
  rawSafe: RawSafeAreaRect | null | undefined,
  windowWidth: number,
  windowHeight: number,
  dpr: number,
): Insets {
  if (!rawSafe || !(windowWidth > 0 && windowHeight > 0)) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const st = finiteNumber(rawSafe.top);
  const sl = finiteNumber(rawSafe.left);
  const sr = finiteNumber(rawSafe.right);
  const sb = finiteNumber(rawSafe.bottom);
  const physSafe =
    dpr > 1.05 &&
    ((sr !== null && sr > windowWidth + 2) || (sb !== null && sb > windowHeight + 2));
  const div = physSafe ? dpr : 1;
  return {
    top: st !== null ? Math.max(0, Math.min(windowHeight, st / div)) : 0,
    left: sl !== null ? Math.max(0, Math.min(windowWidth, sl / div)) : 0,
    right: sr !== null ? Math.max(0, Math.min(windowWidth, windowWidth - sr / div)) : 0,
    bottom: sb !== null ? Math.max(0, Math.min(windowHeight, windowHeight - sb / div)) : 0,
  };
}

/**
 * Normalizes a minigame top-right capsule rect (`getMenuButtonBoundingClientRect`) into a logical bottom coordinate.
 * Handles Android/iOS shells that report physical pixels instead of logical points.
 */
export function normalizeMinigameCapsuleBottom(
  cap: RawSafeAreaRect | null | undefined,
  windowWidth: number,
  windowHeight: number,
  dpr: number,
  safeTop: number,
): number {
  const rawBottom = positiveFinite(cap?.bottom);
  if (rawBottom === null || !cap || !(windowWidth > 0 && windowHeight > 0)) return 0;
  let bottom = rawBottom;
  if (dpr > 1.05) {
    const right = finiteNumber(cap.right);
    const left = finiteNumber(cap.left);
    const width = positiveFinite(cap.width);
    const height = positiveFinite(cap.height);
    const rightOut = right !== null && right > windowWidth + 2;
    const leftOut = left !== null && left >= windowWidth;
    const widthOut = width !== null && width > windowWidth * 0.45;
    const heightOut = height !== null && height > 64 && height / dpr >= 18;
    const logicalCapMax = Math.max(safeTop + 68, 128);
    const bottomOnlyPhys =
      right === null &&
      left === null &&
      width === null &&
      height === null &&
      bottom > logicalCapMax &&
      bottom / dpr <= logicalCapMax;
    if (rightOut || leftOut || widthOut || heightOut || bottomOnlyPhys) {
      bottom = bottom / dpr;
    }
  }
  const maxAllowed = Math.min(windowHeight * 0.22, Math.max(safeTop + 68, 128));
  return bottom > 0 && bottom <= maxAllowed ? bottom : 0;
}
