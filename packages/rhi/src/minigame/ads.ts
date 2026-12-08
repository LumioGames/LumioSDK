import type { Handlers } from '../contract.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';
import { miniErrors, type MiniRuntime } from './runtime.js';

interface CloseEvent {
  isEnded?: boolean;
}
interface Ad {
  show(): Promise<void>;
  load?(): Promise<void>;
  hide?(): void;
  destroy?(): void;
  onClose?(cb: (event?: CloseEvent) => void): void;
  offClose?(cb: (event?: CloseEvent) => void): void;
  onError?(cb: (e: unknown) => void): void;
  offError?(cb: (e: unknown) => void): void;
}
type ErrorTable = Readonly<Record<string, FailureCode>>;
const busy = new WeakSet<MiniRuntime>();

function modal<T>(rt: MiniRuntime, create: () => Ad, receipt: (e?: CloseEvent) => Result<T>, errors?: ErrorTable) {
  return async (): Promise<Result<T>> => {
    if (busy.has(rt)) return fail('ad.not_ready');
    busy.add(rt);
    let ad: Ad | undefined;
    let close: ((e?: CloseEvent) => void) | undefined;
    let error: ((e: unknown) => void) | undefined;
    try {
      ad = create();
      if (!ad.onClose) return fail('platform.not_wired', 'Missing completion event');
      const instance = ad;
      return await rt.wait<T>((done) => {
        let settled = false;
        const finish = (result: Result<T>) => {
          settled = true;
          done(result);
        };
        close = (event) => finish(receipt(event));
        error = (reason) => finish(mapError(reason, { ...miniErrors, ...errors }));
        instance.onClose!(close);
        instance.onError?.(error);
        const show = () => {
          if (!rt.ctx.signal.aborted && !settled) return instance.show();
        };
        const started = instance.load ? instance.load().then(show) : show();
        Promise.resolve(started).catch(error);
      });
    } catch (e) {
      return mapError(e, { ...miniErrors, ...errors });
    } finally {
      if (close) ad?.offClose?.(close);
      if (error) ad?.offError?.(error);
      ad?.destroy?.();
      busy.delete(rt);
    }
  };
}
export function rewardedAds(rt: MiniRuntime, errors?: ErrorTable): Handlers {
  const id = rt.options.adUnits?.rewarded;
  if (!id || !rt.has('createRewardedVideoAd')) return {};
  return {
    'ads.rewarded': modal(
      rt,
      () => rt.invoke<Ad>('createRewardedVideoAd', { adUnitId: id }),
      (e) => (e?.isEnded === true ? ok('rewarded' as const) : fail('ad.closed_early')),
      errors,
    ),
  };
}
export function interstitialAds(rt: MiniRuntime, errors?: ErrorTable): Handlers {
  const id = rt.options.adUnits?.interstitial;
  if (!id || !rt.has('createInterstitialAd')) return {};
  return {
    'ads.interstitial': modal(
      rt,
      () => rt.invoke<Ad>('createInterstitialAd', { adUnitId: id }),
      () => ok('finished' as const),
      errors,
    ),
  };
}
export function bannerAds(rt: MiniRuntime, method: string, args: object = {}, errors?: ErrorTable): Handlers {
  const id = rt.options.adUnits?.banner;
  if (!id || !rt.has(method)) return {};
  let banner: Ad | undefined;
  rt.ctx.onCleanup(() => {
    if (banner?.destroy) banner.destroy();
    else banner?.hide?.();
  });
  return {
    async 'ads.banner'(visible) {
      if (!visible) {
        if (banner?.hide) banner.hide();
        else if (banner?.destroy) {
          banner.destroy();
          banner = undefined;
        } else if (banner) return fail('platform.not_wired', 'Cannot hide banner');
        return ok(undefined);
      }
      banner ??= rt.invoke<Ad>(method, {
        adUnitId: id,
        style: rt.options.bannerStyle ?? { left: 0, top: 0, width: 300 },
        ...args,
      });
      try {
        await banner.show();
        return ok(undefined);
      } catch (e) {
        return mapError(e, { ...miniErrors, ...errors });
      }
    },
  };
}
