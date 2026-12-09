import type {
  AnalyticsEvent,
  AnalyticsTransport,
  AudioInterruption,
  Orientation,
  Region,
  RhiRuntime,
  ScoreExtra,
  SharePost,
  ViewportMetrics,
  Args,
  BoardQuery,
  Capability,
  Channel,
  ChatListener,
  Clip,
  CommunityAction,
  CommunityActions,
  CommunityDecision,
  CommunityEntryId,
  CommunityLink,
  CommunityPlacement,
  CommunityReceipt,
  CommunityTarget,
  Connection,
  Driver,
  DriverContext,
  Feature,
  Handler,
  Identity,
  Json,
  MaybePromise,
  Middleware,
  Operation,
  Session,
  ShareImage,
  ShareLink,
  SupportAuthorDecision,
  SupportAuthorOptions,
  SupportAuthorReceipt,
  UiHints,
  Unsubscribe,
  Value,
} from './contract.js';
import { RuntimeState } from './internal/runtime-state.js';
import { EventList } from './internal/events.js';
import { AccountAchievements } from './internal/achievements.js';
import { Lifetime } from './internal/lifetime.js';
import { openCommunity, resolveCommunityDecision } from './internal/community.js';
import { SaveCoalescer, SerialQueue, snapshot } from './reliability.js';
import { fail, mapError, ok, type Failure, type Result } from './result.js';

export interface HubOptions {
  readonly disabled?: readonly Feature[];
  readonly middleware?: readonly Middleware[];
  readonly fallbackLocale?: string;
  readonly region?: Region;
  readonly storagePrefix?: string;
  readonly privacy?: UiHints['privacy'];
  readonly maxSaveBytes?: Readonly<Record<string, number>>;
  readonly localUnlockedIds?: (identity: Session) => MaybePromise<readonly string[]>;
  readonly analytics?: AnalyticsTransport;
  readonly community?: CommunityActions;
  readonly communityLinks?: Readonly<Record<string, CommunityLink>>;
  readonly communityEntries?: Readonly<Record<string, CommunityTarget>>;
  readonly compliance?: Partial<
    Record<'privacy' | 'ageTip' | 'healthTip' | 'feedback', () => MaybePromise<Result<void>>>
  >;
  readonly ids?: {
    readonly slots?: Readonly<Record<string, string>>;
    readonly achievements?: Readonly<Record<string, string>>;
    readonly leaderboards?: Readonly<Record<string, string>>;
  };
}
const stateCode = {
  available: 'platform.error',
  need_consent: 'platform.not_granted',
  pending: 'feature.pending',
  not_wired: 'platform.not_wired',
  off: 'feature.off',
  guest_restricted: 'user.guest',
} as const;
const offline: Session = Object.freeze({ connected: false, signedIn: false, playerId: null, profile: null });
export class RhiHub implements RhiRuntime {
  readonly uiHints: UiHints;
  #live?: Connection;
  #controller?: Lifetime;
  #starting?: Promise<Result<void>>;
  #closed = false;
  #session = offline;
  #locale: string;
  readonly #defaultLanguage: string;
  #epoch = 0;
  #queue = new SerialQueue();
  #achievements = this.#accountAchievements();
  #pending = new Map<string | null, Set<string>>();
  #eligible = false;
  #analyticsConsent = false;
  #reconciled: Promise<Result<readonly string[]>> = Promise.resolve(ok([]));
  #changes = new EventList<[]>();
  #sessions = new EventList<[Session]>();
  #locales = new EventList<[string]>();
  #disposals = new EventList<[]>();
  #messages = new EventList<Parameters<ChatListener>>();
  #stopChat?: Unsubscribe;
  #runtime = new RuntimeState();

