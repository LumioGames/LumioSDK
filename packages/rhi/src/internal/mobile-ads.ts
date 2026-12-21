import type { DriverContext, Handlers, MaybePromise } from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';

export interface PluginListener {
  remove(): MaybePromise<void>;
}
export interface AdMobPlugin {
  initialize?(): Promise<unknown>;
  requestConsentInfo(): Promise<{ canRequestAds: boolean; status?: string; isConsentFormAvailable?: boolean }>;
  showConsentForm?(): Promise<{ canRequestAds: boolean }>;
  trackingAuthorizationStatus?(): Promise<{ status: string }>;
  requestTrackingAuthorization?(): Promise<unknown>;
  addListener(event: string, listener: (event: any) => void): Promise<PluginListener>;
  prepareRewardVideoAd?(o: { adId: string }): Promise<unknown>;
  showRewardVideoAd?(): Promise<{ amount?: number; type?: string } | void>;
  prepareInterstitial?(o: { adId: string }): Promise<unknown>;
  showInterstitial?(): Promise<unknown>;
  showBanner?(o: { adId: string; position: 'BOTTOM_CENTER'; adSize: 'ADAPTIVE_BANNER' }): Promise<unknown>;
  removeBanner?(): Promise<unknown>;
}
export type AdUnits = Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
type Modal = 'rewarded' | 'interstitial';
// Android GMA: 3 (ERROR_CODE_NO_FILL), 9 (MEDIATION_NO_FILL); iOS GMA: 1 (GADErrorNoFill), 9 (GADErrorMediationNoFill).
const AD_ERROR_MAP = {
  1: 'ad.no_fill',
  3: 'ad.no_fill',
  9: 'ad.no_fill',
  NO_FILL: 'ad.no_fill',
  REWARDED_AD_CANCELLED: 'ad.closed_early',
} as const;
// Recheck age on use, with a margin before the native one-hour expiry.
const PRELOAD_TTL_MS = 50 * 60_000;

