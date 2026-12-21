import {
  embeddedHints,
  type BoardQuery,
  type Connection,
  type Operation,
  type ViewHandle,
  type ViewportMetrics,
  type ShareLink,
  type ScoreExtra,
  type CommunityActions,
  type Driver,
  type DriverContext,
  type Handlers,
  type Identity,
  type MaybePromise,
  type NativeHotspotKind,
  type NativeHotspotRect,
  type NativeHotspotSpec,
  type PlayerProfile,
  type UiHints,
} from '../contract.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { autoPromptPrivacy } from '../internal/privacy.js';
import { emptyViewport } from '../internal/runtime-state.js';
import { createRegionalAnalytics, type RegionalAnalyticsOptions } from '../analytics.js';
import { inviteQuery, album, inviteFromLaunch, launchParamsFrom } from './share.js';
import { appendQueryToPath } from '../internal/studio.js';
import { fail, mapError, ok, type Result } from '../result.js';
import { normalizeMinigameCapsuleBottom, normalizeMinigameSafeArea } from '../viewport.js';

export interface LaunchInfo {
  scene?: string | number;
  query?: Record<string, string>;
  shareTicket?: string;
  [key: string]: unknown;
}
export interface BannerLayoutInfo {
  readonly visible: boolean;
  readonly placement?: string;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly win: ViewportMetrics;
}
export type BannerStyleResolver = (info: {
  readonly placement?: string;
  readonly width: number;
  readonly height: number;
  readonly win: ViewportMetrics;
}) => Record<string, number> | undefined;
export interface PrivacyContractFallback {
  readonly title?: string;
  readonly content?: string;
  readonly confirmText?: string;
}
export interface MiniOptions {
  readonly namespace?: object;
  readonly uiHints?: Partial<UiHints>;
  readonly adUnits?: Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
  readonly rewardedPlacements?: Readonly<Record<string, string>>;
  readonly bannerStyle?: Record<string, number> | BannerStyleResolver;
  readonly onBannerLayout?: (info: BannerLayoutInfo) => void;
  readonly button?: { text?: string; anchor?: 'center' | 'bottom'; style?: Record<string, string | number> };
  /** Localized in-app summary when WeChat or Douyin cannot open the native privacy contract. */
  readonly privacyContract?: PrivacyContractFallback | (() => PrivacyContractFallback);
  readonly analyticsEndpoint?: RegionalAnalyticsOptions['endpoints'];
  readonly analyticsHeaders?: RegionalAnalyticsOptions['headers'];
  readonly encodeAnalytics?: RegionalAnalyticsOptions['encode'];
  readonly passiveShare?: () => ShareLink & { imageUrl?: string; timelineImageUrl?: string };
  readonly inviteParam?: string;
  /** Optional host-captured latest launch/show info (prevents missing early onShow events before hub.init()). */
  readonly latestLaunch?: () => LaunchInfo | undefined;
  readonly recordDurationSeconds?: number;
  readonly resolveLogin?: (response: Readonly<Record<string, unknown>>) => MaybePromise<Identity>;
  /** Game-localized strings for the matching open-data subdomain. */
  readonly openDataLabels?: () => Readonly<Record<string, string>>;
  /** Preserve the field names and value format of already-published open-data scores. */
  readonly openDataScores?: (
    board: string,
    score: number,
    extra?: ScoreExtra,
  ) => readonly { key: string; value: string; order?: number }[];
  /** Optional physical-pixel scale resolver for crisp 1:1 shared-canvas open-data rendering. */
  readonly openDataScale?: (
    target: object,
    area: { x: number; y: number; w: number; h: number },
  ) => { readonly scale: number; readonly ox?: number; readonly oy?: number } | null | undefined;
  /** Implement using the game's open-data subdomain and its canvas protocol. */
  readonly openDataView?: (
    context: object,
    view: BoardQuery | 'friends',
    meta?: { readonly shareTicket?: string },
  ) => MaybePromise<Result<void | ViewHandle>>;
}
type Method = (...args: unknown[]) => unknown;
export const miniErrors = {
  '1004': 'ad.no_fill',
  '21112': 'platform.not_wired',
  '21500': 'platform.not_granted',
  '21105': 'platform.error',
  '21101': 'user.guest',
  '10601': 'user.guest',
  '1005': 'platform.not_granted',
  '1006': 'platform.not_granted',
  '1007': 'platform.not_granted',
  '1008': 'platform.not_granted',
} as const;

