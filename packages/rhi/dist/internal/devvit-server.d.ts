import type { Identity } from '../contract.js';
import { type Result } from '../result.js';
interface SortedMember {
    member: string;
    score: number;
}
interface Transaction {
    multi(): Promise<unknown>;
    set(key: string, value: string): Promise<unknown>;
    zAdd(key: string, member: SortedMember): Promise<unknown>;
    exec(): Promise<unknown[] | null>;
    unwatch(): Promise<unknown>;
    discard(): Promise<unknown>;
}
export interface DevvitRedis {
    get(key: string): Promise<string | null | undefined>;
    set(key: string, value: string): Promise<unknown>;
    del(key: string): Promise<unknown>;
    watch(...keys: string[]): Promise<Transaction>;
    zScore(key: string, member: string): Promise<number | null | undefined>;
    zRange(key: string, start: number, end: number, options: {
        by: 'rank';
        reverse: boolean;
    }): Promise<SortedMember[]>;
    hGetAll(key: string): Promise<Record<string, string>>;
    hSet(key: string, fields: Record<string, string>): Promise<unknown>;
}
export interface DevvitServerOptions {
    readonly redis: DevvitRedis;
    /** Derived on the server from the current Devvit request context. */
    readonly identity: Identity;
    readonly getUserFlairTemplateId?: () => Promise<string | undefined | null>;
    readonly flairTemplates?: Readonly<Record<string, string>>;
    readonly setUserFlair?: (flairTemplateId: string) => Promise<unknown>;
}
export interface DevvitRequest {
    readonly op: string;
    readonly args: readonly unknown[];
}
/** Mount as POST /api/rhi in the Devvit server. The body never selects a user or a Flair template. */
export declare function handleDevvitRequest(request: DevvitRequest, options: DevvitServerOptions): Promise<Result<unknown>>;
export {};
