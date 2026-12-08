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
}
export function createTaptapDriver(options: TaptapOptions = {}) {
  return miniDriver('taptap', 'tap', options, (rt) => {
    const handlers = {
      ...profileHandler(rt, true),
      ...rewardedAds(rt),
      ...interstitialAds(rt),
      ...bannerAds(rt, 'createBannerAd'),
    };
    if (rt.has('showShareboard') && options.shareTemplateId)
      handlers['share.link'] = async (link) => {
        const r = await rt.call('showShareboard', {
          templateId: options.shareTemplateId,
          sceneParam: inviteQuery(link.inviteCode),
        });
        return r.ok ? ok('opened') : r;
      };
    handlers['share.invite'] = () =>
      ok(readInviteQuery(rt.cold.query?.sceneParam) ?? readInviteQuery(rt.launch.query?.sceneParam));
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
        const r = await call<{ results: { openid: string; scoreResult: { rawScore: number; newBest: boolean } }[] }>(
          'submitScores',
          { scores: [{ leaderboardId: board, score }] },
        );
        if (!r.ok) return r;
        const row = r.value.results[0];
        if (!row) return fail('platform.error', 'Missing score receipt');
        self = row.openid;
        return ok({ stored: row.scoreResult.rawScore, improved: row.scoreResult.newBest });
      };
      handlers['leaderboard.query'] = async (q) => {
        if ((q.scope ?? 'global') !== 'global' || (q.period ?? 'all') !== 'all' || q.cursor)
          return fail('platform.not_wired');
        const around = q.kind === 'around';
        const r = await call<{ scores: TapScore[] }>(around ? 'loadPlayerCenteredScores' : 'loadLeaderboardScores', {
          leaderboardId: q.board,
          collection: 'public',
          ...(around ? { maxCount: Math.min(25, q.limit) } : { maxSize: Math.min(200, q.limit) }),
        });
        return r.ok
          ? ok({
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
    return { handlers };
  });
}
