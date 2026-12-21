import type { FailureCode, Result } from './result.js';
export type Json = null | boolean | number | string | readonly Json[] | {
    readonly [key: string]: Json;
};
export type MaybePromise<T> = T | Promise<T>;
export type Unsubscribe = () => void;
export type Availability = 'available' | 'need_consent' | 'pending' | 'not_wired' | 'off' | 'guest_restricted';
export interface Capability {
    readonly state: Availability;
    readonly reason?: string;
    readonly code?: FailureCode;
}
export type Region = 'cn' | 'global' | 'overseas';
export type PrivacyPolicy = 'platform' | 'required' | 'none';
export type PrivacyScope = 'personal' | 'ads' | 'analytics';
export type PrivacyStatus = 'not_required' | 'unknown' | 'granted' | 'denied';
export interface PrivacyPolicyConfig {
    /** 'none' needs no prompt, 'platform' uses native consent, 'required' needs a presenter or consent SDK. */
    readonly mode: PrivacyPolicy;
    /** Scopes that require consent on this platform. */
    readonly gatedScopes: readonly PrivacyScope[];
    /** Scopes whose driver can request native consent on demand. */
    readonly autoPromptScopes: readonly PrivacyScope[];
    /** Whether the game may silently probe an account or read a platform save before consent. */
    readonly allowAccountProbeBeforeConsent: boolean;
}
export type Orientation = 'portrait' | 'landscape';
export interface Insets {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
}
/** Dimensions and insets are logical (CSS) pixels. DPR only scales the backing store. */
export interface ViewportMetrics {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
    readonly insets: Insets;
}
export type NativeHotspotKind = 'gameClub' | 'feedback' | 'profile';
/** Bounds of the visible canvas control in logical viewport pixels. */
export interface NativeHotspotRect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}
export interface NativeHotspotSpec {
    readonly kind: NativeHotspotKind;
    readonly rect: NativeHotspotRect;
    readonly onTrigger?: (result: Result<unknown>) => void;
}
export type StorageKind = 'local' | 'account' | 'memory' | 'unavailable';
export type AudioInterruption = 'begin' | 'end';
/** Runtime services exposed by every hub. Mutations report the native outcome through Result. */
export interface RhiRuntime {
    readonly locale: string;
    onLocaleChange(fn: (language: string) => void): Unsubscribe;
    readonly storage: {
        readonly kind: StorageKind;
        get(key: string): Promise<Result<string | null>>;
        set(key: string, value: string): Promise<Result<void>>;
        remove(key: string): Promise<Result<void>>;
    };
    readonly preferences: {
        get(key: string): Promise<Result<Json>>;
        set(key: string, value: Json): Promise<Result<void>>;
        remove(key: string): Promise<Result<void>>;
    };
    readonly viewport: {
        readonly metrics: ViewportMetrics;
    };
    onViewportChange(fn: (metrics: ViewportMetrics) => void): Unsubscribe;
    readonly orientation: {
        readonly current: Orientation;
        request(value: Orientation | 'auto'): Promise<Result<void>>;
        onChange(fn: (value: Orientation) => void): Unsubscribe;
    };
    readonly fullscreen: {
        readonly isSupported: boolean;
        readonly isActive: boolean;
        toggle(active?: boolean): Promise<Result<void>>;
        onChange(fn: (active: boolean) => void): Unsubscribe;
    };
    readonly lifecycle: {
        readonly visible: boolean;
        onPause(fn: () => void): Unsubscribe;
        onResume(fn: () => void): Unsubscribe;
        onVisibilityChange(fn: (visible: boolean) => void): Unsubscribe;
        onBlur(fn: () => void): Unsubscribe;
        onAudioInterruption(fn: (phase: AudioInterruption) => void): Unsubscribe;
        onBack(fn: () => void): Unsubscribe;
    };
    readonly muted: boolean;
    onMuteChange(fn: (muted: boolean) => void): Unsubscribe;
    /** True only when the outer platform host or an active ad explicitly requests mute (excludes transient window blur/visibility). */
    readonly hostMuted: boolean;
    onHostMuteChange(fn: (muted: boolean) => void): Unsubscribe;
}
export type ViewHandle = {
    readonly mode: 'native';
} | {
    readonly mode: 'canvas';
    draw(context: {
        drawImage(image: any, x: number, y: number, w: number, h: number): void;
    }, area: {
        x: number;
        y: number;
        w: number;
        h: number;
    }): void;
    page(delta: number): void;
    close(): void;
};
export interface UiHints {
    readonly privacy?: PrivacyPolicy;
    readonly homeProminent?: boolean;
    readonly shellControlsFullscreen: boolean;
    readonly shellShowsHealthSplash: boolean;
    readonly shellHandlesPrivacy: boolean;
    readonly allowsPopups: boolean;
    readonly allowsDownloads: boolean;
}
export declare const embeddedHints: UiHints;
export interface PlayerProfile {
    readonly nickname: string;
    readonly avatarUrl: string | null;
}
export interface Identity {
    readonly signedIn: boolean;
    readonly playerId: string | null;
    readonly profile?: PlayerProfile | null;
}
export interface Session extends Identity {
    readonly connected: boolean;
}
export interface SaveSlot {
    readonly value: Json;
    readonly revision: number;
    readonly updatedAt: number;
    readonly writer?: string;
}
export type DecodeLegacyEnvelope = (data: Json, slot: string) => SaveSlot | undefined;
export type ScoreExtra = Readonly<Record<string, Json>>;
export type SaveWrite = {
    readonly revision: number;
} | {
    readonly conflict: SaveSlot | null;
};
export interface Achievement {
    readonly id: string;
    readonly unlocked: boolean;
    readonly unlockedAt?: number;
}
export interface BoardQuery {
    readonly board: string;
    readonly scope?: 'global' | 'friends';
    readonly period?: 'all' | 'month' | 'week' | 'day';
    readonly kind: 'top' | 'around';
    readonly limit: number;
    readonly cursor?: string;
}
export interface BoardEntry {
    readonly rank: number;
    readonly score: number;
    readonly playerId?: string;
    readonly nickname?: string;
    readonly avatarUrl?: string | null;
    readonly isSelf?: boolean;
    readonly verified?: boolean;
}
export interface BoardPage {
    readonly entries: readonly BoardEntry[];
    readonly nextCursor?: string | null;
}
export interface ScoreReceipt {
    readonly stored?: number;
    readonly improved?: boolean;
}
export type Channel = 'global' | 'room';
export interface ChatMessage {
    readonly seq: number;
    readonly playerId: string;
    readonly nickname: string;
    readonly body: string;
    readonly sentAt: number;
    readonly avatarUrl?: string | null;
}
export interface ChatReceipt {
    readonly seq: number;
    readonly nickname?: string;
    readonly message?: ChatMessage;
}
export interface ShareLink {
    readonly title?: string;
    readonly text?: string;
    readonly url?: string;
    readonly inviteCode?: string;
    /** Optional platform share card image URL or local package path (e.g. WeChat 5:4 share card). */
    readonly imageUrl?: string;
    /** Optional cross-platform launch query parameters (e.g. challenge seed/score/from) forwarded verbatim alongside inviteCode. */
    readonly params?: Readonly<Record<string, string>>;
}
type HostInstance<K extends string> = typeof globalThis extends Record<K, {
    prototype: infer T;
}> ? T : never;
export interface ShareImage {
    readonly title?: string;
    readonly file?: HostInstance<'File'>;
    readonly path?: string;
    readonly dataUrl?: string;
}
export type ImageSaveOutcome = 'saved' | 'requested' | 'cancelled';
export interface ShareOptions {
    readonly publicUrl?: string;
    readonly inviteParam?: string;
}
export interface SharePost {
    readonly title?: string;
    readonly text?: string;
    readonly image?: ShareImage;
}
export type ShareOutcome = 'opened' | 'shared' | 'copied' | 'requested';
export type CommunityAction = 'openUrl' | 'copyUrl' | 'showQr' | 'gameClub' | 'serviceChat' | 'followAccount' | 'appreciation' | 'openPost' | 'openPrivacy';
export type CommunityEntryId = 'site' | 'group' | 'feedback' | 'terms' | 'privacy';
export type CommunityPlacement = 'title' | 'menu' | 'legal';
export interface CommunityTarget {
    readonly url?: string | null;
    readonly qrImage?: string | null;
}
export type CommunityResolvedAction = CommunityAction | 'feedback';
export type CommunityDecision = {
    readonly state: 'available';
    readonly action: CommunityResolvedAction;
} | {
    readonly state: 'pending' | 'off' | 'not_wired';
    readonly reason?: string;
    readonly code?: FailureCode;
};
export interface CommunityPolicyContext {
    readonly driverId: string;
    readonly entry: string;
    readonly placement: CommunityPlacement;
    readonly target?: CommunityTarget;
    readonly actions: CommunityActions;
    readonly uiHints: UiHints;
    readonly hasFeedback: boolean;
    readonly hasDirectHandler: boolean;
    readonly nativeCommunityOnly: boolean;
}
export type SupportAuthorKind = 'rewardedAd' | 'appreciation' | 'followAccount';
export interface SupportAuthorOptions {
    /** Set to false when ad-based support is temporarily inapplicable (e.g., all-day ad-free already granted). */
    readonly allowAd?: boolean;
    readonly placement?: string;
}
export interface SupportAuthorDecision {
    readonly state: Availability;
    readonly kind?: SupportAuthorKind;
    readonly reason?: string;
    readonly code?: FailureCode;
}
export interface SupportAuthorReceipt {
    readonly kind: SupportAuthorKind;
}
export interface CommunityLink {
    readonly action: CommunityAction;
    readonly url?: string;
    readonly qrImage?: string;
}
export interface CommunityReceipt {
    readonly action: CommunityResolvedAction;
    readonly fallbackFrom?: CommunityAction;
}
export type CommunityActions = Partial<Record<CommunityAction, (link: CommunityLink) => MaybePromise<Result<void>>>>;
export interface Clip {
    readonly id: string;
    readonly durationMs?: number;
    readonly marks?: readonly {
        readonly kind: string;
        readonly atMs: number;
    }[];
}
export interface Friend {
    readonly playerId: string;
    readonly nickname?: string;
    readonly online?: boolean;
}
export interface AnalyticsEvent {
    readonly name: string;
    readonly props?: Readonly<Record<string, string | number | boolean>>;
}
export type Delivery = 'submitted' | 'queued' | 'delivered';
export type AnalyticsTransport = (event: AnalyticsEvent, region?: Region) => MaybePromise<Result<Delivery>>;
export type StudioCatalogMode = 'bundled-only' | 'remote-with-fallback';
export interface StudioPlatformTarget {
    readonly live?: boolean;
    readonly appId?: string;
    readonly toyId?: string;
    readonly slug?: string;
    readonly gameId?: string;
    readonly packageName?: string;
    readonly placeId?: string;
    readonly postId?: string | number;
    readonly path?: string;
    readonly url?: string;
    readonly extraData?: Readonly<Record<string, Json>>;
}
export interface StudioProfile {
    readonly name: string;
    readonly avatarUrl?: string | null;
    readonly accountId?: string | null;
    readonly fans?: number | null;
    readonly canFollow?: boolean;
}
export interface StudioGameEntry {
    readonly id: string;
    readonly title: string | Readonly<Record<string, string>>;
    readonly tagline?: string | Readonly<Record<string, string>>;
    readonly category?: string;
    readonly coverUrl?: string | null;
    readonly badge?: string;
    readonly targets: Readonly<Record<string, StudioPlatformTarget>>;
}
export interface StudioCatalog {
    readonly version?: number;
    readonly studio: StudioProfile;
    readonly games: readonly StudioGameEntry[];
}
export interface StudioGameCard {
    readonly id: string;
    readonly title: string;
    readonly tagline: string;
    readonly category: string;
    readonly coverUrl: string | null;
    readonly badge?: string;
    readonly current: boolean;
    readonly canOpen: boolean;
    readonly target: StudioPlatformTarget;
}
export interface StudioOpenGameRequest {
    readonly gameId: string;
    readonly target: StudioPlatformTarget;
    readonly fromGameId?: string;
    readonly campaign?: string;
    readonly query?: Readonly<Record<string, string>>;
}
export type StudioJumpMethod = 'nativeMiniProgram' | 'moreGamesModal' | 'toyNavigate' | 'appPage' | 'storeUrl' | 'openUrl' | 'copyUrl';
export interface StudioJumpReceipt {
    readonly gameId: string;
    readonly method: StudioJumpMethod;
}
export type StudioDecision = {
    readonly state: 'available';
    readonly mode: 'hub' | 'gifts-only';
    readonly siblingCount: number;
} | {
    readonly state: 'pending' | 'off' | 'not_wired';
    readonly reason?: string;
    readonly code?: FailureCode;
};
export type GrowthTaskKind = 'follow_author' | 'video_like' | 'video_favorite' | 'video_coin' | 'post_like' | 'post_favorite' | 'try_sibling_game' | 'revisit' | 'shortcut' | 'share_challenge' | 'community_post' | 'record_video' | 'support_author';
export type GrowthTaskVerification = 'verified' | 'callback' | 'client';
export interface GrowthTaskCheck {
    readonly completed: boolean;
    /** The game acknowledged the reward. Omitted when claim storage cannot be read. */
    readonly claimed?: boolean;
    readonly verifiable: GrowthTaskVerification;
    readonly available?: boolean;
    readonly meta?: Readonly<Record<string, Json>>;
}
export interface GrowthTaskTrigger {
    readonly triggered: boolean;
    readonly completed?: boolean;
    readonly meta?: Readonly<Record<string, Json>>;
}
export interface GrowthTaskState {
    readonly kind: GrowthTaskKind;
    readonly available: boolean;
    readonly completed: boolean;
    /** Independent of the current platform verification and retained after an unfollow. */
    readonly claimed?: boolean;
    readonly verifiable: GrowthTaskVerification;
    readonly meta?: Readonly<Record<string, Json>>;
}
export interface GrowthSnapshot {
    readonly tasks: readonly GrowthTaskState[];
    readonly author: StudioProfile | null;
    readonly updatedAt: number;
}
export interface StudioDriverPolicy {
    /** Platform keys accepted from StudioGameEntry.targets (empty disables cross-promo cards). */
    readonly platformKeys: readonly string[];
    readonly catalogMode?: StudioCatalogMode;
    readonly defaultGrowthTasks?: readonly GrowthTaskKind[];
    readonly accountId?: string | null;
    readonly allowRemoteCatalog?: boolean;
}
/** Each signature describes the successful payload. Every public asynchronous call wraps it in Result. */
export interface Operations {
    'storage.get': (key: string) => string | null;
    'storage.set': (key: string, value: string) => void;
    'storage.remove': (key: string) => void;
    'orientation.request': (orientation: Orientation | 'auto') => void;
    'fullscreen.toggle': (active: boolean) => void;
    'media.saveImage': (image: ShareImage) => ImageSaveOutcome;
    'share.copyLink': (link: ShareLink) => ShareOutcome;
    'share.post': (post: SharePost) => ShareOutcome;
    'community.getPost': () => unknown;
    'community.qrCode': () => string;
    'haptics.impact': (style: 'light' | 'medium' | 'heavy') => void;
    profile: () => PlayerProfile;
    'profile.refresh': () => PlayerProfile | null;
    'cloudSave.read': (slot: string) => SaveSlot | null;
    'cloudSave.write': (slot: string, value: Json, expectedRevision: number | null) => SaveWrite;
    'achievements.list': () => readonly Achievement[];
    'achievements.unlock': (id: string) => 'unlocked' | 'already';
    'leaderboard.submit': (board: string, score: number, extra?: ScoreExtra) => ScoreReceipt;
    'leaderboard.query': (query: BoardQuery) => BoardPage;
    'leaderboard.openView': (query: BoardQuery) => ViewHandle;
    'chat.send': (channel: Channel, text: string) => ChatReceipt;
    'chat.history': (channel: Channel, options: {
        limit: number;
        beforeSeq?: number;
    }) => readonly ChatMessage[];
    'share.link': (link: ShareLink) => ShareOutcome;
    'share.image': (image: ShareImage) => ShareOutcome;
    'share.invite': () => string | null;
    'share.launchParams': () => Readonly<Record<string, string>>;
    'studio.openGame': (request: StudioOpenGameRequest) => StudioJumpReceipt;
    'studio.openMoreGames': (games: readonly StudioOpenGameRequest[]) => StudioJumpReceipt;
    'studio.getAuthorProfile': () => StudioProfile | null;
    'studio.getSharedFlag': (key: string) => string | null;
    'studio.setSharedFlag': (key: string, value: string) => void;
    'growth.checkTask': (kind: GrowthTaskKind, meta?: Readonly<Record<string, Json>>) => GrowthTaskCheck;
    'growth.triggerTask': (kind: GrowthTaskKind, meta?: Readonly<Record<string, Json>>) => GrowthTaskTrigger;
    'community.link': (link: CommunityLink) => CommunityReceipt;
    'ads.rewarded': (placement?: string) => 'rewarded';
    'ads.interstitial': (placement?: string) => 'finished';
    'ads.banner': (visible: boolean, placement?: string) => void;
    'friends.list': () => readonly Friend[];
    'friends.openView': () => ViewHandle;
    'friends.presence': (text: string) => void;
    'revisit.check': () => boolean;
    'revisit.open': () => void;
    'shortcut.add': () => void;
    'recordVideo.start': (options?: {
        durationSeconds?: number;
    }) => void;
    'recordVideo.mark': (kind: string) => void;
    'recordVideo.stop': () => Clip;
    'recordVideo.share': (clip: Clip, link?: ShareLink) => ShareOutcome;
    'purchase.verifyOwnership': (productId?: string) => boolean;
    'compliance.privacy': () => void;
    'compliance.ageTip': () => void;
    'compliance.healthTip': () => void;
    'compliance.feedback': () => void;
    'analytics.track': (event: AnalyticsEvent) => Delivery;
    'analytics.flush': () => {
        readonly accepted: number;
        readonly dropped: number;
    };
    'loading.ready': () => void;
    'gameplay.active': (active: boolean) => void;
}
export type Operation = keyof Operations;
export type Feature = Operation | 'chat.onMessage' | 'session' | 'locale';
export type Args<K extends Operation> = Parameters<Operations[K]>;
export type Value<K extends Operation> = ReturnType<Operations[K]>;
export type Handler<K extends Operation> = (...args: Args<K>) => MaybePromise<Result<Value<K>>>;
export type Handlers = {
    [K in Operation]?: Handler<K>;
};
export type ChatListener = (channel: Channel, message: ChatMessage) => void;
export interface DriverSignal {
    readonly aborted: boolean;
    addEventListener(type: 'abort', fn: () => void, options?: {
        once?: boolean;
    }): void;
    removeEventListener(type: 'abort', fn: () => void): void;
}
export interface DriverContext {
    readonly region?: Region;
    /** Effective hub policy for native preflight checks and on-demand authorization. */
    readonly privacy?: {
        readonly policy: PrivacyPolicyConfig;
        readonly status: PrivacyStatus;
        request(): Promise<Result<void>>;
        /** Report a native privacy decision obtained during a player gesture. */
        restore(status: 'granted' | 'denied'): void;
        /** Run a startup account check once the policy permits it, within this connection. */
        whenAccountProbeAllowed(probe: () => void): void;
    };
    setViewport(metrics: ViewportMetrics, orientation?: Orientation): void;
    setOrientation(orientation: Orientation): void;
    setFullscreen(active: boolean): void;
    setVisibility(visible: boolean, source?: string): void;
    setFocus(focused: boolean, source?: string): void;
    audioInterruption(phase: AudioInterruption): void;
    back(): boolean;
    readonly signal: DriverSignal;
    readonly nativeSignal?: HostInstance<'AbortSignal'>;
    /** A predicate tied to this connection and the current player, for multi-step native operations. */
    captureSession(): () => boolean;
    setSession(identity: Identity): void;
    setLocale(locale: string | null | undefined): void;
    setMuted(muted: boolean, source?: string): void;
    changed(): void;
    disconnected(): void;
    onCleanup(cleanup: Unsubscribe): void;
}
export interface Connection {
    readonly handlers: Handlers;
    readonly supportedNativeHotspots?: readonly NativeHotspotKind[];
    readonly syncNativeHotspots?: (spots: readonly NativeHotspotSpec[]) => void;
    readonly storageKind?: StorageKind;
    readonly autoCloud?: boolean;
    prepare?(feature: Operation): Promise<Result<void>> | undefined;
    describe?(feature: Feature, query?: BoardQuery): Capability | undefined;
    onMessage?(listener: ChatListener): Unsubscribe;
    readonly community?: CommunityActions;
    resolveCommunity?(ctx: CommunityPolicyContext): CommunityDecision | undefined;
    readonly studio?: StudioDriverPolicy;
}
export interface Driver {
    readonly id: string;
    /** The host owns all capabilities and transports, including negative capability decisions. */
    readonly exclusive?: boolean;
    /** Limit community actions to the host's own implementation. */
    readonly nativeCommunityOnly?: boolean;
    readonly externalAnalytics?: boolean;
    readonly privacyForExternalAnalytics?: boolean;
    readonly privacyPolicy?: Partial<PrivacyPolicyConfig>;
    readonly uiHints: UiHints;
    connect(context: DriverContext): MaybePromise<Connection>;
}
export interface CallContext {
    readonly feature: Operation;
    readonly driver: string;
    readonly session: Session;
}
export type Middleware = <T>(call: CallContext, next: () => Promise<Result<T>>) => Promise<Result<T>>;
export {};
