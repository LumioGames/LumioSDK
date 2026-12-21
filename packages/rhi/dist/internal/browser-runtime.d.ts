import type { DriverContext, Handlers, Insets, Orientation } from '../contract.js';
export interface BrowserRuntimeOptions {
    window?: Window;
    locale?: (() => string | null | undefined) | false;
    insets?: Partial<Insets>;
    /**
     * Authoritative native insets supplier (e.g. Capacitor iOS/Android native SafeArea bridge).
     * When returning a non-null inset object, it supersedes CSS `env()` / `--safe-area-inset-*`
     * while still respecting any static floor in `options.insets`.
     */
    nativeInsets?: () => Partial<Insets> | null | undefined;
    nativeViewport?: boolean | (() => boolean);
    fullscreen?: boolean;
    onResize?: () => void;
    /** Receives an imperative viewport re-measure trigger for native safe-area / orientation pushes. */
    onRefreshReady?: (refresh: () => void) => void;
    /** Delayed post-boot re-checks (ms) for WebViews where CSS env() settles asynchronously without resize. */
    settleDelaysMs?: readonly number[] | false;
    orientation?: () => Orientation | undefined;
}
export declare function listen(ctx: DriverContext, target: EventTarget | undefined | null, event: string, fn: EventListener): void;
export declare function browserRuntime(ctx: DriverContext, options?: BrowserRuntimeOptions): Handlers;
