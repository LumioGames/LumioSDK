import { embeddedHints, type Driver, type Handlers } from '../contract.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';

interface Info {
  isHeyboxAppLoggedIn: boolean;
  authorization?: { profile: string } | null;
  userInfo?: { app_user_id: string; profile?: { nickname: string; avatar?: string } | null } | null;
}
interface Entry {
  rank: number;
  ranked: boolean;
  appUserId: string;
  score: number;
  extra?: Record<string, unknown>;
}
export interface HeyboxSdk {
  user: { getInfo(): Promise<Info> };
  auth?: { login(o: { scopes: string[] }): Promise<unknown> };
  share?: {
    showShareMenu(o: { title: string; desc: string; extra?: Record<string, string> }): Promise<unknown>;
    screenshot(): Promise<unknown>;
    getExtra(): unknown;
  };
  cloud?: {
    storage?: { getStorage(k: string): Promise<string | undefined>; setStorage(k: string, v: string): Promise<void> };
    leaderboard?: {
      submit(o: { key: string; score: number }): Promise<Entry>;
      getList(o: {
        key: string;
        limit: number;
        cursor?: string;
      }): Promise<{ entries: Entry[]; hasMore: boolean; cursor?: string }>;
    };
  };
  network?: { request(o: { url: string; method: 'POST'; data: unknown }): Promise<{ status: number }> };
}
const errors: Record<string, FailureCode> = {
  UNAUTHORIZED: 'user.guest',
  HEYBOX_APP_LOGIN_REQUIRED: 'user.guest',
  PERMISSION_DENIED: 'platform.not_granted',
  PERMISSION_NOT_DECLARED: 'platform.not_granted',
  PERMISSION_NOT_IN_SNAPSHOT: 'platform.not_granted',
  RATE_LIMITED: 'rate.limited',
  RATE_LIMITED_BY_RUNTIME: 'rate.limited',
  METHOD_FORBIDDEN: 'platform.not_wired',
  METHOD_NOT_FOUND: 'platform.not_wired',
  REQUEST_UNSUPPORTED: 'platform.not_wired',
};
async function hb<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    const code = String((e as { code?: string })?.code);
    if (code.endsWith('_CANCELLED')) return fail('user.cancel', code);
    return mapError(e, errors);
  }
}
export function createHeyboxDriver(sdk: HeyboxSdk, options: { analyticsEndpoint?: string } = {}): Driver {
  return {
    id: 'heybox',
    uiHints: embeddedHints,
    async connect(ctx) {
      if (!sdk) throw new Error('platform.not_wired');
      let info: Info | undefined;
      function apply(next: Info) {
        info = next;
        const p = next.authorization?.profile === 'granted' ? next.userInfo?.profile : null;
        ctx.setSession({
          signedIn: next.isHeyboxAppLoggedIn,
          playerId: next.userInfo?.app_user_id ?? null,
          profile: p ? { nickname: p.nickname, avatarUrl: p.avatar || null } : null,
        });
      }
      const initial = await hb(() => sdk.user.getInfo());
      if (initial.ok) apply(initial.value);
      const store = sdk.cloud?.storage,
        board = sdk.cloud?.leaderboard,
        share = sdk.share;
      const handlers: Handlers = store
        ? storageHandlers(
            ctx,
            { get: (k) => store.getStorage(k), set: (k, v) => store.setStorage(k, v) },
            16384,
            errors,
          )
        : {};
      handlers.profile = async () => {
        const current = await hb(() => sdk.user.getInfo());
        if (!current.ok) return current;
        apply(current.value);
        if (!current.value.isHeyboxAppLoggedIn) return fail('user.guest');
        if (current.value.authorization?.profile !== 'granted') {
          if (!sdk.auth) return fail('platform.not_wired', 'Missing profile consent method');
          const consent = await hb(() => sdk.auth!.login({ scopes: ['profile'] }));
          if (!consent.ok) return consent;
          const updated = await hb(() => sdk.user.getInfo());
          if (!updated.ok) return updated;
          apply(updated.value);
        }
        const p = info?.authorization?.profile === 'granted' ? info.userInfo?.profile : null;
        return p ? ok({ nickname: p.nickname, avatarUrl: p.avatar || null }) : fail('platform.not_granted');
      };
      if (share) {
        handlers['share.link'] = async (p) => {
          const r = await hb(() =>
            share.showShareMenu({
              title: p.title ?? '',
              desc: p.text ?? '',
              extra: p.inviteCode ? { invite: p.inviteCode } : undefined,
            }),
          );
          return r.ok ? ok('opened') : r;
        };
        handlers['share.image'] = async (image) => {
          if (image.file || image.dataUrl || image.path)
            return fail('platform.not_wired', 'Only the current viewport can be shared');
          const r = await hb(() => share.screenshot());
          return r.ok ? ok('requested') : r;
        };
        handlers['share.invite'] = () => {
          const code = (share.getExtra() as { invite?: unknown } | null)?.invite;
          return ok(typeof code === 'string' ? code : null);
        };
      }
      if (board) {
        handlers['leaderboard.submit'] = async (key, score) => {
          const r = await hb(() => board.submit({ key, score }));
          return r.ok ? ok({ stored: r.value.score }) : r;
        };
        handlers['leaderboard.query'] = async (q) => {
          if (q.kind !== 'top' || (q.period ?? 'all') !== 'all' || (q.scope ?? 'global') !== 'global')
            return fail('platform.not_wired');
          const r = await hb(() => board.getList({ key: q.board, limit: q.limit, cursor: q.cursor }));
          return r.ok
            ? ok({
                entries: r.value.entries
                  .filter((e) => e.ranked)
                  .map((e) => ({
                    rank: e.rank,
                    score: e.score,
                    playerId: e.appUserId,
                    nickname: typeof e.extra?.nickname === 'string' ? e.extra.nickname : undefined,
                    isSelf: e.appUserId === info?.userInfo?.app_user_id,
                  })),
                nextCursor: r.value.hasMore ? r.value.cursor : null,
              })
            : r;
        };
      }
      if (sdk.network && options.analyticsEndpoint)
        handlers['analytics.track'] = async (event) => {
          const r = await hb(() =>
            sdk.network!.request({ url: options.analyticsEndpoint!, method: 'POST', data: event }),
          );
          return !r.ok
            ? r
            : r.value.status >= 200 && r.value.status < 300
              ? ok('delivered')
              : mapError({ status: r.value.status });
        };
      return {
        handlers,
        describe(f) {
          if (
            (f === 'profile' || (store && f.startsWith('cloudSave.')) || (board && f === 'leaderboard.submit')) &&
            info?.isHeyboxAppLoggedIn === false
          )
            return { state: 'guest_restricted' };
          if (f === 'profile' && info?.authorization?.profile !== 'granted')
            return { state: sdk.auth ? 'need_consent' : 'not_wired' };
        },
      };
    },
  };
}
