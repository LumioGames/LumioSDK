import { fail, mapError, ok } from './result.js';
export function createRegionalAnalytics(options) {
    const cache = new Map();
    return async (event, region) => {
        const url = typeof options.endpoints === 'string'
            ? options.endpoints
            : options.endpoints[region === 'cn' ? 'cn' : 'global'];
        if (!url)
            return fail('platform.not_wired', 'Missing analytics endpoint');
        try {
            const headers = {
                'Content-Type': 'application/json',
                ...options.headers,
                ...(cache.has(url) && { 'x-umami-cache': cache.get(url) }),
            };
            const res = await options.send({ url, headers, data: options.encode ? options.encode(event) : event });
            if (res.status < 200 || res.status >= 300 || !Number.isFinite(res.status))
                return mapError({ status: res.status });
            if (res.cache)
                cache.set(url, res.cache);
            return ok('delivered');
        }
        catch (error) {
            return mapError(error);
        }
    };
}