/** Access vendor methods with their receiver. Register cleanup for every callback subscription. */
export class MiniRuntime {
  launch: LaunchInfo;
  readonly cold: LaunchInfo;
  identity: Identity = { signedIn: false, playerId: null };
  metrics: ViewportMetrics = emptyViewport;
  beforeLogin?: () => Promise<Result<void>>;
  loginSuccess?: (reply: Record<string, unknown>) => boolean;
  #loggingIn?: Promise<Result<void>>;
  constructor(
    readonly ns: object,
    readonly ctx: DriverContext,
    readonly options: MiniOptions,
  ) {
    this.cold = this.launch = this.read<LaunchInfo>('getLaunchOptionsSync') ?? {};
    const locale = () => {
      const base = this.read<{ language?: string; host?: { language?: string } }>('getAppBaseInfo');
      ctx.setLocale(
        base?.language || base?.host?.language || this.read<{ language?: string }>('getSystemInfoSync')?.language,
      );
    };
    locale();
    this.updateViewport();
    this.on('Show', (info: LaunchInfo = {}) => {
      this.launch = info;
      locale();
      this.updateViewport();
      ctx.setVisibility(true);
      ctx.setFocus(true);
      ctx.changed();
    });
    this.on('Hide', () => {
      ctx.setVisibility(false);
      ctx.setFocus(false);
    });
    this.on(
      'WindowResize',
      (event?: {
        windowWidth?: number;
        windowHeight?: number;
        size?: { windowWidth?: number; windowHeight?: number };
      }) => this.updateViewport(event?.size ?? event),
    );
    this.on('DeviceOrientationChange', () => this.updateViewport());
    this.on('AudioInterruptionBegin', () => ctx.audioInterruption('begin'));
    this.on('AudioInterruptionEnd', () => ctx.audioInterruption('end'));
    this.on('LanguageChange', (event: { language?: string }) =>
      event?.language ? ctx.setLocale(event.language) : locale(),
    );
    if (this.has('showShareMenu')) {
      const shareMenuArgs = this.has('onShareTimeline')
        ? { withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] }
        : { withShareTicket: true };
      void this.call('showShareMenu', shareMenuArgs);
    }
    this.on('ShareAppMessage', () => {
      const { title, text, inviteCode, imageUrl } = options.passiveShare?.() ?? {};
      return { title: title ?? text, imageUrl, query: inviteQuery(inviteCode, options.inviteParam) };
    });
  }
  read<T>(name: string): T | undefined {
    try {
      return this.has(name) ? this.invoke<T>(name) : undefined;
    } catch {
      return undefined;
    }
  }
  currentLaunch(): LaunchInfo {
    const ext = this.options.latestLaunch?.();
    return ext && Object.keys(ext).length > 0 ? { ...this.launch, ...ext } : this.launch;
  }
  updateViewport(resize?: { windowWidth?: number; windowHeight?: number }) {
    type Info = {
      windowWidth: number;
      windowHeight: number;
      pixelRatio?: number;
      safeArea?: { top: number; left: number; bottom: number; right: number };
    };
    const windowInfo = this.read<Info>('getWindowInfo');
    const info = windowInfo?.windowWidth ? windowInfo : this.read<Info>('getSystemInfoSync');
    const width = resize?.windowWidth ?? info?.windowWidth,
      height = resize?.windowHeight ?? info?.windowHeight;
    if (!width || !height) return;
    const safe = info?.safeArea;
    const dpr = info?.pixelRatio || 1;
    const capsule = this.read<{ top?: number; bottom?: number; left?: number; right?: number; width?: number; height?: number }>(
      'getMenuButtonBoundingClientRect',
    );
    const normSafe = normalizeMinigameSafeArea(safe, width, height, dpr);
    const capsuleBottom = normalizeMinigameCapsuleBottom(capsule, width, height, dpr, normSafe.top);
    this.metrics = {
      width,
      height,
      dpr,
      insets: {
        top: Math.max(normSafe.top, capsuleBottom),
        bottom: normSafe.bottom,
        left: normSafe.left,
        right: normSafe.right,
      },
    };
    this.ctx.setViewport(this.metrics);
  }
  on<A extends unknown[]>(event: string, callback: (...args: A) => unknown) {
    if (!this.has('on' + event)) return () => {};
    let active = true;
    const listener = (...args: A) => (active && !this.ctx.signal.aborted ? callback(...args) : undefined);
    const off = () => {
      if (!active) return;
      active = false;
      this.ctx.signal.removeEventListener('abort', off);
      if (this.has('off' + event)) this.invoke('off' + event, listener);
    };
    this.invoke('on' + event, listener);
    this.ctx.onCleanup(off);
    return off;
  }
  has(name: string): boolean {
    return typeof Reflect.get(this.ns, name) === 'function';
  }
  invoke<T>(name: string, ...args: unknown[]): T {
    const method = Reflect.get(this.ns, name) as Method | undefined;
    if (typeof method !== 'function') throw new Error('platform.not_wired');
    return method.apply(this.ns, args) as T;
  }
  call<T = Record<string, unknown>>(name: string, args: object = {}): Promise<Result<T>> {
    if (!this.has(name)) return Promise.resolve(fail('platform.not_wired', name));
    return this.wait<T>((done, reject) =>
      this.invoke(name, { ...args, success: (value: T) => done(ok(value)), fail: reject }),
    );
  }
  wait<T>(start: (done: (r: Result<T>) => void, reject: (e: unknown) => void) => void): Promise<Result<T>> {
    const signal = this.ctx.signal;
    if (signal.aborted) return Promise.resolve(fail('session.disposed'));
    return new Promise((resolve) => {
      const abort = () => done(fail('session.disposed'));
      const done = (r: Result<T>) => {
        signal.removeEventListener('abort', abort);
        resolve(r);
      };
      const reject = (e: unknown) => done(mapError(e, miniErrors));
      signal.addEventListener('abort', abort, { once: true });
      try {
        start(done, reject);
      } catch (e) {
        reject(e);
      }
    });
  }
  login(): Promise<Result<void>> {
    if (this.identity.signedIn) return Promise.resolve(ok(undefined));
    return (this.#loggingIn ??= this.#login()
      .catch(mapError)
      .finally(() => {
        this.#loggingIn = undefined;
      }));
  }
  async #login(): Promise<Result<void>> {
    if (!this.has('login')) return fail('platform.not_wired', 'Missing login');
    if (this.beforeLogin) {
      const ready = await this.beforeLogin();
      if (!ready.ok) return ready;
    }
    const r = await this.call('login', { force: false });
    if (!r.ok) return r;
    const signedIn =
      this.loginSuccess?.(r.value) ?? (r.value.isLogin !== false && (!!r.value.code || r.value.isLogin === true));
    // A profile gesture can finish while the deferred, code-only login is still in flight.
    const identity = (await this.options.resolveLogin?.(r.value)) ?? {
      signedIn,
      playerId: null,
      ...(signedIn && this.identity.profile && { profile: this.identity.profile }),
    };
    if (this.ctx.signal.aborted) return fail('session.disposed');
    this.setIdentity(identity);
    return identity.signedIn ? ok(undefined) : fail('user.guest');
  }
  setIdentity(identity: Identity) {
    this.identity = identity;
    this.ctx.setSession(identity);
  }
}
interface Button {
  onTap(cb: (info: UserInfoReply) => void): void;
  offTap?(cb: (info: UserInfoReply) => void): void;
  destroy(): void;
  show?(): void;
  hide?(): void;
}
interface UserInfoReply {
  userInfo?: { nickName?: string; avatarUrl?: string };
  errMsg?: string;
}
export interface NativeButtonBehavior {
  /** Hide immediately on tap and defer destroy() until Hide / timeout / disposal so native page routing is not aborted. */
  readonly deferDestroyMs?: number;
}

