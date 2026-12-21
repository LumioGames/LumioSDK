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
  GrowthSnapshot,
  GrowthTaskCheck,
  GrowthTaskKind,
  GrowthTaskState,
  GrowthTaskTrigger,
  Handler,
  Identity,
  Json,
  MaybePromise,
  Middleware,
  NativeHotspotKind,
  NativeHotspotSpec,
  Operation,
  PrivacyPolicyConfig,
  PrivacyScope,
  PrivacyStatus,
  Session,
  ShareImage,
  ShareLink,
  StudioCatalog,
  StudioCatalogMode,
  StudioDecision,
  StudioGameCard,
  StudioJumpReceipt,
  StudioOpenGameRequest,
  StudioProfile,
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
import { privacyScopeOfFeature, resolvePrivacyPolicy } from './internal/privacy.js';
import { openCommunity, resolveCommunityDecision } from './internal/community.js';
import {
  fetchRemoteStudioCatalog,
  growthClaimKey,
  parseGrowthClaims,
  resolveStudioGames,
  validTaskId,
  type StudioFetch,
} from './internal/studio.js';
import { SaveCoalescer, SerialQueue, snapshot } from './reliability.js';
import { fail, mapError, ok, type Failure, type Result } from './result.js';

export interface StudioOptions {
  readonly currentGameId?: string;
  readonly catalog?: StudioCatalog;
  readonly catalogUrl?: string | { readonly cn?: string; readonly global?: string };
  readonly catalogMode?: StudioCatalogMode;
  readonly fetch?: StudioFetch;
  readonly platformKeys?: readonly string[];
}
export interface HubOptions {
  readonly disabled?: readonly Feature[];
  readonly middleware?: readonly Middleware[];
  readonly fallbackLocale?: string;
  readonly region?: Region;
  readonly storagePrefix?: string;
  readonly privacy?: UiHints['privacy'];
  readonly privacyPolicy?: Partial<PrivacyPolicyConfig>;
  readonly maxSaveBytes?: Readonly<Record<string, number>>;
  readonly localUnlockedIds?: (identity: Session) => MaybePromise<readonly string[]>;
  readonly analytics?: AnalyticsTransport;
  readonly community?: CommunityActions;
  readonly communityLinks?: Readonly<Record<string, CommunityLink>>;
  readonly communityEntries?: Readonly<Record<string, CommunityTarget>>;
  readonly studio?: StudioOptions;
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
  readonly privacy;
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
  #privacyStatus: PrivacyStatus;
  #analyticsConsent = false;
  #reconciled: Promise<Result<readonly string[]>> = Promise.resolve(ok([]));
  #changes = new EventList<[]>();
  #sessions = new EventList<[Session]>();
  #locales = new EventList<[string]>();
  #disposals = new EventList<[]>();
  #messages = new EventList<Parameters<ChatListener>>();
  #stopChat?: Unsubscribe;
  #runtime = new RuntimeState();
  #studioCatalog?: StudioCatalog;
  #studioAuthor?: StudioProfile | null;
  #studioRefresh?: Promise<Result<readonly StudioGameCard[]>>;
  #claimBatch?: { tasks: Set<GrowthTaskKind>; result: Promise<Result<void>> };

