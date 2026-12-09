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
export interface HeyboxSdk {
    user: {
        getInfo(): Promise<Info>;
        requestFollowAuthor?(): Promise<unknown>;
        showAppreciation?(): Promise<unknown>;
    };
    post?: {
        get?(): Promise<unknown>;
        comments?: {
            openEditor(): Promise<unknown>;
        };
    };
    navigation?: {
        openAppPage?(o: {
            target: 'post_detail';
            linkId: string | number;
        }): Promise<unknown>;
    };
    auth?: {
        login(o: {
            scopes: string[];
        }): Promise<unknown>;
    };
    share?: {
        copyLink?(o: {
            extra?: Record<string, string>;
        }): Promise<unknown>;
        showShareMenu?(o: {
            title: string;
            desc: string;
            extra?: Record<string, string>;
        }): Promise<unknown>;
        screenshot?(): Promise<unknown>;
        getExtra?(): unknown;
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
    inviteParam?: string;
    decodeLegacyEnvelope?: DecodeLegacyEnvelope;
    mode?: 'local' | 'server';
    exchangeProfile?: (login: unknown) => Promise<Info>;
    analyticsEndpoint?: RegionalAnalyticsOptions['endpoints'];
    analyticsHeaders?: RegionalAnalyticsOptions['headers'];
    encodeAnalytics?: RegionalAnalyticsOptions['encode'];
}
export declare function createHeyboxDriver(sdk: HeyboxSdk, options?: HeyboxOptions): Driver;
export {};