export async function mobileAds(
  ctx: DriverContext,
  ads: AdMobPlugin,
  units: AdUnits,
  tracking: boolean,
): Promise<Handlers> {
  let consent = false;
  let initialized = false;
  let retryExplicitly = false;
  let asking: Promise<Result<void>> | undefined;
  let prompt: Promise<Result<void>> | undefined;
  const privacy = ctx.privacy;
  const canDisplay = () => consent && (!privacy?.policy.gatedScopes.includes('ads') || privacy.status === 'granted');
  type PreloadSlot = {
    id: string;
    readyAt: number | null;
    pending: Promise<void> | null;
    timer: ReturnType<typeof setTimeout> | null;
    failLoad?: (error: unknown) => void;
  };
  const slots: Partial<Record<Modal, PreloadSlot>> = {};

  function isFresh(slot: PreloadSlot): boolean {
    const age = slot.readyAt === null ? Infinity : Date.now() - slot.readyAt;
    return age >= 0 && age < PRELOAD_TTL_MS;
  }

  function clearPreloadTimer(slot: PreloadSlot): void {
    if (slot.timer !== null) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  function prepare(kind: Modal): Promise<void> {
    const slot = slots[kind];
    if (!slot) return Promise.resolve();
    clearPreloadTimer(slot);
    if (isFresh(slot)) return Promise.resolve();
    if (slot.pending) return slot.pending;
    slot.readyAt = null;
    // The native event can arrive before the bridge rejects, or be the only failure signal.
    slot.pending = new Promise<void>((resolve, reject) => {
      slot.failLoad = reject;
      const request = kind === 'rewarded'
        ? ads.prepareRewardVideoAd!({ adId: slot.id })
        : ads.prepareInterstitial!({ adId: slot.id });
      request.then(() => resolve(), reject);
    })
      .then(() => {
        if (!ctx.signal.aborted) slot.readyAt = Date.now();
      })
      .finally(() => {
        slot.pending = null;
        slot.failLoad = undefined;
      });
    return slot.pending;
  }

  function schedulePreload(kind: Modal): void {
    const slot = slots[kind];
    if (!slot || ctx.signal.aborted || !consent || isFresh(slot) || slot.pending || slot.timer !== null) return;
    slot.timer = setTimeout(() => {
      slot.timer = null;
      if (ctx.signal.aborted || !canDisplay() || isFresh(slot) || slot.pending) return;
      void prepare(kind).catch(() => {});
    }, 0);
  }

  async function authorize(): Promise<Result<void>> {
    if (canDisplay()) return ok(undefined);
    consent = false;
    retryExplicitly = false;
    const info = await ads.requestConsentInfo();
    if (ctx.signal.aborted) return fail('session.disposed');
    const result =
      info.status === 'REQUIRED' && info.isConsentFormAvailable && ads.showConsentForm
        ? await ads.showConsentForm()
        : info;
    if (ctx.signal.aborted) return fail('session.disposed');
    if (!result.canRequestAds) return fail('user.denied_privacy');
    if (tracking) {
      const status = await ads.trackingAuthorizationStatus?.();
      if (ctx.signal.aborted) return fail('session.disposed');
      if (status?.status === 'notDetermined') await ads.requestTrackingAuthorization?.();
      tracking = false;
    }
    if (ctx.signal.aborted) return fail('session.disposed');
    if (!initialized) await ads.initialize?.();
    if (ctx.signal.aborted) return fail('session.disposed');
    initialized = true;
    consent = true;
    schedulePreload('rewarded');
    schedulePreload('interstitial');
    return ok(undefined);
  }
  const handlers: Handlers = {
    'compliance.privacy': () =>
      (asking ??= authorize()
        .catch((error) => {
          // An explicit preflight failure needs an explicit retry. A failed automatic
          // preflight can retry at the next placement unless the player declined.
          retryExplicitly = !prompt;
          return mapError(error);
        })
        .finally(() => {
          asking = undefined;
        })),
  };
  // Concurrent placements share both the native check and the Hub's consent update.
  async function requestForDisplay(): Promise<Result<void>> {
    if (!privacy?.policy.autoPromptScopes.includes('ads') || privacy.status === 'denied' || retryExplicitly)
      return fail('user.denied_privacy');
    const result = await (prompt ??= privacy.request().finally(() => {
      prompt = undefined;
    }));
    if (!result.ok) return result;
    if (ctx.signal.aborted) return fail('session.disposed');
    return canDisplay() ? ok(undefined) : fail('user.denied_privacy');
  }
  type Presentation = {
    kind: Modal;
    earned: boolean;
    showed: boolean;
    settle: (r: Result<void>) => void;
    failShow: (error: unknown) => void;
  };
  let busy = false;
  let presenting: Presentation | undefined;
  ctx.onCleanup(() => {
    for (const slot of Object.values(slots)) {
      clearPreloadTimer(slot);
      slot.failLoad?.(fail('session.disposed'));
      slot.readyAt = null;
    }
    presenting?.settle(fail('session.disposed'));
  });
  // A successful show call can resolve before display. Only dismissal completes the ad.
  function present(kind: Modal): Promise<Result<void>> {
    return new Promise((settle, failShow) => {
      const attempt: Presentation = { kind, earned: false, showed: false, settle, failShow };
      presenting = attempt;
      if (kind === 'rewarded') {
        ads.showRewardVideoAd!().then((reward) => {
          if (reward && Number(reward.amount) > 0) attempt.earned = true;
        }, failShow);
      } else ads.showInterstitial!().catch(failShow);
    });
  }
  const show = async (kind: Modal): Promise<Result<void>> => {
    if (!canDisplay()) {
      const authorized = await requestForDisplay();
      if (!authorized.ok) return authorized;
    }
    if (busy) return fail('ad.not_ready');
    const slot = slots[kind];
    if (!slot) return fail('platform.not_wired');
    busy = true;
    let retry = isFresh(slot);
    try {
      for (;;) {
        await prepare(kind);
        if (ctx.signal.aborted) return fail('session.disposed');
        if (!canDisplay()) return fail('user.denied_privacy');
        slot.readyAt = null;
        try {
          const result = await present(kind);
          if (result.ok || result.code === 'ad.closed_early') schedulePreload(kind);
          return result;
        } catch (error) {
          const failure = mapError(error, AD_ERROR_MAP);
          if (failure.code === 'ad.closed_early') schedulePreload(kind);
          if (!retry || presenting?.showed || presenting?.earned || ctx.signal.aborted ||
              failure.code === 'ad.closed_early' || failure.code === 'user.cancel') return failure;
          retry = false;
        } finally {
          // Ignore a duplicate FailedToShow while the replacement is loading.
          presenting = undefined;
        }
      }
    } catch (error) {
      return mapError(error, AD_ERROR_MAP);
    } finally {
      busy = false;
      ctx.setMuted(false, 'ad');
    }
  };
  async function on(event: string, callback: (value: unknown) => void) {
    const handle = await ads.addListener(event, callback);
    ctx.onCleanup(() => {
      void Promise.resolve(handle.remove()).catch(() => {});
    });
  }
  for (const kind of ['rewarded', 'interstitial'] as const) {
    const id = units[kind];
    if (!id || !ads.addListener) continue;
    const rewarded = kind === 'rewarded';
    if (
      rewarded
        ? !ads.prepareRewardVideoAd || !ads.showRewardVideoAd
        : !ads.prepareInterstitial || !ads.showInterstitial
    )
      continue;
    const slot: PreloadSlot = { id, readyAt: null, pending: null, timer: null };
    slots[kind] = slot;
    const prefix = rewarded ? 'onRewardedVideoAd' : 'interstitialAd';
    await on(prefix + 'Showed', () => {
      if (presenting?.kind === kind) {
        presenting.showed = true;
        ctx.setMuted(true, 'ad');
      }
    });
    if (rewarded)
      await on(prefix + 'Reward', () => {
        if (presenting?.kind === kind) presenting.earned = true;
      });
    await on(prefix + 'Dismissed', () => {
      if (presenting?.kind === kind)
        presenting.settle(!rewarded || presenting.earned ? ok(undefined) : fail('ad.closed_early'));
    });
    await on(prefix + 'FailedToShow', (error) => {
      if (presenting?.kind === kind) presenting.failShow(error);
    });
    await on(prefix + 'FailedToLoad', (error) => {
      // Android also reports a missing native handle as FailedToLoad after rejecting show().
      const failure = mapError(error, AD_ERROR_MAP);
      if (failure.nativeCode === '-1' && failure.detail?.includes('not prepared')) {
        if (presenting?.kind === kind) presenting.failShow(failure);
        return;
      }
      slot.readyAt = null;
      if (slot.failLoad) slot.failLoad(failure);
      else if (presenting?.kind === kind && !presenting.showed && !presenting.earned)
        presenting.settle(failure);
    });
    if (rewarded)
      handlers['ads.rewarded'] = async () => {
        const r = await show(kind);
        return r.ok ? ok('rewarded') : r;
      };
    else
      handlers['ads.interstitial'] = async () => {
        const r = await show(kind);
        return r.ok ? ok('finished') : r;
      };
  }
  if (units.banner && ads.showBanner && ads.removeBanner) {
    let shown = false;
    ctx.onCleanup(() => {
      if (shown) void ads.removeBanner!().catch(() => {});
    });
    handlers['ads.banner'] = async (visible) => {
      if (visible && !canDisplay()) {
        const authorized = await requestForDisplay();
        if (!authorized.ok) return authorized;
      }
      if (visible)
        await ads.showBanner!({ adId: units.banner!, position: 'BOTTOM_CENTER', adSize: 'ADAPTIVE_BANNER' });
      else await ads.removeBanner!();
      shown = visible;
      if (shown && ctx.signal.aborted) await ads.removeBanner!();
      return ok(undefined);
    };
  }
  return handlers;
}
