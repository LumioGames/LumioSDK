import { type Achievement, type Driver, type Friend, type UiHints } from '../contract.js';
type Reply<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: string;
};
/** Implement this in the desktop preload using your native Steam binding. */
export interface SteamBridge {
    status(): Promise<{
        ok: true;
        language: string;
        playerId?: string;
    } | {
        ok: false;
        error: string;
    }>;
    unlockAchievement?(id: string): Promise<Reply<'unlocked' | 'already'>>;
    listAchievements?(): Promise<Reply<readonly Achievement[]>>;
    setRichPresence?(text: string): Promise<Reply<unknown>>;
    listFriends?(): Promise<Reply<readonly Friend[]>>;
    openUrl?(url: string): Promise<Reply<unknown>>;
    verifyOwnership?(id?: string): Promise<Reply<{
        owned: boolean;
    }>>;
}
export declare function createSteamDriver(bridge: SteamBridge, hints?: Partial<UiHints>): Driver;
export {};
