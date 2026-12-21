import {
  embeddedHints,
  type CommunityActions,
  type Driver,
  type GrowthTaskKind,
  type Handlers,
  type Identity,
  type DecodeLegacyEnvelope,
  type Insets,
  type Orientation,
  type ShareOptions,
  type StudioProfile,
} from '../contract.js';
import { browserRuntime, listen } from '../internal/browser-runtime.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { clipboard, inviteFrom, type CopyText } from '../internal/share.js';
import { storageHandlers } from '../internal/storage.js';
import { appendQueryToPath, readSearchParams } from '../internal/studio.js';
import { utf8ByteLength } from '../reliability.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';

interface Rank {
  ranked: boolean;
  rank?: number;
  score?: number;
}
interface Container {
  viewport: { width: number; height: number };
  safeArea: Insets;
  orientation: Orientation;
  immersive: boolean;
}
export interface ToySdk {
  getContainerState?(): Promise<Container>;
  onContainerChange?(fn: (state: Container) => void): () => void;
  setContainerMode?(options: { orientation?: Orientation | 'auto'; immersive?: boolean }): Promise<void>;
  navigate?(options: {
    type: 'space' | 'video' | 'toy' | 'opus' | 'topic' | 'search' | 'tribee';
    id: string;
  }): Promise<void>;
  getQrCode?(options: { path: string; size?: number }): Promise<{ url?: string; base64?: string }>;
  isSupport(name: string): Promise<boolean>;
  getCloudStorage?(keys: string[]): Promise<Record<string, string>>;
  setCloudStorage?(items: Record<string, string>): Promise<unknown>;
  removeCloudStorage?(keys: string[]): Promise<unknown>;
  getSharedStorage?(storageId: string, keys?: string[]): Promise<Record<string, string>>;
  setSharedStorage?(storageId: string, items: Record<string, string>): Promise<unknown>;
  getAuthorProfile?(): Promise<Record<string, unknown>>;
  getAuthorRelation?(): Promise<Record<string, unknown>>;
  getAuthorVideos?(options: { videos: string[] }): Promise<Record<string, unknown> | unknown[]>;
  getAuthorVideoRange?(options?: { start?: number; end?: number }): Promise<Record<string, unknown> | unknown[]>;
  getVideoUserActions?(options: { videos?: string[]; aids?: number[] }): Promise<Record<string, unknown>>;
  submitScore?(args: { board: number; score: number }): Promise<{ score: number }>;
  getRankList?(args: {
    board: number;
    period: string;
    limit: number;
  }): Promise<{ rank: number; score: number; nickname: string; avatar?: string }[]>;
  getMyRank?(args: { board: number; period: string }): Promise<Rank>;
  getUserProfile?(): Promise<{ nickname: string; avatar?: string }>;
  share?(args: { path: string }): Promise<unknown>;
  sharePicture?(args: { url?: string; base64Data?: string }): Promise<unknown>;
  saveImageToAlbum?(args: { url?: string; base64Data?: string }): Promise<{ localPath: string }>;
  onPageClose?(cb: () => void): () => void;
}
export interface ToyOptions extends ShareOptions {
  window?: Window;
  authorId?: string;
  promoBvid?: string | null;
  sharedStorageId?: string;
  videoMatchPattern?: RegExp;
  decodeLegacyEnvelope?: DecodeLegacyEnvelope;
  retryDelayMs?: number;
  sdk?: ToySdk;
  identity?: Identity;
  /** Optional host identity feed for shells that can distinguish two signed-in players. */
  onIdentityChange?: (listener: (identity: Identity) => void) => () => void;
  pagePath?: string;
  accountProbeBoard?: number;
  manualCopy?: CopyText;
}
const TOY_MAX_VALUE_BYTES = 1024;
const TOY_CHUNK_BYTES = 960;
const TOY_MAX_CHUNKS = 32;
const TOY_MAX_TOTAL_BYTES = TOY_CHUNK_BYTES * TOY_MAX_CHUNKS;