const activeButton = new WeakMap<MiniRuntime, () => void>();
export function nativeButton(
  rt: MiniRuntime,
  method: string,
  extra: object = {},
  behavior: NativeButtonBehavior = {},
): Promise<Result<UserInfoReply>> {
  activeButton.get(rt)?.();
  return rt.wait((done) => {
    const custom = rt.options.button?.style;
    const anchor = rt.options.button?.anchor ?? 'center';
    const rawWidth = Number(custom?.width ?? 160);
    const width =
      anchor === 'bottom' && rt.metrics.width > 0
        ? Math.min(rawWidth, Math.max(120, Math.floor(rt.metrics.width - 32)))
        : rawWidth;
    const height = Number(custom?.height ?? 44);
    const left = Number(
      custom?.left ?? Math.max(0, anchor === 'bottom' ? Math.round((rt.metrics.width - width) / 2) : (rt.metrics.width - width) / 2),
    );
    const defaultTop =
      anchor === 'bottom'
        ? Math.max(
            Math.round((rt.metrics.insets.top || 0) + 12),
            Math.round(rt.metrics.height - (rt.metrics.insets.bottom || 0) - height - 20),
          )
        : Math.max(0, (rt.metrics.height - height) / 2);
    const top = Number(custom?.top ?? defaultTop);
    const button = rt.invoke<Button>(method, {
      type: 'text',
      text: rt.options.button?.text ?? 'Continue',
      style: { ...custom, width, height, left, top },
      ...extra,
    });
    let closed = false;
    let destroyed = false;
    const destroyOnce = () => {
      if (destroyed) return;
      destroyed = true;
      try {
        button.destroy();
      } catch {
        // Ignore destruction errors after host page transitions reclaim native overlays.
      }
    };
    const finish = (result: Result<UserInfoReply>) => {
      if (closed) return;
      closed = true;
      activeButton.delete(rt);
      rt.ctx.signal.removeEventListener('abort', cancel);
      offHide();
      offTouch();
      const deferMs = result.ok ? (behavior.deferDestroyMs ?? 0) : 0;
      if (deferMs > 0) {
        try {
          button.offTap?.(tap);
        } catch {
          // Ignore unbind errors on already-transitioning buttons.
        }
        try {
          button.hide?.();
        } catch {
          // Ignore hosts that omit hide().
        }
        let timer: ReturnType<typeof setTimeout> | null = null;
        let offAfterHide: () => void = () => {};
        const cleanup = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          offAfterHide();
          rt.ctx.signal.removeEventListener('abort', cleanup);
          destroyOnce();
        };
        offAfterHide = rt.on('Hide', cleanup);
        rt.ctx.onCleanup(cleanup);
        timer = setTimeout(cleanup, deferMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        done(result);
        return;
      }
      try {
        try {
          button.offTap?.(tap);
        } finally {
          if (!destroyed) {
            destroyed = true;
            button.destroy();
          }
        }
        done(result);
      } catch (err) {
        done(mapError(err));
      }
    };
    const cancel = () => finish(fail('user.cancel'));
    const tap = (info: UserInfoReply) => finish(ok(info));
    const offHide = rt.on('Hide', cancel);
    const offTouch = rt.on('TouchStart', (e: { touches?: { clientX: number; clientY: number }[] }) => {
      const p = e.touches?.[0];
      if (p && (p.clientX < left || p.clientX > left + width || p.clientY < top || p.clientY > top + height))
        cancel();
    });
    activeButton.set(rt, cancel);
    rt.ctx.onCleanup(cancel);
    try {
      button.onTap(tap);
      if (!closed) button.show?.();
    } catch (err) {
      finish(mapError(err));
    }
  });
}

