import type { BoardQuery } from '../contract.js';
import { tapArchives } from '../minigame/tap-archives.js';
import { miniDriver, profileHandler, type MiniOptions } from '../minigame/runtime.js';
import { inviteQuery, readInviteQuery } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { fail, mapError, ok } from '../result.js';

interface TapScore {
  rank: number;
  score: number;
  user: { name: string; openid: string };
}
type Manager = Record<
  'submitScores' | 'loadLeaderboardScores' | 'loadPlayerCenteredScores',
  (options: object) => void
>;
export interface TaptapOptions extends MiniOptions {
  readonly shareTemplateId?: string;
  readonly periodToken?: (leaderboardId: string, period: 'day' | 'week' | 'month') => string | undefined;
  /** Dashboard-created resetting board IDs, keyed by the native all-time board. */
  readonly periodBoards?: Readonly<Record<string, Partial<Record<'day' | 'week' | 'month', string>>>>;
}
export function createTaptapDriver(options: TaptapOptions = {}) {
  return miniDriver(
    'taptap',
    'tap',
    options,
    (rt) => {
      const boardId = (q: BoardQuery) =>
        !q.period || q.period === 'all' ? q.board : options.periodBoards?.[q.board]?.[q.period];
      const handlers = {
        ...tapArchives(rt),
        ...profileHandler(rt, true),
        ...rewardedAds(rt),
        ...interstitialAds(rt),
        ...bannerAds(rt, 'createBannerAd'),
      };
      if (rt.has('showShareboard') && options.shareTemplateId)
        handlers['share.link'] = async (link) => {
          const r = await rt.call('showShareboard', {
            templateId: options.shareTemplateId,
            sceneParam: inviteQuery(link.inviteCode, options.inviteParam, link.params),
          });
          return r.ok ? ok('opened') : r;
        };
      handlers['share.invite'] = () =>
        ok(
          readInviteQuery(rt.cold.query?.sceneParam, options.inviteParam) ??
            readInviteQuery(rt.launch.query?.sceneParam, options.inviteParam),
        );
      if (rt.has('getLeaderboardManager')) {
        const manager = rt.invoke<Manager>('getLeaderboardManager');
        const call = <T>(method: keyof Manager, args: object) =>
          rt.wait<T>((done) =>
            manager[method]({
              ...args,
              callback: {
                onSuccess: (value: T) => done(ok(value)),
                onFailure: (code: number, message: string) =>
                  done(
                    mapError(
                      { code, message },
                      {
                        1025: 'platform.not_granted',
                        500000: 'input.invalid',
                        103: 'user.denied_privacy',
                        104: 'user.denied_privacy',
                        500001: 'platform.not_granted',
                        500002: 'platform.not_granted',
                        500201: 'platform.not_granted',
                      },
                    ),
                  ),
              },
            }),
          );
        let self: string | undefined;
        handlers['leaderboard.submit'] = async (board, score) => {
          if (!Number.isInteger(score) || score <= 0) return fail('input.invalid', 'Score must be positive');
          const ids = [...new Set([board, ...Object.values(options.periodBoards?.[board] ?? {})])];
          const r = await call<{
            results: {
              leaderboardId?: string;
              openid: string;
              scoreResult: { rawScore: number; newBest: boolean };
            }[];
          }>('submitScores', { scores: ids.map((leaderboardId) => ({ leaderboardId, score })) });
          if (!r.ok) return r;
          const row =
            r.value.results.find((item) => item.leaderboardId === board) ??
            (r.value.results.length === 1 && !r.value.results[0]?.leaderboardId ? r.value.results[0] : undefined);
          if (!row) return fail('platform.error', 'Missing score receipt');
          self = row.openid;
          return ok({ stored: row.scoreResult.rawScore, improved: row.scoreResult.newBest });
        };
        handlers['leaderboard.query'] = async (q) => {
          const leaderboardId = boardId(q);
          if (!leaderboardId || (q.kind === 'around' && q.cursor)) return fail('platform.not_wired');
          const around = q.kind === 'around';
          const periodToken =
            q.period && q.period !== 'all' ? options.periodToken?.(leaderboardId, q.period) : undefined;
          const r = await call<{ scores: TapScore[]; nextContinuationToken?: string; isTruncated?: boolean }>(
            around ? 'loadPlayerCenteredScores' : 'loadLeaderboardScores',
            {
              leaderboardId,
              ...(periodToken && { periodToken }),
              ...(q.cursor && { continuationToken: q.cursor }),
              collection: q.scope === 'friends' ? 'friends' : 'public',
              ...(around ? { maxCount: Math.min(25, q.limit) } : { maxSize: Math.min(200, q.limit) }),
            },
          );
          return r.ok
            ? ok({
                ...(r.value.isTruncated &&
                  r.value.nextContinuationToken && { nextCursor: r.value.nextContinuationToken }),
                entries: r.value.scores.map((s) => ({
                  rank: s.rank,
                  score: s.score,
                  nickname: s.user.name,
                  playerId: s.user.openid,
                  isSelf: self === s.user.openid,
                })),
              })
            : r;
        };
      }
      return {
        handlers,
        studio: {
          platformKeys: ['taptap'],
          catalogMode: 'bundled-only',
          defaultGrowthTasks: ['share_challenge', 'support_author'],
          allowRemoteCatalog: false,
        },
        gated: ['profile', 'leaderboard.submit', 'leaderboard.query', 'cloudSave.read', 'cloudSave.write'],
        describe: (f, q) =>
          f === 'leaderboard.query' && q && (!boardId(q) || (q.kind === 'around' && q.cursor))
            ? { state: 'not_wired' }
            : undefined,
      };
    },
    {
      privacyPolicy: {
        mode: 'required',
        gatedScopes: ['personal'],
        autoPromptScopes: [],
        allowAccountProbeBeforeConsent: false,
      },
    },
  );
}
