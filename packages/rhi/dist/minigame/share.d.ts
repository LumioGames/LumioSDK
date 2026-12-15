import type { Handlers } from '../contract.js';
import type { MiniRuntime } from './runtime.js';
export declare function inviteQuery(code?: string, key?: string, params?: Readonly<Record<string, string>>): string;
export declare function launchParamsFrom(query?: Record<string, string>): Readonly<Record<string, string>>;
export declare function inviteFromLaunch(query?: Record<string, string>, key?: string): string | null;
export declare function readInviteQuery(query?: string, key?: string): string | null;
export declare function album(rt: MiniRuntime): Handlers;
