import { fail, mapError, ok } from '../result.js';
export async function mobileAds(ctx, ads, units, tracking) {
    let consent = false, initialized = false;
    let asking;
    async function authorize() {
        consent = false;
        const info = await ads.requestConsentInfo();
        if (ctx.signal.aborted)
            return fail('session.disposed');
        const result = info.status === 'REQUIRED' && info.isConsentFormAvailable && ads.showConsentForm
            ? await ads.showConsentForm()
            : info;
        if (!result.canRequestAds)
            return fail('user.denied_privacy');
        if (tracking && (await ads.trackingAuthorizationStatus?.())?.status === 'notDetermined')
            await ads.requestTrackingAuthorization?.();
        if (ctx.signal.aborted)
            return fail('session.disposed');
        if (!initialized) {
            await ads.initialize?.();
            initialized = true;
        }
        consent = true;
        return ok(undefined);
    }
    const handlers = {
        'compliance.privacy': () => (asking ??= authorize().finally(() => {
            asking = undefined;
        })),
    };
    let flight;
    ctx.onCleanup(() => {
        flight?.settle(fail('session.disposed'));
    });
    const show = async (kind, id) => {
        if (!consent)
            return fail('user.denied_privacy');
        if (flight)
            return fail('ad.not_ready');
        let settle;
        const completed = new Promise((resolve) => {
            settle = resolve;
        });
        const current = { kind, earned: false, settle };
        flight = current;
        // Preparation and display can outlive a cancellation or a native dismissal.
        void (async () => {
            try {
                if (kind === 'rewarded')
                    await ads.prepareRewardVideoAd({ adId: id });
                else
                    await ads.prepareInterstitial({ adId: id });
                if (ctx.signal.aborted || current !== flight)
                    return;
                if (kind === 'rewarded') {
                    const reward = await ads.showRewardVideoAd();
                    if (reward && Number(reward.amount) > 0)
                        current.earned = true;
                }
                else
                    await ads.showInterstitial();
            }
            catch (e) {
                settle(mapError(e, { 3: 'ad.no_fill', NO_FILL: 'ad.no_fill' }));
            }
        })();
        try {
            return await completed;
        }
        finally {
            flight = undefined;
            ctx.setMuted(false, 'ad');
        }
    };
    async function on(event, callback) {
        const handle = await ads.addListener(event, callback);
        ctx.onCleanup(() => {
            void Promise.resolve(handle.remove()).catch(() => { });
        });
    }
    for (const kind of ['rewarded', 'interstitial']) {
        const id = units[kind];
        if (!id || !ads.addListener)
            continue;
        const rewarded = kind === 'rewarded';
        if (rewarded
            ? !ads.prepareRewardVideoAd || !ads.showRewardVideoAd
            : !ads.prepareInterstitial || !ads.showInterstitial)
            continue;
        const prefix = rewarded ? 'onRewardedVideoAd' : 'interstitialAd';
        await on(prefix + 'Showed', () => {
            if (flight?.kind === kind)
                ctx.setMuted(true, 'ad');
        });
        if (rewarded)
            await on(prefix + 'Reward', () => {
                if (flight?.kind === kind)
                    flight.earned = true;
            });
        await on(prefix + 'Dismissed', () => {
            if (flight?.kind === kind)
                flight.settle(!rewarded || flight.earned ? ok(undefined) : fail('ad.closed_early'));
        });
        const failed = (e) => {
            if (flight?.kind === kind)
                flight.settle(mapError(e, { 3: 'ad.no_fill', NO_FILL: 'ad.no_fill' }));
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
            if (shown)
                void ads.removeBanner().catch(() => { });
        });
        handlers['ads.banner'] = async (visible) => {
            if (visible && !consent)
                return fail('user.denied_privacy');
            if (visible)
                await ads.showBanner({ adId: units.banner, position: 'BOTTOM_CENTER', adSize: 'ADAPTIVE_BANNER' });
            else
                await ads.removeBanner();
            shown = visible;
            if (shown && ctx.signal.aborted)
                await ads.removeBanner();
            return ok(undefined);
        };
    }
    return handlers;
}
