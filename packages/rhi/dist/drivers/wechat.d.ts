import { type MiniOptions } from '../minigame/runtime.js';
export interface WechatOptions extends MiniOptions {
    readonly weData?: boolean;
}
export declare function createWechatDriver(options?: WechatOptions): import("../contract.js").Driver;
