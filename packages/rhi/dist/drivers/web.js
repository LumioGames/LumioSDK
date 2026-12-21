import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { noPrivacyGate, shellPrivacy } from '../internal/privacy.js';
import { allowsDownload, downloadHandler } from '../internal/download.js';
import { browserStorage, browserStorageKind, localHandlers, memoryStorage } from '../internal/local.js';
import { clipboard, copyLink, inviteFrom, publicLink } from '../internal/share.js';
import { isValidHttpUrl } from '../internal/community.js';
import { readSearchParams } from '../internal/studio.js';
import { fail, ok } from '../result.js';
export function createWebDriver(options = {}) {
    const win = options.window ?? globalThis.window;
    const nav = options.navigator ?? win?.navigator ?? globalThis.navigator;
    const topLevel = !!win && win.top === win;
    const shell = options.host === 'youtube-playables';
    const memory = shell || options.storage === 'memory' || browserStorageKind(win) === 'memory' ? memoryStorage() : undefined;
    const hints = {
        ...embeddedHints,
        shellControlsFullscreen: !topLevel,
        allowsPopups: topLevel,
        ...options.uiHints,
        allowsDownloads: options.uiHints?.allowsDownloads !== false && allowsDownload(win, options.uiHints?.allowsDownloads),
    };
    return {
        id: 'web',
        privacyPolicy: shell ? shellPrivacy : hints.privacy ? { mode: hints.privacy } : noPrivacyGate,
        uiHints: shell ? { ...embeddedHints, shellHandlesPrivacy: true } : hints,
        exclusive: shell,
        nativeCommunityOnly: shell,
        externalAnalytics: !shell,
        connect(ctx) {
            const handlers = {
                ...browserRuntime(ctx, { window: win, locale: () => nav?.language, fullscreen: !shell }),
                ...(memory ? localHandlers(memory) : browserStorage(win)),
            };
            if (shell)
                return { handlers, storageKind: 'memory' };
            const copy = clipboard(nav, win?.document, options.manualCopy);
            const community = {};
            if (copy) {
                handlers['share.copyLink'] = copyLink(options, copy);
                community.copyUrl = async (l) => {
                    await copy(l.url);
                    return ok(undefined);
                };
            }
            if (win?.open && hints.allowsPopups)
                community.openUrl = (l) => {
                    const popup = win.open('about:blank', '_blank');
                    if (!popup)
                        return fail('platform.not_granted', 'Popup blocked');
                    popup.opener = null;
                    popup.location.replace(l.url);
                    return ok(undefined);
                };
            const doc = win?.document;
            const policy = doc?.permissionsPolicy ?? doc?.featurePolicy;
            const canShare = !!nav?.share && (policy?.allowsFeature('web-share') ?? true);
            handlers['share.invite'] = () => ok(inviteFrom((k) => new URLSearchParams(win?.location?.search).get(k), options.inviteParam));
            handlers['share.launchParams'] = () => ok(readSearchParams(win?.location?.search));
            if (community.openUrl || community.copyUrl) {
                handlers['studio.openGame'] = async (req) => {
                    const rawUrl = req.target.url;
                    if (!isValidHttpUrl(rawUrl))
                        return fail('input.invalid', 'Missing web game URL');
                    if (community.openUrl) {
                        const r = await community.openUrl({ action: 'openUrl', url: rawUrl });
                        if (r.ok)
                            return ok({ gameId: req.gameId, method: 'openUrl' });
                    }
                    if (community.copyUrl) {
                        const r = await community.copyUrl({ action: 'copyUrl', url: rawUrl });
                        return r.ok ? ok({ gameId: req.gameId, method: 'copyUrl' }) : r;
                    }
                    return fail('platform.not_wired', 'No URL transport');
                };
            }
            if (canShare || copy)
                handlers['share.link'] = async (p) => {
                    const url = publicLink(options, p);
                    if (!url.ok)
                        return url;
                    const data = { title: p.title, text: p.text, url: url.value };
                    if (canShare && nav.share && (!nav.canShare || nav.canShare(data))) {
                        try {
                            await nav.share(data);
                            return ok('shared');
                        }
                        catch (e) {
                            if (e?.name !== 'NotAllowedError' || !copy)
                                throw e;
                        }
                    }
                    return handlers['share.copyLink']?.(p) ?? fail('platform.not_wired');
                };
            if (canShare && nav.canShare)
                handlers['share.image'] = async (image) => {
                    if (!image.file || !nav.canShare({ files: [image.file] }))
                        return fail('platform.not_wired');
                    await nav.share({ title: image.title, files: [image.file] });
                    return ok('shared');
                };
            if (hints.allowsDownloads)
                handlers['media.saveImage'] = downloadHandler(win, options.saveImage);
            return {
                handlers,
                community,
                studio: {
                    platformKeys: ['web'],
                    catalogMode: 'remote-with-fallback',
                    defaultGrowthTasks: ['community_post', 'share_challenge'],
                    allowRemoteCatalog: true,
                },
                storageKind: memory ? 'memory' : 'local',
            };
        },
    };
}
