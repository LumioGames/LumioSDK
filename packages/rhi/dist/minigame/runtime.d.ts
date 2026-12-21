import { type BoardQuery, type Connection, type Operation, type ViewHandle, type ViewportMetrics, type ShareLink, type ScoreExtra, type CommunityActions, type Driver, type DriverContext, type Handlers, type Identity, type MaybePromise, type NativeHotspotKind, type NativeHotspotSpec, type UiHints } from '../contract.js';
import { type RegionalAnalyticsOptions } from '../analytics.js';
import { type Result } from '../result.js';
export interface LaunchInfo {
    scene?: string | number;
    query?: Record<string, string>;
    shareTicket?: string;
    [key: string]: unknown;
}
export interface BannerLayoutInfo {
    readonly visible: boolean;
    readonly placement?: string;
    readonly top: number;
    readonly left: number;
    readonly width: number;
    readonly height: number;
    readonly win: ViewportMetrics;
}
export type BannerStyleResolver = (info: {
    readonly placement?: string;
    readonly width: number;
    readonly height: number;
    readonly win: ViewportMetrics;
}) => Record<string, number> | undefined;
export interface PrivacyContractFallback {
    readonly title?: string;
    readonly content?: string;
    readonly confirmText?: string;
}
export interface MiniOptions {
    readonly namespace?: object;
    readonly uiHints?: Partial<UiHints>;
    readonly adUnits?: Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
    readonly rewardedPlacements?: Readonly<Record<string, string>>;
    readonly bannerStyle?: Record<string, number> | BannerStyleResolver;
    readonly onBannerLayout?: (info: BannerLayoutInfo) => void;
    readonly button?: {
        text?: string;
        anchor?: 'center' | 'bottom';
        style?: Record<string, string | number>;
    };
    /** Localized in-app summary when WeChat or Douyin cannot open the native privacy contract. */
    readonly privacyContract?: PrivacyContractFallback | (() => PrivacyContractFallback);
    readonly analyticsEndpoint?: RegionalAnalyticsOptions['endpoints'];
    readonly analyticsHeaders?: RegionalAnalyticsOptions['headers'];
    readonly encodeAnalytics?: RegionalAnalyticsOptions['encode'];
    readonly passiveShare?: () => ShareLink & {
        imageUrl?: string;
        timelineImageUrl?: string;
    };
    readonly inviteParam?: string;
    /** Optional host-captured latest launch/show info (prevents missing early onShow events before hub.init()). */
    readonly latestLaunch?: () => LaunchInfo | undefined;
    readonly recordDurationSeconds?: number;
    readonly resolveLogin?: (response: Readonly<Record<string, unknown>>) => MaybePromise<Identity>;
    /** Game-localized strings for the matching open-data subdomain. */
    readonly openDataLabels?: () => Readonly<Record<string, string>>;
    /** Preserve the field names and value format of already-published open-data scores. */
    readonly openDataScores?: (board: string, score: number, extra?: ScoreExtra) => readonly {
        key: string;
        value: string;
        order?: number;
    }[];
    /** Optional physical-pixel scale resolver for crisp 1:1 shared-canvas open-data rendering. */
    readonly openDataScale?: (target: object, area: {
        x: number;
        y: number;
        w: number;
        h: number;
    }) => {
        readonly scale: number;
        readonly ox?: number;
        readonly oy?: number;
    } | null | undefined;
    /** Implement using the game's open-data subdomain and its canvas protocol. */
    readonly openDataView?: (context: object, view: BoardQuery | 'friends', meta?: {
        readonly shareTicket?: string;
    }) => MaybePromise<Result<void | ViewHandle>>;
}
export declare const miniErrors: {
    readonly '1004': "ad.no_fill";
    readonly '21112': "platform.not_wired";
    readonly '21500': "platform.not_granted";
    readonly '21105': "platform.error";
    readonly '21101': "user.guest";
    readonly '10601': "user.guest";
    readonly '1005': "platform.not_granted";
    readonly '1006': "platform.not_granted";
    readonly '1007': "platform.not_granted";
    readonly '1008': "platform.not_granted";
};
/** Access vendor methods with their receiver. Register cleanup for every callback subscription. */
export declare class MiniRuntime {
    #private;
    readonly ns: object;
    readonly ctx: DriverContext;
    readonly options: MiniOptions;
    launch: LaunchInfo;
    readonly cold: LaunchInfo;
    identity: Identity;
    metrics: ViewportMetrics;
    beforeLogin?: () => Promise<Result<void>>;
    loginSuccess?: (reply: Record<string, unknown>) => boolean;
    constructor(ns: object, ctx: DriverContext, options: MiniOptions);
    read<T>(name: string): T | undefined;
    currentLaunch(): LaunchInfo;
    updateViewport(resize?: {
        windowWidth?: number;
        windowHeight?: number;
    }): void;
    on<A extends unknown[]>(event: string, callback: (...args: A) => unknown): () => void;
    has(name: string): boolean;
    invoke<T>(name: string, ...args: unknown[]): T;
    call<T = Record<string, unknown>>(name: string, args?: object): Promise<Result<T>>;
    wait<T>(start: (done: (r: Result<T>) => void, reject: (e: unknown) => void) => void): Promise<Result<T>>;
    login(): Promise<Result<void>>;
    setIdentity(identity: Identity): void;
}
interface UserInfoReply {
    userInfo?: {
        nickName?: string;
        avatarUrl?: string;
    };
    errMsg?: string;
}
export interface NativeButtonBehavior {
    /** Hide immediately on tap and defer destroy() until Hide / timeout / disposal so native page routing is not aborted. */
    readonly deferDestroyMs?: number;
}
export declare function nativeButton(rt: MiniRuntime, method: string, extra?: object, behavior?: NativeButtonBehavior): Promise<Result<UserInfoReply>>;
export declare function profileHandler(rt: MiniRuntime, button: boolean, method?: string, args?: object): Handlers;
/** Manage one transparent overlay per supported kind, independent of the temporary nativeButton prompt. */
export declare function createNativeHotspots(rt: MiniRuntime, kinds: readonly NativeHotspotKind[]): {
    supportedNativeHotspots: readonly NativeHotspotKind[];
    syncNativeHotspots(spots: readonly NativeHotspotSpec[]): void;
};
export declare function miniDriver(id: string, namespace: string, options: MiniOptions, bind: (rt: MiniRuntime) => {
    handlers: Handlers;
    community?: CommunityActions;
    nativeHotspots?: ReturnType<typeof createNativeHotspots>;
    resolveCommunity?: Connection['resolveCommunity'];
    studio?: Connection['studio'];
    describe?: Connection['describe'];
    gated?: readonly Operation[];
}, { privacyPolicy, ...hints }?: Partial<UiHints> & Pick<Driver, 'privacyPolicy'>): Driver;
export declare function completed<T>(pending: Promise<Result<T>>): Promise<Result<void>>;
export {};
