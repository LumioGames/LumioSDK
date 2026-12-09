import type { MaybePromise } from '../contract.js';
import { type MiniOptions } from '../minigame/runtime.js';
export interface DouyinOptions extends MiniOptions {
    /** Optional custom native-authorization UI. Resolve only after the player's decision. */
    readonly requestPrivacyConsent?: (referrer?: string) => MaybePromise<boolean>;
}
export declare function createDouyinDriver(options?: DouyinOptions): import("../contract.js").Driver;
