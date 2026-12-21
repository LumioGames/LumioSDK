import { type Achievement, type BoardPage, type BoardQuery, type Driver, type Identity, type ImageSaveOutcome, type Insets, type Json, type MaybePromise, type Orientation, type SaveSlot, type SaveWrite, type ScoreExtra, type ScoreReceipt, type ShareImage, type ShareOptions } from '../contract.js';
import { type AdMobPlugin, type AdUnits, type PluginListener } from '../internal/mobile-ads.js';
export type { AdMobPlugin } from '../internal/mobile-ads.js';
/** Narrow plugin facade implemented by GameKit / Play Games v2. Saves retain native conflict snapshots. */
export interface MobileGameServices {
    currentPlayer?(): Promise<Identity>;
    signIn?(): Promise<Identity>;
    onPlayerChange?(fn: (identity: Identity) => void): MaybePromise<PluginListener>;
    submitScore?(args: {
        board: string;
        score: number;
        extra?: ScoreExtra;
    }): Promise<ScoreReceipt>;
    queryLeaderboard?(query: BoardQuery): Promise<BoardPage>;
    listAchievements?(): Promise<readonly Achievement[]>;
    unlockAchievement?(args: {
        id: string;
    }): Promise<'already' | 'unlocked'>;
    readSave?(args: {
        slot: string;
    }): Promise<SaveSlot | null>;
    writeSave?(args: {
        slot: string;
        value: Json;
        expectedRevision: number | null;
    }): Promise<SaveWrite>;
}
interface PreferencesPlugin {
    get(o: {
        key: string;
    }): Promise<{
        value: string | null;
    }>;
    set(o: {
        key: string;
        value: string;
    }): Promise<unknown>;
    remove?(o: {
        key: string;
    }): Promise<unknown>;
}
export interface MobilePlugins {
    Preferences?: PreferencesPlugin;
    ICloudKV?: PreferencesPlugin;
    GameCenter?: MobileGameServices;
    PlayGames?: MobileGameServices;
    PhotoLibrary?: {
        saveImage(o: ShareImage): Promise<{
            outcome: ImageSaveOutcome;
        }>;
    };
    Share?: {
        share(o: {
            title?: string;
            text?: string;
            url?: string;
            files?: string[];
        }): Promise<unknown>;
    };
    Browser?: {
        open(o: {
            url: string;
        }): Promise<unknown>;
    };
    Haptics?: {
        impact(o: {
            style: 'LIGHT' | 'MEDIUM' | 'HEAVY';
        }): Promise<unknown>;
    };
    Device?: {
        getLanguageTag(): Promise<{
            value: string;
        }>;
    };
    ScreenOrientation?: {
        orientation(): Promise<{
            type: string;
        }>;
        lock(o: {
            orientation: Orientation;
        }): Promise<void>;
        unlock(): Promise<void>;
        addListener(event: 'screenOrientationChange', listener: (e: {
            type: string;
        }) => void): MaybePromise<PluginListener>;
    };
    /** Optional shell plugin for native immersive mode. setActive resolves with the observed state. */
    Fullscreen?: {
        getState(): Promise<{
            active: boolean;
        }>;
        setActive(o: {
            active: boolean;
        }): Promise<{
            active: boolean;
        }>;
        addListener(event: 'change', listener: (e: {
            active: boolean;
        }) => void): MaybePromise<PluginListener>;
    };
    /** Optional native safe-area bridge reporting logical CSS-pixel insets directly from iOS UIKit / Android WindowInsets. */
    SafeArea?: {
        getInsets(): Promise<Partial<Insets>>;
        addListener?(event: 'safeAreaChange', listener: (insets: Partial<Insets>) => void): MaybePromise<PluginListener>;
    };
    App?: {
        getState?(): Promise<{
            isActive: boolean;
        }>;
        addListener(event: 'backButton' | 'appStateChange', listener: (event: any) => void): MaybePromise<PluginListener>;
        minimizeApp?(): Promise<unknown>;
    };
    Audio?: {
        addListener(event: 'interruption', listener: (e: {
            phase: 'begin' | 'end';
        }) => void): MaybePromise<PluginListener>;
    };
    AdMob?: AdMobPlugin;
}
export interface CapacitorMobileOptions extends ShareOptions {
    readonly platform?: 'ios' | 'android';
    readonly plugins?: MobilePlugins;
    readonly window?: Window;
    readonly adUnits?: AdUnits;
    readonly requestTracking?: boolean;
}
export declare function createCapacitorMobileDriver(options?: CapacitorMobileOptions): Driver;