const profileDeclinePattern = /(?:auth|user)[\s:_-]*den(?:y|ied)|cancel|refus|拒绝/i;

function finishProfile(rt: MiniRuntime, reply?: UserInfoReply): Result<PlayerProfile> {
  if (!reply?.userInfo?.nickName) {
    if (profileDeclinePattern.test(reply?.errMsg ?? '')) return fail('user.cancel', reply?.errMsg);
    try {
      console.warn('[rhi:minigame] profile authorization unavailable:', reply?.errMsg ?? 'missing userInfo');
    } catch {
      // Ignore runtimes without a writable console.
    }
    return fail('platform.not_granted', reply?.errMsg);
  }
  const profile: PlayerProfile = {
    nickname: reply.userInfo.nickName,
    avatarUrl: reply.userInfo.avatarUrl || null,
  };
  rt.setIdentity({ ...rt.identity, profile });
  return ok(profile);
}

async function authorizedUserInfo(
  rt: MiniRuntime,
  opts: object,
  current?: () => boolean,
): Promise<UserInfoReply | undefined> {
  const setting = await rt.call<{ authSetting?: Record<string, boolean> }>('getSetting');
  if (!setting.ok || setting.value?.authSetting?.['scope.userInfo'] !== true || (current && !current())) return;
  const info = await rt.call<UserInfoReply>('getUserInfo', opts);
  if (info.ok && info.value?.userInfo?.nickName) return info.value;
}

