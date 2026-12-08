import type { CommunityActions } from '../contract.js';
import { ok } from '../result.js';
import { completed, miniDriver, nativeButton, profileHandler, type MiniOptions } from '../minigame/runtime.js';
import { miniShare, openData } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { recorder } from '../minigame/recorder.js';

interface WxRecorder {
  start(o: { duration: number }): unknown;
  stop(): unknown;
  on(event: string, cb: (value: { duration?: number }) => void): void;
  off?(event: string, cb: (value: { duration?: number }) => void): void;
}
export function createWechatDriver(options: MiniOptions = {}) {
  return miniDriver('wechat', 'wx', options, (rt) => {
    const handlers = {
      ...miniShare(rt, false, (p) => ({ imageUrl: p.path })),
      ...openData(rt, true, false),
      ...profileHandler(rt, true),
      ...rewardedAds(rt),
      ...interstitialAds(rt),
      ...bannerAds(rt, 'createCustomAd', { adIntervals: 30 }),
    };
    if (rt.has('requirePrivacyAuthorize'))
      handlers['compliance.privacy'] = () => completed(rt.call('requirePrivacyAuthorize'));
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
              start: () => rec.start({ duration: 60 }),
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
          async (clip) => {
            const r = await rt.call('operateGameRecorderVideo', { timeRange: [[0, clip.durationMs]] });
            return r.ok ? ok('opened') : r;
          },
        ),
      );
    return { handlers, community };
  });
}
