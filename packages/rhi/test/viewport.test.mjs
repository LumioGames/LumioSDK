import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExtraBottom,
  computeSafeRect,
  createRhiHub,
  fitViewportCanvas,
  fromDesignRect,
  mergeInsets,
  normalizeMinigameCapsuleBottom,
  normalizeMinigameSafeArea,
  sanitizeInsets,
  toDesignPoint,
} from '@lumiogames/rhi';
import { createWebDriver } from '@lumiogames/rhi/drivers/web';
import { createCapacitorMobileDriver } from '@lumiogames/rhi/drivers/capacitor-mobile';
import { createHeyboxDriver } from '@lumiogames/rhi/drivers/heybox';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { browser, start } from './runtime-fixture.mjs';

test('fromDesignRect preserves subpixel bounds and inverts pointer mapping across orientations and DPR', () => {
  const rect = { x: 15.5, y: 40.5, w: 63, h: 27 };
  for (const dpr of [1, 2, 3]) {
    for (const [width, height, insets, design] of [
      [393, 852, { top: 94, right: 0, bottom: 34, left: 0 }, { w: 180, h: 320 }],
      [852, 393, { top: 0, right: 59, bottom: 21, left: 59 }, { w: 320, h: 180 }],
    ]) {
      for (const scaling of ['contain', 'integer']) {
        const layout = fitViewportCanvas({ width, height, dpr, insets }, design, { scaling });
        const bounds = fromDesignRect(rect, layout, dpr);
        assert.deepEqual(bounds, {
          left: (layout.offX + rect.x * layout.scale) / dpr,
          top: (layout.offY + rect.y * layout.scale) / dpr,
          width: (rect.w * layout.scale) / dpr,
          height: (rect.h * layout.scale) / dpr,
        });
        assert.deepEqual(toDesignPoint(bounds.left, bounds.top, layout, dpr), { x: 15, y: 40 });
        assert.deepEqual(toDesignPoint(bounds.left + bounds.width, bounds.top + bounds.height, layout, dpr), {
          x: 78,
          y: 67,
        });
      }
    }
  }
});

test('fromDesignRect guards invalid DPR, non-finite results and negative dimensions', () => {
  const layout = { offX: 3, offY: 7, scale: 2 };
  for (const dpr of [0, -1, Infinity, NaN, undefined, '2']) {
    assert.deepEqual(fromDesignRect({ x: 4, y: 5, w: 20, h: 10 }, layout, dpr),
      { left: 11, top: 17, width: 40, height: 20 });
  }
  assert.deepEqual(fromDesignRect({ x: NaN, y: Infinity, w: 12, h: 5 }, layout, 2),
    { left: 0, top: 0, width: 0, height: 0 });
  assert.deepEqual(fromDesignRect({ x: 1, y: 2, w: -1, h: Number.MAX_VALUE }, layout, 2),
    { left: 2.5, top: 5.5, width: 0, height: 0 });
  assert.deepEqual(fromDesignRect({ x: 0, y: 0, w: 12, h: 5 }, { ...layout, scale: NaN }, 2),
    { left: 0, top: 0, width: 0, height: 0 });
});

