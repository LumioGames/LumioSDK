import { type DecodeLegacyEnvelope, type Driver, type ShareOptions } from '../contract.js';
interface User {
    username: string;
    profilePictureUrl?: string;
    __dangerousUserId?: string;
}
interface Settings {
    muteAudio: boolean;
}
export interface CrazyGamesSdk {
    init(): Promise<void>;
    readonly environment: string;
    game: {
        gameplayStart(): void;
        gameplayStop(): void;
        loadingStart?(): void;
        loadingStop?(): void;
        settings?: Settings;
        addSettingsChangeListener?(fn: (s: Settings) => void): void;
        removeSettingsChangeListener?(fn: (s: Settings) => void): void;
        inviteLink?(p: Record<string, string>): string;
        getInviteParam?(key: string): string | null;
    };
    user?: {
        isUserAccountAvailable: boolean;
        systemInfo?: {
            locale?: string;
        };
        getUser(): Promise<User | null>;
        showAuthPrompt(): Promise<User | null>;
        addAuthListener?(fn: (u: User | null) => void): void;
        removeAuthListener?(fn: (u: User | null) => void): void;
    };
    ad?: {
        requestAd(kind: 'midgame' | 'rewarded', cb: {
            adStarted(): void;
            adFinished(): void;
            adError(e: unknown): void;
        }): void;
    };
    banner?: {
        requestResponsiveBanner(id: string): Promise<unknown>;
        clearBanner(id: string): void;
    };
    data?: {
        getItem(k: string): string | null;
        setItem(k: string, v: string): void;
    };
}
export interface CrazyGamesOptions extends ShareOptions {
    window?: Window;
    decodeLegacyEnvelope?: DecodeLegacyEnvelope;
    sdk?: CrazyGamesSdk;
    copy?: (text: string) => Promise<void>;
}
export declare function createCrazyGamesDriver(options?: CrazyGamesOptions): Driver;
export {};
