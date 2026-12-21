import type { AnalyticsEvent, AnalyticsTransport, AudioInterruption, Orientation, Region, RhiRuntime, ScoreExtra, SharePost, ViewportMetrics, BoardQuery, Capability, Channel, ChatListener, Clip, CommunityActions, CommunityDecision, CommunityEntryId, CommunityLink, CommunityPlacement, CommunityReceipt, CommunityTarget, Driver, Feature, GrowthSnapshot, GrowthTaskCheck, GrowthTaskKind, GrowthTaskTrigger, Json, MaybePromise, Middleware, NativeHotspotKind, NativeHotspotSpec, PrivacyPolicyConfig, PrivacyScope, PrivacyStatus, Session, ShareImage, ShareLink, StudioCatalog, StudioCatalogMode, StudioDecision, StudioGameCard, StudioJumpReceipt, StudioOpenGameRequest, StudioProfile, SupportAuthorDecision, SupportAuthorOptions, SupportAuthorReceipt, UiHints, Unsubscribe } from './contract.js';
import { privacyScopeOfFeature } from './internal/privacy.js';
import { type StudioFetch } from './internal/studio.js';
import { SaveCoalescer } from './reliability.js';
import { type Failure, type Result } from './result.js';
export interface StudioOptions {
    readonly currentGameId?: string;
    readonly catalog?: StudioCatalog;
    readonly catalogUrl?: string | {
        readonly cn?: string;
        readonly global?: string;
    };
    readonly catalogMode?: StudioCatalogMode;
    readonly fetch?: StudioFetch;
    readonly platformKeys?: readonly string[];
}
export interface HubOptions {
    readonly disabled?: readonly Feature[];
    readonly middleware?: readonly Middleware[];
    readonly fallbackLocale?: string;
    readonly region?: Region;
    readonly storagePrefix?: string;
    readonly privacy?: UiHints['privacy'];
    readonly privacyPolicy?: Partial<PrivacyPolicyConfig>;
    readonly maxSaveBytes?: Readonly<Record<string, number>>;
    readonly localUnlockedIds?: (identity: Session) => MaybePromise<readonly string[]>;
    readonly analytics?: AnalyticsTransport;
    readonly community?: CommunityActions;
    readonly communityLinks?: Readonly<Record<string, CommunityLink>>;
    readonly communityEntries?: Readonly<Record<string, CommunityTarget>>;
    readonly studio?: StudioOptions;
    readonly compliance?: Partial<Record<'privacy' | 'ageTip' | 'healthTip' | 'feedback', () => MaybePromise<Result<void>>>>;
    readonly ids?: {
        readonly slots?: Readonly<Record<string, string>>;
        readonly achievements?: Readonly<Record<string, string>>;
        readonly leaderboards?: Readonly<Record<string, string>>;
    };
}
export declare class RhiHub implements RhiRuntime {
    #private;
    readonly driver: Driver;
    private readonly options;
    readonly uiHints: UiHints;
    readonly privacy: Readonly<{
        readonly policy: PrivacyPolicyConfig;
        readonly status: PrivacyStatus;
        readonly consented: boolean;
        isScopeGated: (scope: PrivacyScope) => boolean;
        isScopeAllowed: (scope: PrivacyScope) => boolean;
        scopeOf: typeof privacyScopeOfFeature;
        isFeatureAllowed: (feature: Feature) => boolean;
        restore: (status: Exclude<PrivacyStatus, "not_required">) => void;
        request: () => Promise<Result<void>>;
    }>;
    constructor(driver: Driver, options?: HubOptions);
    init(): Promise<Result<void>>;
    dispose(): void;
    describe(feature: Feature, query?: BoardQuery): Capability;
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
    get hostMuted(): boolean;
    onHostMuteChange: (fn: (muted: boolean) => void) => Unsubscribe;
    get locale(): string;
    get viewport(): {
        readonly metrics: ViewportMetrics;
    };
    onViewportChange: (fn: (metrics: ViewportMetrics) => void) => Unsubscribe;
    readonly nativeHotspots: {
        supported: () => readonly NativeHotspotKind[];
        has: (kind: NativeHotspotKind) => boolean;
        /** Replace the entire visible set. Omit obscured controls so they cannot intercept taps. */
        sync: (spots: readonly NativeHotspotSpec[]) => void;
        clear: () => void;
    };
    readonly onOrientationChange: (fn: (value: Orientation) => void) => Unsubscribe;
    get orientation(): {
        readonly current: Orientation;
        onChange: (fn: (value: Orientation) => void) => Unsubscribe;
        request: (value: Orientation | "auto") => Promise<Result<void>>;
    };
    get fullscreen(): {
        readonly isSupported: boolean;
        readonly isActive: boolean;
        toggle: (active?: boolean) => Promise<Result<void>>;
        onChange: (fn: (active: boolean) => void) => Unsubscribe;
    };
    onVisibilityChange: (fn: (visible: boolean) => void) => Unsubscribe;
    onPause: (fn: () => void) => Unsubscribe;
    onResume: (fn: () => void) => Unsubscribe;
    onBlur: (fn: () => void) => Unsubscribe;
    onAudioInterruption: (fn: (phase: AudioInterruption) => void) => Unsubscribe;
    get lifecycle(): {
        readonly visible: boolean;
        onVisibilityChange: (fn: (visible: boolean) => void) => Unsubscribe;
        onPause: (fn: () => void) => Unsubscribe;
        onResume: (fn: () => void) => Unsubscribe;
        onBlur: (fn: () => void) => Unsubscribe;
        onAudioInterruption: (fn: (phase: AudioInterruption) => void) => Unsubscribe;
        onBack: (fn: () => void) => Unsubscribe;
    };
    get storage(): {
        readonly kind: import("./contract.js").StorageKind;
        get: (key: string) => Promise<Result<string | null>>;
        set: (key: string, value: string) => Promise<Result<void>>;
        remove: (key: string) => Promise<Result<void>>;
    };
    readonly preferences: {
        get: (key: string) => Promise<Result<Json>>;
        set: (key: string, value: Json) => Promise<Result<void>>;
        remove: (key: string) => Promise<Result<void>>;
    };
    readonly media: {
        saveImage: (image: ShareImage) => Promise<Failure | {
            readonly ok: true;
            readonly value: import("./contract.js").ImageSaveOutcome;
        }>;
    };
    readonly haptics: {
        impact: (style?: "light" | "medium" | "heavy") => Promise<Result<void>>;
    };
    get autoCloud(): boolean | undefined;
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
        submit: (board: string, score: number, extra?: ScoreExtra) => Promise<Result<import("./contract.js").ScoreReceipt>>;
        query: (q: BoardQuery) => Promise<Result<import("./contract.js").BoardPage>>;
        openView: (q: BoardQuery) => Promise<Result<import("./contract.js").ViewHandle>>;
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
        copyLink: (p?: ShareLink) => Promise<Result<import("./contract.js").ShareOutcome>>;
        post: (p: SharePost) => Promise<Result<import("./contract.js").ShareOutcome>>;
        shareLink: (p?: ShareLink) => Promise<Result<import("./contract.js").ShareOutcome>>;
        shareImage: (p: ShareImage) => Promise<Result<import("./contract.js").ShareOutcome>>;
        readLaunchInviteCode: () => Promise<Result<string | null>>;
        readLaunchParams: () => Promise<Result<Readonly<Record<string, string>>>>;
    };
    readonly community: {
        getPost: () => Promise<Result<unknown>>;
        qrCode: () => Promise<Result<string>>;
        describeEntry: (entry: CommunityEntryId | string, options?: {
            readonly placement?: CommunityPlacement;
            readonly target?: CommunityTarget;
        }) => CommunityDecision;
        canOpen: (entry: CommunityEntryId | string, options?: {
            readonly placement?: CommunityPlacement;
            readonly target?: CommunityTarget;
        }) => boolean;
        openEntry: (entry: CommunityEntryId | string, options?: {
            readonly placement?: CommunityPlacement;
            readonly target?: CommunityTarget;
        }) => Promise<Result<CommunityReceipt>>;
        openLink: (entry: CommunityLink | string) => Promise<Result<CommunityReceipt>>;
    };
    readonly support: {
        describe: (options?: SupportAuthorOptions) => SupportAuthorDecision;
        canTrigger: (options?: SupportAuthorOptions) => boolean;
        trigger: (options?: SupportAuthorOptions) => Promise<Result<SupportAuthorReceipt>>;
    };
    readonly ads: {
        rewarded: (placement?: string) => Promise<Result<"rewarded">>;
        interstitial: (placement?: string) => Promise<Result<"finished">>;
        banner: (visible: boolean, placement?: string) => Promise<Result<void>>;
    };
    readonly friends: {
        list: () => Promise<Result<readonly import("./contract.js").Friend[]>>;
        presence: (s: string) => Promise<Result<void>>;
        openView: () => Promise<Result<import("./contract.js").ViewHandle>>;
    };
    get revisit(): {
        homeProminent: boolean;
        check: () => Promise<Result<boolean>>;
        open: () => Promise<Result<void>>;
    };
    readonly shortcut: {
        add: () => Promise<Result<void>>;
    };
    readonly recordVideo: {
        start: (options?: {
            durationSeconds?: number;
        }) => Promise<Result<void>>;
        mark: (kind: string) => Promise<Result<void>>;
        stop: () => Promise<Result<Clip>>;
        share: (c: Clip, link?: ShareLink) => Promise<Result<import("./contract.js").ShareOutcome>>;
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
    readonly studio: {
        describe: () => StudioDecision;
        listGames: () => readonly StudioGameCard[];
        getProfile: () => Promise<Result<StudioProfile>>;
        refreshCatalog: () => Promise<Result<readonly StudioGameCard[]>>;
        openGame: (gameIdOrReq: string | StudioOpenGameRequest, opts?: {
            readonly campaign?: string;
            readonly query?: Readonly<Record<string, string>>;
        }) => Promise<Result<StudioJumpReceipt>>;
        openMoreGames: (campaign?: string) => Promise<Result<StudioJumpReceipt>>;
        markPlayed: (gameId?: string | undefined) => Promise<Result<void>>;
        hasPlayed: (gameId: string) => Promise<Result<boolean>>;
    };
    readonly growth: {
        defaultTasks: () => readonly GrowthTaskKind[];
        claimedTasks: () => Promise<Result<readonly GrowthTaskKind[]>>;
        isClaimed: (kind: GrowthTaskKind) => Promise<Result<boolean>>;
        /** Acknowledge an already granted reward. Never grants or verifies a task by itself. */
        markClaimed: (kind: GrowthTaskKind) => Promise<Result<void>>;
        checkTask: (kind: GrowthTaskKind, meta?: Readonly<Record<string, Json>>) => Promise<Result<GrowthTaskCheck>>;
        triggerTask: (kind: GrowthTaskKind, meta?: Readonly<Record<string, Json>>) => Promise<Result<GrowthTaskTrigger>>;
        snapshot: (kinds?: readonly GrowthTaskKind[], opts?: {
            readonly force?: boolean;
        }) => Promise<Result<GrowthSnapshot>>;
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
