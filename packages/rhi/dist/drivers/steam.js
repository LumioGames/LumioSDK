import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { isValidHttpUrl } from '../internal/community.js';
import { fail, mapError, ok } from '../result.js';
const languages = {
    schinese: 'zh-CN',
    tchinese: 'zh-TW',
    english: 'en',
    japanese: 'ja',
    koreana: 'ko',
    french: 'fr',
    german: 'de',
    spanish: 'es',
    latam: 'es-419',
    brazilian: 'pt-BR',
    portuguese: 'pt',
    russian: 'ru',
    italian: 'it',
    polish: 'pl',
    turkish: 'tr',
    thai: 'th',
    ukrainian: 'uk',
    vietnamese: 'vi',
    arabic: 'ar',
    bulgarian: 'bg',
    czech: 'cs',
    danish: 'da',
    dutch: 'nl',
    finnish: 'fi',
    greek: 'el',
    hungarian: 'hu',
    indonesian: 'id',
    norwegian: 'no',
    romanian: 'ro',
    swedish: 'sv',
};
function result(r) {
    return r.ok ? ok(r.value) : mapError(new Error(r.error));
}
export function createSteamDriver(bridge, hints = {}) {
    return {
        id: 'steam',
        privacyPolicy: hints.privacy ? { mode: hints.privacy } : noPrivacyGate,
        uiHints: { ...embeddedHints, shellControlsFullscreen: false, allowsPopups: true, ...hints },
        async connect(ctx) {
            const status = await Promise.resolve()
                .then(() => bridge.status())
                .catch((e) => ({ ok: false, error: String(e) }));
            let language = status.ok ? status.language : undefined;
            const resolveLocale = () => language && (languages[language] ?? language);
            const handlers = browserRuntime(ctx, { locale: resolveLocale });
            if (status.ok && bridge.onLanguageChange) {
                try {
                    ctx.onCleanup(bridge.onLanguageChange((value) => {
                        language = value;
                        ctx.setLocale(resolveLocale());
                    }));
                }
                catch {
                    // Older preloads can expose the subscription while Steam callbacks are unavailable.
                }
            }
            if (status.ok)
                ctx.setSession({ signedIn: true, playerId: status.playerId ?? null, profile: status.profile });
            const unwrap = (r) => {
                if (!r.ok)
                    throw new Error(r.error);
                return r.value;
            };
            if (bridge.readPreference && bridge.writePreference)
                Object.assign(handlers, localHandlers({
                    get: async (key) => unwrap(await bridge.readPreference(key)),
                    set: async (key, value) => unwrap(await bridge.writePreference(key, value)),
                    remove: bridge.removePreference
                        ? async (key) => unwrap(await bridge.removePreference(key))
                        : undefined,
                }));
            if (!handlers['storage.get'])
                Object.assign(handlers, localHandlers(memoryStorage()));
            if (bridge.getProfile && status.ok)
                handlers.profile = handlers['profile.refresh'] = async () => {
                    const r = result(await bridge.getProfile());
                    if (r.ok)
                        ctx.setSession({ signedIn: true, playerId: status.playerId ?? null, profile: r.value });
                    return r;
                };
            if (status.ok && status.profile && !handlers.profile)
                handlers.profile = () => ok(status.profile);
            if (bridge.submitScore)
                handlers['leaderboard.submit'] = async (...args) => result(await bridge.submitScore(...args));
            if (bridge.queryLeaderboard)
                handlers['leaderboard.query'] = async (q) => result(await bridge.queryLeaderboard(q));
            if (bridge.saveScreenshot)
                handlers['media.saveImage'] = async (image) => result(await bridge.saveScreenshot(image));
            if (bridge.markTimeline)
                handlers['recordVideo.mark'] = async (kind) => result(await bridge.markTimeline(kind));
            if (bridge.unlockAchievement)
                handlers['achievements.unlock'] = async (id) => result(await bridge.unlockAchievement(id));
            if (bridge.listAchievements)
                handlers['achievements.list'] = async () => result(await bridge.listAchievements());
            if (bridge.listFriends)
                handlers['friends.list'] = async () => result(await bridge.listFriends());
            if (bridge.setRichPresence)
                handlers['friends.presence'] = async (text) => {
                    const r = result(await bridge.setRichPresence(text));
                    return r.ok ? ok(undefined) : r;
                };
            if (bridge.verifyOwnership)
                handlers['purchase.verifyOwnership'] = async (id) => {
                    const r = result(await bridge.verifyOwnership(id));
                    return r.ok ? ok(r.value.owned) : r;
                };
            if (bridge.openUrl) {
                handlers['studio.openGame'] = async (req) => {
                    const url = req.target.url ??
                        (req.target.appId ? `https://store.steampowered.com/app/${encodeURIComponent(req.target.appId)}` : undefined);
                    if (!isValidHttpUrl(url))
                        return fail('input.invalid', 'Missing Steam store URL or appId');
                    const r = result(await bridge.openUrl(url));
                    return r.ok ? ok({ gameId: req.gameId, method: 'storeUrl' }) : r;
                };
            }
            return {
                handlers,
                storageKind: bridge.readPreference && bridge.writePreference ? 'local' : 'memory',
                studio: {
                    platformKeys: ['steam'],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['community_post'],
                    allowRemoteCatalog: false,
                },
                autoCloud: status.ok && status.cloudApp !== undefined && status.cloudAccount !== undefined
                    ? status.cloudApp && status.cloudAccount
                    : undefined,
                community: bridge.openUrl
                    ? {
                        openUrl: async (l) => {
                            const r = result(await bridge.openUrl(l.url));
                            return r.ok ? ok(undefined) : r;
                        },
                    }
                    : {},
                describe: (f) => !status.ok &&
                    !f.startsWith('storage.') &&
                    !['community.link', 'locale', 'session', 'fullscreen.toggle', 'orientation.request'].includes(f)
                    ? { state: 'not_wired', reason: status.error }
                    : f.startsWith('cloudSave.')
                        ? { state: 'not_wired', reason: 'Steam Auto-Cloud synchronizes configured files' }
                        : undefined,
            };
        },
    };
}
