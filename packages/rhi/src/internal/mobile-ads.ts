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
export async function mobileAds(
  ctx: DriverContext,
  ads: AdMobPlugin,
  units: AdUnits,
  tracking: boolean,
): Promise<Handlers> {
  let consent = false,
    initialized = false;
  let asking: Promise<Result<void>> | undefined;
  async function authorize(): Promise<Result<void>> {
    consent = false;
    const info = await ads.requestConsentInfo();
    if (ctx.signal.aborted) return fail('session.disposed');
    const result =
      info.status === 'REQUIRED' && info.isConsentFormAvailable && ads.showConsentForm
        ? await ads.showConsentForm()
        : info;
    if (!result.canRequestAds) return fail('user.denied_privacy');
    if (tracking && (await ads.trackingAuthorizationStatus?.())?.status === 'notDetermined')
      await ads.requestTrackingAuthorization?.();
    if (ctx.signal.aborted) return fail('session.disposed');
    if (!initialized) {
      await ads.initialize?.();
      initialized = true;
    }
    consent = true;
    return ok(undefined);
  }
  const handlers: Handlers = {
    'compliance.privacy': () =>
      (asking ??= authorize().finally(() => {
        asking = undefined;
      })),
  };
  type Flight = { kind: Modal; earned: boolean; settle: (r: Result<void>) => void };
  let flight: Flight | undefined;
  ctx.onCleanup(() => {
    flight?.settle(fail('session.disposed'));
  });
  const show = async (kind: Modal, id: string): Promise<Result<void>> => {
    if (!consent) return fail('user.denied_privacy');
    if (flight) return fail('ad.not_ready');
    let settle!: (r: Result<void>) => void;
    const completed = new Promise<Result<void>>((resolve) => {
      settle = resolve;
    });
    const current: Flight = { kind, earned: false, settle };
    flight = current;
    // Preparation and display can outlive a cancellation or a native dismissal.
    void (async () => {
      try {
        if (kind === 'rewarded') await ads.prepareRewardVideoAd!({ adId: id });
        else await ads.prepareInterstitial!({ adId: id });
        if (ctx.signal.aborted || current !== flight) return;
        if (kind === 'rewarded') {
          const reward = await ads.showRewardVideoAd!();
          if (reward && Number(reward.amount) > 0) current.earned = true;
        } else await ads.showInterstitial!();
      } catch (e) {
        settle(mapError(e, { 3: 'ad.no_fill', NO_FILL: 'ad.no_fill' }));
      }
    })();
    try {
      return await completed;
    } finally {
      flight = undefined;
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
    const prefix = rewarded ? 'onRewardedVideoAd' : 'interstitialAd';
    await on(prefix + 'Showed', () => {
      if (flight?.kind === kind) ctx.setMuted(true, 'ad');
    });
    if (rewarded)
      await on(prefix + 'Reward', () => {
        if (flight?.kind === kind) flight.earned = true;
      });
    await on(prefix + 'Dismissed', () => {
      if (flight?.kind === kind)
        flight.settle(!rewarded || flight.earned ? ok(undefined) : fail('ad.closed_early'));
    });
    const failed = (e: unknown) => {
      if (flight?.kind === kind) flight.settle(mapError(e, { 3: 'ad.no_fill', NO_FILL: 'ad.no_fill' }));
    };
    await on(prefix + 'FailedToShow', failed);
    await on(prefix + 'FailedToLoad', failed);
    if (rewarded)
      handlers['ads.rewarded'] = async () => {
        const r = await show(kind, id);
        return r.ok ? ok('rewarded') : r;
      };
    else
      handlers['ads.interstitial'] = async () => {
        const r = await show(kind, id);
        return r.ok ? ok('finished') : r;
      };
  }
  if (units.banner && ads.showBanner && ads.removeBanner) {
    let shown = false;
    ctx.onCleanup(() => {
      if (shown) void ads.removeBanner!().catch(() => {});
    });
    handlers['ads.banner'] = async (visible) => {
      if (visible && !consent) return fail('user.denied_privacy');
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
