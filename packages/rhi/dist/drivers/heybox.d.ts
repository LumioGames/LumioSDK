import { type DecodeLegacyEnvelope, type Driver, type ScoreExtra } from '../contract.js';
import { type RegionalAnalyticsOptions } from '../analytics.js';
interface Info {
    isHeyboxAppLoggedIn: boolean;
    authorization?: {
        profile: string;
    } | null;
    userInfo?: {
        app_user_id: string;
        profile?: {
            nickname: string;
            avatar?: string;
        } | null;
    } | null;
}
interface Entry {
    rank: number;
    ranked: boolean;
    appUserId: string;
    score: number;
    extra?: Record<string, unknown>;
}
interface LinkedPostInfo {
    id?: string | number;
    title?: string;
    url?: string;
    viewer?: {
        liked?: boolean;
        favorited?: boolean;
    } | null;
}
export interface HeyboxSdk {
    user: {
        getInfo(): Promise<Info>;
        getFollowStatus?(): Promise<unknown>;
        requestFollowAuthor?(): Promise<unknown>;
        showAppreciation?(): Promise<unknown>;
    };
    post?: {
        get?(): Promise<LinkedPostInfo | undefined>;
        setLiked?(liked: boolean): Promise<unknown>;
        setFavorited?(favorited: boolean): Promise<unknown>;
        onChange?(handler: () => void): (() => void) | Promise<() => void> | void;
        comments?: {
            openEditor?(options?: unknown): Promise<unknown>;
        };
    };
    navigation?: {
        openAppPage?(o: {
            target: 'mini_program';
            miniProgramId: string;
            extra?: Record<string, string>;
        } | {
            target: 'post_detail';
            linkId: string | number;
            commentId?: string | number;
            rootCommentId?: string | number;
        } | {
            target: 'user_detail';
            userId: string;
        } | {
            target: 'game_detail';
            appId: string | number;
            gameType: 'pc' | 'console' | 'mobile';
            hSrc?: string;
        }): Promise<unknown>;
    };
    auth?: {
        login(o: {
            scopes: string[];
        }): Promise<unknown>;
        getAccountState?(): Promise<{
            isHeyboxAppLoggedIn?: boolean;
            accountKey?: string | null;
        }>;
    };
    share?: {
        copyLink?(o: {
            extra?: Record<string, string>;
        }): Promise<unknown>;
        showShareMenu?(o: {
            title: string;
            desc: string;
            extra?: Record<string, string>;
            post?: {
                topicIds?: number[];
                topics?: string[];
            };
        }): Promise<unknown>;
        screenshot?(o?: {
            watermarkTheme?: 'light' | 'dark';
            saveToAlbum?: boolean;
            delay?: number;
            post?: {
                topicIds?: number[];
                topics?: string[];
            };
        }): Promise<unknown>;
        getExtra?(): unknown;
    };
    device?: {
        vibrate?(o?: {
            type?: 'light' | 'medium' | 'heavy';
        } | Record<string, unknown>): Promise<unknown>;
    };
    viewport?: {
        getWindowInfo?(): Promise<{
            pixelRatio?: number;
            windowWidth?: number;
            windowHeight?: number;
            statusBarHeight?: number;
            safeArea?: {
                left?: number;
                right?: number;
                top?: number;
                bottom?: number;
                width?: number;
                height?: number;
            };
        }>;
    };
    on?: (event: string, handler: (...args: unknown[]) => void) => (() => void) | void;
    reportError?: (error: unknown, options?: {
        tags?: Readonly<Record<string, string>>;
    }) => void;
    storage?: {
        getStorage(options: {
            key: string;
        }): Promise<{
            data?: unknown;
        }>;
        setStorage(options: {
            key: string;
            data: unknown;
        }): Promise<void>;
    };
    cloud?: {
        storage?: {
            getStorage(k: string): Promise<string | undefined>;
            setStorage(k: string, v: string): Promise<void>;
        };
        leaderboard?: {
            getCurrentUserEntry?(o: {
                key: string;
            }): Promise<Entry | undefined>;
            submit(o: {
                key: string;
                score: number;
                extra?: ScoreExtra;
            }): Promise<Entry>;
            getList(o: {
                key: string;
                limit: number;
                cursor?: string;
            }): Promise<{
                entries: Entry[];
                hasMore: boolean;
                cursor?: string;
            }>;
        };
    };
    network?: {
        request(o: {
            url: string;
            method: 'POST';
            data: unknown;
            headers?: Readonly<Record<string, string>>;
        }): Promise<{
            status: number;
            data?: {
                cache?: string;
            };
        }>;
    };
}
export interface HeyboxOptions {
    window?: Window;
    /** Use the mini-program's storage permission even when the WebView exposes localStorage. */
    preferNativeStorage?: boolean;
    inviteParam?: string;
    decodeLegacyEnvelope?: DecodeLegacyEnvelope;
    mode?: 'local' | 'server';
    exchangeProfile?: (login: unknown) => Promise<Info>;
    analyticsEndpoint?: RegionalAnalyticsOptions['endpoints'];
    analyticsHeaders?: RegionalAnalyticsOptions['headers'];
    encodeAnalytics?: RegionalAnalyticsOptions['encode'];
    /** Optional Heybox community topics prefilled in share sheet / screenshot share (mobile). */
    shareTopics?: readonly string[];
    /** Optional Heybox community board topicIds prefilled in share sheet / screenshot share (mobile). */
    shareTopicIds?: readonly number[];
    /** Watermark contrast theme for Heybox 57px brand footer on screenshots ('dark' default). */
    watermarkTheme?: 'light' | 'dark';
}
export declare function createHeyboxDriver(sdk: HeyboxSdk, options?: HeyboxOptions): Driver;
export {};
