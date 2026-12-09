import type { DriverContext, Handlers, Insets, Orientation, ViewportMetrics } from '../contract.js';
import { fail, ok } from '../result.js';

export interface BrowserRuntimeOptions {
  window?: Window;
  locale?: (() => string | null | undefined) | false;
  insets?: Partial<Insets>;
  nativeViewport?: boolean | (() => boolean);
  fullscreen?: boolean;
  onResize?: () => void;
  orientation?: () => Orientation | undefined;
}
export function listen(
  ctx: DriverContext,
  target: EventTarget | undefined | null,
  event: string,
  fn: EventListener,
) {
  if (!target?.addEventListener) return;
  target.addEventListener(event, fn);
  ctx.onCleanup(() => target.removeEventListener(event, fn));
}
export function browserRuntime(ctx: DriverContext, options: BrowserRuntimeOptions = {}): Handlers {
  const win = options.window ?? globalThis.window;
  const doc = win?.document;
  const language = options.locale;
  const originalLang = doc?.documentElement?.lang;
  if (language !== false) {
    const locale = () => {
      const value = language?.() || win?.navigator?.language || originalLang;
      ctx.setLocale(value);
      if (value && doc?.documentElement) doc.documentElement.lang = value.replace(/_/g, '-');
    };
    locale();
    listen(ctx, win, 'languagechange', locale);
  }
  const handlers: Handlers = {};
  if (!win) {
    if (options.insets)
      ctx.setViewport({
        width: 0,
        height: 0,
        dpr: 1,
        insets: { top: 0, right: 0, bottom: 0, left: 0, ...options.insets },
      });
    return handlers;
  }
  if (options.nativeViewport !== true) {
    // Computed env() values use CSS pixels just like visualViewport and native safe-area insets.
    const probe = doc?.body ? doc.createElement('div') : undefined;
    if (probe) {
      probe.style.cssText =
        'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      doc!.body.appendChild(probe);
      ctx.onCleanup(() => probe.remove());
    }
    const update = () => {
      if (typeof options.nativeViewport === 'function' && options.nativeViewport()) return;
      const css = probe ? win.getComputedStyle(probe) : undefined;
      const inset = (side: keyof Insets, value?: string) =>
        Math.max(options.insets?.[side] ?? 0, parseFloat(value || '') || 0);
      const m: ViewportMetrics = {
        width: win.visualViewport?.width ?? win.innerWidth,
        height: win.visualViewport?.height ?? win.innerHeight,
        dpr: win.devicePixelRatio || 1,
        insets: {
          top: inset('top', css?.paddingTop),
          bottom: inset('bottom', css?.paddingBottom),
          left: inset('left', css?.paddingLeft),
          right: inset('right', css?.paddingRight),
        },
      };
      ctx.setViewport(m, options.orientation?.());
    };
    update();
    const resized = () => {
      update();
      options.onResize?.();
    };
    listen(ctx, win, 'resize', resized);
    listen(ctx, win.visualViewport, 'resize', resized);
    listen(ctx, win.screen?.orientation, 'change', resized);
    const screen = win.screen?.orientation as
      | (ScreenOrientation & { lock?(value: Orientation): Promise<void> })
      | undefined;
    if (screen?.lock)
      handlers['orientation.request'] = async (value) => {
        if (value === 'auto') screen.unlock();
        else await screen.lock!(value);
        return ok(undefined);
      };
  }
  if (doc) {
    const visibility = () => ctx.setVisibility(!doc.hidden, 'document');
    visibility();
    listen(ctx, doc, 'visibilitychange', visibility);
  }
  listen(ctx, win, 'pagehide', () => ctx.setVisibility(false, 'page'));
  listen(ctx, win, 'pageshow', () => ctx.setVisibility(true, 'page'));
  listen(ctx, win, 'blur', () => ctx.setFocus(false, 'window'));
  const regainFocus = () => ctx.setFocus(true, 'window');
  listen(ctx, win, 'focus', regainFocus);
  // Embedded iframes calling preventDefault() on pointerdown/touchstart may not receive a window 'focus' event from WebViews.
  for (const activeEvent of ['pointerdown', 'touchstart', 'mousedown', 'keydown'] as const) {
    listen(ctx, win, activeEvent, regainFocus);
  }
  if (
    options.fullscreen !== false &&
    doc?.fullscreenEnabled &&
    doc.documentElement?.requestFullscreen &&
    doc.exitFullscreen
  ) {
    const changed = () => ctx.setFullscreen(!!doc.fullscreenElement);
    changed();
    listen(ctx, doc, 'fullscreenchange', changed);
    handlers['fullscreen.toggle'] = async (active) => {
      if (!doc.fullscreenEnabled) return fail('platform.not_granted');
      if (active !== !!doc.fullscreenElement) {
        if (active) await doc.documentElement.requestFullscreen();
        else await doc.exitFullscreen();
      }
      changed();
      return ok(undefined);
    };
  }
  return handlers;
}
