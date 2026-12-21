import { completed, miniDriver, nativeButton, profileHandler } from '../minigame/runtime.js';
import { miniShare, openData, sidebar } from '../minigame/features.js';
import { rewardedAds } from '../minigame/ads.js';
export function createBilibiliMiniDriver(options = {}) {
    return miniDriver('bilibili-mini', 'bl', options, (rt) => {
        rt.loginSuccess = (r) => r.isLogin !== false;
        const handlers = {
            ...profileHandler(rt, false, 'getUserInfo', { lang: 'zh_CN' }),
            ...miniShare(rt, true, (p) => ({ imageUrl: p.path })),
            ...openData(rt, false, true),
            ...sidebar(rt, (info) => ['021036', '10002'].includes(String(info.scene))),
            ...rewardedAds(rt),
        };
        if (rt.has('createFeedbackButton'))
            handlers['compliance.feedback'] = () => completed(nativeButton(rt, 'createFeedbackButton'));
        return {
            handlers,
            studio: {
                platformKeys: ['bili-mini', 'bilibili-mini'],
                catalogMode: 'bundled-only',
                defaultGrowthTasks: ['revisit', 'shortcut', 'share_challenge', 'support_author'],
                allowRemoteCatalog: false,
            },
            gated: ['profile', 'leaderboard.submit', 'leaderboard.openView'],
        };
    }, {
        privacyPolicy: {
            mode: 'required',
            gatedScopes: ['personal'],
            autoPromptScopes: [],
            allowAccountProbeBeforeConsent: false,
        },
    });
}