function codePointUtf8Bytes(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** Split a string into UTF-8 byte-bounded chunks without splitting surrogate pairs or multi-byte code points. */
function splitUtf8Chunks(value: string, maxChunkBytes: number): string[] {
  const chunks: string[] = [];
  let cur = '';
  let curBytes = 0;
  for (const ch of value) {
    const b = codePointUtf8Bytes(ch.codePointAt(0)!);
    if (curBytes + b > maxChunkBytes) {
      if (cur) chunks.push(cur);
      cur = ch;
      curBytes = b;
    } else {
      cur += ch;
      curBytes += b;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function parseChunkManifest(raw: string): { count: number; bytes: number } | null {
  if (!raw.startsWith('{"__rhi_chunks":')) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const count = parsed.__rhi_chunks;
    const ver = parsed.v;
    const bytes = parsed.b;
    if (
      ver === 1 &&
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count <= TOY_MAX_CHUNKS &&
      (bytes === undefined || (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0))
    ) {
      return { count, bytes: typeof bytes === 'number' ? bytes : 0 };
    }
  } catch {
    return null;
  }
  return null;
}

const errors: Record<string, FailureCode> = {
  '307035': 'save.too_large',
  '307044': 'rate.limited',
  '307001': 'user.guest',
  '307029': 'user.guest',
  '307059': 'platform.not_granted',
  '307060': 'platform.not_granted',
  '1102': 'user.cancel',
  unauthorized: 'user.guest',
  invalid_param: 'input.invalid',
  user_cancelled: 'user.cancel',
  '-101': 'user.guest',
  not_logged_in: 'user.guest',
  no_permission: 'platform.not_granted',
  network_error: 'net.offline',
  timeout: 'net.timeout',
  unsupported: 'platform.not_wired',
  toy_context_unavailable: 'platform.not_wired',
  user_denied: 'user.cancel',
};
async function toyCall<T>(call: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await call());
  } catch (e) {
    return mapError(e, errors);
  }
}
// Like, favorite and coin share a video and an action response, including on a forced refresh.
function cachedRead<T>(ttl: number, load: (key: string) => Promise<T | null>) {
  let entry: { key: string; expires?: number; promise: Promise<T | null> } | undefined;
  return {
    clear() {
      entry = undefined;
    },
    read(key: string, force: boolean) {
      if (entry?.key === key && (entry.expires === undefined || (!force && Date.now() < entry.expires)))
        return entry.promise;
      const promise = load(key).then(
        (value) => {
          if (entry?.promise === promise) entry.expires = value === null ? 0 : Date.now() + ttl;
          return value;
        },
        (error) => {
          if (entry?.promise === promise) entry = undefined;
          throw error;
        },
      );
      entry = { key, promise };
      return promise;
    },
  };
}
export function createBilibiliToyDriver(options: ToyOptions = {}): Driver {
  const win = options.window ?? globalThis.window;
  const topLevel = !!win && win.top === win;
  return {
    id: 'bilibili-toy',
    privacyPolicy: noPrivacyGate,
    uiHints: { ...embeddedHints, allowsPopups: topLevel },
    async connect(ctx) {
      const sdk: ToySdk | undefined = options.sdk ?? Reflect.get(globalThis, 'toy');
      if (!sdk) throw new Error('platform.not_wired');
      const names = [
        'getCloudStorage',
        'setCloudStorage',
        'removeCloudStorage',
        'getSharedStorage',
        'setSharedStorage',
        'getAuthorProfile',
        'getAuthorRelation',
        'getAuthorVideos',
        'getAuthorVideoRange',
        'getVideoUserActions',
        'getUserProfile',
        'getRankList',
        'submitScore',
        'share',
        'sharePicture',
        'saveImageToAlbum',
        'getMyRank',
        'getContainerState',
        'onContainerChange',
        'setContainerMode',
        'navigate',
        'getQrCode',
      ] as const;
      const supported = new Set(
        await Promise.all(
          names.map(async (n) =>
            typeof sdk[n] === 'function' &&
            (await Promise.resolve()
              .then(() => sdk.isSupport(n))
              .catch(() => false))
              ? n
              : undefined,
          ),
        ),
      );
      const win = options.window ?? globalThis.window;
      let containerVersion = 0;
      const runtime = browserRuntime(ctx, {
        window: win,
        nativeViewport: () => containerVersion > 0,
        fullscreen: false,
      });
      const mine = new Map<string, { value?: Rank; fetchedAt?: number; pending?: Promise<Rank> }>();
      async function retry<T>(call: () => Promise<T>): Promise<T> {
        const current = ctx.captureSession();
        for (let attempt = 0; ; attempt++) {
          if (!current()) throw fail('session.changed');
          try {
            const value = await call();
            if (!current()) throw fail('session.changed');
            return value;
          } catch (e) {
            if (!current()) throw fail('session.changed');
            if (mapError(e, errors).nativeCode !== '307044' || attempt >= 2) throw e;
            await new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timer);
                ctx.signal.removeEventListener('abort', done);
                resolve();
              };
              const timer = setTimeout(done, (options.retryDelayMs ?? 800) * 2 ** attempt);
              ctx.signal.addEventListener('abort', done, { once: true });
              if (ctx.signal.aborted) done();
            });
          }
        }
      }
      const rank = async (board: number, period: string) => {
        const key = board + '/' + period;
        const cached = mine.get(key) ?? {};
        if (cached.value && cached.fetchedAt !== undefined && Date.now() - cached.fetchedAt < 30000)
          return cached.value;
        mine.set(key, cached);
        return (cached.pending ??= retry(() => sdk.getMyRank!({ board, period }))
          .then((rank) => {
            cached.value = rank;
            cached.fetchedAt = Date.now();
            return rank;
          })
          .finally(() => {
            cached.pending = undefined;
          }));
      };
      let identity = options.identity;
      if (!identity && supported.has('getMyRank')) {
        const r = await toyCall(() => rank(options.accountProbeBoard ?? 1, 'all'));
        if (r.ok || r.code === 'user.guest') identity = { signedIn: r.ok, playerId: null };
      }
      if (identity) ctx.setSession(identity);
      if (sdk.onPageClose)
        await toyCall(async () => {
          const off = sdk.onPageClose!(ctx.disconnected);
          if (typeof off === 'function') ctx.onCleanup(off);
        });
      const handlers: Handlers = { ...runtime, ...browserStorage(win) };
      const safeInset = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
      const update = (state: Container) => {
        if (!state || typeof state !== 'object') return;
        containerVersion++;
        const vp = state.viewport ?? { width: 0, height: 0 };
        const sa = state.safeArea ?? { top: 0, right: 0, bottom: 0, left: 0 };
        const width = vp.width > 0 ? vp.width : win?.innerWidth || 0;
        const height = vp.height > 0 ? vp.height : win?.innerHeight || 0;
        ctx.setViewport(
          {
            width,
            height,
            dpr: win?.devicePixelRatio || 1,
            insets: {
              top: safeInset(sa.top),
              right: safeInset(sa.right),
              bottom: safeInset(sa.bottom),
              left: safeInset(sa.left),
            },
          },
          state.orientation,
        );
        ctx.setFullscreen(state.immersive === true);
      };
      const refresh = async () => {
        const version = containerVersion;
        if (supported.has('getContainerState')) {
          const state = await sdk.getContainerState!();
          if (version === containerVersion && !ctx.signal.aborted) update(state);
        }
      };
      if (supported.has('onContainerChange'))
        await toyCall(async () => {
          const off = sdk.onContainerChange!(update);
          if (typeof off === 'function') ctx.onCleanup(off);
        });
      await toyCall(refresh);
      // B站 Toy 官方安全区指南（#safe-area）：方向和尺寸变化时，除 onContainerChange 外，
      // 还需在 resize / orientationchange 后主动重读 getContainerState() 以兼容不推送变化的旧端。
      if (supported.has('getContainerState') && win?.addEventListener) {
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        const scheduleRefresh = () => {
          if (ctx.signal.aborted) return;
          if (refreshTimer !== undefined) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => {
            refreshTimer = undefined;
            if (!ctx.signal.aborted) void toyCall(refresh);
          }, 80);
        };
        win.addEventListener('resize', scheduleRefresh);
        win.addEventListener('orientationchange', scheduleRefresh);
        win.visualViewport?.addEventListener?.('resize', scheduleRefresh);
        ctx.onCleanup(() => {
          if (refreshTimer !== undefined) clearTimeout(refreshTimer);
          win.removeEventListener('resize', scheduleRefresh);
          win.removeEventListener('orientationchange', scheduleRefresh);
          win.visualViewport?.removeEventListener?.('resize', scheduleRefresh);
        });
      }
      if (supported.has('setContainerMode')) {
        const mode = async (value: Parameters<NonNullable<ToySdk['setContainerMode']>>[0]) =>
          toyCall(async () => {
            await sdk.setContainerMode!(value);
            await refresh();
          });
        handlers['orientation.request'] = (orientation) =>
          mode(orientation === 'landscape' ? { orientation, immersive: true } : { orientation });
        handlers['fullscreen.toggle'] = (immersive) => mode({ immersive });
      }
      if (supported.has('getQrCode'))
        handlers['community.qrCode'] = async () => {
          const r = await toyCall(() => sdk.getQrCode!({ path: options.pagePath ?? 'index.html' }));
          if (!r.ok) return r;
          const image = r.value.base64 || r.value.url;
          return image ? ok(image) : fail('platform.error', 'Missing QR image');
        };
      if (supported.has('getCloudStorage')) {
        // Bilibili Toy enforces an exact 1024-byte UTF-8 limit per key value (error 307035).
        // Keep <=1024B payloads as single keys (100% compatible with legacy saves) and
        // transparently batch-chunk larger payloads across `${slot}_p0..pN` + a manifest at `slot`.
        const knownChunks = new Map<string, number>();
        const storage = storageHandlers(
          ctx,
          {
            get: async (k) => {
              const res = await retry(() => sdk.getCloudStorage!([k]));
              const raw = res?.[k];
              if (typeof raw !== 'string' || raw === '') {
                knownChunks.delete(k);
                return raw;
              }
              const manifest = parseChunkManifest(raw);
              if (!manifest) {
                knownChunks.delete(k);
                return raw;
              }
              knownChunks.set(k, manifest.count);
              const partKeys = Array.from({ length: manifest.count }, (_, i) => `${k}_p${i}`);
              const parts = await retry(() => sdk.getCloudStorage!(partKeys));
              let combined = '';
              for (const pk of partKeys) {
                const chunk = parts?.[pk];
                if (typeof chunk !== 'string') throw fail('input.invalid', `Missing cloud save chunk ${pk}`);
                combined += chunk;
              }
              if (manifest.bytes > 0 && utf8ByteLength(combined) !== manifest.bytes) {
                throw fail('input.invalid', 'Corrupted chunked cloud save length');
              }
              return combined;
            },
            set: async (k, v) => {
              const prevChunks = knownChunks.get(k) ?? 0;
              const totalBytes = utf8ByteLength(v);
              let nextChunks = 0;
              if (totalBytes <= TOY_MAX_VALUE_BYTES) {
                await retry(() => sdk.setCloudStorage!({ [k]: v }));
              } else {
                const chunks = splitUtf8Chunks(v, TOY_CHUNK_BYTES);
                if (chunks.length > TOY_MAX_CHUNKS) {
                  throw fail('save.too_large', `Cloud save exceeds ${TOY_MAX_TOTAL_BYTES} bytes`);
                }
                nextChunks = chunks.length;
                const items: Record<string, string> = {};
                for (let i = 0; i < chunks.length; i++) items[`${k}_p${i}`] = chunks[i]!;
                items[k] = JSON.stringify({ __rhi_chunks: chunks.length, v: 1, b: totalBytes });
                await retry(() => sdk.setCloudStorage!(items));
              }
              if (nextChunks > 0) knownChunks.set(k, nextChunks);
              else knownChunks.delete(k);
              if (prevChunks > nextChunks && supported.has('removeCloudStorage')) {
                const stale = Array.from({ length: prevChunks - nextChunks }, (_, i) => `${k}_p${nextChunks + i}`);
                void retry(() => sdk.removeCloudStorage!(stale)).catch(() => {});
              }
            },
          },
          TOY_MAX_TOTAL_BYTES,
          errors,
          options.decodeLegacyEnvelope,
        );
        handlers['cloudSave.read'] = storage['cloudSave.read'];
        if (supported.has('setCloudStorage')) handlers['cloudSave.write'] = storage['cloudSave.write'];
      }
      if (supported.has('getUserProfile'))
        handlers.profile = async () => {
          const current = ctx.captureSession();
          const r = await toyCall(() => sdk.getUserProfile!());
          if (!current()) return fail('session.changed');
          if (!r.ok) return r;
          if (!r.value.nickname) return fail('platform.not_granted');
          const profile = { nickname: r.value.nickname, avatarUrl: r.value.avatar || null };
          setIdentity({ signedIn: true, playerId: identity?.playerId ?? null, profile });
          return ok(profile);
        };
      if (supported.has('getRankList'))
        handlers['leaderboard.query'] = async (q) => {
          if ((q.scope ?? 'global') !== 'global' || q.kind === 'around' || q.cursor)
            return fail('platform.not_wired');
          if (!/^\d+$/.test(q.board)) return fail('input.invalid', 'Numeric board ID required');
          const r = await toyCall(() =>
            retry(() => sdk.getRankList!({ board: Number(q.board), period: q.period ?? 'all', limit: q.limit })),
          );
          const period = q.period ?? 'all';
          let self = mine.get(Number(q.board) + '/' + period)?.value;
          if (r.ok && identity?.signedIn && supported.has('getMyRank')) {
            const fresh = await toyCall(() => rank(Number(q.board), period));
            if (fresh.ok) self = fresh.value;
          }
          return r.ok
            ? ok({
                entries: r.value.map((row) => ({
                  rank: row.rank,
                  nickname: row.nickname,
                  score: row.score,
                  avatarUrl: row.avatar,
                  isSelf: self?.ranked === true && self.rank === row.rank && self.score === row.score,
                })),
              })
            : r;
        };
      if (supported.has('submitScore'))
        handlers['leaderboard.submit'] = async (board, score) => {
          if (!/^\d+$/.test(board) || !Number.isInteger(score) || score < 0 || score > 16777215)
            return fail('input.invalid');
          const key = Number(board) + '/all',
            prev = mine.get(key)?.value;
          if (prev?.ranked && prev.score !== undefined && prev.score >= score)
            return ok({ stored: prev.score, improved: false });
          const r = await toyCall(() => retry(() => sdk.submitScore!({ board: Number(board), score })));
          if (!r.ok) return r;
          // Submits can change the rank. Only the next native rank read can establish it.
          for (const cached of mine.keys()) if (cached.startsWith(Number(board) + '/')) mine.delete(cached);
          mine.set(key, { value: { ranked: true, score: r.value.score } });
          return ok({
            stored: r.value.score,
            ...(prev?.score !== undefined && { improved: r.value.score > prev.score }),
          });
        };
      if (supported.has('share'))
        handlers['share.link'] = async (p) => {
          const path = appendQueryToPath(
            options.pagePath ?? 'index.html',
            p.inviteCode,
            options.inviteParam ?? 'inv',
            p.params,
          );
          const r = await toyCall(() => sdk.share!({ path }));
          return r.ok ? ok('opened') : r;
        };
      handlers['share.invite'] = () =>
        ok(inviteFrom((k) => new URLSearchParams(win?.location.search).get(k), options.inviteParam));
      handlers['share.launchParams'] = () => ok(readSearchParams(win?.location.search));

      // Studio cross-promo & author growth APIs
      const sharedId = options.sharedStorageId ?? 'lumio_studio_v1';
      let sharedStorageFallback = false;
      if (supported.has('navigate')) {
        handlers['studio.openGame'] = async (req) => {
          const id = (req.target.toyId || req.target.slug || '').trim();
          if (!id) return fail('input.invalid', 'Missing Toy ID or slug');
          const r = await toyCall(() => sdk.navigate!({ type: 'toy', id }));
          return r.ok ? ok({ gameId: req.gameId, method: 'toyNavigate' as const }) : r;
        };
      }
      if (supported.has('getSharedStorage') || supported.has('getCloudStorage')) {
        handlers['studio.getSharedFlag'] = async (key) => {
          if (!sharedStorageFallback && supported.has('getSharedStorage')) {
            const r = await toyCall(() => sdk.getSharedStorage!(sharedId, [key]));
            if (r.ok) return ok(typeof r.value?.[key] === 'string' ? r.value[key]! : null);
            if (!supported.has('getCloudStorage') || (r.code !== 'input.invalid' && r.code !== 'platform.not_wired')) {
              return r;
            }
            sharedStorageFallback = true;
          }
          if (!supported.has('getCloudStorage')) return fail('platform.not_wired');
          const fb = await toyCall(() => retry(() => sdk.getCloudStorage!([key])));
          return fb.ok ? ok(typeof fb.value?.[key] === 'string' ? fb.value[key]! : null) : fb;
        };
      }
      if (supported.has('setSharedStorage') || supported.has('setCloudStorage')) {
        handlers['studio.setSharedFlag'] = async (key, value) => {
          if (!sharedStorageFallback && supported.has('setSharedStorage')) {
            const r = await toyCall(() => sdk.setSharedStorage!(sharedId, { [key]: value }));
            if (r.ok) return ok(undefined);
            if (!supported.has('setCloudStorage') || (r.code !== 'input.invalid' && r.code !== 'platform.not_wired')) {
              return r;
            }
            sharedStorageFallback = true;
          }
          if (!supported.has('setCloudStorage')) return fail('platform.not_wired');
          const fb = await toyCall(() => retry(() => sdk.setCloudStorage!({ [key]: value })));
          return fb.ok ? ok(undefined) : fb;
        };
      }
      if (supported.has('getAuthorProfile')) {
        handlers['studio.getAuthorProfile'] = async () => {
          const r = await toyCall(() => sdk.getAuthorProfile!());
          if (!r.ok) return r;
          const rec = r.value;
          const nameRaw = rec?.name ?? rec?.nickname ?? rec?.uname;
          const avatarRaw = rec?.face ?? rec?.avatar;
          const fansRaw = rec?.fans ?? rec?.follower ?? rec?.followers ?? rec?.fansCount;
          const profile: StudioProfile = {
            name: typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : 'LumioGames',
            avatarUrl: typeof avatarRaw === 'string' && avatarRaw.trim() ? avatarRaw.trim() : null,
            accountId: options.authorId ?? null,
            fans: typeof fansRaw === 'number' && Number.isFinite(fansRaw) && fansRaw >= 0 ? Math.floor(fansRaw) : null,
            canFollow: supported.has('navigate') && Boolean(options.authorId),
          };
          return ok(profile);
        };
      }

      const parseVideoItem = (data: unknown, preferred?: string | null): { bvid: string; title: string } | null => {
        const list = Array.isArray(data)
          ? data
          : data && typeof data === 'object'
            ? ((data as Record<string, unknown>).items ??
                (data as Record<string, unknown>).videos ??
                (data as Record<string, unknown>).list)
            : null;
        if (!Array.isArray(list) || list.length === 0) return null;
        const parsed: { bvid: string; title: string }[] = [];
        for (const raw of list) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const item = raw as Record<string, unknown>;
          const bvRaw = item.bvid ?? item.bvId ?? item.bv ?? item.id;
          const bvid = typeof bvRaw === 'string' && /^BV[0-9A-Za-z]+$/.test(bvRaw.trim()) ? bvRaw.trim() : '';
          if (!bvid) continue;
          parsed.push({ bvid, title: typeof item.title === 'string' ? item.title.trim() : '' });
        }
        if (parsed.length === 0) return null;
        if (preferred) return parsed.find((v) => v.bvid === preferred) ?? null;
        if (options.videoMatchPattern) {
          const matched = parsed.find((v) => options.videoMatchPattern!.test(v.title));
          if (matched) return matched;
        }
        return parsed[0]!;
      };
      const featuredVideo = cachedRead(60000, async () => {
        const pinned = options.promoBvid?.trim() ?? '';
        if (pinned && /^BV[0-9A-Za-z]+$/.test(pinned)) {
          if (supported.has('getAuthorVideos')) {
            const r = await toyCall(() => sdk.getAuthorVideos!({ videos: [pinned] }));
            const found = r.ok ? parseVideoItem(r.value, pinned) : null;
            if (found) return found;
          }
          return { bvid: pinned, title: '' };
        }
        if (supported.has('getAuthorVideoRange')) {
          const end = Math.max(2, Math.floor(Date.now() / 1000));
          const start = Math.max(1, end - 180 * 24 * 60 * 60);
          const r = await toyCall(() => sdk.getAuthorVideoRange!({ start, end }));
          return r.ok ? parseVideoItem(r.value, null) : null;
        }
        return null;
      });
      const parseFollow = (data: unknown): boolean => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        const rec = data as Record<string, unknown>;
        for (const key of ['isFollowing', 'is_following', 'following', 'followed', 'is_follow'] as const) {
          if (typeof rec[key] === 'boolean') return rec[key] as boolean;
        }
        const rel = typeof rec.relation === 'number' ? rec.relation : typeof rec.attribute === 'number' ? rec.attribute : null;
        return rel === 1 || rel === 2 || rel === 6;
      };
      const parseVideoFlags = (data: unknown, bvid: string): { liked: boolean; favorited: boolean; coined: boolean; ok: boolean } => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return { liked: false, favorited: false, coined: false, ok: false };
        const rec = data as Record<string, unknown>;
        const items = Array.isArray(rec.items) ? rec.items : Array.isArray(rec.list) ? rec.list : [rec];
        let liked = false;
        let favorited = false;
        let coined = false;
        let saw = false;
        const flag = (obj: Record<string, unknown>, keys: readonly string[]): boolean | null => {
          for (const k of keys) {
            const v = obj[k];
            if (typeof v === 'boolean') return v;
            if (typeof v === 'number' && Number.isFinite(v)) return v > 0;
          }
          return null;
        };
        for (const raw of items) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const item = raw as Record<string, unknown>;
          const id = item.bvid ?? item.bvId ?? item.bv;
          if (typeof id === 'string' && id.trim() !== bvid) continue;
          const l = flag(item, ['liked', 'like', 'isLiked', 'is_liked', 'hasLike', 'has_like']);
          const c = flag(item, ['coined', 'coin', 'coins', 'isCoined', 'is_coined', 'hasCoin', 'has_coin']);
          const f = flag(item, ['favorited', 'fav', 'favorite', 'favored', 'collected', 'isFavorited', 'is_favorited', 'hasFav', 'has_fav']);
          if (l !== null) { saw = true; if (l) liked = true; }
          if (c !== null) { saw = true; if (c) coined = true; }
          if (f !== null) { saw = true; if (f) favorited = true; }
        }
        return { liked, favorited, coined, ok: saw };
      };

      const VIDEO_TASKS = new Set<GrowthTaskKind>(['video_like', 'video_favorite', 'video_coin']);
      const actions = cachedRead(1500, async (bvid) => {
        const r = await toyCall(() => sdk.getVideoUserActions!({ videos: [bvid] }));
        return r.ok ? parseVideoFlags(r.value, bvid) : null;
      });
      function clearAccountData() {
        mine.clear();
        actions.clear();
        featuredVideo.clear();
      }
      function setIdentity(next: Identity) {
        if (ctx.signal.aborted) return;
        if (identity?.signedIn !== next.signedIn || identity.playerId !== next.playerId) clearAccountData();
        identity = next;
        ctx.setSession(next);
      }
      if (options.onIdentityChange) ctx.onCleanup(options.onIdentityChange(setIdentity));
      else if (!options.identity) {
        let probe = 0;
        const refreshAccount = () => {
          if (win?.document?.hidden || ctx.signal.aborted) return;
          // The rank probe only distinguishes guests. Even a signed-in return can be a new player.
          clearAccountData();
          if (!supported.has('getMyRank')) return;
          const version = ++probe;
          const current = ctx.captureSession();
          void toyCall(() => rank(options.accountProbeBoard ?? 1, 'all')).then((r) => {
            if (version !== probe || !current() || (!r.ok && r.code !== 'user.guest')) return;
            if (identity?.signedIn !== r.ok) setIdentity({ signedIn: r.ok, playerId: null });
          });
        };
        listen(ctx, win?.document, 'visibilitychange', refreshAccount);
        listen(ctx, win, 'pageshow', refreshAccount);
      }
      handlers['growth.checkTask'] = async (kind, meta) => {
        if (kind === 'follow_author') {
          if (!supported.has('getAuthorRelation')) {
            return ok({ completed: false, verifiable: 'callback', available: supported.has('navigate') && Boolean(options.authorId) });
          }
          const r = await toyCall(() => sdk.getAuthorRelation!());
          return ok({
            completed: r.ok && parseFollow(r.value),
            verifiable: 'verified',
            available: supported.has('navigate') && Boolean(options.authorId),
          });
        }
        if (VIDEO_TASKS.has(kind)) {
          const force = meta?.force === true;
          const current = ctx.captureSession();
          const video = await featuredVideo.read('', force);
          if (!current()) return fail('session.changed');
          const navAvail = supported.has('navigate') && (Boolean(video?.bvid) || Boolean(options.authorId));
          const videoMeta = video ? { bvid: video.bvid, title: video.title } : undefined;
          if (!video?.bvid || !supported.has('getVideoUserActions')) {
            return ok({ completed: false, verifiable: 'verified', available: navAvail, ...(videoMeta ? { meta: videoMeta } : {}) });
          }
          const f = await actions.read(video.bvid, force);
          const completed = kind === 'video_like' ? f?.liked : kind === 'video_favorite' ? f?.favorited : f?.coined;
          return ok({
            completed: completed === true,
            verifiable: f?.ok ? 'verified' : 'callback',
            available: navAvail,
            ...(videoMeta ? { meta: videoMeta } : {}),
          });
        }
        return fail('platform.not_wired', kind);
      };
      handlers['growth.triggerTask'] = async (kind) => {
        if (kind === 'follow_author') {
          if (!supported.has('navigate') || !options.authorId) return fail('platform.not_wired', 'navigate');
          const r = await toyCall(() => sdk.navigate!({ type: 'space', id: options.authorId! }));
          return r.ok ? ok({ triggered: true, completed: false }) : r;
        }
        if (VIDEO_TASKS.has(kind)) {
          if (!supported.has('navigate')) return fail('platform.not_wired', 'navigate');
          const current = ctx.captureSession();
          const video = await featuredVideo.read('', true);
          if (!current()) return fail('session.changed');
          if (video?.bvid) {
            const r = await toyCall(() => sdk.navigate!({ type: 'video', id: video.bvid }));
            if (r.ok && current()) actions.clear();
            return r.ok ? ok({ triggered: true, completed: false, meta: { bvid: video.bvid, title: video.title } }) : r;
          }
          if (options.authorId) {
            const r = await toyCall(() => sdk.navigate!({ type: 'space', id: options.authorId! }));
            return r.ok ? ok({ triggered: true, completed: false }) : r;
          }
          return fail('platform.not_wired', 'No video or authorId');
        }
        return fail('platform.not_wired', kind);
      };
      if (supported.has('sharePicture'))
        handlers['share.image'] = async (image) => {
          if (!image.dataUrl && !image.path) return fail('input.invalid', 'Missing image data');
          const args = image.dataUrl ? { base64Data: image.dataUrl } : { url: image.path };
          const r = await toyCall(() => sdk.sharePicture!(args));
          return r.ok ? ok('opened') : r;
        };
      if (supported.has('saveImageToAlbum'))
        handlers['media.saveImage'] = async (image) => {
          if (!image.dataUrl && !image.path) return fail('input.invalid');
          const r = await toyCall(() =>
            sdk.saveImageToAlbum!(image.dataUrl ? { base64Data: image.dataUrl } : { url: image.path }),
          );
          return !r.ok
            ? r.code === 'user.cancel'
              ? ok('cancelled')
              : r
            : r.value.localPath
              ? ok('saved')
              : fail('platform.error', 'Missing saved path');
        };
      const copy = clipboard(win?.navigator, win?.document, options.manualCopy);
      const community: CommunityActions = {};
      if (supported.has('navigate') && options.authorId) {
        community.followAccount = () => toyCall(() => sdk.navigate!({ type: 'space', id: options.authorId! }));
      }
      if (copy) {
        community.copyUrl = async (l) => {
          await copy(l.url!);
          return ok(undefined);
        };
      }
      if (win?.open && topLevel) {
        community.openUrl = (l) => {
          const popup = win.open('about:blank', '_blank');
          if (!popup) return fail('platform.not_granted', 'Popup blocked');
          popup.opener = null;
          popup.location.replace(l.url!);
          return ok(undefined);
        };
      }
      return {
        handlers,
        storageKind: browserStorageKind(win),
        community: Object.keys(community).length ? community : undefined,
        studio: {
          platformKeys: ['bili-toy', 'bilibili-toy'],
          catalogMode: 'remote-with-fallback',
          defaultGrowthTasks: ['follow_author', 'video_like', 'video_favorite', 'video_coin'],
          accountId: options.authorId ?? null,
          allowRemoteCatalog: true,
        },
        describe(f, q) {
          if (f === 'leaderboard.query' && q && (q.scope === 'friends' || q.kind === 'around' || q.cursor))
            return { state: 'not_wired' };
          if (
            handlers[f as keyof Handlers] &&
            (f === 'profile' || f.startsWith('cloudSave.') || f === 'leaderboard.submit') &&
            identity?.signedIn === false
          )
            return { state: 'guest_restricted' };
          if (f === 'profile' && handlers.profile && !identity?.profile) return { state: 'need_consent' };
        },
      };
    },
  };
}
