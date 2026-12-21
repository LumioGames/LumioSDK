import { type Driver, type Feature, type Friend, type Identity, type PlayerProfile, type PrivacyPolicyConfig } from '../contract.js';
import { type FailureCode } from '../result.js';
export interface SimOptions {
    readonly privacyPolicy?: Partial<PrivacyPolicyConfig>;
    readonly playerId?: string;
    readonly signedIn?: boolean;
    readonly profile?: PlayerProfile;
    readonly locale?: string;
    readonly inviteCode?: string;
    readonly friends?: readonly Friend[];
    readonly owned?: readonly string[];
    readonly launchParams?: Readonly<Record<string, string>>;
    readonly completedTasks?: readonly string[];
    readonly fault?: (feature: Feature) => FailureCode | undefined;
}
export interface SimDriver extends Driver {
    setSession(identity: Identity): void;
    setLocale(locale: string): void;
}
export declare function createSimDriver(options?: SimOptions): SimDriver;
