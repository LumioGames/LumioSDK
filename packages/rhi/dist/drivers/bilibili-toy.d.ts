import { type Driver, type Identity } from '../contract.js';
export interface ToySdk {
    isSupport(name: string): Promise<boolean>;
    getCloudStorage?(keys: string[]): Promise<Record<string, string>>;
    setCloudStorage?(items: Record<string, string>): Promise<unknown>;
    submitScore?(args: {
        board: number;
        score: number;
    }): Promise<{
        score: number;
    }>;
    getRankList?(args: {
        board: number;
        period: string;
        limit: number;
    }): Promise<{
        rank: number;
        score: number;
        nickname: string;
        avatar?: string;
    }[]>;
    getMyRank?(args: {
        board: number;
        period: string;
    }): Promise<unknown>;
    getUserProfile?(): Promise<{
        nickname: string;
        avatar?: string;
    }>;
    share?(args: {
        path: string;
    }): Promise<unknown>;
    sharePicture?(args: {
        url?: string;
        base64Data?: string;
    }): Promise<unknown>;
    saveImageToAlbum?(args: {
        url?: string;
        base64Data?: string;
    }): Promise<{
        localPath: string;
    }>;
    onPageClose?(cb: () => void): () => void;
}
export interface ToyOptions {
    sdk?: ToySdk;
    identity?: Identity;
    pagePath?: string;
    accountProbeBoard?: number;
}
export declare function createBilibiliToyDriver(options?: ToyOptions): Driver;
