import {
  embeddedHints,
  type BoardQuery,
  type CommunityActions,
  type Driver,
  type DriverContext,
  type Handlers,
  type Identity,
  type MaybePromise,
  type PlayerProfile,
  type UiHints,
} from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';

export interface LaunchInfo {
  scene?: string | number;
  query?: Record<string, string>;
  [key: string]: unknown;
}
export interface MiniOptions {
  readonly namespace?: object;
  readonly uiHints?: Partial<UiHints>;
  readonly adUnits?: Partial<Record<'rewarded' | 'interstitial' | 'banner', string>>;
  readonly bannerStyle?: Record<string, number>;
  readonly button?: { text?: string; style?: Record<string, string | number> };
  readonly analyticsEndpoint?: string;
  readonly resolveLogin?: (response: Readonly<Record<string, unknown>>) => MaybePromise<Identity>;
  /** Implement using the game's open-data subdomain and its canvas protocol. */
  readonly openDataView?: (context: object, view: BoardQuery | 'friends') => MaybePromise<Result<void>>;
}
type Method = (...args: unknown[]) => unknown;
export const miniErrors = {
  '1004': 'ad.no_fill',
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
  constructor(
    readonly ns: object,
    readonly ctx: DriverContext,
    readonly options: MiniOptions,
  ) {
    this.cold = this.launch = this.has('getLaunchOptionsSync') ? this.invoke<LaunchInfo>('getLaunchOptionsSync') : {};
    const locale = () => {
      const base = this.has('getAppBaseInfo')
        ? this.invoke<{ language?: string; host?: { language?: string } }>('getAppBaseInfo')
        : undefined;
      ctx.setLocale(
        base?.language ||
          base?.host?.language ||
          (this.has('getSystemInfoSync')
            ? this.invoke<{ language?: string }>('getSystemInfoSync').language
            : undefined),
      );
    };
    locale();
    if (this.has('onShow')) {
      const show = (info: LaunchInfo) => {
        if (!ctx.signal.aborted) {
          this.launch = info;
          locale();
        }
      };
      this.invoke('onShow', show);
      ctx.onCleanup(() => {
        if (this.has('offShow')) this.invoke('offShow', show);
      });
    }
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
  async login() {
    if (!this.has('login')) return;
    const r = await this.call('login', { force: false });
    if (r.ok) {
      this.setIdentity(
        (await this.options.resolveLogin?.(r.value)) ?? {
          signedIn: r.value.isLogin !== false && (!!r.value.code || r.value.isLogin === true),
          playerId: null,
        },
      );
    }
  }
  setIdentity(identity: Identity) {
    this.identity = identity;
    this.ctx.setSession(identity);
  }
}
interface Button {
  onTap(cb: (info: UserInfoReply) => void): void;
  destroy(): void;
  show?(): void;
}
interface UserInfoReply {
  userInfo?: { nickName?: string; avatarUrl?: string };
  errMsg?: string;
}

export function nativeButton(rt: MiniRuntime, method: string, extra: object = {}): Promise<Result<UserInfoReply>> {
  return rt.wait((done) => {
    const button = rt.invoke<Button>(method, {
      type: 'text',
      text: rt.options.button?.text ?? 'Continue',
      style: rt.options.button?.style ?? { left: 20, top: 40, width: 160, height: 44 },
      ...extra,
    });
    const cleanup = () => button.destroy();
    rt.ctx.signal.addEventListener('abort', cleanup, { once: true });
    button.onTap((info) => {
      rt.ctx.signal.removeEventListener('abort', cleanup);
      cleanup();
      done(ok(info));
    });
    button.show?.();
  });
}
export function profileHandler(rt: MiniRuntime, button: boolean): Handlers {
  const method = button ? 'createUserInfoButton' : 'getUserInfo';
  if (!rt.has(method)) return {};
  return {
    async profile() {
      const opts = { withCredentials: false };
      const r = button ? await nativeButton(rt, method, opts) : await rt.call<UserInfoReply>(method, opts);
      if (!r.ok) return r;
      if (!r.value?.userInfo?.nickName) return fail('platform.not_granted', r.value?.errMsg);
      const profile: PlayerProfile = {
        nickname: r.value.userInfo.nickName,
        avatarUrl: r.value.userInfo.avatarUrl || null,
      };
      rt.setIdentity({ ...rt.identity, profile });
      return ok(profile);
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
  },
  hints: Partial<UiHints> = {},
): Driver {
  return {
    id,
    uiHints: { ...embeddedHints, ...hints, ...options.uiHints },
    async connect(ctx) {
      const ns = options.namespace ?? Reflect.get(globalThis, namespace);
      if (!ns) throw new Error('platform.not_wired');
      const rt = new MiniRuntime(ns, ctx, options);
      await rt.login();
      if (ctx.signal.aborted) throw new Error('platform.bridge_disposed');
      const { handlers, community = {} } = bind(rt);
      if (rt.has('setClipboardData'))
        community.copyUrl = (l) => completed(rt.call('setClipboardData', { data: l.url }));
      if (rt.has('previewImage'))
        community.showQr = (l) =>
          l.qrImage
            ? completed(rt.call('previewImage', { urls: [l.qrImage] }))
            : fail('input.invalid', 'Missing QR image');
      handlers['share.invite'] ??= () => ok(rt.cold.query?.inv || null);
      if (options.analyticsEndpoint && rt.has('request'))
        handlers['analytics.track'] = async (event) => {
          const r = await rt.call<{ statusCode: number }>('request', {
            url: options.analyticsEndpoint,
            method: 'POST',
            data: event,
          });
          if (!r.ok) return r;
          return r.value.statusCode >= 200 && r.value.statusCode < 300
            ? ok('delivered')
            : mapError({ status: r.value.statusCode });
        };
      return {
        handlers,
        community,
        describe: (f) =>
          f === 'profile' && handlers.profile && !rt.identity.profile ? { state: 'need_consent' } : undefined,
      };
    },
  };
}
export async function completed<T>(pending: Promise<Result<T>>): Promise<Result<void>> {
  const r = await pending;
  return r.ok ? ok(undefined) : r;
}
