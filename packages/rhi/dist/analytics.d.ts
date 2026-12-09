import type { AnalyticsEvent, AnalyticsTransport, MaybePromise } from './contract.js';
export interface AnalyticsRequest {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly data: unknown;
}
export interface RegionalAnalyticsOptions {
    readonly endpoints: {
        readonly cn: string;
        readonly global: string;
    } | string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly encode?: (event: AnalyticsEvent) => unknown;
    /** Return the HTTP status and optionally the Umami response cache token. */
    readonly send: (request: AnalyticsRequest) => MaybePromise<{
        status: number;
        cache?: string;
    }>;
}
export declare function createRegionalAnalytics(options: RegionalAnalyticsOptions): AnalyticsTransport;
