import { RuntimeState } from './internal/runtime-state.js';
import { EventList } from './internal/events.js';
import { AccountAchievements } from './internal/achievements.js';
import { Lifetime } from './internal/lifetime.js';
import { privacyScopeOfFeature, resolvePrivacyPolicy } from './internal/privacy.js';
import { openCommunity, resolveCommunityDecision } from './internal/community.js';
import { fetchRemoteStudioCatalog, growthClaimKey, parseGrowthClaims, resolveStudioGames, validTaskId, } from './internal/studio.js';
import { SaveCoalescer, SerialQueue, snapshot } from './reliability.js';
import { fail, mapError, ok } from './result.js';
const stateCode = {
    available: 'platform.error',
    need_consent: 'platform.not_granted',
    pending: 'feature.pending',
    not_wired: 'platform.not_wired',
    off: 'feature.off',
    guest_restricted: 'user.guest',
};
const offline = Object.freeze({ connected: false, signedIn: false, playerId: null, profile: null });
export class RhiHub {
    driver;
    options;
    uiHints;
    privacy;
    #live;
    #controller;
    #starting;
    #closed = false;
    #session = offline;
    #locale;
    #defaultLanguage;
    #epoch = 0;
    #queue = new SerialQueue();
    #achievements = this.#accountAchievements();
    #pending = new Map();
    #eligible = false;
    #privacyStatus;
    #analyticsConsent = false;
    #reconciled = Promise.resolve(ok([]));
    #changes = new EventList();
    #sessions = new EventList();
    #locales = new EventList();
    #disposals = new EventList();
    #messages = new EventList();
    #stopChat;
    #runtime = new RuntimeState();
    #studioCatalog;
    #studioAuthor;
    #studioRefresh;
    #claimBatch;
    constructor(driver, options = {}) {
        this.driver = driver;
        this.options = options;
        const policy = resolvePrivacyPolicy(driver, options);
        this.uiHints = Object.freeze({ ...driver.uiHints, privacy: policy.mode });
        this.#privacyStatus = policy.gatedScopes.length ? 'unknown' : 'not_required';
        this.privacy = this.#createPrivacy(policy);
        this.#defaultLanguage = (options.fallbackLocale ||
            (options.region === 'cn'
                ? 'zh-CN'
                : options.region
                    ? 'en'
                    : globalThis.document?.documentElement?.lang || globalThis.navigator?.language || 'en')).replace(/_/g, '-');
        this.#locale = this.#defaultLanguage;
    }
    #createPrivacy(policy) {
        const hub = this;
        const isScopeGated = (scope) => policy.gatedScopes.includes(scope);
        const isScopeAllowed = (scope) => !isScopeGated(scope) || (scope === 'analytics' ? this.#analyticsConsent : this.#privacyStatus === 'granted');
        return Object.freeze({
            get policy() {
                return policy;
            },
            get status() {
                return hub.#privacyStatus;
            },
            get consented() {
                return hub.#privacyStatus === 'not_required' || hub.#privacyStatus === 'granted';
            },
            isScopeGated,
            isScopeAllowed,
            scopeOf: privacyScopeOfFeature,
            isFeatureAllowed: (feature) => {
                const scope = privacyScopeOfFeature(feature);
                return scope === null || isScopeAllowed(scope);
            },
            restore: (status) => {
                if (!policy.gatedScopes.length || status === this.#privacyStatus)
                    return;
                // Persisted input from JavaScript cannot opt a gated platform out of consent.
                if (status !== 'granted' && status !== 'denied' && status !== 'unknown')
                    return;
                this.#setPrivacyStatus(status);
                this.#changes.emit();
            },
            request: () => this.compliance.privacy(),
        });
    }
    #setPrivacyStatus(status) {
        this.#privacyStatus = status;
        this.#analyticsConsent = status === 'granted';
    }
    #setLocale = (value) => {
        const next = (value?.trim() || this.#defaultLanguage).replace(/_/g, '-');
        if (globalThis.document?.documentElement)
            globalThis.document.documentElement.lang = next;
        if (next !== this.#locale) {
            this.#locale = next;
            this.#locales.emit(next);
        }
    };
    #setIdentity(identity) {
        const changed = identity.signedIn !== this.#session.signedIn || identity.playerId !== this.#session.playerId;
        this.#session = Object.freeze({
            ...identity,
            connected: !!this.#live,
            profile: identity.profile ? Object.freeze({ ...identity.profile }) : null,
        });
        if (changed)
            this.#resetAccount();
        this.#sessions.emit(this.#session);
        this.#changes.emit();
        if (this.#live)
            this.#syncChat();
        if (this.#live)
            this.#syncReconcile(changed);
    }
    #resetAccount() {
        this.#releaseChat();
        this.#studioAuthor = undefined;
        this.#claimBatch = undefined;
        this.#epoch++;
        this.#queue = new SerialQueue();
        this.#achievements = this.#accountAchievements();
    }
    #accountAchievements() {
        const epoch = this.#epoch;
        return new AccountAchievements(() => epoch === this.#epoch, this.#queue, async () => {
            const r = await this.#invoke('achievements.list');
            if (!r.ok || !this.options.ids?.achievements)
                return r;
            const logical = new Map(Object.entries(this.options.ids.achievements).map(([key, native]) => [native, key]));
            return ok(r.value.map((item) => ({ ...item, id: logical.get(item.id) ?? item.id })));
        }, (id) => this.#invoke('achievements.unlock', this.#nativeId('achievements', id)), () => this.canUse('achievements.list'));
    }
    #nativeId(domain, id) {
        const ids = this.options.ids?.[domain];
        return ids && Object.hasOwn(ids, id) ? ids[id] : id;
    }
    #syncReconcile(identityChanged = false) {
        const eligible = this.#session.signedIn && this.canUse('achievements.unlock');
        const run = eligible && (!this.#eligible || identityChanged);
        this.#eligible = eligible;
        if (!run)
            return;
        const player = this.#session.playerId;
        const store = this.#pendingSet(player);
        if (player !== null) {
            for (const id of this.#pending.get(null) ?? [])
                store.add(id);
            this.#pending.delete(null);
        }
        const epoch = this.#epoch;
        this.#reconciled = (async () => {
            const ids = (await this.options.localUnlockedIds?.(this.#session)) ?? [];
            if (epoch !== this.#epoch)
                return fail('session.changed');
            return this.#reconcile(ids);
        })().catch(mapError);
    }
    #pendingSet(player) {
        const set = this.#pending.get(player) ?? new Set();
        this.#pending.set(player, set);
        return set;
    }
    async #unlock(id) {
        if (!id.trim())
            return fail('input.invalid', 'Empty achievement ID');
        const state = this.describe('achievements.unlock');
        if (state.state !== 'available' && state.state !== 'guest_restricted')
            return this.#blocked(state);
        const pending = this.#pendingSet(this.#session.signedIn ? this.#session.playerId : null);
        pending.add(id);
        if (state.state !== 'available')
            return this.#blocked(state);
        const result = await this.#achievements.unlock(id);
        if (result.ok)
            pending.delete(id);
        return result;
    }
    async #reconcile(ids) {
        const epoch = this.#epoch;
        const pending = this.#pendingSet(this.#session.signedIn ? this.#session.playerId : null);
        for (const id of ids)
            pending.add(id);
        const completed = [];
        let firstFailure;
        for (const id of [...pending]) {
            if (epoch !== this.#epoch)
                return fail('session.changed');
            const result = await this.#unlock(id);
            if (result.ok)
                completed.push(id);
            else
                firstFailure ??= result;
        }
        return firstFailure ?? ok(completed);
    }
    init() {
        if (this.#live)
            return Promise.resolve(ok(undefined));
        if (this.#starting)
            return this.#starting;
        this.#closed = false;
        const controller = (this.#controller = new Lifetime());
        const { signal } = controller;
        const privacy = this.privacy;
        const context = {
            signal,
            region: this.options.region,
            privacy: {
                policy: privacy.policy,
                get status() {
                    return privacy.status;
                },
                request: () => signal.aborted ? Promise.resolve(fail('session.disposed')) : privacy.request(),
                restore: (status) => {
                    if (!signal.aborted)
                        privacy.restore(status);
                },
                whenAccountProbeAllowed: (probe) => {
                    if (signal.aborted)
                        return;
                    if (privacy.policy.allowAccountProbeBeforeConsent || privacy.consented)
                        return probe();
                    const stop = this.onChange(() => {
                        if (!signal.aborted && privacy.consented) {
                            stop();
                            probe();
                        }
                    });
                    context.onCleanup(stop);
                },
            },
            setViewport: (metrics, orientation) => {
                if (!signal.aborted)
                    this.#runtime.setViewport(metrics, orientation);
            },
            setOrientation: (orientation) => {
                if (!signal.aborted)
                    this.#runtime.setViewport(this.#runtime.metrics, orientation);
            },
            setFullscreen: (active) => {
                if (!signal.aborted)
                    this.#runtime.setFullscreen(active);
            },
            setVisibility: (visible, source) => {
                if (!signal.aborted)
                    this.#runtime.setVisibility(visible, source);
            },
            setFocus: (focused, source) => {
                if (!signal.aborted)
                    this.#runtime.setFocus(focused, source);
            },
            audioInterruption: (phase) => {
                if (!signal.aborted)
                    this.#runtime.audioInterruption(phase);
            },
            back: () => {
                if (signal.aborted || !this.#runtime.backs.listeners.size)
                    return false;
                this.#runtime.backs.emit();
                return true;
            },
            nativeSignal: controller.native?.signal,
            captureSession: () => {
                const epoch = this.#epoch;
                return () => !signal.aborted && this.#epoch === epoch;
            },
            setSession: (identity) => {
                if (!signal.aborted)
                    this.#setIdentity(identity);
            },
            setLocale: (locale) => {
                if (!signal.aborted)
                    this.#setLocale(locale);
            },
            setMuted: (muted, source) => {
                if (!signal.aborted)
                    this.#runtime.setMuted(muted, source);
            },
            changed: () => {
                if (!signal.aborted) {
                    this.#syncChat();
                    if (this.#live)
                        this.#syncReconcile();
                    this.#changes.emit();
                }
            },
            disconnected: () => {
                if (!signal.aborted)
                    this.dispose();
            },
            onCleanup: (fn) => {
                if (signal.aborted)
                    fn();
                else
                    signal.addEventListener('abort', fn, { once: true });
            },
        };
        this.#starting = Promise.resolve()
            .then(async () => {
            if (signal.aborted)
                return fail('session.disposed');
            const connection = await this.driver.connect(context);
            if (signal.aborted)
                return fail('session.disposed');
            this.#live = connection;
            this.#setIdentity(this.#session);
            return ok(undefined);
        })
            .catch((error) => {
            if (!signal.aborted)
                this.dispose();
            return mapError(error);
        })
            .finally(() => {
            if (this.#controller === controller)
                this.#starting = undefined;
        });
        return this.#starting;
    }
    dispose() {
        if (this.#closed)
            return;
        this.#closed = true;
        const controller = this.#controller;
        const live = this.#live;
        this.#controller = undefined;
        this.#starting = undefined;
        this.#live = undefined;
        try {
            live?.syncNativeHotspots?.([]);
        }
        catch (error) {
            globalThis.reportError?.(error);
        }
        this.#setPrivacyStatus(this.privacy.policy.gatedScopes.length ? 'unknown' : 'not_required');
        this.#releaseChat();
        controller?.abort();
        this.#resetAccount();
        this.#eligible = false;
        this.#session = offline;
        this.#setLocale(null);
        this.#runtime.reset();
        this.#sessions.emit(offline);
        this.#changes.emit();
        this.#disposals.emit();
    }
    describe(feature, query) {
        return this.#describe(feature, query && { ...query, board: this.#nativeId('leaderboards', query.board) });
    }
    #privacyGate(feature) {
        // Personal operations retain their native login, gesture and capability checks.
        const scope = privacyScopeOfFeature(feature);
        if ((scope === 'analytics' && !this.privacy.isScopeAllowed('analytics')) ||
            (scope === 'ads' && !this.privacy.isScopeAllowed('ads') && !this.privacy.policy.autoPromptScopes.includes('ads')))
            return { state: 'need_consent', code: 'user.denied_privacy' };
    }
    #describe(feature, query) {
        if (this.options.disabled?.includes(feature))
            return { state: 'off' };
        const live = this.#live;
        if (!live)
            return this.#closed
                ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
                : { state: 'pending' };
        if ((feature === 'compliance.privacy' &&
            (!this.uiHints.privacy ||
                this.uiHints.privacy === 'none' ||
                (this.uiHints.privacy === 'platform' && !live.handlers['compliance.privacy']))) ||
            ((feature === 'compliance.ageTip' || feature === 'compliance.healthTip') &&
                this.uiHints.shellShowsHealthSplash))
            return { state: 'off', reason: 'Provided by the platform shell' };
        if (this.#presenter(feature))
            return { state: 'available' };
        if (feature === 'community.link' &&
            !this.driver.nativeCommunityOnly &&
            Object.keys(this.options.community ?? {}).some((k) => k !== 'openUrl' || this.uiHints.allowsPopups))
            return { state: 'available' };
        if (this.#analytics && feature === 'analytics.flush')
            return { state: 'not_wired', reason: 'Managed by the configured analytics transport' };
        const blocked = this.#privacyGate(feature);
        if (blocked)
            return blocked;
        if (this.#analytics && feature === 'analytics.track')
            return { state: 'available' };
        const detail = live.describe?.(feature, query);
        if (detail)
            return detail;
        if (feature === 'session' || feature === 'locale')
            return { state: 'available' };
        if (feature === 'chat.onMessage')
            return { state: live.onMessage ? 'available' : 'not_wired' };
        if (feature === 'community.link' && Object.keys(live.community ?? {}).length)
            return { state: 'available' };
        return { state: live.handlers[feature] ? 'available' : 'not_wired' };
    }
    availability(feature) {
        return this.describe(feature).state;
    }
    canUse(feature) {
        return this.availability(feature) === 'available';
    }
    canRequest(feature) {
        const state = this.availability(feature);
        return state === 'available' || state === 'need_consent';
    }
    onChange = (fn) => this.#changes.add(fn);
    onSessionChange = (fn) => this.#sessions.add(fn);
    onDisposed = (fn) => this.#disposals.add(fn);
    onLocaleChange = (fn) => this.#locales.add(fn);
    #blocked(cap) {
        return fail(cap.code ?? stateCode[cap.state], cap.reason);
    }
    get #analytics() {
        return this.driver.externalAnalytics === false ? undefined : this.options.analytics;
    }
    #presenter(feature) {
        if (feature === 'compliance.privacy' && (this.uiHints.privacy !== 'required' || this.#live?.handlers[feature]))
            return;
        if (feature.startsWith('compliance.'))
            return this.options.compliance?.[feature.slice('compliance.'.length)];
    }
    #invoke(feature, ...args) {
        return this.#dispatch(feature, args, false);
    }
    #queued(feature, ...args) {
        return this.#dispatch(feature, args, true);
    }
    async #dispatch(feature, args, queued) {
        const live = this.#live;
        let epoch = this.#epoch;
        const accountBound = !['profile', 'compliance.privacy', 'media.saveImage', 'orientation.request', 'fullscreen.toggle'].includes(feature) &&
            !(feature.startsWith('storage.') && live?.storageKind !== 'account') &&
            !feature.startsWith('share.') &&
            !feature.startsWith('ads.');
        const invoke = async () => {
            if ((accountBound && epoch !== this.#epoch) || live !== this.#live)
                return fail('session.changed');
            const query = feature === 'leaderboard.query' || feature === 'leaderboard.openView'
                ? args[0]
                : undefined;
            const cap = this.#describe(feature, query);
            if (!live || !(cap.state === 'available' || (feature === 'profile' && cap.state === 'need_consent')))
                return this.#blocked(cap);
            const gate = live.prepare?.(feature);
            if (gate) {
                const ready = await gate;
                if (live !== this.#live)
                    return fail('session.changed');
                if (!ready.ok)
                    return ready;
                // Consent may have been withdrawn while the driver was preparing the operation.
                const blocked = this.#privacyGate(feature);
                if (blocked)
                    return this.#blocked(blocked);
                epoch = this.#epoch;
            }
            let handler = live.handlers[feature];
            const presenter = this.#presenter(feature);
            if (presenter)
                handler = presenter;
            if (feature === 'analytics.track' && this.#analytics)
                handler = ((event) => this.#analytics(event, this.options.region));
            if (feature === 'community.link' &&
                (live.community || (!this.driver.nativeCommunityOnly && this.options.community))) {
                const actions = { ...live.community, ...(!this.driver.nativeCommunityOnly && this.options.community) };
                if (!this.uiHints.allowsPopups)
                    delete actions.openUrl;
                handler = ((link) => openCommunity(actions, link));
            }
            if (!handler)
                return fail('platform.not_wired', feature);
            const call = handler;
            const result = queued
                ? await this.#queue.run(async () => {
                    if (epoch !== this.#epoch || live !== this.#live)
                        return fail('session.changed');
                    return call(...args);
                })
                : await call(...args);
            if (live !== this.#live || (accountBound && epoch !== this.#epoch))
                return fail('session.changed');
            return result;
        };
        let next = invoke;
        const ctx = { feature, driver: this.driver.id, session: this.#session };
        for (const middleware of [...(this.options.middleware ?? [])].reverse()) {
            const inner = next;
            next = () => middleware(ctx, inner);
        }
        let result;
        try {
            result = await next();
        }
        catch (error) {
            result = mapError(error);
        }
        if (feature === 'compliance.privacy' && live && live === this.#live && this.privacy.policy.gatedScopes.length) {
            if (result.ok)
                this.#setPrivacyStatus('granted');
            else if (result.code === 'user.denied_privacy' || result.code === 'user.cancel')
                this.#setPrivacyStatus('denied');
            this.#changes.emit();
        }
        return result;
    }
    #releaseChat() {
        const stop = this.#stopChat;
        this.#stopChat = undefined;
        try {
            stop?.();
        }
        catch (error) {
            globalThis.reportError?.(error);
        }
    }
    #syncChat() {
        if (this.#stopChat && !this.canUse('chat.onMessage'))
            this.#releaseChat();
        if (!this.#stopChat && this.#messages.listeners.size && this.canUse('chat.onMessage')) {
            const epoch = this.#epoch;
            this.#stopChat = this.#live?.onMessage?.((c, m) => {
                if (this.#epoch === epoch && this.canUse('chat.onMessage'))
                    this.#messages.emit(c, m);
            });
        }
    }
    get session() {
        return this.#session;
    }
    get muted() {
        return this.#runtime.muted;
    }
    onMuteChange = (fn) => this.#runtime.muteChanges.add(fn);
    get hostMuted() {
        return this.#runtime.hostMuted;
    }
    onHostMuteChange = (fn) => this.#runtime.hostMuteChanges.add(fn);
    get locale() {
        return this.#locale;
    }
    get viewport() {
        const state = this.#runtime;
        return {
            get metrics() {
                return state.metrics;
            },
        };
    }
    onViewportChange = (fn) => this.#runtime.viewportChanges.add(fn);
    nativeHotspots = {
        supported: () => this.#live?.supportedNativeHotspots ?? [],
        has: (kind) => this.nativeHotspots.supported().includes(kind),
        /** Replace the entire visible set. Omit obscured controls so they cannot intercept taps. */
        sync: (spots) => this.#live?.syncNativeHotspots?.(spots),
        clear: () => this.nativeHotspots.sync([]),
    };
    onOrientationChange = (fn) => this.#runtime.orientationChanges.add(fn);
    get orientation() {
        const state = this.#runtime;
        return {
            get current() {
                return state.orientation;
            },
            onChange: this.onOrientationChange,
            request: (value) => this.#invoke('orientation.request', value),
        };
    }
    get fullscreen() {
        const hub = this;
        return {
            get isSupported() {
                return hub.canUse('fullscreen.toggle');
            },
            get isActive() {
                return hub.#runtime.fullscreen;
            },
            toggle: (active = !this.#runtime.fullscreen) => this.#invoke('fullscreen.toggle', active),
            onChange: (fn) => this.#runtime.fullscreenChanges.add(fn),
        };
    }
    onVisibilityChange = (fn) => this.#runtime.visibilityChanges.add(fn);
    onPause = (fn) => this.#runtime.pauses.add(fn);
    onResume = (fn) => this.#runtime.resumes.add(fn);
    onBlur = (fn) => this.#runtime.blurs.add(fn);
    onAudioInterruption = (fn) => this.#runtime.interruptions.add(fn);
    get lifecycle() {
        const state = this.#runtime;
        return {
            get visible() {
                return state.visible;
            },
            onVisibilityChange: this.onVisibilityChange,
            onPause: this.onPause,
            onResume: this.onResume,
            onBlur: this.onBlur,
            onAudioInterruption: this.onAudioInterruption,
            onBack: (fn) => this.#runtime.backs.add(fn),
        };
    }
    #key(key) {
        return (this.options.storagePrefix ?? '') + key;
    }
    get storage() {
        const hub = this;
        return {
            get kind() {
                return hub.#live?.storageKind ?? 'unavailable';
            },
            get: (key) => this.#invoke('storage.get', this.#key(key)),
            set: (key, value) => this.#invoke('storage.set', this.#key(key), value),
            remove: (key) => this.#invoke('storage.remove', this.#key(key)),
        };
    }
    preferences = {
        get: async (key) => {
            const r = await this.storage.get(key);
            if (!r.ok || r.value == null)
                return r;
            try {
                return ok(JSON.parse(r.value));
            }
            catch {
                return fail('input.invalid', 'Malformed preference JSON');
            }
        },
        set: (key, value) => {
            const data = snapshot(value);
            return data.ok ? this.storage.set(key, JSON.stringify(data.value)) : Promise.resolve(data);
        },
        remove: (key) => this.storage.remove(key),
    };
    media = {
        saveImage: async (image) => {
            const r = await this.#invoke('media.saveImage', image);
            return !r.ok && r.code === 'user.cancel' ? ok('cancelled') : r;
        },
    };
    haptics = {
        impact: (style = 'medium') => this.#invoke('haptics.impact', style),
    };
    get autoCloud() {
        return this.#live?.autoCloud;
    }
    profile = {
        requestProfile: () => this.#invoke('profile'),
        refresh: () => this.#invoke('profile.refresh'),
        get: () => this.#session.profile ?? null,
    };
    cloudSave = {
        read: (slot) => this.#queued('cloudSave.read', this.#nativeId('slots', slot)),
        write: (slot, value, expectedRevision) => {
            if (!slot ||
                (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)))
                return Promise.resolve(fail('input.invalid', 'Invalid slot or revision'));
            const data = snapshot(value, this.options.maxSaveBytes?.[slot]);
            return data.ok
                ? this.#queued('cloudSave.write', this.#nativeId('slots', slot), data.value, expectedRevision)
                : Promise.resolve(data);
        },
        coalescer: (slot, expectedRevision) => {
            const epoch = this.#epoch;
            return new SaveCoalescer(async (value, rev) => epoch === this.#epoch ? this.cloudSave.write(slot, value, rev) : fail('session.changed'), expectedRevision);
        },
    };
    achievements = {
        list: () => (this.canUse('achievements.list') ? this.#achievements.list() : this.#invoke('achievements.list')),
        unlock: (id) => this.#unlock(id),
        reconcile: (ids) => this.#reconcile(ids),
        whenReconciled: () => this.#reconciled,
    };
    leaderboard = {
        submit: (board, score, extra) => Number.isFinite(score)
            ? this.#queued('leaderboard.submit', this.#nativeId('leaderboards', board), score, extra)
            : Promise.resolve(fail('input.invalid')),
        query: (q) => Number.isSafeInteger(q.limit) && q.limit > 0
            ? this.#invoke('leaderboard.query', { ...q, board: this.#nativeId('leaderboards', q.board) })
            : Promise.resolve(fail('input.invalid', 'limit')),
        openView: (q) => this.#invoke('leaderboard.openView', { ...q, board: this.#nativeId('leaderboards', q.board) }),
    };
    chat = {
        send: (channel, text) => this.#invoke('chat.send', channel, text),
        history: (channel, options) => this.#invoke('chat.history', channel, options),
        onMessage: (fn) => {
            const off = this.#messages.add(fn);
            this.#syncChat();
            return () => {
                off();
                if (!this.#messages.listeners.size)
                    this.#releaseChat();
            };
        },
    };
    share = {
        copyLink: (p = {}) => this.#invoke('share.copyLink', p),
        post: (p) => this.#invoke('share.post', p),
        shareLink: (p = {}) => this.#invoke('share.link', p),
        shareImage: (p) => this.#invoke('share.image', p),
        readLaunchInviteCode: () => this.#invoke('share.invite'),
        readLaunchParams: () => this.#invoke('share.launchParams'),
    };
    #communityActions() {
        const live = this.#live;
        if (!live)
            return {};
        const actions = {
            ...live.community,
            ...(!this.driver.nativeCommunityOnly ? this.options.community : undefined),
        };
        if (!this.uiHints.allowsPopups)
            delete actions.openUrl;
        return actions;
    }
    #describeCommunityEntry(entry, options) {
        if (this.options.disabled?.includes('community.link'))
            return { state: 'off' };
        const live = this.#live;
        if (!live) {
            return this.#closed
                ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
                : { state: 'pending' };
        }
        const configuredLink = this.options.communityLinks?.[entry];
        const target = options?.target ??
            this.options.communityEntries?.[entry] ??
            (configuredLink ? { url: configuredLink.url, qrImage: configuredLink.qrImage } : undefined);
        const hasFeedback = this.#describe('compliance.feedback').state === 'available';
        return resolveCommunityDecision({
            driverId: this.driver.id,
            entry,
            placement: options?.placement ?? (entry === 'group' ? 'title' : entry === 'terms' || entry === 'privacy' ? 'legal' : 'menu'),
            target,
            actions: this.#communityActions(),
            uiHints: this.uiHints,
            hasFeedback,
            hasDirectHandler: !!live.handlers['community.link'],
            nativeCommunityOnly: this.driver.nativeCommunityOnly === true,
        }, live.resolveCommunity?.bind(live));
    }
    community = {
        getPost: () => this.#invoke('community.getPost'),
        qrCode: () => this.#invoke('community.qrCode'),
        describeEntry: (entry, options) => this.#describeCommunityEntry(entry, options),
        canOpen: (entry, options) => this.#describeCommunityEntry(entry, options).state === 'available',
        openEntry: async (entry, options) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const decision = this.#describeCommunityEntry(entry, options);
            if (decision.state !== 'available') {
                return fail(decision.code ?? stateCode[decision.state], decision.reason ?? entry);
            }
            if (decision.action === 'feedback') {
                const r = await this.#invoke('compliance.feedback');
                return r.ok ? ok({ action: 'feedback' }) : r;
            }
            const configuredLink = this.options.communityLinks?.[entry];
            const target = options?.target ??
                this.options.communityEntries?.[entry] ??
                (configuredLink ? { url: configuredLink.url, qrImage: configuredLink.qrImage } : undefined);
            const link = {
                action: decision.action,
                ...(target?.url ? { url: target.url } : {}),
                ...(target?.qrImage ? { qrImage: target.qrImage } : {}),
            };
            return this.#invoke('community.link', link);
        },
        openLink: (entry) => {
            if (typeof entry === 'string') {
                const configured = this.options.communityLinks?.[entry];
                if (configured)
                    return this.#invoke('community.link', configured);
                if (this.options.communityEntries && Object.hasOwn(this.options.communityEntries, entry)) {
                    return this.community.openEntry(entry);
                }
                return Promise.resolve(fail('input.invalid', 'Unknown community entry'));
            }
            return this.#invoke('community.link', entry);
        },
    };
    support = {
        describe: (options) => {
            const live = this.#live;
            if (!live) {
                return this.#closed
                    ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
                    : { state: 'pending' };
            }
            if (options?.allowAd !== false) {
                const adCap = this.#describe('ads.rewarded');
                if (adCap.state === 'available')
                    return { state: 'available', kind: 'rewardedAd' };
            }
            if (!this.options.disabled?.includes('community.link')) {
                const actions = this.#communityActions();
                if (typeof actions.appreciation === 'function') {
                    return { state: 'available', kind: 'appreciation' };
                }
                if (typeof actions.followAccount === 'function') {
                    return { state: 'available', kind: 'followAccount' };
                }
            }
            return { state: 'not_wired', reason: 'No rewarded ad or native author support action available' };
        },
        canTrigger: (options) => this.support.describe(options).state === 'available',
        trigger: async (options) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const decision = this.support.describe(options);
            if (decision.state !== 'available' || !decision.kind) {
                return fail(decision.code ?? stateCode[decision.state], decision.reason);
            }
            if (decision.kind === 'rewardedAd') {
                const r = await this.#invoke('ads.rewarded', options?.placement);
                return r.ok ? ok({ kind: 'rewardedAd' }) : r;
            }
            if (decision.kind === 'appreciation') {
                const r = await this.#invoke('community.link', { action: 'appreciation' });
                if (r.ok)
                    return ok({ kind: 'appreciation' });
                if ((r.code === 'platform.not_wired' || r.code === 'platform.not_granted') &&
                    typeof this.#communityActions().followAccount === 'function') {
                    const fb = await this.#invoke('community.link', { action: 'followAccount' });
                    return fb.ok ? ok({ kind: 'followAccount' }) : fb;
                }
                return r;
            }
            const r = await this.#invoke('community.link', { action: 'followAccount' });
            return r.ok ? ok({ kind: 'followAccount' }) : r;
        },
    };
    ads = {
        rewarded: (placement) => this.#invoke('ads.rewarded', placement),
        interstitial: (placement) => this.#invoke('ads.interstitial', placement),
        banner: (visible, placement) => this.#invoke('ads.banner', visible, placement),
    };
    friends = {
        list: () => this.#invoke('friends.list'),
        presence: (s) => this.#invoke('friends.presence', s),
        openView: () => this.#invoke('friends.openView'),
    };
    get revisit() {
        return {
            homeProminent: !!this.uiHints.homeProminent && this.canUse('revisit.open'),
            check: () => this.#invoke('revisit.check'),
            open: () => this.#invoke('revisit.open'),
        };
    }
    shortcut = { add: () => this.#invoke('shortcut.add') };
    recordVideo = {
        start: (options) => this.#invoke('recordVideo.start', options),
        mark: (kind) => this.#invoke('recordVideo.mark', kind),
        stop: () => this.#invoke('recordVideo.stop'),
        share: (c, link) => this.#invoke('recordVideo.share', c, link),
    };
    purchase = { verifyOwnership: (id) => this.#invoke('purchase.verifyOwnership', id) };
    compliance = {
        privacy: () => this.#invoke('compliance.privacy'),
        ageTip: () => this.#invoke('compliance.ageTip'),
        healthTip: () => this.#invoke('compliance.healthTip'),
        feedback: () => this.#invoke('compliance.feedback'),
    };
    #studioPlatformKeys() {
        if (this.options.studio?.platformKeys)
            return this.options.studio.platformKeys;
        if (this.#live?.studio)
            return this.#live.studio.platformKeys;
        return [this.driver.id];
    }
    #activeStudioCatalog() {
        return this.#studioCatalog ?? this.options.studio?.catalog;
    }
    #studioGames() {
        return resolveStudioGames(this.#activeStudioCatalog(), {
            platformKeys: this.#studioPlatformKeys(),
            currentGameId: this.options.studio?.currentGameId,
            locale: this.#locale,
            canJump: this.canUse('studio.openGame'),
        });
    }
    #resolveStudioCatalogUrl() {
        const raw = this.options.studio?.catalogUrl;
        if (!raw)
            return null;
        if (typeof raw === 'string')
            return raw;
        return (this.options.region === 'cn' ? raw.cn : raw.global) ?? raw.global ?? raw.cn ?? null;
    }
    #defaultGrowthTasks() {
        const declared = this.#live?.studio?.defaultGrowthTasks;
        if (declared !== undefined)
            return declared;
        const out = [];
        if (this.community.canOpen('group'))
            out.push('follow_author');
        if (this.canUse('revisit.open'))
            out.push('revisit');
        if (this.canUse('shortcut.add'))
            out.push('shortcut');
        if (this.canUse('share.link'))
            out.push('share_challenge');
        if (this.support.canTrigger())
            out.push('support_author');
        return out;
    }
    studio = {
        describe: () => {
            const live = this.#live;
            if (!live) {
                return this.#closed
                    ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
                    : { state: 'pending' };
            }
            const games = this.#studioGames();
            const siblingCount = games.filter((g) => !g.current && g.canOpen).length;
            const hasGrowth = this.#defaultGrowthTasks().length > 0;
            if (siblingCount === 0 && !hasGrowth) {
                return { state: 'off', reason: 'No cross-promo games or growth tasks available on this platform' };
            }
            return { state: 'available', mode: siblingCount > 0 ? 'hub' : 'gifts-only', siblingCount };
        },
        listGames: () => this.#studioGames(),
        getProfile: async () => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const base = this.#activeStudioCatalog()?.studio;
            let liveProfile = this.#studioAuthor ?? null;
            if (this.canUse('studio.getAuthorProfile')) {
                const res = await this.#invoke('studio.getAuthorProfile');
                if (res.ok && res.value) {
                    liveProfile = res.value;
                    this.#studioAuthor = res.value;
                }
            }
            const accountId = liveProfile?.accountId ?? this.#live?.studio?.accountId ?? base?.accountId ?? null;
            const canFollow = this.community.canOpen('group') || liveProfile?.canFollow === true;
            return ok({
                name: liveProfile?.name || base?.name || 'LumioGames',
                avatarUrl: liveProfile?.avatarUrl ?? base?.avatarUrl ?? null,
                accountId,
                fans: liveProfile?.fans ?? base?.fans ?? null,
                canFollow,
            });
        },
        refreshCatalog: async () => {
            if (!this.#live && this.#starting)
                await this.#starting;
            if (this.#studioRefresh)
                return this.#studioRefresh;
            const policy = this.#live?.studio;
            const mode = this.options.studio?.catalogMode ?? policy?.catalogMode ?? 'bundled-only';
            const url = this.#resolveStudioCatalogUrl();
            if (mode !== 'remote-with-fallback' || policy?.allowRemoteCatalog === false || !url) {
                return ok(this.#studioGames());
            }
            this.#studioRefresh = (async () => {
                const remote = await fetchRemoteStudioCatalog(url, this.options.studio?.fetch);
                if (remote && !this.#closed) {
                    this.#studioCatalog = remote;
                    this.#changes.emit();
                }
                return ok(this.#studioGames());
            })().finally(() => {
                this.#studioRefresh = undefined;
            });
            return this.#studioRefresh;
        },
        openGame: async (gameIdOrReq, opts) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            let req;
            if (typeof gameIdOrReq === 'string') {
                const card = this.#studioGames().find((g) => g.id === gameIdOrReq);
                if (!card || card.current)
                    return fail('input.invalid', 'Unknown or current studio game');
                if (!card.canOpen)
                    return fail('platform.not_wired', 'Game unavailable on this platform');
                req = {
                    gameId: card.id,
                    target: card.target,
                    ...(this.options.studio?.currentGameId ? { fromGameId: this.options.studio.currentGameId } : {}),
                    ...(opts?.campaign ? { campaign: opts.campaign } : {}),
                    ...(opts?.query ? { query: opts.query } : {}),
                };
            }
            else {
                req = {
                    ...gameIdOrReq,
                    ...(gameIdOrReq.fromGameId || !this.options.studio?.currentGameId
                        ? {}
                        : { fromGameId: this.options.studio.currentGameId }),
                };
            }
            const res = await this.#invoke('studio.openGame', req);
            if (res.ok) {
                if (this.canUse('analytics.track')) {
                    void this.analytics.track('studio_cross_jump', {
                        from: req.fromGameId ?? 'unknown',
                        to: req.gameId,
                        method: res.value.method,
                    });
                }
            }
            return res;
        },
        openMoreGames: async (campaign) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const requests = this.#studioGames()
                .filter((g) => !g.current && g.canOpen)
                .map((g) => ({
                gameId: g.id,
                target: g.target,
                ...(this.options.studio?.currentGameId ? { fromGameId: this.options.studio.currentGameId } : {}),
                ...(campaign ? { campaign } : {}),
            }));
            if (requests.length === 0)
                return fail('platform.not_wired', 'No sibling games available');
            const res = await this.#invoke('studio.openMoreGames', requests);
            if (res.ok && this.canUse('analytics.track')) {
                void this.analytics.track('studio_cross_jump', {
                    from: this.options.studio?.currentGameId ?? 'unknown',
                    to: res.value.gameId,
                    method: res.value.method,
                });
            }
            return res;
        },
        markPlayed: async (gameId = this.options.studio?.currentGameId) => {
            if (!gameId?.trim())
                return fail('input.invalid', 'Missing gameId');
            const key = `studio_played_${gameId.trim()}`;
            const value = String(Date.now());
            if (this.canUse('studio.setSharedFlag')) {
                const r = await this.#invoke('studio.setSharedFlag', key, value);
                if (r.ok || r.code === 'session.changed')
                    return r;
            }
            return this.storage.set(key, value);
        },
        hasPlayed: async (gameId) => {
            if (!gameId?.trim())
                return fail('input.invalid', 'Missing gameId');
            const key = `studio_played_${gameId.trim()}`;
            if (this.canUse('studio.getSharedFlag')) {
                const r = await this.#invoke('studio.getSharedFlag', key);
                if (!r.ok && r.code === 'session.changed')
                    return r;
                if (r.ok && r.value)
                    return ok(true);
            }
            const local = await this.storage.get(key);
            return local.ok ? ok(Boolean(local.value)) : ok(false);
        },
    };
    async #growthClaims(add) {
        if (!this.#live && this.#starting)
            await this.#starting;
        if (!this.#live)
            return this.#blocked(this.describe('session'));
        const game = this.options.studio?.currentGameId?.trim();
        if (!game)
            return fail('input.invalid', 'Missing gameId');
        const epoch = this.#epoch;
        const key = growthClaimKey(this.driver.id, game, this.#session);
        // Some hosts only report signed-in status. An unscoped device key would mix their accounts.
        const canReadShared = this.canUse('studio.getSharedFlag');
        const local = !!this.#session.playerId || this.storage.kind === 'account' ||
            (!this.#session.signedIn && !canReadShared);
        const [shared, stored] = await Promise.all([
            canReadShared ? this.#invoke('studio.getSharedFlag', key) : undefined,
            local && this.canUse('storage.get') ? this.storage.get(key) : undefined,
        ]);
        if (epoch !== this.#epoch)
            return fail('session.changed');
        const remoteTasks = shared?.ok ? parseGrowthClaims(shared.value) : undefined;
        const localTasks = stored?.ok ? parseGrowthClaims(stored.value) : undefined;
        if (!remoteTasks && !localTasks) {
            if (shared && !shared.ok)
                return shared;
            if (stored && !stored.ok)
                return stored;
            return shared || stored ? fail('input.invalid', 'Invalid growth claims') : fail('platform.not_wired');
        }
        const tasks = new Set([...(remoteTasks ?? []), ...(localTasks ?? [])]);
        if (!add)
            return ok([...tasks]);
        const previousSize = tasks.size;
        for (const kind of add)
            tasks.add(kind);
        const merged = [...tasks];
        const data = JSON.stringify(merged);
        const writes = [];
        // Repair a missing copy after an earlier fallback without rewriting an up-to-date store.
        if (remoteTasks && merged.some((kind) => !remoteTasks.includes(kind)) && this.canUse('studio.setSharedFlag'))
            writes.push(this.#invoke('studio.setSharedFlag', key, data));
        if (localTasks && merged.some((kind) => !localTasks.includes(kind)) && this.canUse('storage.set'))
            writes.push(this.storage.set(key, data));
        const results = await Promise.all(writes);
        if (epoch !== this.#epoch)
            return fail('session.changed');
        if (previousSize === tasks.size || results.some((r) => r.ok))
            return ok(merged);
        return results.find((r) => !r.ok) ?? fail('platform.not_wired');
    }
    async #checkGrowthTask(kind, meta) {
        if (this.canUse('growth.checkTask')) {
            const r = await this.#invoke('growth.checkTask', kind, meta);
            if (r.ok)
                return r;
            if (r.code !== 'platform.not_wired')
                return r;
        }
        if (kind === 'revisit' && this.canUse('revisit.check')) {
            const r = await this.revisit.check();
            return r.ok ? ok({ completed: r.value, verifiable: 'verified', available: true }) : r;
        }
        if (kind === 'try_sibling_game') {
            const targetId = typeof meta?.gameId === 'string' ? meta.gameId : this.#studioGames().find((g) => !g.current && g.canOpen)?.id;
            if (!targetId)
                return ok({ completed: false, verifiable: 'verified', available: false });
            const played = await this.studio.hasPlayed(targetId);
            return ok({
                completed: played.ok && played.value,
                verifiable: this.canUse('studio.getSharedFlag') ? 'verified' : 'client',
                available: true,
                meta: { gameId: targetId },
            });
        }
        const available = kind === 'follow_author' || kind === 'community_post'
            ? this.community.canOpen('group')
            : kind === 'shortcut'
                ? this.canUse('shortcut.add')
                : kind === 'share_challenge'
                    ? this.canUse('share.link') || this.canUse('share.copyLink')
                    : kind === 'record_video'
                        ? this.canUse('recordVideo.start')
                        : kind === 'support_author'
                            ? this.support.canTrigger()
                            : false;
        return ok({ completed: false, verifiable: 'callback', available });
    }
    growth = {
        defaultTasks: () => this.#defaultGrowthTasks(),
        claimedTasks: () => this.#growthClaims(),
        isClaimed: async (kind) => {
            if (!validTaskId(kind))
                return fail('input.invalid', 'Invalid growth task');
            const result = await this.#growthClaims();
            return result.ok ? ok(result.value.includes(kind)) : result;
        },
        /** Acknowledge an already granted reward. Never grants or verifies a task by itself. */
        markClaimed: async (kind) => {
            if (!validTaskId(kind))
                return fail('input.invalid', 'Invalid growth task');
            if (!this.#live && this.#starting)
                await this.#starting;
            if (!this.#claimBatch) {
                // Batch same-turn grants and serialize later read-modify-writes within this account.
                const tasks = new Set();
                const epoch = this.#epoch;
                const result = this.#queue.run(async () => {
                    if (epoch !== this.#epoch)
                        return fail('session.changed');
                    this.#claimBatch = undefined;
                    const saved = await this.#growthClaims(tasks);
                    return saved.ok ? ok(undefined) : saved;
                });
                this.#claimBatch = { tasks, result };
            }
            this.#claimBatch.tasks.add(kind);
            return this.#claimBatch.result;
        },
        checkTask: async (kind, meta) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const epoch = this.#epoch;
            const [check, claim] = await Promise.all([this.#checkGrowthTask(kind, meta), this.growth.isClaimed(kind)]);
            if (epoch !== this.#epoch)
                return fail('session.changed');
            return check.ok && claim.ok ? ok({ ...check.value, claimed: claim.value }) : check;
        },
        triggerTask: async (kind, meta) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            let res;
            if (this.canUse('growth.triggerTask')) {
                const direct = await this.#invoke('growth.triggerTask', kind, meta);
                if (direct.ok || direct.code !== 'platform.not_wired') {
                    res = direct;
                }
                else {
                    res = await this.#fallbackTriggerGrowthTask(kind, meta);
                }
            }
            else {
                res = await this.#fallbackTriggerGrowthTask(kind, meta);
            }
            if (res.ok && res.value.triggered && this.canUse('analytics.track')) {
                void this.analytics.track('growth_task_trigger', { kind, completed: res.value.completed === true });
            }
            return res;
        },
        snapshot: async (kinds, opts) => {
            if (!this.#live && this.#starting)
                await this.#starting;
            const list = kinds && kinds.length > 0 ? kinds : this.#defaultGrowthTasks();
            const meta = opts?.force ? { force: true } : undefined;
            const epoch = this.#epoch;
            const [authorRes, claims, checks] = await Promise.all([
                this.studio.getProfile(),
                this.growth.claimedTasks(),
                Promise.all(list.map(async (kind) => {
                    const r = await this.#checkGrowthTask(kind, meta);
                    if (!r.ok)
                        return { kind, available: false, completed: false, verifiable: 'client' };
                    return {
                        kind,
                        available: r.value.available ?? true,
                        completed: r.value.completed,
                        verifiable: r.value.verifiable,
                        ...(r.value.meta ? { meta: r.value.meta } : {}),
                    };
                })),
            ]);
            if (epoch !== this.#epoch)
                return fail('session.changed');
            return ok({
                tasks: claims.ok ? checks.map((task) => ({ ...task, claimed: claims.value.includes(task.kind) })) : checks,
                author: authorRes.ok ? authorRes.value : null,
                updatedAt: Date.now(),
            });
        },
    };
    async #fallbackTriggerGrowthTask(kind, meta) {
        if (kind === 'follow_author' || kind === 'community_post') {
            const r = await this.community.openEntry('group', { placement: 'title' });
            return r.ok ? ok({ triggered: true, completed: kind === 'community_post' }) : r;
        }
        if (kind === 'revisit') {
            const r = await this.revisit.open();
            if (!r.ok)
                return r;
            const chk = this.canUse('revisit.check') ? await this.revisit.check() : ok(false);
            return ok({ triggered: true, completed: chk.ok && chk.value });
        }
        if (kind === 'shortcut') {
            const r = await this.shortcut.add();
            return r.ok ? ok({ triggered: true, completed: true }) : r;
        }
        if (kind === 'support_author') {
            const r = await this.support.trigger({ placement: 'growth_gift' });
            return r.ok ? ok({ triggered: true, completed: true }) : r;
        }
        if (kind === 'try_sibling_game') {
            const targetId = typeof meta?.gameId === 'string' ? meta.gameId : this.#studioGames().find((g) => !g.current && g.canOpen)?.id;
            if (!targetId)
                return fail('platform.not_wired', 'No sibling game available');
            const r = await this.studio.openGame(targetId, { campaign: 'growth_gift' });
            return r.ok ? ok({ triggered: true, completed: true, meta: { gameId: targetId } }) : r;
        }
        return fail('platform.not_wired', kind);
    }
    analytics = {
        track: (name, props) => this.#invoke('analytics.track', { name, props }),
        flush: () => this.#invoke('analytics.flush'),
    };
    loading = { ready: () => this.#invoke('loading.ready') };
    gameplay = { active: (active) => this.#invoke('gameplay.active', active) };
}
export const createRhiHub = (driver, options) => new RhiHub(driver, options);
