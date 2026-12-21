import type { DriverContext, Handlers, Insets, Orientation, ViewportMetrics } from '../contract.js';
import { fail, ok } from '../result.js';
import { sanitizeInsets } from '../viewport.js';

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
function parsePx(value: string | null | undefined): number {
  const n = parseFloat(value || '');
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function readCssVarInset(doc: Document | undefined, win: Window, name: string): number {
  const root = doc?.documentElement;
  if (!root) return 0;
  let inlineVal = 0;
  try {
    inlineVal = parsePx(root.style?.getPropertyValue?.(name));
  } catch {
    // ignore
  }
  let computedVal = 0;
  try {
    computedVal = parsePx(win.getComputedStyle?.(root)?.getPropertyValue?.(name));
  } catch {
    // ignore
  }
  return Math.max(inlineVal, computedVal);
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
        insets: sanitizeInsets(options.insets),
      });
    return handlers;
  }
  let refreshViewport: (() => void) | undefined;
  if (options.nativeViewport !== true) {
    // Computed env() and --safe-area-inset-* values use CSS pixels just like visualViewport and native safe-area insets.
    const probe = doc?.body ? doc.createElement('div') : undefined;
    if (probe) {
      probe.style.cssText =
        'position:fixed;left:0;top:0;width:0;height:0;box-sizing:content-box;visibility:hidden;pointer-events:none;' +
        'padding:max(env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)) ' +
        'max(env(safe-area-inset-right,0px),var(--safe-area-inset-right,0px)) ' +
        'max(env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)) ' +
        'max(env(safe-area-inset-left,0px),var(--safe-area-inset-left,0px))';
      doc!.body.appendChild(probe);
      ctx.onCleanup(() => probe.remove());
    }
    const update = () => {
      if (ctx.signal.aborted) return;
      if (typeof options.nativeViewport === 'function' && options.nativeViewport()) return;
      const floor = sanitizeInsets(options.insets);
      const nativeRaw = options.nativeInsets?.();
      let insets: Insets;
      if (nativeRaw) {
        const native = sanitizeInsets(nativeRaw);
        insets = {
          top: Math.max(floor.top, native.top),
          right: Math.max(floor.right, native.right),
          bottom: Math.max(floor.bottom, native.bottom),
          left: Math.max(floor.left, native.left),
        };
      } else {
        let css: CSSStyleDeclaration | undefined;
        try {
          css = probe ? win.getComputedStyle(probe) : undefined;
        } catch {
          css = undefined;
        }
        insets = {
          top: Math.max(floor.top, parsePx(css?.paddingTop), readCssVarInset(doc, win, '--safe-area-inset-top')),
          right: Math.max(floor.right, parsePx(css?.paddingRight), readCssVarInset(doc, win, '--safe-area-inset-right')),
          bottom: Math.max(floor.bottom, parsePx(css?.paddingBottom), readCssVarInset(doc, win, '--safe-area-inset-bottom')),
          left: Math.max(floor.left, parsePx(css?.paddingLeft), readCssVarInset(doc, win, '--safe-area-inset-left')),
        };
      }
      const m: ViewportMetrics = {
        width: win.visualViewport?.width ?? win.innerWidth,
        height: win.visualViewport?.height ?? win.innerHeight,
        dpr: win.devicePixelRatio || 1,
        insets,
      };
      ctx.setViewport(m, options.orientation?.());
    };
    refreshViewport = update;
    options.onRefreshReady?.(update);
    update();
    const resized = () => {
      update();
      options.onResize?.();
    };
    listen(ctx, win, 'resize', resized);
    listen(ctx, win.visualViewport, 'resize', resized);
    listen(ctx, win.screen?.orientation, 'change', resized);
    listen(ctx, win, 'orientationchange', resized);

    // Observe probe border-box size so async env(safe-area-inset-*) settling triggers an update
    // even when window.innerWidth/innerHeight do not change (e.g. WKWebView viewport-fit=cover).
    const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? globalThis.ResizeObserver;
    if (probe && typeof RO === 'function') {
      try {
        const ro = new RO(() => update());
        try {
          ro.observe(probe, { box: 'border-box' });
        } catch {
          ro.observe(probe);
        }
        ctx.onCleanup(() => {
          try {
            ro.disconnect();
          } catch {
            // ignore
          }
        });
      } catch {
        // Test stubs without real DOM Nodes skip ResizeObserver cleanly.
      }
    }

    // Observe documentElement style attribute so Capacitor 8 Android SystemBars CSS-var injections trigger immediately.
    const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ?? globalThis.MutationObserver;
    if (doc?.documentElement && typeof MO === 'function') {
      try {
        const mo = new MO(() => update());
        mo.observe(doc.documentElement, { attributes: true, attributeFilter: ['style'] });
        ctx.onCleanup(() => {
          try {
            mo.disconnect();
          } catch {
            // ignore
          }
        });
      } catch {
        // Test stubs without real DOM Nodes skip MutationObserver cleanly.
      }
    }

    // Short post-boot settle checks for mobile WebViews whose initial safe-area IPC lands after first paint.
    const delays = options.settleDelaysMs === false ? [] : (options.settleDelaysMs ?? [80, 260]);
    if (delays.length > 0 && typeof setTimeout === 'function') {
      const timers = new Set<ReturnType<typeof setTimeout>>();
      for (const ms of delays) {
        const id = setTimeout(() => {
          timers.delete(id);
          update();
        }, ms);
        (id as unknown as { unref?: () => void }).unref?.();
        timers.add(id);
      }
      ctx.onCleanup(() => {
        for (const id of timers) clearTimeout(id);
        timers.clear();
      });
    }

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
    const visibility = () => {
      ctx.setVisibility(!doc.hidden, 'document');
      if (!doc.hidden) refreshViewport?.();
    };
    visibility();
    listen(ctx, doc, 'visibilitychange', visibility);
  }
  listen(ctx, win, 'pagehide', () => ctx.setVisibility(false, 'page'));
  listen(ctx, win, 'pageshow', () => {
    ctx.setVisibility(true, 'page');
    refreshViewport?.();
  });
  listen(ctx, win, 'blur', () => ctx.setFocus(false, 'window'));
  const regainFocus = () => ctx.setFocus(true, 'window');
  listen(ctx, win, 'focus', () => {
    regainFocus();
    refreshViewport?.();
  });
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
    const changed = () => {
      ctx.setFullscreen(!!doc.fullscreenElement);
      refreshViewport?.();
    };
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
