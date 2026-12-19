import type { ShareLink } from '../contract.js';
import { type MiniOptions } from '../minigame/runtime.js';
export interface WechatRevisitGuide {
    readonly title?: string;
    readonly addedContent?: string;
    readonly notAddedContent?: string;
    readonly confirmText?: string;
}
export interface WechatOptions extends MiniOptions {
    readonly weData?: boolean;
    /** Enable wx.openCustomerServiceConversation for the 'site' entry only when customer service is staffed/configured. */
    readonly serviceChat?: boolean;
    /** Optional gameplay ID configured in WeChat MP backend for wx.getRankManager() Arena Challenge & score archive (base lib 3.14.2+). */
    readonly rankScoreKey?: string;
    /** Decide whether a shareLink call should attempt RankManager.createChallenge() before falling back to shareAppMessage. */
    readonly isChallengeShare?: (link: ShareLink) => boolean;
    /** Optional localized copy for the WeChat "My Mini Programs" revisit guide modal. */
    readonly revisitGuide?: WechatRevisitGuide | (() => WechatRevisitGuide);
    /** Optional scene value for wx.setMessageToFriendQuery() (set false to skip). */
    readonly messageToFriendScene?: number | false;
    /** Optional refresh interval in seconds for wx.createCustomAd() (default 30). */
    readonly bannerAdIntervals?: number;
}
export declare function createWechatDriver(options?: WechatOptions): import("../contract.js").Driver;
