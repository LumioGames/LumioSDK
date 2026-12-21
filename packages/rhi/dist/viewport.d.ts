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
/** Normalizes four-sided safe-area insets to finite non-negative logical pixels. */
export declare function sanitizeInsets(insets?: Partial<Insets> | null): Insets;
/** Component-wise maximum of two safe-area inset objects (never propagates NaN or negatives). */
export declare function mergeInsets(base?: Partial<Insets> | null, extra?: Partial<Insets> | null): Insets;
/** Returns the logical safe drawable area inside the viewport (at least 1×1). */
export declare function computeSafeRect(metrics: Pick<ViewportMetrics, 'width' | 'height' | 'insets'>): SafeRect;
/**
 * Fits a logical design stage (`design.w × design.h`) inside `metrics`'s safe area,
 * similar to Unity's CanvasScaler + SafeAreaFitter.
 */
export declare function fitViewportCanvas(metrics: ViewportMetrics, design: {
    readonly w: number;
    readonly h: number;
}, options?: ViewportFitOptions): ViewportCanvasLayout;
/** Extra drawable logical height between the bottom of the fitted stage and the bottom safe edge. */
export declare function computeExtraBottom(metrics: ViewportMetrics, layout: ViewportCanvasLayout, design: {
    readonly w: number;
    readonly h: number;
}, drawY?: number): number;
/** Converts a logical viewport pointer coordinate into an unclamped floor-rounded design coordinate. */
export declare function toDesignPoint(clientX: number, clientY: number, layout: ViewportCanvasLayout, dpr: number): {
    readonly x: number;
    readonly y: number;
};
/** Inverts the pointer transform, retaining fractional logical pixels until the host rounds them. */
export declare function fromDesignRect(rect: DesignRect, layout: ViewportCanvasLayout, dpr: number): ViewportRect;
/**
 * Normalizes a minigame `safeArea` rect into logical (CSS) four-sided insets.
 * Automatically detects hosts that mistakenly return physical pixels (e.g. high-DPR Android/iOS shells)
 * by comparing `right`/`bottom` against the logical window dimensions.
 */
export declare function normalizeMinigameSafeArea(rawSafe: RawSafeAreaRect | null | undefined, windowWidth: number, windowHeight: number, dpr: number): Insets;
/**
 * Normalizes a minigame top-right capsule rect (`getMenuButtonBoundingClientRect`) into a logical bottom coordinate.
 * Handles Android/iOS shells that report physical pixels instead of logical points.
 */
export declare function normalizeMinigameCapsuleBottom(cap: RawSafeAreaRect | null | undefined, windowWidth: number, windowHeight: number, dpr: number, safeTop: number): number;
