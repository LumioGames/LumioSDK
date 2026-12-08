import { type Driver } from '../contract.js';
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
    };
    auth?: {
        login(o: {
            scopes: string[];
        }): Promise<unknown>;
    };
    share?: {
        showShareMenu(o: {
            title: string;
            desc: string;
            extra?: Record<string, string>;
        }): Promise<unknown>;
        screenshot(): Promise<unknown>;
        getExtra(): unknown;
    };
    cloud?: {
        storage?: {
            getStorage(k: string): Promise<string | undefined>;
            setStorage(k: string, v: string): Promise<void>;
        };
        leaderboard?: {
            submit(o: {
                key: string;
                score: number;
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
        }): Promise<{
            status: number;
        }>;
    };
}
export declare function createHeyboxDriver(sdk: HeyboxSdk, options?: {
    analyticsEndpoint?: string;
}): Driver;
export {};
