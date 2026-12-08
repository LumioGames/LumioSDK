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
export interface UiHints {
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
export type ShareOutcome = 'opened' | 'shared' | 'copied' | 'saved' | 'requested';
export type CommunityAction = 'openUrl' | 'copyUrl' | 'showQr' | 'gameClub' | 'serviceChat' | 'followAccount';
export interface CommunityLink {
    readonly action: CommunityAction;
    readonly url?: string;
    readonly qrImage?: string;
}
export interface CommunityReceipt {
    readonly action: CommunityAction;
    readonly fallbackFrom?: CommunityAction;
}
export type CommunityActions = Partial<Record<CommunityAction, (link: CommunityLink) => MaybePromise<Result<void>>>>;
export interface Clip {
    readonly id: string;
    readonly durationMs?: number;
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
export type AnalyticsTransport = (event: AnalyticsEvent) => MaybePromise<Result<Delivery>>;
/** Each signature describes the successful payload. Every public asynchronous call wraps it in Result. */
export interface Operations {
    profile: () => PlayerProfile;
    'profile.refresh': () => PlayerProfile | null;
    'cloudSave.read': (slot: string) => SaveSlot | null;
    'cloudSave.write': (slot: string, value: Json, expectedRevision: number | null) => SaveWrite;
    'achievements.list': () => readonly Achievement[];
    'achievements.unlock': (id: string) => 'unlocked' | 'already';
    'leaderboard.submit': (board: string, score: number) => ScoreReceipt;
    'leaderboard.query': (query: BoardQuery) => BoardPage;
    'leaderboard.openView': (query: BoardQuery) => void;
    'chat.send': (channel: Channel, text: string) => ChatReceipt;
    'chat.history': (channel: Channel, options: {
        limit: number;
        beforeSeq?: number;
    }) => readonly ChatMessage[];
    'share.link': (link: ShareLink) => ShareOutcome;
    'share.image': (image: ShareImage) => ShareOutcome;
    'share.invite': () => string | null;
    'community.link': (link: CommunityLink) => CommunityReceipt;
    'ads.rewarded': (placement?: string) => 'rewarded';
    'ads.interstitial': (placement?: string) => 'finished';
    'ads.banner': (visible: boolean, placement?: string) => void;
    'friends.list': () => readonly Friend[];
    'friends.openView': () => void;
    'friends.presence': (text: string) => void;
    'revisit.check': () => boolean;
    'revisit.open': () => void;
    'shortcut.add': () => void;
    'recordVideo.start': () => void;
    'recordVideo.stop': () => Clip;
    'recordVideo.share': (clip: Clip) => ShareOutcome;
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
    readonly signal: DriverSignal;
    readonly nativeSignal?: HostInstance<'AbortSignal'>;
    /** A predicate tied to this connection and the current player, for multi-step native operations. */
    captureSession(): () => boolean;
    setSession(identity: Identity): void;
    setLocale(locale: string | null | undefined): void;
    setMuted(muted: boolean): void;
    changed(): void;
    disconnected(): void;
    onCleanup(cleanup: Unsubscribe): void;
}
export interface Connection {
    readonly handlers: Handlers;
    describe?(feature: Feature): Capability | undefined;
    onMessage?(listener: ChatListener): Unsubscribe;
    readonly community?: CommunityActions;
}
export interface Driver {
    readonly id: string;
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
