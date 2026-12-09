import {
  embeddedHints,
  type CommunityActions,
  type DecodeLegacyEnvelope,
  type Driver,
  type Capability,
  type Handlers,
  type ScoreExtra,
  type ShareLink,
} from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { createRegionalAnalytics, type RegionalAnalyticsOptions } from '../analytics.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok, type Failure, type FailureCode, type Result } from '../result.js';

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
  user: {
    getInfo(): Promise<Info>;
    requestFollowAuthor?(): Promise<unknown>;
    showAppreciation?(): Promise<unknown>;
  };
  post?: { get?(): Promise<unknown>; comments?: { openEditor(): Promise<unknown> } };
  navigation?: { openAppPage?(o: { target: 'post_detail'; linkId: string | number }): Promise<unknown> };
  auth?: { login(o: { scopes: string[] }): Promise<unknown> };
  share?: {
    copyLink?(o: { extra?: Record<string, string> }): Promise<unknown>;
    showShareMenu?(o: { title: string; desc: string; extra?: Record<string, string> }): Promise<unknown>;
    screenshot?(): Promise<unknown>;
    getExtra?(): unknown;
  };
  cloud?: {
    storage?: {
      getStorage(k: string): Promise<string | undefined>;
      setStorage(k: string, v: string): Promise<void>;
    };
    leaderboard?: {
      getCurrentUserEntry?(o: { key: string }): Promise<Entry | undefined>;
      submit(o: { key: string; score: number; extra?: ScoreExtra }): Promise<Entry>;
      getList(o: {
        key: string;
        limit: number;
        cursor?: string;
      }): Promise<{ entries: Entry[]; hasMore: boolean; cursor?: string }>;
    };
  };
  network?: {
    request(o: {
      url: string;
      method: 'POST';
      data: unknown;
      headers?: Readonly<Record<string, string>>;
    }): Promise<{ status: number; data?: { cache?: string } }>;
  };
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
export interface HeyboxOptions {
  window?: Window;
  inviteParam?: string;
  decodeLegacyEnvelope?: DecodeLegacyEnvelope;
  mode?: 'local' | 'server';
  exchangeProfile?: (login: unknown) => Promise<Info>;
  analyticsEndpoint?: RegionalAnalyticsOptions['endpoints'];
  analyticsHeaders?: RegionalAnalyticsOptions['headers'];
  encodeAnalytics?: RegionalAnalyticsOptions['encode'];
}
export function createHeyboxDriver(sdk: HeyboxSdk, options: HeyboxOptions = {}): Driver {
  return {
    id: 'heybox',
    exclusive: true,
    nativeCommunityOnly: true,
    externalAnalytics: options.mode === 'server',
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
      const win = options.window ?? globalThis.window;
      const base = browserRuntime(ctx, { window: win, fullscreen: false, insets: { bottom: 57 } });
      if (options.mode !== 'server') {
        const initial = await hb(() => sdk.user.getInfo());
        if (initial.ok) apply(initial.value);
      }
      const store = sdk.cloud?.storage,
        board = sdk.cloud?.leaderboard,
        share = sdk.share;
      const handlers: Handlers = store
        ? storageHandlers(
            ctx,
            { get: (k) => store.getStorage(k), set: (k, v) => store.setStorage(k, v) },
            16384,
            errors,
            options.decodeLegacyEnvelope,
          )
        : {};
      Object.assign(handlers, base, browserStorage(win));
      handlers.profile = async () => {
        const current = await hb(async () => {
          if (options.mode !== 'server') return sdk.user.getInfo();
          if (!sdk.auth || !options.exchangeProfile) throw new Error('platform.not_wired');
          return options.exchangeProfile(await sdk.auth.login({ scopes: ['profile'] }));
        });
        if (!current.ok) return current;
        apply(current.value);
        if (!current.value.isHeyboxAppLoggedIn) return fail('user.guest');
        const p = info?.authorization?.profile === 'granted' ? info.userInfo?.profile : null;
        return p ? ok({ nickname: p.nickname, avatarUrl: p.avatar || null }) : fail('platform.not_granted');
      };
      const shareParams = (p: ShareLink) => ({
        extra: p.inviteCode ? { [options.inviteParam ?? 'invite']: p.inviteCode } : undefined,
      });
      if (share?.copyLink)
        handlers['share.copyLink'] = async (p) => {
          const r = await hb(() => share.copyLink!(shareParams(p)));
          return r.ok ? ok('copied') : r;
        };
      if (share) {
        if (share.showShareMenu || share.copyLink)
          handlers['share.link'] = async (p) => {
            if (!share.showShareMenu) return handlers['share.copyLink']?.(p) ?? fail('platform.not_wired');
            const r = await hb(() =>
              share.showShareMenu!({
                title: p.title ?? '',
                desc: p.text ?? '',
                ...shareParams(p),
              }),
            );
            if (!r.ok && r.code === 'platform.not_wired' && handlers['share.copyLink'])
              return handlers['share.copyLink'](p);
            return r.ok ? ok('opened') : r;
          };
        if (share.screenshot || share.copyLink)
          handlers['share.image'] = async (image) => {
            if (image.file || image.dataUrl || image.path)
              return fail('platform.not_wired', 'Only the current viewport can be shared');
            if (!share.screenshot) return handlers['share.copyLink']?.({}) ?? fail('platform.not_wired');
            const r = await hb(() => share.screenshot!());
            if (!r.ok && r.code === 'platform.not_wired' && handlers['share.copyLink'])
              return handlers['share.copyLink']({});
            return r.ok ? ok('requested') : r;
          };
        if (share.getExtra)
          handlers['share.invite'] = () => {
            const data = share.getExtra?.() as Record<string, unknown> | undefined;
            const code = data?.[options.inviteParam ?? 'invite'] ?? data?.inv ?? data?.invite;
            return ok(typeof code === 'string' ? code : null);
          };
      }
      let boardPermission: Capability | undefined;
      const missingBoards = new Set<string>();
      function boardError(key: string, failure: Failure): Failure {
        if (failure.code === 'platform.not_granted') boardPermission = { state: 'off', code: failure.code };
        else if (/^LEADERBOARD_.*NOT_FOUND$/.test(failure.nativeCode ?? '')) {
          missingBoards.add(key);
          ctx.changed();
          return { ...failure, code: 'platform.not_wired' };
        } else return failure;
        ctx.changed();
        return failure;
      }
      if (board) {
        handlers['leaderboard.submit'] = async (key, score, extra) => {
          if (missingBoards.has(key)) return fail('platform.not_wired', key);
          const current = ctx.captureSession();
          const before = board.getCurrentUserEntry
            ? await hb(() => board.getCurrentUserEntry!({ key }))
            : undefined;
          if (!current()) return fail('session.changed');
          let r = await hb(() => board.submit({ key, score, ...(extra && { extra }) }));
          if (
            !r.ok &&
            extra &&
            current() &&
            ['INVALID_ARGUMENT', 'INVALID_PARAMS', 'INVALID_EXTRA'].includes(r.nativeCode ?? '')
          )
            r = await hb(() => board.submit({ key, score }));
          return r.ok
            ? ok({
                stored: r.value.score,
                ...(before?.ok && { improved: !before.value || r.value.score > before.value.score }),
              })
            : boardError(key, r);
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
            : boardError(q.board, r);
        };
      }
      if (options.mode === 'server' && options.analyticsEndpoint && sdk.network) {
        const transport = createRegionalAnalytics({
          endpoints: options.analyticsEndpoint,
          headers: options.analyticsHeaders,
          encode: options.encodeAnalytics,
          send: async (req) => {
            const reply = await sdk.network!.request({ ...req, method: 'POST' });
            return { status: reply.status, cache: reply.data?.cache };
          },
        });
        handlers['analytics.track'] = (event) => transport(event, ctx.region);
      }
      const community: CommunityActions = {};
      if (sdk.user.requestFollowAuthor)
        community.followAccount = () =>
          hb(async () => {
            await sdk.user.requestFollowAuthor!();
          });
      if (sdk.user.showAppreciation)
        community.appreciation = async () => {
          const r = await hb(async () => {
            await sdk.user.showAppreciation!();
          });
          if (!r.ok && r.code === 'platform.not_wired') {
            delete community.appreciation;
            ctx.changed();
          }
          return r;
        };
      if (sdk.post?.get || sdk.post?.comments?.openEditor)
        community.openPost = async () => {
          if (sdk.post?.get && sdk.navigation?.openAppPage) {
            const post = await hb(() => sdk.post!.get!() as Promise<{ id?: string | number } | undefined>);
            if (post.ok && post.value?.id !== undefined && String(post.value.id).trim() !== '') {
              const nav = await hb(async () => {
                await sdk.navigation!.openAppPage!({ target: 'post_detail', linkId: post.value!.id! });
              });
              if (nav.ok || nav.code === 'user.cancel') return nav;
            }
          }
          if (sdk.post?.comments?.openEditor) {
            const ed = await hb(async () => {
              await sdk.post!.comments!.openEditor();
            });
            if (ed.ok || ed.code === 'user.cancel') return ed;
          }
          if (community.followAccount) {
            return community.followAccount({ action: 'followAccount' });
          }
          return fail('platform.not_wired', 'openPost');
        };
      if (sdk.post?.get) handlers['community.getPost'] = () => hb(() => sdk.post!.get!());
      return {
        handlers,
        community,
        storageKind: browserStorageKind(win),
        describe(f, q) {
          if (f.startsWith('leaderboard.')) {
            if (boardPermission) return boardPermission;
            if (q && missingBoards.has(q.board)) return { state: 'not_wired' };
          }
          if (
            f === 'leaderboard.query' &&
            q &&
            (q.kind !== 'top' || (q.period ?? 'all') !== 'all' || q.scope === 'friends')
          )
            return { state: 'not_wired' };
          if (
            (f === 'profile' || (store && f.startsWith('cloudSave.')) || (board && f === 'leaderboard.submit')) &&
            info?.isHeyboxAppLoggedIn === false
          )
            return { state: 'guest_restricted' };
          if (f === 'profile' && info?.authorization?.profile !== 'granted')
            return {
              state:
                options.mode !== 'server' || (sdk.auth && options.exchangeProfile) ? 'need_consent' : 'not_wired',
            };
        },
      };
    },
  };
}
