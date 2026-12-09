import type { Handlers } from '../contract.js';
import type { MiniRuntime } from './runtime.js';
export declare function inviteQuery(code?: string, key?: string): string;
export declare function inviteFromLaunch(query?: Record<string, string>, key?: string): string | null;
export declare function readInviteQuery(query?: string, key?: string): string | null;
export declare function album(rt: MiniRuntime): Handlers;
