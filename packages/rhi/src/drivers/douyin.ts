import { miniDriver, profileHandler, type MiniOptions } from '../minigame/runtime.js';
import { miniShare, sidebar } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { recorder } from '../minigame/recorder.js';
import { fail, ok } from '../result.js';

const adErrors = {
  120002: 'ad.daily_cap',
  20002: 'platform.not_wired',
  10301: 'platform.not_wired',
  2001: 'rate.limited',
  2002: 'rate.limited',
  2003: 'ad.not_ready',
} as const;
interface TtRecorder {
  start(o: { duration: number }): unknown;
  stop(): unknown;
  onStop(cb: (r: { videoPath: string }) => void): void;
  offStop?(cb: (r: { videoPath: string }) => void): void;
  onError(cb: (e: unknown) => void): void;
  offError?(cb: (e: unknown) => void): void;
}
export function createDouyinDriver(options: MiniOptions = {}) {
  return miniDriver('douyin', 'tt', options, (rt) => {
    const handlers = {
      ...profileHandler(rt, false),
      ...miniShare(rt, true, (p) => ({ channel: 'picture', extra: { picturePath: [p.path] } })),
      ...sidebar(rt, (info) => info.launch_from === 'homepage' && info.location === 'sidebar_card'),
      ...rewardedAds(rt, adErrors),
      ...interstitialAds(rt, adErrors),
      ...bannerAds(rt, 'createBannerAd', {}, adErrors),
    };
    if (rt.has('setImRankData'))
      handlers['leaderboard.submit'] = async (board, score) => {
        if (!Number.isInteger(score) || score < 0 || score >= 2147483647)
          return fail('input.invalid', 'Rank score outside int32 range');
        const r = await rt.call('setImRankData', { dataType: 0, value: String(score), zoneId: board });
        return r.ok ? ok({}) : r;
      };
    if (rt.has('getImRankList'))
      handlers['leaderboard.openView'] = async (q) => {
        if (q.kind !== 'top' || q.period === 'month') return fail('platform.not_wired');
        const r = await rt.call('getImRankList', {
          dataType: 0,
          zoneId: q.board,
          relationType: q.scope === 'friends' ? 'friend' : 'all',
          rankType: q.period ?? 'all',
        });
        return r.ok ? ok(undefined) : r;
      };
    if (rt.has('getGameRecorderManager') && rt.has('shareAppMessage'))
      Object.assign(
        handlers,
        recorder(
          rt,
          () => {
            const rec = rt.invoke<TtRecorder>('getGameRecorderManager');
            return {
              start: () => rec.start({ duration: 60 }),
              stop: () => rec.stop(),
              subscribe(end, error) {
                const stop = (r: { videoPath: string }) =>
                  r?.videoPath ? end(r.videoPath) : error(new Error('Missing video path'));
                rec.onStop(stop);
                rec.onError(error);
                return () => {
                  rec.offStop?.(stop);
                  rec.offError?.(error);
                };
              },
            };
          },
          async (clip) => {
            const r = await rt.call('shareAppMessage', { channel: 'video', extra: { videoPath: clip.id } });
            return r.ok ? ok('opened') : r;
          },
        ),
      );
    return { handlers };
  });
}
