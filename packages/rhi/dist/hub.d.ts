import type { AnalyticsEvent, AnalyticsTransport, BoardQuery, Capability, Channel, ChatListener, Clip, CommunityActions, CommunityLink, Driver, Feature, Json, MaybePromise, Middleware, Session, ShareImage, ShareLink, UiHints, Unsubscribe } from './contract.js';
import { SaveCoalescer } from './reliability.js';
import { type Result } from './result.js';
export interface HubOptions {
    readonly disabled?: readonly Feature[];
    readonly middleware?: readonly Middleware[];
    readonly fallbackLocale?: string;
    readonly maxSaveBytes?: Readonly<Record<string, number>>;
    readonly localUnlockedIds?: (identity: Session) => MaybePromise<readonly string[]>;
    readonly analytics?: AnalyticsTransport;
    readonly community?: CommunityActions;
    readonly communityLinks?: Readonly<Record<string, CommunityLink>>;
    readonly compliance?: Partial<Record<'privacy' | 'ageTip' | 'healthTip' | 'feedback', () => MaybePromise<Result<void>>>>;
    readonly ids?: {
        readonly slots?: Readonly<Record<string, string>>;
        readonly achievements?: Readonly<Record<string, string>>;
        readonly leaderboards?: Readonly<Record<string, string>>;
    };
}
export declare class RhiHub {
    #private;
    readonly driver: Driver;
    private readonly options;
    readonly uiHints: UiHints;
    constructor(driver: Driver, options?: HubOptions);
    init(): Promise<Result<void>>;
    dispose(): void;
    describe(feature: Feature): Capability;
    availability(feature: Feature): import("./contract.js").Availability;
    canUse(feature: Feature): boolean;
    canRequest(feature: Feature): boolean;
    onChange: (fn: () => void) => Unsubscribe;
    onSessionChange: (fn: (session: Session) => void) => Unsubscribe;
    onDisposed: (fn: () => void) => Unsubscribe;
    onLocaleChange: (fn: (locale: string) => void) => Unsubscribe;
    get session(): Session;
    get muted(): boolean;
    onMuteChange: (fn: (muted: boolean) => void) => Unsubscribe;
    get locale(): string;
    readonly profile: {
        requestProfile: () => Promise<Result<import("./contract.js").PlayerProfile>>;
        refresh: () => Promise<Result<import("./contract.js").PlayerProfile | null>>;
        get: () => import("./contract.js").PlayerProfile | null;
    };
    readonly cloudSave: {
        read: (slot: string) => Promise<Result<import("./contract.js").SaveSlot | null>>;
        write: (slot: string, value: Json, expectedRevision: number | null) => Promise<Result<import("./contract.js").SaveWrite>>;
        coalescer: (slot: string, expectedRevision: number | null) => SaveCoalescer;
    };
    readonly achievements: {
        list: () => Promise<Result<readonly import("./contract.js").Achievement[]>>;
        unlock: (id: string) => Promise<Result<"unlocked" | "already">>;
        reconcile: (ids: readonly string[]) => Promise<Result<readonly string[]>>;
        whenReconciled: () => Promise<Result<readonly string[]>>;
    };
    readonly leaderboard: {
        submit: (board: string, score: number) => Promise<Result<import("./contract.js").ScoreReceipt>>;
        query: (q: BoardQuery) => Promise<Result<import("./contract.js").BoardPage>>;
        openView: (q: BoardQuery) => Promise<Result<void>>;
    };
    readonly chat: {
        send: (channel: Channel, text: string) => Promise<Result<import("./contract.js").ChatReceipt>>;
        history: (channel: Channel, options: {
            limit: number;
            beforeSeq?: number;
        }) => Promise<Result<readonly import("./contract.js").ChatMessage[]>>;
        onMessage: (fn: ChatListener) => () => void;
    };
    readonly share: {
        shareLink: (p?: ShareLink) => Promise<Result<import("./contract.js").ShareOutcome>>;
        shareImage: (p: ShareImage) => Promise<Result<import("./contract.js").ShareOutcome>>;
        readLaunchInviteCode: () => Promise<Result<string | null>>;
    };
    readonly community: {
        openLink: (entry: CommunityLink | string) => Promise<Result<import("./contract.js").CommunityReceipt>>;
    };
    readonly ads: {
        rewarded: (placement?: string) => Promise<Result<"rewarded">>;
        interstitial: (placement?: string) => Promise<Result<"finished">>;
        banner: (visible: boolean, placement?: string) => Promise<Result<void>>;
    };
    readonly friends: {
        list: () => Promise<Result<readonly import("./contract.js").Friend[]>>;
        presence: (s: string) => Promise<Result<void>>;
        openView: () => Promise<Result<void>>;
    };
    readonly revisit: {
        check: () => Promise<Result<boolean>>;
        open: () => Promise<Result<void>>;
    };
    readonly shortcut: {
        add: () => Promise<Result<void>>;
    };
    readonly recordVideo: {
        start: () => Promise<Result<void>>;
        stop: () => Promise<Result<Clip>>;
        share: (c: Clip) => Promise<Result<import("./contract.js").ShareOutcome>>;
    };
    readonly purchase: {
        verifyOwnership: (id?: string) => Promise<Result<boolean>>;
    };
    readonly compliance: {
        privacy: () => Promise<Result<void>>;
        ageTip: () => Promise<Result<void>>;
        healthTip: () => Promise<Result<void>>;
        feedback: () => Promise<Result<void>>;
    };
    readonly analytics: {
        track: (name: string, props?: AnalyticsEvent["props"]) => Promise<Result<import("./contract.js").Delivery>>;
        flush: () => Promise<Result<{
            readonly accepted: number;
            readonly dropped: number;
        }>>;
    };
    readonly loading: {
        ready: () => Promise<Result<void>>;
    };
    readonly gameplay: {
        active: (active: boolean) => Promise<Result<void>>;
    };
}
export declare const createRhiHub: (driver: Driver, options?: HubOptions) => RhiHub;
