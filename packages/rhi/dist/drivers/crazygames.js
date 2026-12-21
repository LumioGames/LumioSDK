import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { clipboard, copyLink, inviteFrom } from '../internal/share.js';
import { gameplay } from '../internal/gameplay.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok } from '../result.js';
export function createCrazyGamesDriver(options = {}) {
    return {
        id: 'crazygames',
        nativeCommunityOnly: true,
        privacyForExternalAnalytics: true,
        privacyPolicy: { gatedScopes: ['analytics'], autoPromptScopes: [], allowAccountProbeBeforeConsent: true },
        uiHints: embeddedHints,
        async connect(ctx) {
            const sdk = options.sdk ?? Reflect.get(globalThis, 'CrazyGames')?.SDK;
            if (!sdk)
                throw new Error('platform.not_wired');
            await sdk.init();
            if (sdk.environment === 'disabled')
                throw new Error('platform.not_wired');
            const { user, game, ad, data, banner } = sdk;
            let loadingStopped = false;
            game.loadingStart?.();
            let current = null;
            const apply = (u) => {
                current = u;
                ctx.setSession({
                    signedIn: !!u,
                    playerId: u?.__dangerousUserId ?? null,
                    profile: u ? { nickname: u.username, avatarUrl: u.profilePictureUrl || null } : null,
                });
            };
            const handlers = data
                ? storageHandlers(ctx, { get: (k) => data.getItem(k), set: (k, v) => data.setItem(k, v) }, undefined, undefined, options.decodeLegacyEnvelope)
                : {};
            const win = options.window ?? globalThis.window;
            Object.assign(handlers, browserRuntime(ctx, { window: win, locale: () => user?.systemInfo?.locale, fullscreen: false }), browserStorage(win));
            if (user?.isUserAccountAvailable) {
                try {
                    apply(await user.getUser());
                }
                catch {
                    apply(null);
                }
                user.addAuthListener?.(apply);
                ctx.onCleanup(() => user.removeAuthListener?.(apply));
                handlers.profile = async () => {
                    try {
                        apply((await user.getUser()) ?? (await user.showAuthPrompt()));
                    }
                    catch (e) {
                        return mapError(e, { userCancelled: 'user.cancel' });
                    }
                    return current
                        ? ok({ nickname: current.username, avatarUrl: current.profilePictureUrl || null })
                        : fail('user.cancel');
                };
            }
            const settings = (s) => ctx.setMuted(s.muteAudio);
            if (game.settings)
                settings(game.settings);
            game.addSettingsChangeListener?.(settings);
            ctx.onCleanup(() => game.removeSettingsChangeListener?.(settings));
            handlers['gameplay.active'] = gameplay(() => game.gameplayStart(), () => game.gameplayStop());
            handlers['loading.ready'] = () => {
                if (!loadingStopped) {
                    loadingStopped = true;
                    game.loadingStop?.();
                }
                return ok(undefined);
            };
            const copy = options.copy ?? clipboard(win?.navigator, win?.document);
            if (copy && options.publicUrl)
                handlers['share.copyLink'] = handlers['share.link'] = copyLink(options, copy);
            if (!options.publicUrl && game.inviteLink && copy)
                handlers['share.copyLink'] = handlers['share.link'] = async (p) => {
                    const url = game.inviteLink(p.inviteCode ? { [options.inviteParam ?? 'inv']: p.inviteCode } : {});
                    if (!url)
                        return fail('platform.error', 'Empty invitation URL');
                    await copy([p.text, url].filter(Boolean).join(' '));
                    return ok('copied');
                };
            if (game.getInviteParam)
                handlers['share.invite'] = () => ok(inviteFrom((k) => game.getInviteParam(k), options.inviteParam));
            if (ad) {
                let busy = false;
                function request(kind, receipt) {
                    if (busy)
                        return Promise.resolve(fail('ad.not_ready'));
                    busy = true;
                    return new Promise((resolve) => {
                        let settled = false;
                        const done = (r) => {
                            if (settled)
                                return;
                            settled = true;
                            ctx.setMuted(false, 'ad');
                            ctx.signal.removeEventListener('abort', abort);
                            resolve(r);
                        };
                        const abort = () => done(fail('session.disposed'));
                        ctx.signal.addEventListener('abort', abort, { once: true });
                        try {
                            ad.requestAd(kind, {
                                adStarted: () => {
                                    if (!settled)
                                        ctx.setMuted(true, 'ad');
                                },
                                adFinished: () => done(ok(receipt)),
                                adError: (e) => done(mapError(e, { unfilled: 'ad.no_fill', adblock: 'ad.no_fill', adCooldown: 'rate.limited' })),
                            });
                        }
                        catch (e) {
                            done(mapError(e));
                        }
                    }).finally(() => {
                        busy = false;
                    });
                }
                handlers['ads.rewarded'] = () => request('rewarded', 'rewarded');
                handlers['ads.interstitial'] = () => request('midgame', 'finished');
            }
            if (banner) {
                const shown = new Set();
                ctx.onCleanup(() => {
                    for (const id of shown)
                        banner.clearBanner(id);
                });
                handlers['ads.banner'] = async (visible, id) => {
                    if (!id)
                        return fail('input.invalid', 'Expected banner container ID');
                    if (visible) {
                        await banner.requestResponsiveBanner(id);
                        shown.add(id);
                    }
                    else {
                        banner.clearBanner(id);
                        shown.delete(id);
                    }
                    return ok(undefined);
                };
            }
            return {
                handlers,
                storageKind: browserStorageKind(win),
                studio: {
                    platformKeys: [],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['share_challenge', 'support_author'],
                    allowRemoteCatalog: false,
                },
                describe: (f) => (f === 'profile' && handlers.profile && !current ? { state: 'need_consent' } : undefined),
            };
        },
    };
}
