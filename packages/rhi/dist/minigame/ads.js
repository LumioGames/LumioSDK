import { fail, mapError, ok } from '../result.js';
import { miniErrors } from './runtime.js';
const busy = new WeakSet();
function modal(rt, create, receipt, errors, reusable = false) {
    return async (placement) => {
        if (busy.has(rt))
            return fail('ad.not_ready');
        busy.add(rt);
        let ad;
        let close;
        let error;
        try {
            ad = create(placement);
            if (!ad.onClose)
                return fail('platform.not_wired', 'Missing completion event');
            const instance = ad;
            return await rt.wait((done) => {
                let settled = false;
                const finish = (result) => {
                    settled = true;
                    done(result);
                };
                close = (event) => finish(receipt(event));
                error = (reason) => finish(mapError(reason, { ...miniErrors, ...errors }));
                instance.onClose(close);
                instance.onError?.(error);
                const show = () => {
                    if (rt.ctx.signal.aborted || settled)
                        return;
                    rt.ctx.setMuted(true, 'ad');
                    return instance.show();
                };
                const started = instance.load ? instance.load().then(show) : show();
                Promise.resolve(started).catch(error);
            });
        }
        catch (e) {
            return mapError(e, { ...miniErrors, ...errors });
        }
        finally {
            if (close)
                ad?.offClose?.(close);
            if (error)
                ad?.offError?.(error);
            rt.ctx.setMuted(false, 'ad');
            if (!reusable)
                ad?.destroy?.();
            busy.delete(rt);
        }
    };
}
export function rewardedAds(rt, errors) {
    const id = rt.options.adUnits?.rewarded;
    if ((!id && !Object.keys(rt.options.rewardedPlacements ?? {}).length) || !rt.has('createRewardedVideoAd'))
        return {};
    const ads = new Map();
    rt.ctx.onCleanup(() => {
        for (const ad of ads.values())
            ad.destroy?.();
        ads.clear();
    });
    return {
        'ads.rewarded': modal(rt, (placement) => {
            const adUnitId = rt.options.rewardedPlacements?.[placement ?? ''] ?? id;
            if (!adUnitId)
                throw fail('platform.not_wired', 'Missing rewarded placement');
            let ad = ads.get(adUnitId);
            if (!ad) {
                ad = rt.invoke('createRewardedVideoAd', { adUnitId });
                ads.set(adUnitId, ad);
            }
            return ad;
        }, (e) => (e?.isEnded === true ? ok('rewarded') : fail('ad.closed_early')), errors, true),
    };
}
export function interstitialAds(rt, errors) {
    const id = rt.options.adUnits?.interstitial;
    if (!id || !rt.has('createInterstitialAd'))
        return {};
    return {
        'ads.interstitial': modal(rt, () => rt.invoke('createInterstitialAd', { adUnitId: id }), () => ok('finished'), errors),
    };
}
export function bannerAds(rt, method, args = {}, errors) {
    const id = rt.options.adUnits?.banner;
    if (!id || !rt.has(method))
        return {};
    let banner;
    let visible = false;
    let height = 0;
    let wake;
    let generation = 0;
    const place = (size) => {
        const style = banner?.style;
        if (!style)
            return;
        height = size?.height || height || style.realHeight || 0;
        const win = rt.metrics;
        const width = Math.min(win.width, rt.options.bannerStyle?.width ?? 320);
        style.width = width;
        style.left = rt.options.bannerStyle?.left ?? Math.max(0, (win.width - width) / 2);
        style.top = rt.options.bannerStyle?.top ?? Math.max(0, win.height - win.insets.bottom - height);
        if (height > 0 || rt.options.bannerStyle?.top !== undefined)
            wake?.();
    };
    rt.on('WindowResize', () => place());
    const destroy = () => {
        banner?.offResize?.(place);
        banner?.destroy?.();
        banner = undefined;
        height = 0;
    };
    rt.ctx.onCleanup(() => {
        generation++;
        wake?.();
        if (!banner?.destroy)
            banner?.hide?.();
        destroy();
    });
    return {
        async 'ads.banner'(show) {
            const request = ++generation;
            wake?.();
            visible = show;
            try {
                if (!show) {
                    if (banner?.hide)
                        await banner.hide();
                    else
                        destroy();
                    return ok(undefined);
                }
                if (!banner) {
                    const { width, height: windowHeight } = rt.metrics;
                    const w = Math.min(width, rt.options.bannerStyle?.width ?? 320);
                    banner = rt.invoke(method, {
                        adUnitId: id,
                        ...args,
                        style: { left: (width - w) / 2, top: windowHeight, width: w, ...rt.options.bannerStyle },
                    });
                    banner.onResize?.(place);
                }
                place();
                await banner.show();
                if (request !== generation || !visible)
                    return fail('user.cancel');
                place();
                if (!height && rt.options.bannerStyle?.top === undefined) {
                    if (banner.onResize && banner.style)
                        await new Promise((resolve) => {
                            const timer = setTimeout(resolve, 600);
                            wake = () => {
                                clearTimeout(timer);
                                resolve();
                            };
                        });
                    if (request !== generation)
                        return fail('user.cancel');
                    wake = undefined;
                    if (!height) {
                        if (banner.hide)
                            await banner.hide();
                        else
                            destroy();
                        return fail('platform.error', 'Banner size unavailable');
                    }
                }
                return ok(undefined);
            }
            catch (e) {
                if (request === generation)
                    destroy();
                return mapError(e, { ...miniErrors, ...errors });
            }
        },
    };
}
