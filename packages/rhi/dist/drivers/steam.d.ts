import { type Achievement, type BoardPage, type BoardQuery, type PlayerProfile, type ScoreExtra, type ScoreReceipt, type ShareImage, type ImageSaveOutcome, type Unsubscribe, type Driver, type Friend, type UiHints } from '../contract.js';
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
        cloudAccount?: boolean;
        cloudApp?: boolean;
        profile?: PlayerProfile;
    } | {
        ok: false;
        error: string;
    }>;
    onLanguageChange?(listener: (language: string) => void): Unsubscribe;
    getProfile?(): Promise<Reply<PlayerProfile>>;
    submitScore?(board: string, score: number, extra?: ScoreExtra): Promise<Reply<ScoreReceipt>>;
    queryLeaderboard?(query: BoardQuery): Promise<Reply<BoardPage>>;
    saveScreenshot?(image: ShareImage): Promise<Reply<ImageSaveOutcome>>;
    markTimeline?(kind: string): Promise<Reply<void>>;
    /** Keys are opaque. The preload scopes them to a game-owned preferences file. */
    readPreference?(key: string): Promise<Reply<string | null>>;
    writePreference?(key: string, value: string): Promise<Reply<void>>;
    removePreference?(key: string): Promise<Reply<void>>;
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
