import { type MiniOptions } from '../minigame/runtime.js';
export interface TaptapOptions extends MiniOptions {
    readonly shareTemplateId?: string;
}
export declare function createTaptapDriver(options?: TaptapOptions): import("../contract.js").Driver;
