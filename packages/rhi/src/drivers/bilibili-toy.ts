import { embeddedHints, type Driver, type Handlers, type Identity } from '../contract.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';

export interface ToySdk {
  isSupport(name: string): Promise<boolean>;
  getCloudStorage?(keys: string[]): Promise<Record<string, string>>;
  setCloudStorage?(items: Record<string, string>): Promise<unknown>;
  submitScore?(args: { board: number; score: number }): Promise<{ score: number }>;
  getRankList?(args: {
    board: number;
    period: string;
    limit: number;
  }): Promise<{ rank: number; score: number; nickname: string; avatar?: string }[]>;
  getMyRank?(args: { board: number; period: string }): Promise<unknown>;
  getUserProfile?(): Promise<{ nickname: string; avatar?: string }>;
  share?(args: { path: string }): Promise<unknown>;
  sharePicture?(args: { url?: string; base64Data?: string }): Promise<unknown>;
  saveImageToAlbum?(args: { url?: string; base64Data?: string }): Promise<{ localPath: string }>;
  onPageClose?(cb: () => void): () => void;
}
export interface ToyOptions {
  sdk?: ToySdk;
  identity?: Identity;
  pagePath?: string;
  accountProbeBoard?: number;
}
const errors: Record<string, FailureCode> = {
  '307044': 'rate.limited',
  '-101': 'user.guest',
  not_logged_in: 'user.guest',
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
export function createBilibiliToyDriver(options: ToyOptions = {}): Driver {
  return {
    id: 'bilibili-toy',
    uiHints: embeddedHints,
    async connect(ctx) {
      const sdk: ToySdk | undefined = options.sdk ?? Reflect.get(globalThis, 'toy');
      if (!sdk) throw new Error('platform.not_wired');
      const names = [
        'getCloudStorage',
        'setCloudStorage',
        'getUserProfile',
        'getRankList',
        'submitScore',
        'share',
        'sharePicture',
        'saveImageToAlbum',
        'getMyRank',
      ] as const;
      const supported = new Set(
        await Promise.all(
          names.map(async (n) => (typeof sdk[n] === 'function' && (await sdk.isSupport(n)) ? n : undefined)),
        ),
      );
      let identity = options.identity;
      if (!identity && supported.has('getMyRank')) {
        const r = await toyCall(() => sdk.getMyRank!({ board: options.accountProbeBoard ?? 1, period: 'all' }));
        if (r.ok || r.code === 'user.guest') identity = { signedIn: r.ok, playerId: null };
      }
      if (identity) ctx.setSession(identity);
      if (sdk.onPageClose) ctx.onCleanup(sdk.onPageClose(ctx.disconnected));
      const handlers: Handlers = {};
      if (supported.has('getCloudStorage')) {
        const storage = storageHandlers(
          ctx,
          {
            get: async (k) => (await sdk.getCloudStorage!([k]))[k],
            set: (k, v) => sdk.setCloudStorage!({ [k]: v }).then(() => {}),
          },
          undefined,
          errors,
        );
        handlers['cloudSave.read'] = storage['cloudSave.read'];
        if (supported.has('setCloudStorage')) handlers['cloudSave.write'] = storage['cloudSave.write'];
      }
      if (supported.has('getUserProfile'))
        handlers.profile = async () => {
          const r = await toyCall(() => sdk.getUserProfile!());
          if (!r.ok) return r;
          if (!r.value.nickname) return fail('platform.not_granted');
          const profile = { nickname: r.value.nickname, avatarUrl: r.value.avatar || null };
          identity = { signedIn: true, playerId: identity?.playerId ?? null, profile };
          ctx.setSession(identity);
          return ok(profile);
        };
      if (supported.has('getRankList'))
        handlers['leaderboard.query'] = async (q) => {
          if ((q.scope ?? 'global') !== 'global' || q.kind === 'around' || q.cursor)
            return fail('platform.not_wired');
          if (!/^\d+$/.test(q.board)) return fail('input.invalid', 'Numeric board ID required');
          const r = await toyCall(() =>
            sdk.getRankList!({ board: Number(q.board), period: q.period ?? 'all', limit: q.limit }),
          );
          return r.ok
            ? ok({
                entries: r.value.map((row) => ({
                  rank: row.rank,
                  nickname: row.nickname,
                  score: row.score,
                  avatarUrl: row.avatar,
                })),
              })
            : r;
        };
      if (supported.has('submitScore'))
        handlers['leaderboard.submit'] = async (board, score) => {
          if (!/^\d+$/.test(board) || !Number.isInteger(score) || score < 0 || score > 16777215)
            return fail('input.invalid');
          const r = await toyCall(() => sdk.submitScore!({ board: Number(board), score }));
          return r.ok ? ok({ stored: r.value.score }) : r;
        };
      if (supported.has('share'))
        handlers['share.link'] = async (p) => {
          const path = options.pagePath ?? 'index.html';
          const query = p.inviteCode ? '?inv=' + encodeURIComponent(p.inviteCode) : '';
          const r = await toyCall(() => sdk.share!({ path: path + query }));
          return r.ok ? ok('opened') : r;
        };
      handlers['share.invite'] = () => ok(new URLSearchParams(globalThis.location?.search).get('inv'));
      if (supported.has('sharePicture') || supported.has('saveImageToAlbum'))
        handlers['share.image'] = async (image) => {
          if (!image.dataUrl && !image.path) return fail('input.invalid', 'Missing image data');
          const args = image.dataUrl ? { base64Data: image.dataUrl } : { url: image.path };
          if (supported.has('sharePicture')) {
            const r = await toyCall(() => sdk.sharePicture!(args));
            return r.ok ? ok('opened') : r;
          }
          const r = await toyCall(() => sdk.saveImageToAlbum!(args));
          return !r.ok ? r : r.value.localPath ? ok('saved') : fail('platform.error', 'Missing saved path');
        };
      return {
        handlers,
        describe(f) {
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
