import type { DriverContext, Handlers, MaybePromise } from '../contract.js';
export interface PluginListener {
    remove(): MaybePromise<void>;
}
export interface AdMobPlugin {
    initialize?(): Promise<unknown>;
    requestConsentInfo(): Promise<{
        canRequestAds: boolean;
        status?: string;
        isConsentFormAvailable?: boolean;
    }>;
    showConsentForm?(): Promise<{
        canRequestAds: boolean;
    }>;
    trackingAuthorizationStatus?(): Promise<{
        status: string;
    }>;
    requestTrackingAuthorization?(): Promise<unknown>;
    addListener(event: string, listener: (event: any) => void): Promise<PluginListener>;
    prepareRewardVideoAd?(o: {
        adId: string;
    }): Promise<unknown>;
    showRewardVideoAd?(): Promise<{
        amount?: number;
        type?: string;
    } | void>;
    prepareInterstitial?(o: {
        adId: string;
    }): Promise<unknown>;
    showInterstitial?(): Promise<unknown>;
    showBanner?(o: {
        adId: string;
        position: 'BOTTOM_CENTER';
        adSize: 'ADAPTIVE_BANNER';
    }): Promise<unknown>;
    removeBanner?(): Promise<unknown>;
}
export type AdUnits = Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
export declare function mobileAds(ctx: DriverContext, ads: AdMobPlugin, units: AdUnits, tracking: boolean): Promise<Handlers>;
