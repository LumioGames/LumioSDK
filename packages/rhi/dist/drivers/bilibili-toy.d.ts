import { type Driver, type Identity, type DecodeLegacyEnvelope, type Insets, type Orientation, type ShareOptions } from '../contract.js';
import { type CopyText } from '../internal/share.js';
interface Rank {
    ranked: boolean;
    rank?: number;
    score?: number;
}
interface Container {
    viewport: {
        width: number;
        height: number;
    };
    safeArea: Insets;
    orientation: Orientation;
    immersive: boolean;
}
export interface ToySdk {
    getContainerState?(): Promise<Container>;
    onContainerChange?(fn: (state: Container) => void): () => void;
    setContainerMode?(options: {
        orientation?: Orientation | 'auto';
        immersive?: boolean;
    }): Promise<void>;
    navigate?(options: {
        type: 'space' | 'video' | 'toy' | 'opus' | 'topic' | 'search' | 'tribee';
        id: string;
    }): Promise<void>;
    getQrCode?(options: {
        path: string;
        size?: number;
    }): Promise<{
        url?: string;
        base64?: string;
    }>;
    isSupport(name: string): Promise<boolean>;
    getCloudStorage?(keys: string[]): Promise<Record<string, string>>;
    setCloudStorage?(items: Record<string, string>): Promise<unknown>;
    removeCloudStorage?(keys: string[]): Promise<unknown>;
    getSharedStorage?(storageId: string, keys?: string[]): Promise<Record<string, string>>;
    setSharedStorage?(storageId: string, items: Record<string, string>): Promise<unknown>;
    getAuthorProfile?(): Promise<Record<string, unknown>>;
    getAuthorRelation?(): Promise<Record<string, unknown>>;
    getAuthorVideos?(options: {
        videos: string[];
    }): Promise<Record<string, unknown> | unknown[]>;
    getAuthorVideoRange?(options?: {
        start?: number;
        end?: number;
    }): Promise<Record<string, unknown> | unknown[]>;
    getVideoUserActions?(options: {
        videos?: string[];
        aids?: number[];
    }): Promise<Record<string, unknown>>;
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
    }): Promise<Rank>;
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
export interface ToyOptions extends ShareOptions {
    window?: Window;
    authorId?: string;
    promoBvid?: string | null;
    sharedStorageId?: string;
    videoMatchPattern?: RegExp;
    decodeLegacyEnvelope?: DecodeLegacyEnvelope;
    retryDelayMs?: number;
    sdk?: ToySdk;
    identity?: Identity;
    /** Optional host identity feed for shells that can distinguish two signed-in players. */
    onIdentityChange?: (listener: (identity: Identity) => void) => () => void;
    pagePath?: string;
    accountProbeBoard?: number;
    manualCopy?: CopyText;
}
export declare function createBilibiliToyDriver(options?: ToyOptions): Driver;
export {};
