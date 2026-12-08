import { embeddedHints, } from '../contract.js';
import { fail, ok } from '../result.js';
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
    return r.ok ? ok(r.value) : fail('platform.error', r.error);
}
export function createSteamDriver(bridge, hints = {}) {
    return {
        id: 'steam',
        uiHints: { ...embeddedHints, shellControlsFullscreen: false, allowsPopups: true, ...hints },
        async connect(ctx) {
            const status = await bridge.status();
            if (!status.ok)
                throw new Error(status.error);
            ctx.setSession({ signedIn: true, playerId: status.playerId ?? null });
            ctx.setLocale(languages[status.language]);
            const handlers = {};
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
            return {
                handlers,
                community: bridge.openUrl
                    ? {
                        openUrl: async (l) => {
                            const r = result(await bridge.openUrl(l.url));
                            return r.ok ? ok(undefined) : r;
                        },
                    }
                    : {},
                describe: (f) => f.startsWith('cloudSave.')
                    ? { state: 'not_wired', reason: 'Steam Auto-Cloud synchronizes configured files' }
                    : undefined,
            };
        },
    };
}