export function profileHandler(
  rt: MiniRuntime,
  button: boolean,
  method = button ? 'createUserInfoButton' : 'getUserInfo',
  args: object = {},
): Handlers {
  if (!rt.has(method)) return {};
  return {
    async profile() {
      const opts = { withCredentials: false, ...args };
      if (button) {
        if (rt.has('requirePrivacyAuthorize')) {
          const privacy = autoPromptPrivacy(rt.ctx, 'personal');
          const priv = await (privacy ? privacy.request() : rt.call('requirePrivacyAuthorize'));
          if (!priv.ok) {
            const denied =
              priv.code === 'user.cancel' ||
              priv.code === 'platform.not_granted' ||
              /deny|denied|disagree|not authorized|refus|拒绝/i.test(priv.detail ?? '');
            return denied ? { ...priv, code: 'user.denied_privacy' } : priv;
          }
        }
        if (rt.has('getSetting') && rt.has('getUserInfo')) {
          const info = await authorizedUserInfo(rt, opts);
          if (info) return finishProfile(rt, info);
        }
      }
      const r = await (button ? nativeButton(rt, method, opts) : rt.call<UserInfoReply>(method, opts));
      return r.ok ? finishProfile(rt, r.value) : r;
    },
  };
}

const hotspotMethods = {
  gameClub: 'createGameClubButton',
  feedback: 'createFeedbackButton',
  profile: 'createUserInfoButton',
} as const;

function createHotspotButton(rt: MiniRuntime, kind: NativeHotspotKind, bounds: NativeHotspotRect): Button {
  return rt.invoke<Button>(hotspotMethods[kind], {
    type: 'text',
    text: '',
    ...(kind === 'gameClub' && { icon: 'green' }),
    ...(kind === 'profile' && { withCredentials: false }),
    style: {
      ...bounds,
      backgroundColor: '',
      borderColor: '',
      borderWidth: 0,
      borderRadius: 0,
      color: '#00000000',
      fontSize: 1,
      lineHeight: bounds.height,
      textAlign: 'center',
    },
  });
}

interface HotspotButton {
  readonly button: Button;
  readonly rect: NativeHotspotRect;
  readonly tap: (reply: UserInfoReply) => void;
  /** A new target on each show prevents late permission replies reaching another screen. */
  target?: { onTrigger?: NativeHotspotSpec['onTrigger'] };
}

