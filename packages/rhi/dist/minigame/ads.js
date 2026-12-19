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
    let currentPlacement;
    let height = 0;
    let wake;
    let generation = 0;
    const resolveStyle = (placement, width, h) => {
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
    const place = (size) => {
        const style = banner?.style;
        if (!style)
            return;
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
        if (height > 0 || preliminary?.top !== undefined)
            wake?.();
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
        if (!banner?.destroy)
            banner?.hide?.();
        destroy();
    });
    return {
        async 'ads.banner'(show, placement) {
            const request = ++generation;
            wake?.();
            visible = show;
            if (show)
                currentPlacement = placement;
            try {
                if (!show) {
                    if (banner?.hide) {
                        await banner.hide();
                        notifyHidden();
                    }
                    else
                        destroy();
                    return ok(undefined);
                }
                if (!banner) {
                    const { width, height: windowHeight } = rt.metrics;
                    const resolved = resolveStyle(currentPlacement, Math.min(width, 320), 0);
                    const w = Math.min(width, resolved?.width ?? 320);
                    banner = rt.invoke(method, {
                        adUnitId: id,
                        ...args,
                        style: { left: (width - w) / 2, top: windowHeight, width: w, ...resolved },
                    });
                    banner.onResize?.(place);
                }
                place();
                await banner.show();
                if (request !== generation || !visible)
                    return fail('user.cancel');
                place();
                const postStyle = resolveStyle(currentPlacement, Math.min(rt.metrics.width, 320), height);
                if (!height && postStyle?.top === undefined) {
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
