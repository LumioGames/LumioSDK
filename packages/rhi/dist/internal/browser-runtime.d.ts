import type { DriverContext, Handlers, Insets, Orientation } from '../contract.js';
export interface BrowserRuntimeOptions {
    window?: Window;
    locale?: (() => string | null | undefined) | false;
    insets?: Partial<Insets>;
    nativeViewport?: boolean | (() => boolean);
    fullscreen?: boolean;
    onResize?: () => void;
    orientation?: () => Orientation | undefined;
}
export declare function listen(ctx: DriverContext, target: EventTarget | undefined | null, event: string, fn: EventListener): void;
export declare function browserRuntime(ctx: DriverContext, options?: BrowserRuntimeOptions): Handlers;
