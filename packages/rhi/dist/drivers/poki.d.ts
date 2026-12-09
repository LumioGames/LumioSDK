import { type Driver, type ShareOptions } from '../contract.js';
export interface PokiSdk {
    init(): Promise<void>;
    gameLoadingFinished(): void;
    gameplayStart(): void;
    gameplayStop(): void;
    rewardedBreak?(onStart?: () => void): Promise<boolean>;
    commercialBreak?(onStart?: () => void): Promise<unknown>;
    shareableURL?(params: Record<string, string>): Promise<string>;
    getURLParam?(name: string): string | null;
}
export interface PokiOptions extends ShareOptions {
    window?: Window;
    sdk?: PokiSdk;
    copy?: (url: string) => Promise<void>;
}
export declare function createPokiDriver(options?: PokiOptions): Driver;
