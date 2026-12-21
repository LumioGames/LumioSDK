import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { fail, mapError, ok } from '../result.js';
export { handleDevvitRequest, } from '../internal/devvit-server.js';
export function createRedditDevvitDriver(options = {}) {
    const guest = memoryStorage();
    return {
        id: 'reddit-devvit',
        privacyPolicy: noPrivacyGate,
        exclusive: true,
        nativeCommunityOnly: true,
        externalAnalytics: false,
        uiHints: embeddedHints,
        async connect(ctx) {
            const send = options.request ??
                (async (request) => {
                    const res = await fetch('/api/rhi', {
                        method: 'POST',
                        mode: 'same-origin',
                        redirect: 'error',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(request),
                        signal: ctx.nativeSignal,
                    });
                    if (!res.ok)
                        return mapError({ status: res.status });
                    return (await res.json());
                });
            const session = await send({ op: 'session', args: [] });
            if (!session.ok)
                throw session;
            const { identity, flair, canSetFlair } = session.value;
            ctx.setSession(identity);
            const rpc = (op) => async (...args) => (await send({ op, args }));
            const handlers = {
                ...browserRuntime(ctx, { window: options.window, fullscreen: false }),
                ...(identity.signedIn
                    ? {
                        'storage.get': rpc('storage.get'),
                        'storage.set': rpc('storage.set'),
                        'storage.remove': rpc('storage.remove'),
                    }
                    : localHandlers(guest)),
                profile: () => (identity.profile ? ok(identity.profile) : fail('platform.not_wired')),
                'cloudSave.read': rpc('cloudSave.read'),
                'cloudSave.write': rpc('cloudSave.write'),
                'leaderboard.query': rpc('leaderboard.query'),
                'leaderboard.submit': rpc('leaderboard.submit'),
            };
            if (flair) {
                handlers['achievements.list'] = rpc('achievements.list');
                if (canSetFlair !== false)
                    handlers['achievements.unlock'] = rpc('achievements.unlock');
            }
            if (options.navigateTo)
                handlers['community.link'] = async (link) => {
                    if (link.action !== 'openUrl' || !link.url)
                        return fail('platform.not_wired');
                    let url;
                    try {
                        url = new URL(link.url, 'https://www.reddit.com');
                    }
                    catch {
                        return fail('input.invalid');
                    }
                    if (!['https://www.reddit.com', 'https://reddit.com'].includes(url.origin) ||
                        !/^\/(r|user|comments)\//.test(url.pathname) ||
                        url.username ||
                        url.password)
                        return fail('platform.not_granted');
                    await options.navigateTo(url.href);
                    return ok({ action: 'openUrl' });
                };
            if (options.showForm)
                handlers['compliance.feedback'] = async () => {
                    await options.showForm();
                    return ok(undefined);
                };
            const api = options.telemetry;
            if (api)
                handlers['analytics.track'] = async ({ name, props = {} }) => {
                    let result;
                    switch (name) {
                        case 'App.Ready':
                            result = await api.appReady();
                            break;
                        case 'Journey.Start':
                            result = await api.startJourney();
                            break;
                        case 'Journey.Progress':
                            if (typeof props.progress !== 'number' || !(props.progress >= 0 && props.progress <= 1))
                                return fail('input.invalid');
                            result = await api.progress({
                                progress: props.progress,
                                ...(typeof props.action === 'string' && { action: props.action }),
                            });
                            break;
                        case 'Journey.Interaction':
                            if (typeof props.action !== 'string' || !props.action)
                                return fail('input.invalid');
                            result = await api.interaction({ action: props.action });
                            break;
                        case 'Journey.End':
                            result = await api.endJourney({
                                complete: props.complete === true,
                                game: {
                                    win: typeof props.win === 'boolean' ? props.win : undefined,
                                    score: typeof props.score === 'number' ? props.score : undefined,
                                },
                            });
                            break;
                        default:
                            return fail('input.invalid', 'Unknown Journey event');
                    }
                    if (!result?.receipt)
                        return ok('submitted');
                    const { status, message } = result.receipt;
                    return status === 'JOURNEY_RECEIPT_VALID'
                        ? ok('delivered')
                        : mapError({ code: status, message }, {
                            JOURNEY_RECEIPT_DENIED_NOT_ALLOWLISTED: 'platform.not_granted',
                            JOURNEY_RECEIPT_DENIED_PLAYTEST: 'platform.not_granted',
                            JOURNEY_RECEIPT_DENIED_DUPLICATE: 'account.conflict',
                            JOURNEY_RECEIPT_DENIED_RATE_LIMITED: 'rate.limited',
                            JOURNEY_RECEIPT_INVALID: 'input.invalid',
                        });
                };
            return {
                handlers,
                storageKind: identity.signedIn ? 'account' : 'memory',
                studio: {
                    platformKeys: ['reddit-devvit'],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['community_post'],
                    allowRemoteCatalog: false,
                },
                resolveCommunity({ entry, target, hasFeedback }) {
                    if (entry === 'feedback' && hasFeedback) {
                        return { state: 'available', action: 'feedback' };
                    }
                    if (options.navigateTo && target?.url) {
                        try {
                            const url = new URL(target.url, 'https://www.reddit.com');
                            if (['https://www.reddit.com', 'https://reddit.com'].includes(url.origin) &&
                                /^\/(r|user|comments)\//.test(url.pathname) &&
                                !url.username &&
                                !url.password) {
                                return { state: 'available', action: 'openUrl' };
                            }
                        }
                        catch {
                            // Fall through to off
                        }
                    }
                    return { state: 'off', reason: 'Reddit Devvit only allows in-Reddit /r/, /user/, or /comments/ links' };
                },
                describe(f, q) {
                    if (f === 'leaderboard.query' && q && (q.kind !== 'top' || q.scope === 'friends' || q.cursor))
                        return { state: 'not_wired' };
                    if (!identity.signedIn &&
                        (f === 'profile' ||
                            f === 'leaderboard.submit' ||
                            f.startsWith('cloudSave.') ||
                            f.startsWith('achievements.')))
                        return { state: 'guest_restricted' };
                },
            };
        },
    };
}