async function tapHotspot(rt: MiniRuntime, kind: NativeHotspotKind, entry: HotspotButton, reply?: UserInfoReply) {
  const target = entry.target;
  if (!target || rt.ctx.signal.aborted) return;
  // Destroying either navigation button here can cancel the native page transition.
  if (kind !== 'profile') return target.onTrigger?.(ok({ action: kind }));

  const consent = rt.ctx.privacy;
  const gated = consent && consent.policy.gatedScopes.includes('personal');
  const errMsg = reply?.errMsg ?? '';
  if (
    !reply?.userInfo?.nickName &&
    rt.has('requirePrivacyAuthorize') &&
    !profileDeclinePattern.test(errMsg) &&
    !/not declared|\b112\b/i.test(errMsg) &&
    (/privacy|104|not authorized/i.test(errMsg) || (gated && consent.status !== 'granted'))
  ) {
    const privacy = autoPromptPrivacy(rt.ctx, 'personal');
    const priv = await (privacy ? privacy.request() : rt.call('requirePrivacyAuthorize'));
    if (entry.target !== target || rt.ctx.signal.aborted) return;
    if (!priv.ok) return target.onTrigger?.(fail('user.denied_privacy', priv.detail));
    const info =
      rt.has('getSetting') && rt.has('getUserInfo')
        ? await authorizedUserInfo(rt, { withCredentials: false }, () => entry.target === target)
        : undefined;
    if (entry.target !== target || rt.ctx.signal.aborted) return;
    if (!info) return target.onTrigger?.(fail('platform.not_granted', 'privacy_granted_retry_profile'));
    reply = info;
  }
  const result = finishProfile(rt, reply);
  if (result.ok && gated && consent.status !== 'granted') consent.restore('granted');
  if (entry.target === target && !rt.ctx.signal.aborted) target.onTrigger?.(result);
}

/** Manage one transparent overlay per supported kind, independent of the temporary nativeButton prompt. */
export function createNativeHotspots(rt: MiniRuntime, kinds: readonly NativeHotspotKind[]) {
  const supportedNativeHotspots = Object.freeze(kinds.filter((kind) => rt.has(hotspotMethods[kind])));
  const buttons = new Map<NativeHotspotKind, HotspotButton>();
  let generation = 0;
  const destroy = (kind: NativeHotspotKind, entry: HotspotButton) => {
    buttons.delete(kind);
    entry.target = undefined;
    try {
      entry.button.offTap?.(entry.tap);
    } catch {
      // Always release the overlay even if the host already removed the listener.
    }
    try {
      entry.button.destroy();
    } catch {
      // The native page may already have reclaimed it.
    }
  };
  const hide = (kind: NativeHotspotKind, entry: HotspotButton, navigating = false) => {
    const target = entry.target;
    if (!target) return;
    entry.target = undefined;
    if (entry.button.hide) {
      try {
        entry.button.hide();
        return;
      } catch {
        // A page switch must not leave an invisible touch interceptor behind.
      }
    }
    if (navigating && kind !== 'profile') entry.target = target;
    else destroy(kind, entry);
  };
  const sync = (kind: NativeHotspotKind, spot?: NativeHotspotSpec) => {
    const entry = buttons.get(kind);
    const rect = spot?.rect;
    if (
      !rect ||
      !Number.isFinite(rect.left) || !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) || !Number.isFinite(rect.height) ||
      rect.width <= 0 || rect.height <= 0
    ) {
      if (entry) hide(kind, entry);
      return;
    }
    const left = Math.round(rect.left);
    const top = Math.round(rect.top);
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    // Use the same pixel bounds for visibility and reuse, including at the window edges.
    if (
      left + width <= 0 || top + height <= 0 ||
      (rt.metrics.width > 0 && left >= rt.metrics.width) ||
      (rt.metrics.height > 0 && top >= rt.metrics.height)
    ) {
      if (entry) hide(kind, entry);
      return;
    }
    if (entry) {
      const old = entry.rect;
      if (old.left === left && old.top === top && old.width === width && old.height === height) {
        if (entry.target) {
          entry.target.onTrigger = spot.onTrigger;
          return;
        }
        if (entry.button.show) {
          entry.target = { onTrigger: spot.onTrigger };
          try {
            entry.button.show();
            return;
          } catch {
            // Recreate an overlay invalidated by the host while hidden.
          }
        }
      }
      // Some WeChat clients ignore changes to an existing button's style.
      destroy(kind, entry);
    }
    const bounds = { left, top, width, height };
    try {
      const button = createHotspotButton(rt, kind, bounds);
      const created: HotspotButton = {
        button,
        rect: bounds,
        target: { onTrigger: spot.onTrigger },
        tap: (reply) => tapHotspot(rt, kind, created, reply).catch((error) => globalThis.reportError?.(error)),
      };
      buttons.set(kind, created);
      if (rt.ctx.signal.aborted) return destroy(kind, created);
      button.onTap(created.tap);
      if (created.target) button.show?.();
    } catch (error) {
      const failed = buttons.get(kind);
      if (failed) destroy(kind, failed);
      spot.onTrigger?.(mapError(error));
    }
  };
  if (supportedNativeHotspots.length) {
    rt.on('Hide', () => {
      generation++;
      for (const [kind, entry] of buttons) hide(kind, entry, true);
    });
    rt.ctx.onCleanup(() => {
      for (const [kind, entry] of buttons) destroy(kind, entry);
    });
  }
  return {
    supportedNativeHotspots,
    syncNativeHotspots(spots: readonly NativeHotspotSpec[]) {
      const current = ++generation;
      for (const kind of supportedNativeHotspots) {
        // A synchronous native callback can clear the screen or dispose the hub mid-sync.
        if (current !== generation || rt.ctx.signal.aborted) return;
        let spot: NativeHotspotSpec | undefined;
        for (const candidate of spots) {
          if (candidate.kind === kind) {
            spot = candidate;
            break;
          }
        }
        sync(kind, spot);
      }
    },
  };
}