  constructor(
    readonly driver: Driver,
    private readonly options: HubOptions = {},
  ) {
    const policy = resolvePrivacyPolicy(driver, options);
    this.uiHints = Object.freeze({ ...driver.uiHints, privacy: policy.mode });
    this.#privacyStatus = policy.gatedScopes.length ? 'unknown' : 'not_required';
    this.privacy = this.#createPrivacy(policy);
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
  #createPrivacy(policy: PrivacyPolicyConfig) {
    const hub = this;
    const isScopeGated = (scope: PrivacyScope) => policy.gatedScopes.includes(scope);
    const isScopeAllowed = (scope: PrivacyScope) =>
      !isScopeGated(scope) || (scope === 'analytics' ? this.#analyticsConsent : this.#privacyStatus === 'granted');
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
      isFeatureAllowed: (feature: Feature) => {
        const scope = privacyScopeOfFeature(feature);
        return scope === null || isScopeAllowed(scope);
      },
      restore: (status: Exclude<PrivacyStatus, 'not_required'>) => {
        if (!policy.gatedScopes.length || status === this.#privacyStatus) return;
        // Persisted input from JavaScript cannot opt a gated platform out of consent.
        if (status !== 'granted' && status !== 'denied' && status !== 'unknown') return;
        this.#setPrivacyStatus(status);
        this.#changes.emit();
      },
      request: () => this.compliance.privacy(),
    });
  }
  #setPrivacyStatus(status: PrivacyStatus) {
    this.#privacyStatus = status;
    this.#analyticsConsent = status === 'granted';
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
    this.#studioAuthor = undefined;
    this.#claimBatch = undefined;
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
    const privacy = this.privacy;
    const context: DriverContext = {
      signal,
      region: this.options.region,
      privacy: {
        policy: privacy.policy,
        get status() {
          return privacy.status;
        },
        request: () => signal.aborted ? Promise.resolve(fail('session.disposed')) : privacy.request(),
        restore: (status) => {
          if (!signal.aborted) privacy.restore(status);
        },
        whenAccountProbeAllowed: (probe) => {
          if (signal.aborted) return;
          if (privacy.policy.allowAccountProbeBeforeConsent || privacy.consented) return probe();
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
    const live = this.#live;
    this.#controller = undefined;
    this.#starting = undefined;
    this.#live = undefined;
    try {
      live?.syncNativeHotspots?.([]);
    } catch (error) {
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
  describe(feature: Feature, query?: BoardQuery): Capability {
    return this.#describe(feature, query && { ...query, board: this.#nativeId('leaderboards', query.board) });
  }
  #privacyGate(feature: Feature): Capability | undefined {
    // Personal operations retain their native login, gesture and capability checks.
    const scope = privacyScopeOfFeature(feature);
    if (
      (scope === 'analytics' && !this.privacy.isScopeAllowed('analytics')) ||
      (scope === 'ads' && !this.privacy.isScopeAllowed('ads') && !this.privacy.policy.autoPromptScopes.includes('ads'))
    )
      return { state: 'need_consent', code: 'user.denied_privacy' };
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
    if (this.#analytics && feature === 'analytics.flush')
      return { state: 'not_wired', reason: 'Managed by the configured analytics transport' };
    const blocked = this.#privacyGate(feature);
    if (blocked) return blocked;
    if (this.#analytics && feature === 'analytics.track') return { state: 'available' };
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
        // Consent may have been withdrawn while the driver was preparing the operation.
        const blocked = this.#privacyGate(feature);
        if (blocked) return this.#blocked(blocked);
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
      return result;
    };
    let next = invoke;
    const ctx = { feature, driver: this.driver.id, session: this.#session };
    for (const middleware of [...(this.options.middleware ?? [])].reverse()) {
      const inner = next;
      next = () => middleware(ctx, inner);
    }
    let result: Result<Value<K>>;
    try {
      result = await next();
    } catch (error) {
      result = mapError(error);
    }
    if (feature === 'compliance.privacy' && live && live === this.#live && this.privacy.policy.gatedScopes.length) {
      if (result.ok) this.#setPrivacyStatus('granted');
      else if (result.code === 'user.denied_privacy' || result.code === 'user.cancel') this.#setPrivacyStatus('denied');
      this.#changes.emit();
    }
    return result;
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
  readonly nativeHotspots = {
    supported: (): readonly NativeHotspotKind[] => this.#live?.supportedNativeHotspots ?? [],
    has: (kind: NativeHotspotKind): boolean => this.nativeHotspots.supported().includes(kind),
    /** Replace the entire visible set. Omit obscured controls so they cannot intercept taps. */
    sync: (spots: readonly NativeHotspotSpec[]): void => this.#live?.syncNativeHotspots?.(spots),
    clear: (): void => this.nativeHotspots.sync([]),
  };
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
    readLaunchParams: () => this.#invoke('share.launchParams'),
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
  #studioPlatformKeys(): readonly string[] {
    if (this.options.studio?.platformKeys) return this.options.studio.platformKeys;
    if (this.#live?.studio) return this.#live.studio.platformKeys;
    return [this.driver.id];
  }
  #activeStudioCatalog(): StudioCatalog | undefined {
    return this.#studioCatalog ?? this.options.studio?.catalog;
  }
  #studioGames(): StudioGameCard[] {
    return resolveStudioGames(this.#activeStudioCatalog(), {
      platformKeys: this.#studioPlatformKeys(),
      currentGameId: this.options.studio?.currentGameId,
      locale: this.#locale,
      canJump: this.canUse('studio.openGame'),
    });
  }
  #resolveStudioCatalogUrl(): string | null {
    const raw = this.options.studio?.catalogUrl;
    if (!raw) return null;
    if (typeof raw === 'string') return raw;
    return (this.options.region === 'cn' ? raw.cn : raw.global) ?? raw.global ?? raw.cn ?? null;
  }
  #defaultGrowthTasks(): readonly GrowthTaskKind[] {
    const declared = this.#live?.studio?.defaultGrowthTasks;
    if (declared !== undefined) return declared;
    const out: GrowthTaskKind[] = [];
    if (this.community.canOpen('group')) out.push('follow_author');
    if (this.canUse('revisit.open')) out.push('revisit');
    if (this.canUse('shortcut.add')) out.push('shortcut');
    if (this.canUse('share.link')) out.push('share_challenge');
    if (this.support.canTrigger()) out.push('support_author');
    return out;
  }
  readonly studio = {
    describe: (): StudioDecision => {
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
    listGames: (): readonly StudioGameCard[] => this.#studioGames(),
    getProfile: async (): Promise<Result<StudioProfile>> => {
      if (!this.#live && this.#starting) await this.#starting;
      const base = this.#activeStudioCatalog()?.studio;
      let liveProfile: StudioProfile | null = this.#studioAuthor ?? null;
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
    refreshCatalog: async (): Promise<Result<readonly StudioGameCard[]>> => {
      if (!this.#live && this.#starting) await this.#starting;
      if (this.#studioRefresh) return this.#studioRefresh;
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
    openGame: async (
      gameIdOrReq: string | StudioOpenGameRequest,
      opts?: { readonly campaign?: string; readonly query?: Readonly<Record<string, string>> },
    ): Promise<Result<StudioJumpReceipt>> => {
      if (!this.#live && this.#starting) await this.#starting;
      let req: StudioOpenGameRequest;
      if (typeof gameIdOrReq === 'string') {
        const card = this.#studioGames().find((g) => g.id === gameIdOrReq);
        if (!card || card.current) return fail('input.invalid', 'Unknown or current studio game');
        if (!card.canOpen) return fail('platform.not_wired', 'Game unavailable on this platform');
        req = {
          gameId: card.id,
          target: card.target,
          ...(this.options.studio?.currentGameId ? { fromGameId: this.options.studio.currentGameId } : {}),
          ...(opts?.campaign ? { campaign: opts.campaign } : {}),
          ...(opts?.query ? { query: opts.query } : {}),
        };
      } else {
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
    openMoreGames: async (campaign?: string): Promise<Result<StudioJumpReceipt>> => {
      if (!this.#live && this.#starting) await this.#starting;
      const requests: StudioOpenGameRequest[] = this.#studioGames()
        .filter((g) => !g.current && g.canOpen)
        .map((g) => ({
          gameId: g.id,
          target: g.target,
          ...(this.options.studio?.currentGameId ? { fromGameId: this.options.studio.currentGameId } : {}),
          ...(campaign ? { campaign } : {}),
        }));
      if (requests.length === 0) return fail('platform.not_wired', 'No sibling games available');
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
    markPlayed: async (gameId = this.options.studio?.currentGameId): Promise<Result<void>> => {
      if (!gameId?.trim()) return fail('input.invalid', 'Missing gameId');
      const key = `studio_played_${gameId.trim()}`;
      const value = String(Date.now());
      if (this.canUse('studio.setSharedFlag')) {
        const r = await this.#invoke('studio.setSharedFlag', key, value);
        if (r.ok || r.code === 'session.changed') return r;
      }
      return this.storage.set(key, value);
    },
    hasPlayed: async (gameId: string): Promise<Result<boolean>> => {
      if (!gameId?.trim()) return fail('input.invalid', 'Missing gameId');
      const key = `studio_played_${gameId.trim()}`;
      if (this.canUse('studio.getSharedFlag')) {
        const r = await this.#invoke('studio.getSharedFlag', key);
        if (!r.ok && r.code === 'session.changed') return r;
        if (r.ok && r.value) return ok(true);
      }
      const local = await this.storage.get(key);
      return local.ok ? ok(Boolean(local.value)) : ok(false);
    },
  };
  async #growthClaims(add?: ReadonlySet<GrowthTaskKind>): Promise<Result<readonly GrowthTaskKind[]>> {
    if (!this.#live && this.#starting) await this.#starting;
    if (!this.#live) return this.#blocked(this.describe('session'));
    const game = this.options.studio?.currentGameId?.trim();
    if (!game) return fail('input.invalid', 'Missing gameId');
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
    if (epoch !== this.#epoch) return fail('session.changed');
    const remoteTasks = shared?.ok ? parseGrowthClaims(shared.value) : undefined;
    const localTasks = stored?.ok ? parseGrowthClaims(stored.value) : undefined;
    if (!remoteTasks && !localTasks) {
      if (shared && !shared.ok) return shared;
      if (stored && !stored.ok) return stored;
      return shared || stored ? fail('input.invalid', 'Invalid growth claims') : fail('platform.not_wired');
    }
    const tasks = new Set([...(remoteTasks ?? []), ...(localTasks ?? [])]);
    if (!add) return ok([...tasks]);
    const previousSize = tasks.size;
    for (const kind of add) tasks.add(kind);
    const merged = [...tasks];
    const data = JSON.stringify(merged);
    const writes: Promise<Result<void>>[] = [];
    // Repair a missing copy after an earlier fallback without rewriting an up-to-date store.
    if (remoteTasks && merged.some((kind) => !remoteTasks.includes(kind)) && this.canUse('studio.setSharedFlag'))
      writes.push(this.#invoke('studio.setSharedFlag', key, data));
    if (localTasks && merged.some((kind) => !localTasks.includes(kind)) && this.canUse('storage.set'))
      writes.push(this.storage.set(key, data));
    const results = await Promise.all(writes);
    if (epoch !== this.#epoch) return fail('session.changed');
    if (previousSize === tasks.size || results.some((r) => r.ok)) return ok(merged);
    return results.find((r) => !r.ok) ?? fail('platform.not_wired');
  }
  async #checkGrowthTask(
    kind: GrowthTaskKind,
    meta?: Readonly<Record<string, Json>>,
  ): Promise<Result<GrowthTaskCheck>> {
    if (this.canUse('growth.checkTask')) {
      const r = await this.#invoke('growth.checkTask', kind, meta);
      if (r.ok) return r;
      if (r.code !== 'platform.not_wired') return r;
    }
    if (kind === 'revisit' && this.canUse('revisit.check')) {
      const r = await this.revisit.check();
      return r.ok ? ok({ completed: r.value, verifiable: 'verified', available: true }) : r;
    }
    if (kind === 'try_sibling_game') {
      const targetId = typeof meta?.gameId === 'string' ? meta.gameId : this.#studioGames().find((g) => !g.current && g.canOpen)?.id;
      if (!targetId) return ok({ completed: false, verifiable: 'verified', available: false });
      const played = await this.studio.hasPlayed(targetId);
      return ok({
        completed: played.ok && played.value,
        verifiable: this.canUse('studio.getSharedFlag') ? 'verified' : 'client',
        available: true,
        meta: { gameId: targetId },
      });
    }
    const available =
      kind === 'follow_author' || kind === 'community_post'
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
  readonly growth = {
    defaultTasks: (): readonly GrowthTaskKind[] => this.#defaultGrowthTasks(),
    claimedTasks: () => this.#growthClaims(),
    isClaimed: async (kind: GrowthTaskKind): Promise<Result<boolean>> => {
      if (!validTaskId(kind)) return fail('input.invalid', 'Invalid growth task');
      const result = await this.#growthClaims();
      return result.ok ? ok(result.value.includes(kind)) : result;
    },
    /** Acknowledge an already granted reward. Never grants or verifies a task by itself. */
    markClaimed: async (kind: GrowthTaskKind): Promise<Result<void>> => {
      if (!validTaskId(kind)) return fail('input.invalid', 'Invalid growth task');
      if (!this.#live && this.#starting) await this.#starting;
      if (!this.#claimBatch) {
        // Batch same-turn grants and serialize later read-modify-writes within this account.
        const tasks = new Set<GrowthTaskKind>();
        const epoch = this.#epoch;
        const result = this.#queue.run(async () => {
          if (epoch !== this.#epoch) return fail('session.changed');
          this.#claimBatch = undefined;
          const saved = await this.#growthClaims(tasks);
          return saved.ok ? ok(undefined) : saved;
        });
        this.#claimBatch = { tasks, result };
      }
      this.#claimBatch.tasks.add(kind);
      return this.#claimBatch.result;
    },
    checkTask: async (
      kind: GrowthTaskKind,
      meta?: Readonly<Record<string, Json>>,
    ): Promise<Result<GrowthTaskCheck>> => {
      if (!this.#live && this.#starting) await this.#starting;
      const epoch = this.#epoch;
      const [check, claim] = await Promise.all([this.#checkGrowthTask(kind, meta), this.growth.isClaimed(kind)]);
      if (epoch !== this.#epoch) return fail('session.changed');
      return check.ok && claim.ok ? ok({ ...check.value, claimed: claim.value }) : check;
    },
    triggerTask: async (
      kind: GrowthTaskKind,
      meta?: Readonly<Record<string, Json>>,
    ): Promise<Result<GrowthTaskTrigger>> => {
      if (!this.#live && this.#starting) await this.#starting;
      let res: Result<GrowthTaskTrigger>;
      if (this.canUse('growth.triggerTask')) {
        const direct = await this.#invoke('growth.triggerTask', kind, meta);
        if (direct.ok || direct.code !== 'platform.not_wired') {
          res = direct;
        } else {
          res = await this.#fallbackTriggerGrowthTask(kind, meta);
        }
      } else {
        res = await this.#fallbackTriggerGrowthTask(kind, meta);
      }
      if (res.ok && res.value.triggered && this.canUse('analytics.track')) {
        void this.analytics.track('growth_task_trigger', { kind, completed: res.value.completed === true });
      }
      return res;
    },
    snapshot: async (
      kinds?: readonly GrowthTaskKind[],
      opts?: { readonly force?: boolean },
    ): Promise<Result<GrowthSnapshot>> => {
      if (!this.#live && this.#starting) await this.#starting;
      const list = kinds && kinds.length > 0 ? kinds : this.#defaultGrowthTasks();
      const meta = opts?.force ? { force: true } : undefined;
      const epoch = this.#epoch;
      const [authorRes, claims, checks] = await Promise.all([
        this.studio.getProfile(),
        this.growth.claimedTasks(),
        Promise.all(
          list.map(async (kind): Promise<GrowthTaskState> => {
            const r = await this.#checkGrowthTask(kind, meta);
            if (!r.ok) return { kind, available: false, completed: false, verifiable: 'client' };
            return {
              kind,
              available: r.value.available ?? true,
              completed: r.value.completed,
              verifiable: r.value.verifiable,
              ...(r.value.meta ? { meta: r.value.meta } : {}),
            };
          }),
        ),
      ]);
      if (epoch !== this.#epoch) return fail('session.changed');
      return ok({
        tasks: claims.ok ? checks.map((task) => ({ ...task, claimed: claims.value.includes(task.kind) })) : checks,
        author: authorRes.ok ? authorRes.value : null,
        updatedAt: Date.now(),
      });
    },
  };
  async #fallbackTriggerGrowthTask(
    kind: GrowthTaskKind,
    meta?: Readonly<Record<string, Json>>,
  ): Promise<Result<GrowthTaskTrigger>> {
    if (kind === 'follow_author' || kind === 'community_post') {
      const r = await this.community.openEntry('group', { placement: 'title' });
      return r.ok ? ok({ triggered: true, completed: kind === 'community_post' }) : r;
    }
    if (kind === 'revisit') {
      const r = await this.revisit.open();
      if (!r.ok) return r;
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
      const targetId =
        typeof meta?.gameId === 'string' ? meta.gameId : this.#studioGames().find((g) => !g.current && g.canOpen)?.id;
      if (!targetId) return fail('platform.not_wired', 'No sibling game available');
      const r = await this.studio.openGame(targetId, { campaign: 'growth_gift' });
      return r.ok ? ok({ triggered: true, completed: true, meta: { gameId: targetId } }) : r;
    }
    return fail('platform.not_wired', kind);
  }
  readonly analytics = {
    track: (name: string, props?: AnalyticsEvent['props']) => this.#invoke('analytics.track', { name, props }),
    flush: () => this.#invoke('analytics.flush'),
  };
  readonly loading = { ready: () => this.#invoke('loading.ready') };
  readonly gameplay = { active: (active: boolean) => this.#invoke('gameplay.active', active) };
}
export const createRhiHub = (driver: Driver, options?: HubOptions) => new RhiHub(driver, options);