  constructor(
    readonly driver: Driver,
    private readonly options: HubOptions = {},
  ) {
    const privacy =
      driver.uiHints.shellHandlesPrivacy || driver.uiHints.privacy === 'platform'
        ? 'platform'
        : (options.privacy ??
          (driver.privacyForExternalAnalytics && options.analytics
            ? 'required'
            : (driver.uiHints.privacy ?? 'none')));
    this.uiHints = Object.freeze({ ...driver.uiHints, privacy });
    this.#defaultLanguage = (
      options.fallbackLocale ||
      (options.region === 'cn'
        ? 'zh-CN'
        : options.region
          ? 'en'
          : globalThis.document?.documentElement?.lang || globalThis.navigator?.language || 'en')
    ).replace(/_/g, '-');
    this.#locale = this.#defaultLanguage;
  }
  #setLocale = (value?: string | null) => {
    const next = (value?.trim() || this.#defaultLanguage).replace(/_/g, '-');
    if (globalThis.document?.documentElement) globalThis.document.documentElement.lang = next;
    if (next !== this.#locale) {
      this.#locale = next;
      this.#locales.emit(next);
    }
  };
  #setIdentity(identity: Identity) {
    const changed = identity.signedIn !== this.#session.signedIn || identity.playerId !== this.#session.playerId;
    this.#session = Object.freeze({
      ...identity,
      connected: !!this.#live,
      profile: identity.profile ? Object.freeze({ ...identity.profile }) : null,
    });
    if (changed) this.#resetAccount();
    this.#sessions.emit(this.#session);
    this.#changes.emit();
    if (this.#live) this.#syncChat();
    if (this.#live) this.#syncReconcile(changed);
  }
  #resetAccount() {
    this.#releaseChat();
    this.#epoch++;
    this.#queue = new SerialQueue();
    this.#achievements = this.#accountAchievements();
  }
  #accountAchievements() {
    const epoch = this.#epoch;
    return new AccountAchievements(
      () => epoch === this.#epoch,
      this.#queue,
      async () => {
        const r = await this.#invoke('achievements.list');
        if (!r.ok || !this.options.ids?.achievements) return r;
        const logical = new Map(
          Object.entries(this.options.ids.achievements).map(([key, native]) => [native, key]),
        );
        return ok(r.value.map((item) => ({ ...item, id: logical.get(item.id) ?? item.id })));
      },
      (id) => this.#invoke('achievements.unlock', this.#nativeId('achievements', id)),
      () => this.canUse('achievements.list'),
    );
  }
  #nativeId(domain: 'slots' | 'achievements' | 'leaderboards', id: string) {
    const ids = this.options.ids?.[domain];
    return ids && Object.hasOwn(ids, id) ? ids[id]! : id;
  }
  #syncReconcile(identityChanged = false) {
    const eligible = this.#session.signedIn && this.canUse('achievements.unlock');
    const run = eligible && (!this.#eligible || identityChanged);
    this.#eligible = eligible;
    if (!run) return;
    const player = this.#session.playerId;
    const store = this.#pendingSet(player);
    if (player !== null) {
      for (const id of this.#pending.get(null) ?? []) store.add(id);
      this.#pending.delete(null);
    }
    const epoch = this.#epoch;
    this.#reconciled = (async () => {
      const ids = (await this.options.localUnlockedIds?.(this.#session)) ?? [];
      if (epoch !== this.#epoch) return fail('session.changed');
      return this.#reconcile(ids);
    })().catch(mapError);
  }
  #pendingSet(player: string | null) {
    const set = this.#pending.get(player) ?? new Set<string>();
    this.#pending.set(player, set);
    return set;
  }
  async #unlock(id: string) {
    if (!id.trim()) return fail('input.invalid', 'Empty achievement ID');
    const state = this.describe('achievements.unlock');
    if (state.state !== 'available' && state.state !== 'guest_restricted') return this.#blocked(state);
    const pending = this.#pendingSet(this.#session.signedIn ? this.#session.playerId : null);
    pending.add(id);
    if (state.state !== 'available') return this.#blocked(state);
    const result = await this.#achievements.unlock(id);
    if (result.ok) pending.delete(id);
    return result;
  }
  async #reconcile(ids: readonly string[]): Promise<Result<readonly string[]>> {
    const epoch = this.#epoch;
    const pending = this.#pendingSet(this.#session.signedIn ? this.#session.playerId : null);
    for (const id of ids) pending.add(id);
    const completed: string[] = [];
    let firstFailure: Failure | undefined;
    for (const id of [...pending]) {
      if (epoch !== this.#epoch) return fail('session.changed');
      const result = await this.#unlock(id);
      if (result.ok) completed.push(id);
      else firstFailure ??= result;
    }
    return firstFailure ?? ok(completed);
  }
  init(): Promise<Result<void>> {
    if (this.#live) return Promise.resolve(ok(undefined));
    if (this.#starting) return this.#starting;
    this.#closed = false;
    const controller = (this.#controller = new Lifetime());
    const { signal } = controller;
    const context: DriverContext = {
      signal,
      region: this.options.region,
      setViewport: (metrics, orientation) => {
        if (!signal.aborted) this.#runtime.setViewport(metrics, orientation);
      },
      setOrientation: (orientation) => {
        if (!signal.aborted) this.#runtime.setViewport(this.#runtime.metrics, orientation);
      },
      setFullscreen: (active) => {
        if (!signal.aborted) this.#runtime.setFullscreen(active);
      },
      setVisibility: (visible, source) => {
        if (!signal.aborted) this.#runtime.setVisibility(visible, source);
      },
      setFocus: (focused, source) => {
        if (!signal.aborted) this.#runtime.setFocus(focused, source);
      },
      audioInterruption: (phase) => {
        if (!signal.aborted) this.#runtime.audioInterruption(phase);
      },
      back: () => {
        if (signal.aborted || !this.#runtime.backs.listeners.size) return false;
        this.#runtime.backs.emit();
        return true;
      },
      nativeSignal: controller.native?.signal,
      captureSession: () => {
        const epoch = this.#epoch;
        return () => !signal.aborted && this.#epoch === epoch;
      },
      setSession: (identity) => {
        if (!signal.aborted) this.#setIdentity(identity);
      },
      setLocale: (locale) => {
        if (!signal.aborted) this.#setLocale(locale);
      },
      setMuted: (muted, source) => {
        if (!signal.aborted) this.#runtime.setMuted(muted, source);
      },
      changed: () => {
        if (!signal.aborted) {
          this.#syncChat();
          if (this.#live) this.#syncReconcile();
          this.#changes.emit();
        }
      },
      disconnected: () => {
        if (!signal.aborted) this.dispose();
      },
      onCleanup: (fn) => {
        if (signal.aborted) fn();
        else signal.addEventListener('abort', fn, { once: true });
      },
    };
    this.#starting = Promise.resolve()
      .then(async () => {
        if (signal.aborted) return fail('session.disposed');
        const connection = await this.driver.connect(context);
        if (signal.aborted) return fail('session.disposed');
        this.#live = connection;
        this.#setIdentity(this.#session);

        return ok(undefined);
      })
      .catch((error) => {
        if (!signal.aborted) this.dispose();
        return mapError(error);
      })
      .finally(() => {
        if (this.#controller === controller) this.#starting = undefined;
      });
    return this.#starting;
  }
  dispose(): void {
    if (this.#closed) return;
    this.#closed = true;
    const controller = this.#controller;
    this.#controller = undefined;
    this.#starting = undefined;
    this.#live = undefined;
    this.#analyticsConsent = false;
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
  describe(feature: Feature, query?: BoardQuery): Capability {
    return this.#describe(feature, query && { ...query, board: this.#nativeId('leaderboards', query.board) });
  }
  #describe(feature: Feature, query?: BoardQuery): Capability {
    if (this.options.disabled?.includes(feature)) return { state: 'off' };
    const live = this.#live;
    if (!live)
      return this.#closed
        ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
        : { state: 'pending' };
    if (
      (feature === 'compliance.privacy' &&
        (!this.uiHints.privacy ||
          this.uiHints.privacy === 'none' ||
          (this.uiHints.privacy === 'platform' && !live.handlers['compliance.privacy']))) ||
      ((feature === 'compliance.ageTip' || feature === 'compliance.healthTip') &&
        this.uiHints.shellShowsHealthSplash)
    )
      return { state: 'off', reason: 'Provided by the platform shell' };
    if (this.#presenter(feature)) return { state: 'available' };
    if (
      feature === 'community.link' &&
      !this.driver.nativeCommunityOnly &&
      Object.keys(this.options.community ?? {}).some((k) => k !== 'openUrl' || this.uiHints.allowsPopups)
    )
      return { state: 'available' };
    if (this.#analytics && feature === 'analytics.track') {
      if (this.uiHints.privacy === 'required' && !this.#analyticsConsent)
        return { state: 'need_consent', code: 'user.denied_privacy' };
      return { state: 'available' };
    }
    if (this.#analytics && feature === 'analytics.flush')
      return { state: 'not_wired', reason: 'Managed by the configured analytics transport' };
    const detail = live.describe?.(feature, query);
    if (detail) return detail;
    if (feature === 'session' || feature === 'locale') return { state: 'available' };
    if (feature === 'chat.onMessage') return { state: live.onMessage ? 'available' : 'not_wired' };
    if (feature === 'community.link' && Object.keys(live.community ?? {}).length) return { state: 'available' };
    return { state: live.handlers[feature] ? 'available' : 'not_wired' };
  }
  availability(feature: Feature) {
    return this.describe(feature).state;
  }
  canUse(feature: Feature) {
    return this.availability(feature) === 'available';
  }
  canRequest(feature: Feature) {
    const state = this.availability(feature);
    return state === 'available' || state === 'need_consent';
  }
  onChange = (fn: () => void) => this.#changes.add(fn);
  onSessionChange = (fn: (session: Session) => void) => this.#sessions.add(fn);
  onDisposed = (fn: () => void) => this.#disposals.add(fn);
  onLocaleChange = (fn: (locale: string) => void) => this.#locales.add(fn);
  #blocked(cap: Capability) {
    return fail(cap.code ?? stateCode[cap.state], cap.reason);
  }

  get #analytics() {
    return this.driver.externalAnalytics === false ? undefined : this.options.analytics;
  }
  #presenter(feature: Feature) {
    if (feature === 'compliance.privacy' && (this.uiHints.privacy !== 'required' || this.#live?.handlers[feature]))
      return;
    if (feature.startsWith('compliance.'))
      return this.options.compliance?.[
        feature.slice('compliance.'.length) as keyof NonNullable<HubOptions['compliance']>
      ];
  }
  #invoke<K extends Operation>(feature: K, ...args: Args<K>) {
    return this.#dispatch(feature, args, false);
  }
  #queued<K extends Operation>(feature: K, ...args: Args<K>) {
    return this.#dispatch(feature, args, true);
  }
  async #dispatch<K extends Operation>(feature: K, args: Args<K>, queued: boolean): Promise<Result<Value<K>>> {
    const live = this.#live;
    let epoch = this.#epoch;
    const accountBound =
      !['profile', 'compliance.privacy', 'media.saveImage', 'orientation.request', 'fullscreen.toggle'].includes(
        feature,
      ) &&
      !(feature.startsWith('storage.') && live?.storageKind !== 'account') &&
      !feature.startsWith('share.') &&
      !feature.startsWith('ads.');
    const invoke = async (): Promise<Result<Value<K>>> => {
      if ((accountBound && epoch !== this.#epoch) || live !== this.#live) return fail('session.changed');
      const query =
        feature === 'leaderboard.query' || feature === 'leaderboard.openView'
          ? (args[0] as BoardQuery)
          : undefined;
      const cap = this.#describe(feature, query);
      if (!live || !(cap.state === 'available' || (feature === 'profile' && cap.state === 'need_consent')))
        return this.#blocked(cap);
      const gate = live.prepare?.(feature);
      if (gate) {
        const ready = await gate;
        if (live !== this.#live) return fail('session.changed');
        if (!ready.ok) return ready;
        epoch = this.#epoch;
      }
      let handler: Handler<K> | undefined = live.handlers[feature];
      const presenter = this.#presenter(feature);
      if (presenter) handler = presenter as Handler<K>;
      if (feature === 'analytics.track' && this.#analytics)
        handler = ((event: AnalyticsEvent) => this.#analytics!(event, this.options.region)) as Handler<K>;
      if (
        feature === 'community.link' &&
        (live.community || (!this.driver.nativeCommunityOnly && this.options.community))
      ) {
        const actions = { ...live.community, ...(!this.driver.nativeCommunityOnly && this.options.community) };
        if (!this.uiHints.allowsPopups) delete actions.openUrl;
        handler = ((link: CommunityLink) => openCommunity(actions, link)) as Handler<K>;
      }
      if (!handler) return fail('platform.not_wired', feature);
      const call = handler;
      const result = queued
        ? await this.#queue.run(async () => {
            if (epoch !== this.#epoch || live !== this.#live) return fail('session.changed');
            return call(...args);
          })
        : await call(...args);
      if (live !== this.#live || (accountBound && epoch !== this.#epoch)) return fail('session.changed');
      if (feature === 'compliance.privacy') {
        this.#analyticsConsent = result.ok;
        this.#changes.emit();
      }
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
    } catch (error) {
      return mapError(error);
    }
  }
  #releaseChat() {
    const stop = this.#stopChat;
    this.#stopChat = undefined;
    try {
      stop?.();
    } catch (error) {
      globalThis.reportError?.(error);
    }
  }
  #syncChat() {
    if (this.#stopChat && !this.canUse('chat.onMessage')) this.#releaseChat();
    if (!this.#stopChat && this.#messages.listeners.size && this.canUse('chat.onMessage')) {
      const epoch = this.#epoch;
      this.#stopChat = this.#live?.onMessage?.((c, m) => {
        if (this.#epoch === epoch && this.canUse('chat.onMessage')) this.#messages.emit(c, m);
      });
    }
  }

  get session() {
    return this.#session;
  }
  get muted() {
    return this.#runtime.muted;
  }
  onMuteChange = (fn: (muted: boolean) => void) => this.#runtime.muteChanges.add(fn);
  get hostMuted() {
    return this.#runtime.hostMuted;
  }
  onHostMuteChange = (fn: (muted: boolean) => void) => this.#runtime.hostMuteChanges.add(fn);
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
  onViewportChange = (fn: (metrics: ViewportMetrics) => void) => this.#runtime.viewportChanges.add(fn);
  readonly onOrientationChange = (fn: (value: Orientation) => void) => this.#runtime.orientationChanges.add(fn);
  get orientation() {
    const state = this.#runtime;
    return {
      get current() {
        return state.orientation;
      },
      onChange: this.onOrientationChange,
      request: (value: Orientation | 'auto') => this.#invoke('orientation.request', value),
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
      onChange: (fn: (active: boolean) => void) => this.#runtime.fullscreenChanges.add(fn),
    };
  }
  onVisibilityChange = (fn: (visible: boolean) => void) => this.#runtime.visibilityChanges.add(fn);
  onPause = (fn: () => void) => this.#runtime.pauses.add(fn);
  onResume = (fn: () => void) => this.#runtime.resumes.add(fn);
  onBlur = (fn: () => void) => this.#runtime.blurs.add(fn);
  onAudioInterruption = (fn: (phase: AudioInterruption) => void) => this.#runtime.interruptions.add(fn);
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
      onBack: (fn: () => void) => this.#runtime.backs.add(fn),
    };
  }
  #key(key: string) {
    return (this.options.storagePrefix ?? '') + key;
  }
  get storage() {
    const hub = this;
    return {
      get kind() {
        return hub.#live?.storageKind ?? ('unavailable' as const);
      },
      get: (key: string) => this.#invoke('storage.get', this.#key(key)),
      set: (key: string, value: string) => this.#invoke('storage.set', this.#key(key), value),
      remove: (key: string) => this.#invoke('storage.remove', this.#key(key)),
    };
  }
  readonly preferences = {
    get: async (key: string): Promise<Result<Json>> => {
      const r = await this.storage.get(key);
      if (!r.ok || r.value == null) return r;
      try {
        return ok(JSON.parse(r.value) as Json);
      } catch {
        return fail('input.invalid', 'Malformed preference JSON');
      }
    },
    set: (key: string, value: Json) => {
      const data = snapshot(value);
      return data.ok ? this.storage.set(key, JSON.stringify(data.value)) : Promise.resolve(data);
    },
    remove: (key: string) => this.storage.remove(key),
  };
  readonly media = {
    saveImage: async (image: ShareImage) => {
      const r = await this.#invoke('media.saveImage', image);
      return !r.ok && r.code === 'user.cancel' ? ok('cancelled' as const) : r;
    },
  };
  readonly haptics = {
    impact: (style: 'light' | 'medium' | 'heavy' = 'medium') => this.#invoke('haptics.impact', style),
  };
  get autoCloud() {
    return this.#live?.autoCloud;
  }
  readonly profile = {
    requestProfile: () => this.#invoke('profile'),
    refresh: () => this.#invoke('profile.refresh'),
    get: () => this.#session.profile ?? null,
  };
  readonly cloudSave = {
    read: (slot: string) => this.#queued('cloudSave.read', this.#nativeId('slots', slot)),
    write: (slot: string, value: Json, expectedRevision: number | null) => {
      if (
        !slot ||
        (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0))
      )
        return Promise.resolve(fail('input.invalid', 'Invalid slot or revision'));
      const data = snapshot(value, this.options.maxSaveBytes?.[slot]);
      return data.ok
        ? this.#queued('cloudSave.write', this.#nativeId('slots', slot), data.value, expectedRevision)
        : Promise.resolve(data);
    },
    coalescer: (slot: string, expectedRevision: number | null) => {
      const epoch = this.#epoch;
      return new SaveCoalescer(
        async (value, rev) =>
          epoch === this.#epoch ? this.cloudSave.write(slot, value, rev) : fail('session.changed'),
        expectedRevision,
      );
    },
  };
  readonly achievements = {
    list: () => (this.canUse('achievements.list') ? this.#achievements.list() : this.#invoke('achievements.list')),
    unlock: (id: string) => this.#unlock(id),
    reconcile: (ids: readonly string[]) => this.#reconcile(ids),
    whenReconciled: () => this.#reconciled,
  };
  readonly leaderboard = {
    submit: (board: string, score: number, extra?: ScoreExtra) =>
      Number.isFinite(score)
        ? this.#queued('leaderboard.submit', this.#nativeId('leaderboards', board), score, extra)
        : Promise.resolve(fail('input.invalid')),
    query: (q: BoardQuery) =>
      Number.isSafeInteger(q.limit) && q.limit > 0
        ? this.#invoke('leaderboard.query', { ...q, board: this.#nativeId('leaderboards', q.board) })
        : Promise.resolve(fail('input.invalid', 'limit')),
    openView: (q: BoardQuery) =>
      this.#invoke('leaderboard.openView', { ...q, board: this.#nativeId('leaderboards', q.board) }),
  };
  readonly chat = {
    send: (channel: Channel, text: string) => this.#invoke('chat.send', channel, text),
    history: (channel: Channel, options: { limit: number; beforeSeq?: number }) =>
      this.#invoke('chat.history', channel, options),
    onMessage: (fn: ChatListener) => {
      const off = this.#messages.add(fn);
      this.#syncChat();
      return () => {
        off();
        if (!this.#messages.listeners.size) this.#releaseChat();
      };
    },
  };
  readonly share = {
    copyLink: (p: ShareLink = {}) => this.#invoke('share.copyLink', p),
    post: (p: SharePost) => this.#invoke('share.post', p),
    shareLink: (p: ShareLink = {}) => this.#invoke('share.link', p),
    shareImage: (p: ShareImage) => this.#invoke('share.image', p),
    readLaunchInviteCode: () => this.#invoke('share.invite'),
  };
  #communityActions(): CommunityActions {
    const live = this.#live;
    if (!live) return {};
    const actions: CommunityActions = {
      ...live.community,
      ...(!this.driver.nativeCommunityOnly ? this.options.community : undefined),
    };
    if (!this.uiHints.allowsPopups) delete actions.openUrl;
    return actions;
  }
  #describeCommunityEntry(
    entry: CommunityEntryId | string,
    options?: { readonly placement?: CommunityPlacement; readonly target?: CommunityTarget },
  ): CommunityDecision {
    if (this.options.disabled?.includes('community.link')) return { state: 'off' };
    const live = this.#live;
    if (!live) {
      return this.#closed
        ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
        : { state: 'pending' };
    }
    const configuredLink = this.options.communityLinks?.[entry];
    const target: CommunityTarget | undefined =
      options?.target ??
      this.options.communityEntries?.[entry] ??
      (configuredLink ? { url: configuredLink.url, qrImage: configuredLink.qrImage } : undefined);
    const hasFeedback = this.#describe('compliance.feedback').state === 'available';
    return resolveCommunityDecision(
      {
        driverId: this.driver.id,
        entry,
        placement: options?.placement ?? (entry === 'group' ? 'title' : entry === 'terms' || entry === 'privacy' ? 'legal' : 'menu'),
        target,
        actions: this.#communityActions(),
        uiHints: this.uiHints,
        hasFeedback,
        hasDirectHandler: !!live.handlers['community.link'],
        nativeCommunityOnly: this.driver.nativeCommunityOnly === true,
      },
      live.resolveCommunity?.bind(live),
    );
  }
  readonly community = {
    getPost: () => this.#invoke('community.getPost'),
    qrCode: () => this.#invoke('community.qrCode'),
    describeEntry: (
      entry: CommunityEntryId | string,
      options?: { readonly placement?: CommunityPlacement; readonly target?: CommunityTarget },
    ): CommunityDecision => this.#describeCommunityEntry(entry, options),
    canOpen: (
      entry: CommunityEntryId | string,
      options?: { readonly placement?: CommunityPlacement; readonly target?: CommunityTarget },
    ): boolean => this.#describeCommunityEntry(entry, options).state === 'available',
    openEntry: async (
      entry: CommunityEntryId | string,
      options?: { readonly placement?: CommunityPlacement; readonly target?: CommunityTarget },
    ): Promise<Result<CommunityReceipt>> => {
      if (!this.#live && this.#starting) await this.#starting;
      const decision = this.#describeCommunityEntry(entry, options);
      if (decision.state !== 'available') {
        return fail(decision.code ?? stateCode[decision.state], decision.reason ?? entry);
      }
      if (decision.action === 'feedback') {
        const r = await this.#invoke('compliance.feedback');
        return r.ok ? ok({ action: 'feedback' }) : r;
      }
      const configuredLink = this.options.communityLinks?.[entry];
      const target =
        options?.target ??
        this.options.communityEntries?.[entry] ??
        (configuredLink ? { url: configuredLink.url, qrImage: configuredLink.qrImage } : undefined);
      const link: CommunityLink = {
        action: decision.action as CommunityAction,
        ...(target?.url ? { url: target.url } : {}),
        ...(target?.qrImage ? { qrImage: target.qrImage } : {}),
      };
      return this.#invoke('community.link', link);
    },
    openLink: (entry: CommunityLink | string) => {
      if (typeof entry === 'string') {
        const configured = this.options.communityLinks?.[entry];
        if (configured) return this.#invoke('community.link', configured);
        if (this.options.communityEntries && Object.hasOwn(this.options.communityEntries, entry)) {
          return this.community.openEntry(entry);
        }
        return Promise.resolve(fail('input.invalid', 'Unknown community entry'));
      }
      return this.#invoke('community.link', entry);
    },
  };
  readonly support = {
    describe: (options?: SupportAuthorOptions): SupportAuthorDecision => {
      const live = this.#live;
      if (!live) {
        return this.#closed
          ? { state: 'not_wired', reason: 'Disconnected', code: 'session.disposed' }
          : { state: 'pending' };
      }
      if (options?.allowAd !== false) {
        const adCap = this.#describe('ads.rewarded');
        if (adCap.state === 'available') return { state: 'available', kind: 'rewardedAd' };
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
    canTrigger: (options?: SupportAuthorOptions): boolean => this.support.describe(options).state === 'available',
    trigger: async (options?: SupportAuthorOptions): Promise<Result<SupportAuthorReceipt>> => {
      if (!this.#live && this.#starting) await this.#starting;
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
        if (r.ok) return ok({ kind: 'appreciation' });
        if (
          (r.code === 'platform.not_wired' || r.code === 'platform.not_granted') &&
          typeof this.#communityActions().followAccount === 'function'
        ) {
          const fb = await this.#invoke('community.link', { action: 'followAccount' });
          return fb.ok ? ok({ kind: 'followAccount' }) : fb;
        }
        return r;
      }
      const r = await this.#invoke('community.link', { action: 'followAccount' });
      return r.ok ? ok({ kind: 'followAccount' }) : r;
    },
  };
  readonly ads = {
    rewarded: (placement?: string) => this.#invoke('ads.rewarded', placement),
    interstitial: (placement?: string) => this.#invoke('ads.interstitial', placement),
    banner: (visible: boolean, placement?: string) => this.#invoke('ads.banner', visible, placement),
  };
  readonly friends = {
    list: () => this.#invoke('friends.list'),
    presence: (s: string) => this.#invoke('friends.presence', s),
    openView: () => this.#invoke('friends.openView'),
  };
  get revisit() {
    return {
      homeProminent: !!this.uiHints.homeProminent && this.canUse('revisit.open'),
      check: () => this.#invoke('revisit.check'),
      open: () => this.#invoke('revisit.open'),
    };
  }
  readonly shortcut = { add: () => this.#invoke('shortcut.add') };
  readonly recordVideo = {
    start: (options?: { durationSeconds?: number }) => this.#invoke('recordVideo.start', options),
    mark: (kind: string) => this.#invoke('recordVideo.mark', kind),
    stop: () => this.#invoke('recordVideo.stop'),
    share: (c: Clip, link?: ShareLink) => this.#invoke('recordVideo.share', c, link),
  };
  readonly purchase = { verifyOwnership: (id?: string) => this.#invoke('purchase.verifyOwnership', id) };
  readonly compliance = {
    privacy: () => this.#invoke('compliance.privacy'),
    ageTip: () => this.#invoke('compliance.ageTip'),
    healthTip: () => this.#invoke('compliance.healthTip'),
    feedback: () => this.#invoke('compliance.feedback'),
  };
  readonly analytics = {
    track: (name: string, props?: AnalyticsEvent['props']) => this.#invoke('analytics.track', { name, props }),
    flush: () => this.#invoke('analytics.flush'),
  };
  readonly loading = { ready: () => this.#invoke('loading.ready') };
  readonly gameplay = { active: (active: boolean) => this.#invoke('gameplay.active', active) };
}
export const createRhiHub = (driver: Driver, options?: HubOptions) => new RhiHub(driver, options);