test('viewport fitter computes safe rects, integer/contain layouts, extraBottom and pointer round-trips', () => {
  assert.deepEqual(sanitizeInsets({ top: -4, right: Number.NaN, bottom: Infinity, left: 12 }), {
    top: 0,
    right: 0,
    bottom: 0,
    left: 12,
  });
  assert.deepEqual(mergeInsets({ top: 59, bottom: 34 }, { top: 90, left: 10 }), {
    top: 90,
    right: 0,
    bottom: 34,
    left: 10,
  });

  const iphone = {
    width: 393,
    height: 852,
    dpr: 3,
    insets: { top: 59, right: 0, bottom: 34, left: 0 },
  };
  assert.deepEqual(computeSafeRect(iphone), { x: 0, y: 59, width: 393, height: 759 });

  const portraitTop = fitViewportCanvas(iphone, { w: 180, h: 320 }, { scaling: 'contain', alignY: 'top' });
  assert.equal(portraitTop.offX, 0);
  assert.equal(portraitTop.offY, Math.round(59 * 3));
  assert.equal(portraitTop.wpx, Math.round(393 * 3));
  const eb = computeExtraBottom(iphone, portraitTop, { w: 180, h: 320 });
  assert.ok(eb > 0);
  assert.ok(portraitTop.offY + portraitTop.hpx + Math.round(eb * portraitTop.scale) <= Math.round((852 - 34) * 3) + 1);

  const portraitCenter = fitViewportCanvas(iphone, { w: 180, h: 320 }, { scaling: 'contain', alignY: 'center' });
  assert.ok(portraitCenter.offY > portraitTop.offY);
  assert.deepEqual(
    toDesignPoint(
      (portraitCenter.offX + 90.5 * portraitCenter.scale) / iphone.dpr,
      (portraitCenter.offY + 160.5 * portraitCenter.scale) / iphone.dpr,
      portraitCenter,
      iphone.dpr,
    ),
    { x: 90, y: 160 },
  );

  const desktopInt = fitViewportCanvas(
    { width: 1280, height: 720, dpr: 1, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
    { w: 320, h: 180 },
    { scaling: 'integer' },
  );
  assert.equal(desktopInt.scale, 4);
  assert.equal(desktopInt.offX, 0);
  assert.equal(desktopInt.offY, 0);
});

test('browserRuntime observes ResizeObserver, CSS --safe-area-inset-* MutationObserver and post-boot settle without window.resize', async (t) => {
  const b = browser('zh-CN');
  let envTop = '0px';
  const cssVars = new Map();
  let roCb = null;
  let roDisconnected = 0;
  let moCb = null;
  let moDisconnected = 0;

  b.document.documentElement.style = {
    getPropertyValue: (k) => cssVars.get(k) ?? '',
    setProperty: (k, v) => cssVars.set(k, v),
  };
  b.window.getComputedStyle = (el) => {
    if (el === b.document.documentElement) {
      return { getPropertyValue: (k) => cssVars.get(k) ?? '' };
    }
    return { paddingTop: envTop, paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' };
  };
  b.window.ResizeObserver = class {
    constructor(cb) {
      roCb = cb;
    }
    observe() {}
    disconnect() {
      roDisconnected++;
    }
  };
  b.window.MutationObserver = class {
    constructor(cb) {
      moCb = cb;
    }
    observe() {}
    disconnect() {
      moDisconnected++;
    }
  };

  const hub = await start(t, createWebDriver({ window: b.window }));
  assert.equal(hub.viewport.metrics.insets.top, 0);

  const seen = [];
  hub.onViewportChange((m) => seen.push(m.insets.top));

  // WKWebView env(safe-area-inset-top) settles asynchronously without firing window.resize
  envTop = '59px';
  roCb?.();
  assert.equal(hub.viewport.metrics.insets.top, 59);
  assert.deepEqual(seen, [59]);

  // Capacitor 8 Android SystemBars injects --safe-area-inset-top via root style attribute
  envTop = '0px';
  cssVars.set('--safe-area-inset-top', '44px');
  moCb?.();
  assert.equal(hub.viewport.metrics.insets.top, 44);
  assert.deepEqual(seen, [59, 44]);

  // Visibility/focus re-checks insets as well
  cssVars.set('--safe-area-inset-top', '48px');
  b.emit('focus');
  assert.equal(hub.viewport.metrics.insets.top, 48);
  assert.deepEqual(seen, [59, 44, 48]);

  hub.dispose();
  assert.equal(roDisconnected, 1);
  assert.equal(moDisconnected, 1);
});

test('capacitor-mobile driver consumes native SafeArea plugin immediately, syncs CSS vars and tracks rotation without stale top', async (t) => {
  const b = browser('en-US');
  const cssVars = new Map();
  b.document.documentElement.style = {
    getPropertyValue: (k) => cssVars.get(k) ?? '',
    setProperty: (k, v) => cssVars.set(k, v),
  };
  b.window.innerWidth = 393;
  b.window.innerHeight = 852;
  b.window.getComputedStyle = () => ({ paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' });

  let safeListener = null;
  let safeRemoved = 0;
  let nativeInsets = { top: 59, right: 0, bottom: 34, left: 0 };
  let appListener = null;
  let orientListener = null;

  const plugins = {
    SafeArea: {
      getInsets: async () => nativeInsets,
      addListener: async (event, fn) => {
        assert.equal(event, 'safeAreaChange');
        safeListener = fn;
        return { remove: async () => { safeRemoved++; safeListener = null; } };
      },
    },
    ScreenOrientation: {
      orientation: async () => ({ type: 'portrait-primary' }),
      lock: async () => {},
      unlock: async () => {},
      addListener: async (_e, fn) => {
        orientListener = fn;
        return { remove: async () => {} };
      },
    },
    App: {
      getState: async () => ({ isActive: true }),
      addListener: async (e, fn) => {
        if (e === 'appStateChange') appListener = fn;
        return { remove: async () => {} };
      },
    },
  };

  const hub = await start(t, createCapacitorMobileDriver({ platform: 'ios', plugins, window: b.window }));
  // Even though CSS env() reported 0px on cold boot, native SafeArea populated 59pt before init() resolved!
  assert.deepEqual(hub.viewport.metrics.insets, { top: 59, right: 0, bottom: 34, left: 0 });
  assert.equal(cssVars.get('--safe-area-inset-top'), '59px');
  assert.equal(cssVars.get('--safe-area-inset-bottom'), '34px');

  const updates = [];
  hub.onViewportChange((m) => updates.push(m.insets));

  // Rotate to landscape: native SafeArea drops top to 0 and shifts Dynamic Island to left/right
  b.window.innerWidth = 852;
  b.window.innerHeight = 393;
  nativeInsets = { top: 0, right: 59, bottom: 21, left: 59 };
  safeListener?.(nativeInsets);
  assert.deepEqual(hub.viewport.metrics.insets, { top: 0, right: 59, bottom: 21, left: 59 });
  assert.equal(cssVars.get('--safe-area-inset-top'), '0px');
  assert.equal(cssVars.get('--safe-area-inset-left'), '59px');

  // Returning to foreground re-queries SafeArea
  nativeInsets = { top: 62, right: 0, bottom: 34, left: 0 };
  b.window.innerWidth = 402;
  b.window.innerHeight = 874;
  appListener?.({ isActive: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(hub.viewport.metrics.insets, { top: 62, right: 0, bottom: 34, left: 0 });
  assert.ok(updates.length >= 2);
  orientListener?.({ type: 'portrait-primary' });

  hub.dispose();
  assert.equal(safeRemoved, 1);
});

test('heybox driver drops fake 57px watermark inset and uses sdk.viewport.getWindowInfo / viewport_change when provided', async (t) => {
  const b = browser('zh-CN');
  b.window.getComputedStyle = () => ({ paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' });

  const oldHub = await start(
    t,
    createHeyboxDriver(
      { user: { getInfo: async () => ({ isHeyboxAppLoggedIn: false }) } },
      { window: b.window },
    ),
  );
  assert.deepEqual(oldHub.viewport.metrics.insets, { top: 0, right: 0, bottom: 0, left: 0 });

  let vpCb = null;
  const newHub = await start(
    t,
    createHeyboxDriver(
      {
        user: { getInfo: async () => ({ isHeyboxAppLoggedIn: false }) },
        viewport: {
          getWindowInfo: async () => ({
            windowWidth: 393,
            windowHeight: 852,
            pixelRatio: 3,
            safeArea: { top: 59, left: 0, right: 393, bottom: 818 },
          }),
        },
        on: (ev, fn) => {
          if (ev === 'viewport_change') vpCb = fn;
          return () => {};
        },
      },
      { window: b.window },
    ),
  );
  assert.deepEqual(newHub.viewport.metrics.insets, { top: 59, right: 0, bottom: 34, left: 0 });
  vpCb?.({
    windowWidth: 852,
    windowHeight: 393,
    pixelRatio: 3,
    safeArea: { top: 0, left: 59, right: 793, bottom: 372 },
  });
  assert.deepEqual(newHub.viewport.metrics.insets, { top: 0, right: 59, bottom: 21, left: 59 });
});

test('minigame runtime normalizes physical-pixel safeArea and capsule coordinates by DPR', async (t) => {
  assert.deepEqual(
    normalizeMinigameSafeArea({ top: 282, left: 0, right: 2340, bottom: 4860 }, 390, 844, 6),
    { top: 47, right: 0, bottom: 34, left: 0 },
  );
  assert.equal(
    normalizeMinigameCapsuleBottom({ bottom: 528, right: 2280, height: 192 }, 390, 844, 6, 47),
    88,
  );

  const ns = {
    getWindowInfo: () => ({
      windowWidth: 390,
      windowHeight: 844,
      pixelRatio: 6,
      safeArea: { top: 282, left: 0, right: 2340, bottom: 4860 },
    }),
    getMenuButtonBoundingClientRect: () => ({ bottom: 528, right: 2280, height: 192 }),
    getLaunchOptionsSync: () => ({ query: {} }),
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {},
  };
  const hub = await start(t, createWechatDriver({ namespace: ns }));
  assert.deepEqual(hub.viewport.metrics.insets, { top: 88, right: 0, bottom: 34, left: 0 });
});
