import { type LumioSdk } from '@lumiogames/sdk';
import { type Driver } from '../contract.js';
import { type SaveImage } from '../internal/download.js';
import { type CopyText } from '../internal/share.js';
export type LumioBridge = Pick<LumioSdk, 'session' | 'disposed' | 'dispose' | 'onDisposed' | 'onLocaleChange' | 'onSessionChange' | 'players' | 'achievements' | 'leaderboard' | 'overlay' | 'loading' | 'analytics'> & {
    save: Pick<LumioSdk['save'], 'read' | 'write'>;
    chat: Pick<LumioSdk['chat'], 'send' | 'history' | 'onMessage'>;
};
export interface LumioOptions {
    readonly connect?: (options: {
        loading?: 'manual';
    }) => Promise<LumioBridge>;
    readonly loading?: 'manual' | 'auto';
    /** Optional startup deadline. This is never passed as the bridge's subsequent RPC timeout. */
    readonly connectTimeoutMs?: number;
    readonly nativeAnalytics?: boolean;
    readonly window?: Window;
    /** Declaration from the launcher for a cross-origin frame whose sandbox tokens cannot be inspected. */
    readonly allowsDownloads?: boolean;
    readonly saveImage?: SaveImage;
    readonly inviteParam?: string;
    readonly onMuteChange?: (listener: (muted: boolean) => void) => () => void;
    readonly inviteCode?: () => string | null;
    readonly manualCopy?: CopyText;
}
export declare function createLumioDriver(options?: LumioOptions): Driver;
