import { Lifetime } from './internal/lifetime.js';
/** Primary owns identity, lifecycle, permissions and session failures. Fallback only fills omitted operations. */
export function composeDrivers(primary, fallback) {
    if (primary.exclusive)
        return primary;
    return {
        ...primary,
        async connect(ctx) {
            const first = await primary.connect(ctx);
            if (ctx.signal.aborted)
                throw new Error('session.disposed');
            const ignore = () => { };
            const lifetime = new Lifetime();
            const fallbackMutes = new Set();
            lifetime.signal.addEventListener('abort', () => {
                for (const key of fallbackMutes)
                    ctx.setMuted(false, key);
                fallbackMutes.clear();
            }, { once: true });
            ctx.onCleanup(() => lifetime.abort());
            let second;
            try {
                second = await fallback.connect({
                    ...ctx,
                    signal: lifetime.signal,
                    nativeSignal: lifetime.native?.signal,
                    onCleanup: (fn) => lifetime.signal.aborted ? fn() : lifetime.signal.addEventListener('abort', fn, { once: true }),
                    setSession: ignore,
                    disconnected: () => {
                        lifetime.abort();
                        ctx.changed();
                    },
                    setLocale: ignore,
                    setViewport: ignore,
                    setOrientation: ignore,
                    setVisibility: ignore,
                    setFocus: ignore,
                    back: () => false,
                    setFullscreen: ignore,
                    audioInterruption: ignore,
                    setMuted: (value, source = 'host') => {
                        if (lifetime.signal.aborted)
                            return;
                        const key = 'fallback.' + source;
                        if (value)
                            fallbackMutes.add(key);
                        else
                            fallbackMutes.delete(key);
                        ctx.setMuted(value, key);
                    },
                });
            }
            catch {
                lifetime.abort();
                return first;
            }
            const blocked = (f) => (f === 'media.saveImage' && !primary.uiHints.allowsDownloads) ||
                (f === 'fullscreen.toggle' && primary.uiHints.shellControlsFullscreen) ||
                (f.startsWith('storage.') && !!first.storageKind) ||
                (f.startsWith('cloudSave.') &&
                    !!(first.handlers['cloudSave.read'] || first.handlers['cloudSave.write'])) ||
                (f.startsWith('analytics.') && primary.externalAnalytics === false);
            const owns = (f) => Object.hasOwn(first.handlers, f) || (f === 'chat.onMessage' && !!first.onMessage);
            const handlers = { ...second.handlers, ...first.handlers };
            const connection = {
                prepare: (f) => (owns(f) ? first.prepare?.(f) : second.prepare?.(f)),
                handlers,
                supportedNativeHotspots: first.supportedNativeHotspots,
                syncNativeHotspots: first.syncNativeHotspots,
                storageKind: first.storageKind ?? second.storageKind,
                autoCloud: first.autoCloud,
                onMessage: first.onMessage ?? second.onMessage,
                community: first.handlers['community.link'] || primary.nativeCommunityOnly
                    ? first.community
                    : first.community || second.community
                        ? { ...second.community, ...first.community }
                        : undefined,
                resolveCommunity: first.handlers['community.link'] || primary.nativeCommunityOnly || first.resolveCommunity
                    ? first.resolveCommunity
                    : second.resolveCommunity,
                describe(f, query) {
                    const cap = first.describe?.(f, query);
                    if (cap || owns(f))
                        return cap;
                    if (lifetime.signal.aborted || blocked(f))
                        return { state: 'not_wired', reason: 'Primary host owns this capability' };
                    return second.describe?.(f, query);
                },
            };
            return connection;
        },
    };
}
