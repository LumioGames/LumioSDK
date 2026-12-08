import { type LumioSdk } from '@lumiogames/sdk';
import { type Driver } from '../contract.js';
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
    readonly inviteCode?: () => string | null;
}
export declare function createLumioDriver(options?: LumioOptions): Driver;
