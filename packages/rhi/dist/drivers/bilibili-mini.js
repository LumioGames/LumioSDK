import { miniDriver, profileHandler } from '../minigame/runtime.js';
import { miniShare, openData, sidebar } from '../minigame/features.js';
import { rewardedAds } from '../minigame/ads.js';
export function createBilibiliMiniDriver(options = {}) {
    return miniDriver('bilibili-mini', 'bl', options, (rt) => ({
        handlers: {
            ...profileHandler(rt, false),
            ...miniShare(rt, true, (p) => ({ imageUrl: p.path })),
            ...openData(rt, false, true),
            ...sidebar(rt, (info) => ['021036', '10002'].includes(String(info.scene))),
            ...rewardedAds(rt),
        },
    }));
}
