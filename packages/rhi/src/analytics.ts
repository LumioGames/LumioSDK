import type { AnalyticsEvent, AnalyticsTransport, MaybePromise, Region } from './contract.js';
import { fail, mapError, ok } from './result.js';

export interface AnalyticsRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly data: unknown;
}
export interface RegionalAnalyticsOptions {
  readonly endpoints: { readonly cn: string; readonly global: string } | string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly encode?: (event: AnalyticsEvent) => unknown;
  /** Return the HTTP status and optionally the Umami response cache token. */
  readonly send: (request: AnalyticsRequest) => MaybePromise<{ status: number; cache?: string }>;
}
export function createRegionalAnalytics(options: RegionalAnalyticsOptions): AnalyticsTransport {
  const cache = new Map<string, string>();
  return async (event, region?: Region) => {
    const url =
      typeof options.endpoints === 'string'
        ? options.endpoints
        : options.endpoints[region === 'cn' ? 'cn' : 'global'];
    if (!url) return fail('platform.not_wired', 'Missing analytics endpoint');
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...options.headers,
        ...(cache.has(url) && { 'x-umami-cache': cache.get(url)! }),
      };
      const res = await options.send({ url, headers, data: options.encode ? options.encode(event) : event });
      if (res.status < 200 || res.status >= 300 || !Number.isFinite(res.status))
        return mapError({ status: res.status });
      if (res.cache) cache.set(url, res.cache);
      return ok('delivered');
    } catch (error) {
      return mapError(error);
    }
  };
}
