import type { Handlers } from '../contract.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';
import { miniErrors, type MiniRuntime } from './runtime.js';

interface CloseEvent {
  isEnded?: boolean;
}
interface Ad {
  show(): Promise<void>;
  load?(): Promise<void>;
  hide?(): unknown;
  style?: { left?: number; top?: number; width?: number; realHeight?: number };
  onResize?(cb: (size: { height: number; width?: number }) => void): void;
  offResize?(cb: (size: { height: number; width?: number }) => void): void;
  destroy?(): void;
  onClose?(cb: (event?: CloseEvent) => void): void;
  offClose?(cb: (event?: CloseEvent) => void): void;
  onError?(cb: (e: unknown) => void): void;
  offError?(cb: (e: unknown) => void): void;
}
type ErrorTable = Readonly<Record<string, FailureCode>>;
const busy = new WeakSet<MiniRuntime>();

function modal<T>(
  rt: MiniRuntime,
  create: (placement?: string) => Ad,
  receipt: (e?: CloseEvent) => Result<T>,
  errors?: ErrorTable,
  reusable = false,
) {
  return async (placement?: string): Promise<Result<T>> => {
    if (busy.has(rt)) return fail('ad.not_ready');
    busy.add(rt);
    let ad: Ad | undefined;
    let close: ((e?: CloseEvent) => void) | undefined;
    let error: ((e: unknown) => void) | undefined;
    try {
      ad = create(placement);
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
          if (rt.ctx.signal.aborted || settled) return;
          rt.ctx.setMuted(true, 'ad');
          return instance.show();
        };
        const started = instance.load ? instance.load().then(show) : show();
        Promise.resolve(started).catch(error);
      });
    } catch (e) {
      return mapError(e, { ...miniErrors, ...errors });
    } finally {
      if (close) ad?.offClose?.(close);
      if (error) ad?.offError?.(error);
      rt.ctx.setMuted(false, 'ad');
      if (!reusable) ad?.destroy?.();
      busy.delete(rt);
    }
  };
}
export function rewardedAds(rt: MiniRuntime, errors?: ErrorTable): Handlers {
  const id = rt.options.adUnits?.rewarded;
  if ((!id && !Object.keys(rt.options.rewardedPlacements ?? {}).length) || !rt.has('createRewardedVideoAd'))
    return {};
  const ads = new Map<string, Ad>();
  rt.ctx.onCleanup(() => {
    for (const ad of ads.values()) ad.destroy?.();
    ads.clear();
  });
  return {
    'ads.rewarded': modal(
      rt,
      (placement) => {
        const adUnitId = rt.options.rewardedPlacements?.[placement ?? ''] ?? id;
        if (!adUnitId) throw fail('platform.not_wired', 'Missing rewarded placement');
        let ad = ads.get(adUnitId);
        if (!ad) {
          ad = rt.invoke<Ad>('createRewardedVideoAd', { adUnitId });
          ads.set(adUnitId, ad);
        }
        return ad;
      },
      (e) => (e?.isEnded === true ? ok('rewarded' as const) : fail('ad.closed_early')),
      errors,
      true,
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
  let visible = false;
  let currentPlacement: string | undefined;
  let height = 0;
  let wake: (() => void) | undefined;
  let generation = 0;
  const resolveStyle = (placement: string | undefined, width: number, h: number) => {
    const bs = rt.options.bannerStyle;
    return typeof bs === 'function' ? bs({ placement, width, height: h, win: rt.metrics }) : bs;
  };
  const notifyHidden = () => {
    rt.options.onBannerLayout?.({
      visible: false,
      placement: currentPlacement,
      top: 0,
      left: 0,
      width: 0,
      height: 0,
      win: rt.metrics,
    });
  };
  const place = (size?: { height: number }) => {
    const style = banner?.style;
    if (!style) return;
    height = size?.height || height || style.realHeight || 0;
    const win = rt.metrics;
    const preliminary = resolveStyle(currentPlacement, Math.min(win.width, 320), height);
    const width = Math.min(win.width, preliminary?.width ?? 320);
    const left = preliminary?.left ?? Math.max(0, (win.width - width) / 2);
    const top = preliminary?.top ?? Math.max(0, win.height - win.insets.bottom - height);
    style.width = width;
    style.left = left;
    style.top = top;
    if (visible) {
      rt.options.onBannerLayout?.({
        visible: true,
        placement: currentPlacement,
        top,
        left,
        width,
        height: height || style.realHeight || 0,
        win,
      });
    }
    if (height > 0 || preliminary?.top !== undefined) wake?.();
  };
  rt.on('WindowResize', () => place());
  const destroy = () => {
    banner?.offResize?.(place);
    banner?.destroy?.();
    banner = undefined;
    height = 0;
    notifyHidden();
  };
  rt.ctx.onCleanup(() => {
    generation++;
    visible = false;
    wake?.();
    if (!banner?.destroy) banner?.hide?.();
    destroy();
  });
  return {
    async 'ads.banner'(show, placement) {
      const request = ++generation;
      wake?.();
      visible = show;
      if (show) currentPlacement = placement;
      try {
        if (!show) {
          if (banner?.hide) {
            await banner.hide();
            notifyHidden();
          } else destroy();
          return ok(undefined);
        }
        if (!banner) {
          const { width, height: windowHeight } = rt.metrics;
          const resolved = resolveStyle(currentPlacement, Math.min(width, 320), 0);
          const w = Math.min(width, resolved?.width ?? 320);
          banner = rt.invoke<Ad>(method, {
            adUnitId: id,
            ...args,
            style: { left: (width - w) / 2, top: windowHeight, width: w, ...resolved },
          });
          banner.onResize?.(place);
        }
        place();
        await banner.show();
        if (request !== generation || !visible) return fail('user.cancel');
        place();
        const postStyle = resolveStyle(currentPlacement, Math.min(rt.metrics.width, 320), height);
        if (!height && postStyle?.top === undefined) {
          if (banner.onResize && banner.style)
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 600);
              wake = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          if (request !== generation) return fail('user.cancel');
          wake = undefined;
          if (!height) {
            if (banner.hide) await banner.hide();
            else destroy();
            return fail('platform.error', 'Banner size unavailable');
          }
        }
        return ok(undefined);
      } catch (e) {
        if (request === generation) destroy();
        return mapError(e, { ...miniErrors, ...errors });
      }
    },
  };
}
