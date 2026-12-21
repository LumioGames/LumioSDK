import { embeddedHints } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { shellPrivacy } from '../internal/privacy.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { clipboard, copyLink, inviteFrom } from '../internal/share.js';
import { gameplay } from '../internal/gameplay.js';
import { fail, ok } from '../result.js';
export function createPokiDriver(options = {}) {
    return {
        id: 'poki',
        privacyPolicy: shellPrivacy,
        nativeCommunityOnly: true,
        uiHints: { ...embeddedHints, shellHandlesPrivacy: true },
        externalAnalytics: false,
        async connect(ctx) {
            const sdk = options.sdk ?? Reflect.get(globalThis, 'PokiSDK');
            if (!sdk)
                throw new Error('platform.not_wired');
            await sdk.init();
            let busy = false;
            const win = options.window ?? globalThis.window;
            const handlers = {
                ...browserRuntime(ctx, { window: win, fullscreen: false }),
                ...browserStorage(win),
                'gameplay.active': gameplay(() => sdk.gameplayStart(), () => sdk.gameplayStop()),
                'loading.ready': () => {
                    sdk.gameLoadingFinished();
                    return ok(undefined);
                },
            };
            if (sdk.rewardedBreak)
                handlers['ads.rewarded'] = async () => {
                    if (busy)
                        return fail('ad.not_ready');
                    busy = true;
                    try {
                        let started = false;
                        const rewarded = await sdk.rewardedBreak(() => {
                            started = true;
                            ctx.setMuted(true, 'ad');
                        });
                        return rewarded ? ok('rewarded') : fail(started ? 'ad.closed_early' : 'ad.no_fill');
                    }
                    finally {
                        busy = false;
                        ctx.setMuted(false, 'ad');
                    }
                };
            if (sdk.commercialBreak)
                handlers['ads.interstitial'] = async () => {
                    if (busy)
                        return fail('ad.not_ready');
                    busy = true;
                    try {
                        await sdk.commercialBreak(() => ctx.setMuted(true, 'ad'));
                        return ok('finished');
                    }
                    finally {
                        busy = false;
                        ctx.setMuted(false, 'ad');
                    }
                };
            const copy = options.copy ?? clipboard(win?.navigator, win?.document);
            if (copy && options.publicUrl)
                handlers['share.copyLink'] = handlers['share.link'] = copyLink(options, copy);
            if (!options.publicUrl && sdk.shareableURL && copy)
                handlers['share.link'] = async (p) => {
                    const url = await sdk.shareableURL(p.inviteCode ? { [options.inviteParam ?? 'inv']: p.inviteCode } : {});
                    if (!url)
                        return fail('platform.error', 'Empty invitation URL');
                    await copy(url);
                    return ok('copied');
                };
            if (sdk.getURLParam)
                handlers['share.invite'] = () => ok(inviteFrom((k) => sdk.getURLParam(k), options.inviteParam));
            handlers['share.copyLink'] ??= handlers['share.link'];
            return {
                handlers,
                storageKind: browserStorageKind(win),
                studio: {
                    platformKeys: [],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['share_challenge', 'support_author'],
                    allowRemoteCatalog: false,
                },
            };
        },
    };
}
