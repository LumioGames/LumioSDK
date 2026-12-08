import { fail, mapError, ok } from '../result.js';
import { miniErrors } from './runtime.js';
const busy = new WeakSet();
function modal(rt, create, receipt, errors) {
    return async () => {
        if (busy.has(rt))
            return fail('ad.not_ready');
        busy.add(rt);
        let ad;
        let close;
        let error;
        try {
            ad = create();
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
                    if (!rt.ctx.signal.aborted && !settled)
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
            ad?.destroy?.();
            busy.delete(rt);
        }
    };
}
export function rewardedAds(rt, errors) {
    const id = rt.options.adUnits?.rewarded;
    if (!id || !rt.has('createRewardedVideoAd'))
        return {};
    return {
        'ads.rewarded': modal(rt, () => rt.invoke('createRewardedVideoAd', { adUnitId: id }), (e) => (e?.isEnded === true ? ok('rewarded') : fail('ad.closed_early')), errors),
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
    rt.ctx.onCleanup(() => {
        if (banner?.destroy)
            banner.destroy();
        else
            banner?.hide?.();
    });
    return {
        async 'ads.banner'(visible) {
            if (!visible) {
                if (banner?.hide)
                    banner.hide();
                else if (banner?.destroy) {
                    banner.destroy();
                    banner = undefined;
                }
                else if (banner)
                    return fail('platform.not_wired', 'Cannot hide banner');
                return ok(undefined);
            }
            banner ??= rt.invoke(method, {
                adUnitId: id,
                style: rt.options.bannerStyle ?? { left: 0, top: 0, width: 300 },
                ...args,
            });
            try {
                await banner.show();
                return ok(undefined);
            }
            catch (e) {
                return mapError(e, { ...miniErrors, ...errors });
            }
        },
    };
}
