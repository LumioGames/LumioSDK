import { type MiniOptions } from '../minigame/runtime.js';
export interface WechatOptions extends MiniOptions {
    readonly weData?: boolean;
    /** Enable wx.openCustomerServiceConversation for the 'site' entry only when customer service is staffed/configured. */
    readonly serviceChat?: boolean;
}
export declare function createWechatDriver(options?: WechatOptions): import("../contract.js").Driver;
