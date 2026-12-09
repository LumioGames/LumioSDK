import { type MiniOptions } from '../minigame/runtime.js';
export interface TaptapOptions extends MiniOptions {
    readonly shareTemplateId?: string;
    readonly periodToken?: (leaderboardId: string, period: 'day' | 'week' | 'month') => string | undefined;
    /** Dashboard-created resetting board IDs, keyed by the native all-time board. */
    readonly periodBoards?: Readonly<Record<string, Partial<Record<'day' | 'week' | 'month', string>>>>;
}
export declare function createTaptapDriver(options?: TaptapOptions): import("../contract.js").Driver;