export function miniDriver(
  id: string,
  namespace: string,
  options: MiniOptions,
  bind: (rt: MiniRuntime) => {
    handlers: Handlers;
    community?: CommunityActions;
    nativeHotspots?: ReturnType<typeof createNativeHotspots>;
    resolveCommunity?: Connection['resolveCommunity'];
    studio?: Connection['studio'];
    describe?: Connection['describe'];
    gated?: readonly Operation[];
  },
  { privacyPolicy, ...hints }: Partial<UiHints> & Pick<Driver, 'privacyPolicy'> = {},
): Driver {
  const host = options.namespace ?? Reflect.get(globalThis, namespace);
  const nativePrivacy = host && typeof Reflect.get(host, 'requirePrivacyAuthorize') === 'function';
  const uiHints = {
    ...embeddedHints,
    ...(privacyPolicy?.mode && { privacy: privacyPolicy.mode }),
    ...hints,
    ...options.uiHints,
    // A shared host shim may expose this method even on a driver with its own policy.
    ...(nativePrivacy && { privacy: privacyPolicy?.mode ?? ('platform' as const) }),
  };
  return {
    id,
    privacyPolicy: privacyPolicy && { ...privacyPolicy, mode: uiHints.privacy },
    uiHints,
    async connect(ctx) {
      const ns = options.namespace ?? Reflect.get(globalThis, namespace);
      if (!ns) throw new Error('platform.not_wired');
      const rt = new MiniRuntime(ns, ctx, options);
      const { handlers, community = {}, nativeHotspots, resolveCommunity, studio, describe, gated = [] } = bind(rt);
      if (rt.has('requirePrivacyAuthorize'))
        handlers['compliance.privacy'] ??= async () => {
          const r = await completed(rt.call('requirePrivacyAuthorize'));
          return !r.ok &&
            (r.code === 'user.cancel' ||
              r.code === 'platform.not_granted' ||
              /disagree|denied/i.test(r.detail ?? ''))
            ? { ...r, code: 'user.denied_privacy' }
            : r;
        };
      // Protected operations still enter the existing login flight on demand.
      if (rt.has('login')) {
        if (ctx.privacy) ctx.privacy.whenAccountProbeAllowed(() => void rt.login());
        else if (privacyPolicy?.allowAccountProbeBeforeConsent !== false) void rt.login();
      }
      const sync = rt.has('getStorageSync') && rt.has('setStorageSync');
      const marker = '\u001erhi:';
      Object.assign(
        handlers,
        localHandlers(
          sync
            ? {
                get: (key) => {
                  const raw = rt.invoke<unknown>('getStorageSync', key);
                  if (raw == null || raw === '') return null;
                  if (typeof raw !== 'string') throw new Error('input.invalid');
                  return raw.startsWith(marker) ? raw.slice(marker.length) : raw;
                },
                set: (key, value) =>
                  rt.invoke('setStorageSync', key, !value || value.startsWith(marker) ? marker + value : value),
                remove: rt.has('removeStorageSync') ? (key) => rt.invoke('removeStorageSync', key) : undefined,
              }
            : memoryStorage(),
        ),
        album(rt),
      );
      if (rt.has('setDeviceOrientation'))
        handlers['orientation.request'] = (direction) =>
          completed(rt.call('setDeviceOrientation', { value: direction }));
      if (rt.has('setClipboardData'))
        community.copyUrl = (l) => completed(rt.call('setClipboardData', { data: l.url }));
      if (rt.has('previewImage'))
        community.showQr = (l) =>
          l.qrImage
            ? completed(rt.call('previewImage', { urls: [l.qrImage] }))
            : fail('input.invalid', 'Missing QR image');
      handlers['share.invite'] ??= () =>
        ok(inviteFromLaunch(rt.currentLaunch().query, options.inviteParam) ?? inviteFromLaunch(rt.cold.query, options.inviteParam));
      handlers['share.launchParams'] ??= () =>
        ok(launchParamsFrom({ ...(rt.cold.query ?? {}), ...(rt.currentLaunch().query ?? {}) }));
      if (!handlers['studio.openGame'] && rt.has('navigateToMiniProgram')) {
        handlers['studio.openGame'] = async (req) => {
          const appId = req.target.appId?.trim();
          if (!appId) return fail('input.invalid', 'Missing mini-program appId');
          const path = req.target.path
            ? appendQueryToPath(req.target.path, undefined, options.inviteParam ?? 'inv', req.query)
            : undefined;
          const extraData = {
            ...(req.target.extraData ?? {}),
            ...(req.fromGameId ? { fromGame: req.fromGameId } : {}),
            ...(req.campaign ? { campaign: req.campaign } : {}),
          };
          const r = await rt.call('navigateToMiniProgram', {
            appId,
            ...(path ? { path } : {}),
            ...(Object.keys(extraData).length > 0 ? { extraData } : {}),
          });
          return r.ok ? ok({ gameId: req.gameId, method: 'nativeMiniProgram' as const }) : r;
        };
      }
      if (options.analyticsEndpoint && rt.has('request')) {
        const transport = createRegionalAnalytics({
          endpoints: options.analyticsEndpoint,
          headers: options.analyticsHeaders,
          encode: options.encodeAnalytics,
          send: async ({ url, headers, data }) => {
            const r = await rt.call<{ statusCode: number; data?: { cache?: string } }>('request', {
              url,
              method: 'POST',
              header: headers,
              data,
            });
            if (!r.ok) throw r;
            return { status: r.value.statusCode, cache: r.value.data?.cache };
          },
        });
        handlers['analytics.track'] = (event) => transport(event, ctx.region);
      }
      return {
        handlers,
        community,
        ...nativeHotspots,
        resolveCommunity,
        studio: studio ?? {
          platformKeys: [id],
          catalogMode: 'bundled-only',
          allowRemoteCatalog: false,
        },
        storageKind: sync ? 'local' : 'memory',
        prepare: (feature) => {
          if (!gated.includes(feature)) return;
          // Hosts that require login before reading a profile can prompt on this gesture.
          if (feature === 'profile' && handlers['compliance.privacy']) {
            const privacy = autoPromptPrivacy(ctx, 'personal');
            if (privacy && (privacy.status !== 'granted' || !rt.identity.signedIn))
              return privacy.request().then((result) => (result.ok ? rt.login() : result));
          }
          return rt.identity.signedIn ? undefined : rt.login();
        },
        describe: (f, q) =>
          describe?.(f, q) ??
          (f === 'profile' && handlers.profile && !rt.identity.profile ? { state: 'need_consent' } : undefined),
      };
    },
  };
}
export async function completed<T>(pending: Promise<Result<T>>): Promise<Result<void>> {
  const r = await pending;
  return r.ok ? ok(undefined) : r;
}
