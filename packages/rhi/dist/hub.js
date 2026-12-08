import { AccountAchievements } from './internal/achievements.js';
import { Lifetime } from './internal/lifetime.js';
import { openCommunity } from './internal/community.js';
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
class EventList {
    listeners = new Set();
    add(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    emit(...args) {
        for (const fn of [...this.listeners]) {
            try {
                fn(...args);
            }
            catch (error) {
                globalThis.reportError?.(error);
            }
        }
    }
}
export class RhiHub {
    driver;
    options;
    uiHints;
    #live;
    #controller;
    #starting;
    #closed = false;
    #session = offline;
    #locale;
    #epoch = 0;
    #queue = new SerialQueue();
    #achievements = this.#accountAchievements();
    #pending = new Map();
    #eligible = false;
    #reconciled = Promise.resolve(ok([]));
    #changes = new EventList();
    #sessions = new EventList();
    #locales = new EventList();
    #disposals = new EventList();
    #messages = new EventList();
    #stopChat;
    #muted = false;
    #muteChanges = new EventList();
    constructor(driver, options = {}) {
        this.driver = driver;
        this.options = options;
        this.uiHints = Object.freeze({ ...driver.uiHints });
        this.#locale = this.#defaultLocale();
    }
    #defaultLocale() {
        return this.options.fallbackLocale || globalThis.navigator?.language || 'en';
    }
    #setLocale = (value) => {
        const next = value || this.#defaultLocale();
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
        const context = {
            signal,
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
            setMuted: (muted) => {
                if (!signal.aborted && this.#muted !== muted) {
                    this.#muted = muted;
                    this.#muteChanges.emit(muted);
                }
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
        this.#controller = undefined;
        this.#starting = undefined;
        this.#live = undefined;
        this.#releaseChat();
        controller?.abort();
        this.#resetAccount();
        this.#eligible = false;
        this.#session = offline;
        this.#setLocale(null);
        if (this.#muted) {
            this.#muted = false;
            this.#muteChanges.emit(false);
        }
        this.#sessions.emit(offline);
        this.#changes.emit();
        this.#disposals.emit();
    }
    describe(feature) {
        if (this.options.disabled?.includes(feature))
            return { state: 'off' };
        const live = this.#live;
        if (!live)
            return this.#closed
                ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
                : { state: 'pending' };
        if ((feature === 'compliance.privacy' && this.uiHints.shellHandlesPrivacy) ||
            ((feature === 'compliance.ageTip' || feature === 'compliance.healthTip') && this.uiHints.shellShowsHealthSplash))
            return { state: 'off', reason: 'Provided by the platform shell' };
        if (this.#presenter(feature))
            return { state: 'available' };
        if (feature === 'community.link' &&
            Object.keys(this.options.community ?? {}).some((k) => k !== 'openUrl' || this.uiHints.allowsPopups))
            return { state: 'available' };
        if (this.options.analytics && feature === 'analytics.track')
            return { state: 'available' };
        if (this.options.analytics && feature === 'analytics.flush')
            return { state: 'not_wired', reason: 'Managed by the configured analytics transport' };
        const detail = live.describe?.(feature);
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
    #presenter(feature) {
        if (feature.startsWith('compliance.'))
            return this.options.compliance?.[feature.slice('compliance.'.length)];
    }
    async #invoke(feature, ...args) {
        const live = this.#live;
        const epoch = this.#epoch;
        const invoke = async () => {
            if (epoch !== this.#epoch || live !== this.#live)
                return fail('session.changed');
            const cap = this.describe(feature);
            if (!live || !(cap.state === 'available' || (feature === 'profile' && cap.state === 'need_consent')))
                return this.#blocked(cap);
            let handler = live.handlers[feature];
            const presenter = this.#presenter(feature);
            if (presenter)
                handler = presenter;
            if (feature === 'analytics.track' && this.options.analytics)
                handler = this.options.analytics;
            if (feature === 'community.link' && (live.community || this.options.community)) {
                const actions = { ...live.community, ...this.options.community };
                if (!this.uiHints.allowsPopups)
                    delete actions.openUrl;
                handler = ((link) => openCommunity(actions, link));
            }
            if (!handler)
                return fail('platform.not_wired', feature);
            const result = await handler(...args);
            if (live !== this.#live || (feature !== 'profile' && epoch !== this.#epoch))
                return fail('session.changed');
            return result;
        };
        let next = invoke;
        const ctx = { feature, driver: this.driver.id, session: this.#session };
        for (const middleware of [...(this.options.middleware ?? [])].reverse()) {
            const inner = next;
            next = () => middleware(ctx, inner);
        }
        try {
            return await next();
        }
        catch (error) {
            return mapError(error);
        }
    }
    #queued(feature, ...args) {
        const epoch = this.#epoch;
        return this.#queue.run(async () => epoch === this.#epoch ? this.#invoke(feature, ...args) : fail('session.changed'));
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
        return this.#muted;
    }
    onMuteChange = (fn) => this.#muteChanges.add(fn);
    get locale() {
        return this.#locale;
    }
    profile = {
        requestProfile: () => this.#invoke('profile'),
        refresh: () => this.#invoke('profile.refresh'),
        get: () => this.#session.profile ?? null,
    };
    cloudSave = {
        read: (slot) => this.#queued('cloudSave.read', this.#nativeId('slots', slot)),
        write: (slot, value, expectedRevision) => {
            if (!slot || (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)))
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
        submit: (board, score) => Number.isFinite(score)
            ? this.#queued('leaderboard.submit', this.#nativeId('leaderboards', board), score)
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
        shareLink: (p = {}) => this.#invoke('share.link', p),
        shareImage: (p) => this.#invoke('share.image', p),
        readLaunchInviteCode: () => this.#invoke('share.invite'),
    };
    community = {
        openLink: (entry) => {
            const link = typeof entry === 'string' ? this.options.communityLinks?.[entry] : entry;
            return link
                ? this.#invoke('community.link', link)
                : Promise.resolve(fail('input.invalid', 'Unknown community entry'));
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
    revisit = { check: () => this.#invoke('revisit.check'), open: () => this.#invoke('revisit.open') };
    shortcut = { add: () => this.#invoke('shortcut.add') };
    recordVideo = {
        start: () => this.#invoke('recordVideo.start'),
        stop: () => this.#invoke('recordVideo.stop'),
        share: (c) => this.#invoke('recordVideo.share', c),
    };
    purchase = { verifyOwnership: (id) => this.#invoke('purchase.verifyOwnership', id) };
    compliance = {
        privacy: () => this.#invoke('compliance.privacy'),
        ageTip: () => this.#invoke('compliance.ageTip'),
        healthTip: () => this.#invoke('compliance.healthTip'),
        feedback: () => this.#invoke('compliance.feedback'),
    };
    analytics = {
        track: (name, props) => this.#invoke('analytics.track', { name, props }),
        flush: () => this.#invoke('analytics.flush'),
    };
    loading = { ready: () => this.#invoke('loading.ready') };
    gameplay = { active: (active) => this.#invoke('gameplay.active', active) };
}
export const createRhiHub = (driver, options) => new RhiHub(driver, options);
