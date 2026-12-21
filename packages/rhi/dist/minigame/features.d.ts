import type { Handlers, ShareImage } from '../contract.js';
import { type Result } from '../result.js';
import { type LaunchInfo, type MiniRuntime } from './runtime.js';
export { inviteQuery, readInviteQuery } from './share.js';
export declare function openPrivacyContract(rt: MiniRuntime, platform: 'wechat' | 'douyin'): Promise<Result<void>>;
export declare function miniShare(rt: MiniRuntime, callbacks: boolean, imageArgs: (image: ShareImage) => object): Handlers;
export declare function openData(rt: MiniRuntime, friends: boolean, withOrder: boolean): Handlers;
export declare function sidebar(rt: MiniRuntime, matches: (info: LaunchInfo) => boolean): Handlers;
