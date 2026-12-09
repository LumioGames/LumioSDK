import type { CommunityActions } from '../contract.js';
import { ok } from '../result.js';
import { completed, miniDriver, nativeButton, profileHandler, type MiniOptions } from '../minigame/runtime.js';
import { inviteQuery, miniShare, openData } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { highlightRanges, recorder } from '../minigame/recorder.js';

interface WxRecorder {
  start(o: { duration: number }): unknown;
  stop(): unknown;
  on(event: string, cb: (value: { duration?: number }) => void): void;
  off?(event: string, cb: (value: { duration?: number }) => void): void;
}
export interface WechatOptions extends MiniOptions {
  readonly weData?: boolean;
  /** Enable wx.openCustomerServiceConversation for the 'site' entry only when customer service is staffed/configured. */
  readonly serviceChat?: boolean;
}
export function createWechatDriver(options: WechatOptions = {}) {
  return miniDriver(
    'wechat',
    'wx',
    options,
    (rt) => {
      const handlers = {
        ...miniShare(rt, false, (p) => ({ imageUrl: p.path })),
        ...openData(rt, true, false),
        ...profileHandler(rt, true),
        ...rewardedAds(rt),
        ...interstitialAds(rt),
        ...bannerAds(rt, 'createCustomAd', { adIntervals: 30 }),
      };
      if (rt.has('requirePrivacyAuthorize'))
        handlers['compliance.privacy'] = async () => {
          const r = await completed(rt.call('requirePrivacyAuthorize'));
          return !r.ok &&
            (r.code === 'user.cancel' ||
              r.code === 'platform.not_granted' ||
              /deny|denied|disagree|not authorized|refus|拒绝/i.test(r.detail ?? ''))
            ? { ...r, code: 'user.denied_privacy' }
            : r;
        };
      if (options.weData && rt.has('reportEvent'))
        handlers['analytics.track'] = (event) => {
          rt.invoke('reportEvent', event.name, event.props ?? {});
          return ok('submitted');
        };
      if (rt.has('createFeedbackButton'))
        handlers['compliance.feedback'] = () => completed(nativeButton(rt, 'createFeedbackButton'));
      const community: CommunityActions = {};
      if (rt.has('openCustomerServiceConversation'))
        community.serviceChat = () => completed(rt.call('openCustomerServiceConversation'));
      if (rt.has('createGameClubButton'))
        community.gameClub = () => completed(nativeButton(rt, 'createGameClubButton', { icon: 'green' }));
      if (rt.has('getGameRecorder') && rt.has('operateGameRecorderVideo'))
        Object.assign(
          handlers,
          recorder(
            rt,
            () => {
              const rec = rt.invoke<WxRecorder>('getGameRecorder');
              return {
                start: (duration) => rec.start({ duration }),
                stop: () => rec.stop(),
                subscribe(end, error) {
                  const stop = (e: { duration?: number }) => end(undefined, e?.duration);
                  rec.on('stop', stop);
                  rec.on('error', error);
                  return () => {
                    rec.off?.('stop', stop);
                    rec.off?.('error', error);
                  };
                },
              };
            },
            async (clip, link) => {
              const r = await rt.call('operateGameRecorderVideo', {
                timeRange: highlightRanges(clip),
                query: inviteQuery(link?.inviteCode, options.inviteParam),
              });
              return r.ok ? ok('opened') : r;
            },
          ),
        );
      return {
        handlers,
        community,
        resolveCommunity({ entry, actions, hasFeedback, target }) {
          if (entry === 'feedback') {
            return hasFeedback ? { state: 'available', action: 'feedback' } : { state: 'off' };
          }
          if (entry === 'group') {
            return actions.gameClub
              ? { state: 'available', action: 'gameClub' }
              : { state: 'off', reason: 'WeChat requires native Game Club for community entry' };
          }
          if (entry === 'site') {
            return options.serviceChat === true && actions.serviceChat
              ? { state: 'available', action: 'serviceChat' }
              : { state: 'off', reason: 'WeChat forbids external website links without serviceChat' };
          }
          if ((entry === 'terms' || entry === 'privacy') && target?.url && actions.copyUrl) {
            return { state: 'available', action: 'copyUrl' };
          }
          return { state: 'off', reason: 'WeChat restricts off-platform traffic diversion' };
        },
      };
    },
    { privacy: 'platform' },
  );
}
