import { type BoardQuery, type CommunityActions, type Driver, type DriverContext, type Handlers, type Identity, type MaybePromise, type UiHints } from '../contract.js';
import { type Result } from '../result.js';
export interface LaunchInfo {
    scene?: string | number;
    query?: Record<string, string>;
    [key: string]: unknown;
}
export interface MiniOptions {
    readonly namespace?: object;
    readonly uiHints?: Partial<UiHints>;
    readonly adUnits?: Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
    readonly bannerStyle?: Record<string, number>;
    readonly button?: {
        text?: string;
        style?: Record<string, string | number>;
    };
    readonly analyticsEndpoint?: string;
    readonly resolveLogin?: (response: Readonly<Record<string, unknown>>) => MaybePromise<Identity>;
    /** Implement using the game's open-data subdomain and its canvas protocol. */
    readonly openDataView?: (context: object, view: BoardQuery | 'friends') => MaybePromise<Result<void>>;
}
export declare const miniErrors: {
    readonly '1004': "ad.no_fill";
    readonly '21101': "user.guest";
    readonly '10601': "user.guest";
    readonly '1005': "platform.not_granted";
    readonly '1006': "platform.not_granted";
    readonly '1007': "platform.not_granted";
    readonly '1008': "platform.not_granted";
};
/** Access vendor methods with their receiver. Register cleanup for every callback subscription. */
export declare class MiniRuntime {
    readonly ns: object;
    readonly ctx: DriverContext;
    readonly options: MiniOptions;
    launch: LaunchInfo;
    readonly cold: LaunchInfo;
    identity: Identity;
    constructor(ns: object, ctx: DriverContext, options: MiniOptions);
    has(name: string): boolean;
    invoke<T>(name: string, ...args: unknown[]): T;
    call<T = Record<string, unknown>>(name: string, args?: object): Promise<Result<T>>;
    wait<T>(start: (done: (r: Result<T>) => void, reject: (e: unknown) => void) => void): Promise<Result<T>>;
    login(): Promise<void>;
    setIdentity(identity: Identity): void;
}
interface UserInfoReply {
    userInfo?: {
        nickName?: string;
        avatarUrl?: string;
    };
    errMsg?: string;
}
export declare function nativeButton(rt: MiniRuntime, method: string, extra?: object): Promise<Result<UserInfoReply>>;
export declare function profileHandler(rt: MiniRuntime, button: boolean): Handlers;
export declare function miniDriver(id: string, namespace: string, options: MiniOptions, bind: (rt: MiniRuntime) => {
    handlers: Handlers;
    community?: CommunityActions;
}, hints?: Partial<UiHints>): Driver;
export declare function completed<T>(pending: Promise<Result<T>>): Promise<Result<void>>;
export {};
