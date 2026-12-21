import type { Driver, DriverContext, Feature, PrivacyPolicyConfig, PrivacyScope } from '../contract.js';
import type { HubOptions } from '../hub.js';
/** Only the listed operations participate in the privacy policy. */
export declare function privacyScopeOfFeature(feature: Feature): PrivacyScope | null;
export declare const noPrivacyGate: PrivacyPolicyConfig;
export declare const shellPrivacy: Readonly<{
    mode: "platform";
    gatedScopes: readonly PrivacyScope[];
    autoPromptScopes: readonly PrivacyScope[];
    allowAccountProbeBeforeConsent: boolean;
}>;
/** Only let a native gesture update consent for the scope the driver is managing. */
export declare function autoPromptPrivacy({ privacy }: DriverContext, scope: PrivacyScope): {
    readonly policy: PrivacyPolicyConfig;
    readonly status: import("../contract.js").PrivacyStatus;
    request(): Promise<import("../result.js").Result<void>>;
    restore(status: "granted" | "denied"): void;
    whenAccountProbeAllowed(probe: () => void): void;
} | undefined;
export declare function resolvePrivacyPolicy(driver: Driver, options: HubOptions): PrivacyPolicyConfig;
