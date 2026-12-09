import { type Driver, type Insets } from '../contract.js';
interface Launch {
    miniToolEnv?: {
        buildVersion?: number | string;
    };
    language?: string;
}
interface WindowInfo {
    windowWidth: number;
    windowHeight: number;
    pixelRatio?: number;
    safeArea?: Insets;
    menuButtons?: Record<string, {
        width: number;
        height: number;
        bottom: number;
    } | null>;
}
type Item = {
    id: string;
    content: object;
};
type RowStatus = {
    data: {
        id: string;
        status: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
    }[];
};
export interface MiniTool {
    getLaunchOptions?(): Promise<Launch>;
    getWindowInfo?(): Promise<WindowInfo>;
    getStorage?(args: {
        key: string;
    }): Promise<{
        data: string | null;
    }>;
    setStorage?(args: {
        key: string;
        data: string;
    }): Promise<unknown>;
    removeStorage?(args: {
        key: string;
    }): Promise<unknown>;
    writeTempFile?(args: {
        data: string;
    }): Promise<{
        filePath: string;
    }>;
    saveImageToPhotosAlbum?(args: {
        filePath: string;
    }): Promise<unknown>;
    postNote?(args: {
        title?: string;
        content?: string;
        mediaInfo: {
            image_resources: {
                url: string;
            }[];
        };
    }): Promise<unknown>;
    share?(args: {
        type: 'card' | 'image';
        image_resource?: string;
    }): Promise<unknown>;
    rewardAuthor?(): Promise<unknown>;
    vibrateShort?(args: {
        type: string;
    }): Promise<unknown>;
    queryCloudStorage?(args: {
        collection: string;
        limit: number;
    }): Promise<{
        items: Item[];
    }>;
    addCloudStorage?(args: {
        collection: string;
        items: {
            content: object;
        }[];
    }): Promise<RowStatus>;
    updateCloudStorage?(args: {
        collection: string;
        items: Item[];
    }): Promise<RowStatus>;
    submitScore?(args: {
        board: number;
        score: number;
    }): Promise<{
        score: number;
    }>;
    getRankList?(args: {
        board: number;
        period: string;
    }): Promise<{
        data: {
            rank: number;
            score: number;
            nickname?: string;
        }[];
    }>;
}
export interface XiaohongshuOptions {
    readonly miniTool?: MiniTool;
    readonly window?: Window;
    readonly buildVersion?: number;
    readonly appreciationEnabled?: boolean;
}
export declare function createXiaohongshuDriver(options?: XiaohongshuOptions): Driver;
export {};
