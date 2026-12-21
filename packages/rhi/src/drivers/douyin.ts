import type { CommunityActions, MaybePromise } from '../contract.js';
import { autoPromptPrivacy } from '../internal/privacy.js';
import { completed, miniDriver, profileHandler, type MiniOptions } from '../minigame/runtime.js';
import { inviteQuery, miniShare, openPrivacyContract, sidebar } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { recorder } from '../minigame/recorder.js';
import { fail, ok, type Result } from '../result.js';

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
  recordClip?(o: { timeRange: number[]; success(v: { index: number }): void; fail(e: unknown): void }): void;
  clipVideo?(o: {
    path: string;
    clipRange?: number[];
    timeRange?: number[];
    success(v: { videoPath: string }): void;
    fail(e: unknown): void;
  }): void;
  onStop(cb: (r: { videoPath: string }) => void): void;
  offStop?(cb: (r: { videoPath: string }) => void): void;
  onError(cb: (e: unknown) => void): void;
  offError?(cb: (e: unknown) => void): void;
}
export interface DouyinOptions extends MiniOptions {
  /** Optional custom native-authorization UI. Resolve only after the player's decision. */
  readonly requestPrivacyConsent?: (referrer?: string) => MaybePromise<boolean>;
}
export function createDouyinDriver(options: DouyinOptions = {}) {
  return miniDriver(
    'douyin',
    'tt',
    options,
    (rt) => {
      let consent = false;
      rt.beforeLogin = async () => {
        if (!rt.has('getPrivacySetting')) return consent ? ok(undefined) : fail('user.denied_privacy');
        const r = await rt.call<{ needAuthorization: boolean }>('getPrivacySetting');
        if (!r.ok) return r;
        consent = r.value.needAuthorization === false;
        return consent ? ok(undefined) : fail('user.denied_privacy');
      };
      if (options.requestPrivacyConsent)
        rt.on(
          'NeedPrivacyAuthorization',
          async (resolve: (answer: { event: 'agree' | 'disagree' }) => void, info?: { referrer?: string }) => {
            let agree = false;
            try {
              agree = await options.requestPrivacyConsent!(info?.referrer);
            } catch {
              agree = false;
            } finally {
              resolve({ event: agree && !rt.ctx.signal.aborted ? 'agree' : 'disagree' });
            }
          },
        );
      const handlers = {
        ...profileHandler(rt, false, 'getUserProfile', { desc: options.button?.text ?? '显示玩家昵称和头像' }),
        ...miniShare(rt, true, (p) => ({ channel: 'picture', extra: { picturePath: [p.path] } })),
        ...sidebar(rt, (info) => info.launch_from === 'homepage' && info.location === 'sidebar_card'),
        ...rewardedAds(rt, adErrors),
        ...interstitialAds(rt, adErrors),
        ...bannerAds(rt, 'createBannerAd', {}, adErrors),
      };
      // On game hosts without a preflight prompt, a player's profile gesture triggers the native consent flow.
      const profileTriggersPrivacy =
        !rt.has('requirePrivacyAuthorize') && rt.has('onNeedPrivacyAuthorization') && rt.has('getUserProfile');
      if (profileTriggersPrivacy)
        handlers.profile = async () => {
          const privacy = autoPromptPrivacy(rt.ctx, 'personal');
          const r = await rt.call<{ userInfo?: { nickName?: string; avatarUrl?: string } }>('getUserProfile', {
            desc: options.button?.text ?? '显示玩家昵称和头像',
          });
          if (!r.ok) {
            if (!/privacy.*(denied|not authorized)|隐私.*拒绝/i.test(r.detail ?? '')) return r;
            privacy?.restore('denied');
            return { ...r, code: 'user.denied_privacy' };
          }
          if (!r.value.userInfo?.nickName) return fail('platform.not_granted');
          const verified = await rt.beforeLogin!();
          if (!verified.ok) return verified;
          privacy?.restore('granted');
          const login = await rt.login();
          if (!login.ok) return login;
          const profile = { nickname: r.value.userInfo.nickName, avatarUrl: r.value.userInfo.avatarUrl || null };
          rt.setIdentity({ ...rt.identity, profile });
          return ok(profile);
        };
      if (rt.has('getPrivacySetting') || rt.has('requirePrivacyAuthorize'))
        handlers['compliance.privacy'] = async () => {
          const state = await rt.beforeLogin!();
          if (!state.ok) {
            if (state.code !== 'user.denied_privacy') return state;
            if (!rt.has('requirePrivacyAuthorize')) {
              if (
                !options.requestPrivacyConsent ||
                !(await options.requestPrivacyConsent()) ||
                rt.ctx.signal.aborted
              )
                return state;
              const verified = await rt.beforeLogin!();
              if (!verified.ok) return verified;
            } else {
              const r = await rt.call('requirePrivacyAuthorize');
              if (!r.ok)
                return r.code === 'user.cancel' ||
                  r.code === 'platform.not_granted' ||
                  /deny|denied|disagree|not authorized|refus|拒绝/i.test(r.detail ?? '')
                  ? { ...r, code: 'user.denied_privacy' }
                  : r;
              consent = true;
            }
          }
          void rt.login();
          return ok(undefined);
        };
      if (rt.has('openFeedback')) handlers['compliance.feedback'] = () => completed(rt.call('openFeedback'));
      const community: CommunityActions = {};
      if (rt.has('openAwemeUserProfile'))
        community.followAccount = () => completed(rt.call('openAwemeUserProfile'));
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
          return r.ok ? ok({ mode: 'native' }) : r;
        };
      let recording: TtRecorder | undefined;
      let indices: number[] = [];
      let clipped: Promise<Result<string>> | undefined;
      if (rt.has('getGameRecorderManager') && rt.has('shareAppMessage'))
        Object.assign(
          handlers,
          recorder(
            rt,
            () => {
              const rec = (recording = rt.invoke<TtRecorder>('getGameRecorderManager'));
              return {
                start: (duration) => {
                  indices = [];
                  clipped = undefined;
                  return rec.start({ duration });
                },
                mark:
                  rec.recordClip && rec.clipVideo
                    ? () => {
                        const active = indices;
                        return rt.wait<void>((done, reject) =>
                          rec.recordClip!({
                            timeRange: [5, 3],
                            success: ({ index }) => {
                              active.push(index);
                              done(ok(undefined));
                            },
                            fail: reject,
                          }),
                        );
                      }
                    : undefined,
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
            async (clip, link) => {
              let videoPath = clip.id;
              if (indices.length || (clip.durationMs ?? 0) > 60000) {
                if (!recording?.clipVideo) return fail('platform.not_wired', 'Native clipVideo unavailable');
                // Seven eight-second highlights fit within the sharing budget. A single mark uses native default order.
                const ranges =
                  indices.length > 1
                    ? { clipRange: indices.slice(-7) }
                    : indices.length
                      ? {}
                      : { timeRange: [60, 0] };
                const video = await (clipped ??= rt.wait<string>((done, reject) =>
                  recording!.clipVideo!({
                    path: clip.id,
                    ...ranges,
                    success: (v) =>
                      done(v.videoPath ? ok(v.videoPath) : fail('platform.error', 'Missing clipped video')),
                    fail: reject,
                  }),
                ));
                if (!video.ok) return video;
                videoPath = video.value;
              }
              const r = await rt.call('shareAppMessage', {
                channel: 'video',
                extra: { videoPath },
                query: inviteQuery(link?.inviteCode, options.inviteParam),
              });
              if (!r.ok && r.nativeCode === '21105') return { ...r, code: 'input.invalid' };
              return r.ok ? ok('opened') : r;
            },
            { minMs: 3000, minSeconds: 3, maxSeconds: 300 },
          ),
        );
      if (rt.has('showMoreGamesModal')) {
        handlers['studio.openMoreGames'] = async (games) => {
          const appLaunchOptions = games
            .map((g) => ({
              appId: g.target.appId?.trim() ?? '',
              ...(g.target.path ? { query: g.target.path } : {}),
            }))
            .filter((item) => item.appId.length > 0);
          if (appLaunchOptions.length === 0) return fail('input.invalid', 'Missing Douyin mini-program appId');
          const r = await rt.call('showMoreGamesModal', { appLaunchOptions });
          return r.ok ? ok({ gameId: games[0]!.gameId, method: 'moreGamesModal' as const }) : r;
        };
      }
      if (rt.has('openPrivacyContract'))
        community.openPrivacy = () => openPrivacyContract(rt, 'douyin');
      return {
        handlers,
        community,
        studio: {
          platformKeys: ['douyin'],
          catalogMode: 'bundled-only',
          defaultGrowthTasks: ['follow_author', 'revisit', 'shortcut', 'record_video'],
          allowRemoteCatalog: false,
        },
        resolveCommunity({ entry, actions, hasFeedback, target }) {
          if (entry === 'feedback') {
            return hasFeedback ? { state: 'available', action: 'feedback' } : { state: 'off' };
          }
          if (entry === 'group') {
            return actions.followAccount
              ? { state: 'available', action: 'followAccount' }
              : { state: 'off', reason: 'Douyin requires openAwemeUserProfile for community entry' };
          }
          if (entry === 'site') {
            return { state: 'off', reason: 'Douyin forbids off-platform website diversion' };
          }
          if (entry === 'privacy' && actions.openPrivacy) {
            return { state: 'available', action: 'openPrivacy' };
          }
          if ((entry === 'terms' || entry === 'privacy') && target?.url && actions.copyUrl) {
            return { state: 'available', action: 'copyUrl' };
          }
          return { state: 'off', reason: 'Douyin restricts off-platform traffic diversion' };
        },
        describe: (f, q) =>
          f === 'leaderboard.openView' && q && (q.kind !== 'top' || q.period === 'month' || q.cursor)
            ? { state: 'not_wired' }
            : undefined,
        gated: profileTriggersPrivacy
          ? ['leaderboard.submit', 'leaderboard.openView']
          : ['profile', 'leaderboard.submit', 'leaderboard.openView'],
      };
    },
    {
      homeProminent: true,
      privacyPolicy: {
        mode: 'platform',
        gatedScopes: ['personal'],
        autoPromptScopes: ['personal'],
        allowAccountProbeBeforeConsent: false,
      },
    },
  );
}
