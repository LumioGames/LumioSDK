import { fail, ok } from '../result.js';
import { completed, createNativeHotspots, miniDriver, nativeButton, profileHandler } from '../minigame/runtime.js';
import { inviteQuery, miniShare, openData, openPrivacyContract } from '../minigame/features.js';
import { rewardedAds, interstitialAds, bannerAds } from '../minigame/ads.js';
import { highlightRanges, recorder } from '../minigame/recorder.js';
const NATIVE_DESTROY_DELAY_MS = 600;
const DEFAULT_CHALLENGE_RE = /下战书|摆摊|挣了|净赚|challenge/i;
export function createWechatDriver(options = {}) {
    return miniDriver('wechat', 'wx', options, (rt) => {
        const handlers = {
            ...miniShare(rt, false, (p) => ({ imageUrl: p.path })),
            ...openData(rt, true, false),
            ...profileHandler(rt, true),
            ...rewardedAds(rt),
            ...interstitialAds(rt),
            ...bannerAds(rt, 'createCustomAd', { adIntervals: options.bannerAdIntervals ?? 30 }),
        };
        const passivePayload = (square = false) => {
            const { title, text, inviteCode, imageUrl, timelineImageUrl } = options.passiveShare?.() ?? {};
            const query = inviteQuery(inviteCode, options.inviteParam);
            const img = square ? (timelineImageUrl === undefined ? imageUrl : timelineImageUrl) : imageUrl;
            return {
                ...(title ?? text ? { title: title ?? text } : {}),
                ...(img ? { imageUrl: img } : {}),
                ...(query ? { query } : {}),
            };
        };
        rt.on('ShareTimeline', () => passivePayload(true));
        rt.on('AddToFavorites', () => passivePayload(true));
        if (options.messageToFriendScene !== false && rt.has('setMessageToFriendQuery')) {
            try {
                rt.invoke('setMessageToFriendQuery', { shareMessageToFriendScene: options.messageToFriendScene ?? 1 });
            }
            catch {
                // Ignore runtimes that reject setMessageToFriendQuery outside supported scenes.
            }
        }
        if (rt.has('showShareImageMenu')) {
            const baseShareImage = handlers['share.image'];
            handlers['share.image'] = async (image) => {
                if (!image.path)
                    return fail('input.invalid', 'Expected a native image path');
                const menu = await rt.call('showShareImageMenu', { path: image.path, needShowEntrance: true });
                if (menu.ok)
                    return ok('opened');
                if (menu.code === 'user.cancel')
                    return menu;
                return baseShareImage ? baseShareImage(image) : menu;
            };
        }
        const rankScoreKey = options.rankScoreKey?.trim();
        if (rankScoreKey && rt.has('getRankManager')) {
            let rm = null;
            try {
                const candidate = rt.invoke('getRankManager');
                if (candidate && typeof candidate.update === 'function')
                    rm = candidate;
            }
            catch {
                rm = null;
            }
            if (rm) {
                const manager = rm;
                let lastRankScore = null;
                let pendingChallengeUpdate = false;
                if (typeof manager.onChallengeStart === 'function') {
                    const onChallenge = () => { };
                    manager.onChallengeStart(onChallenge);
                    rt.ctx.onCleanup(() => {
                        try {
                            manager.offChallengeStart?.(onChallenge);
                        }
                        catch {
                            // Ignore host cleanup errors.
                        }
                    });
                }
                const baseSubmit = handlers['leaderboard.submit'];
                if (baseSubmit) {
                    handlers['leaderboard.submit'] = async (board, score, extra) => {
                        const r = await baseSubmit(board, score, extra);
                        const rounded = Math.round(score);
                        if (r.ok && Number.isInteger(rounded) && rounded > 0) {
                            try {
                                manager.update({
                                    scoreKey: rankScoreKey,
                                    score: rounded,
                                    success() {
                                        lastRankScore = rounded;
                                        pendingChallengeUpdate = true;
                                    },
                                    fail() { },
                                });
                            }
                            catch {
                                // Never fail primary leaderboard submission if Arena gameplay ID is not yet enabled in MP backend.
                            }
                        }
                        return r;
                    };
                }
                const baseShareLink = handlers['share.link'];
                if (baseShareLink && typeof manager.createChallenge === 'function') {
                    handlers['share.link'] = (link) => {
                        const isChallenge = options.isChallengeShare
                            ? options.isChallengeShare(link)
                            : DEFAULT_CHALLENGE_RE.test(`${link.title ?? ''} ${link.text ?? ''}`);
                        if (lastRankScore === null || !isChallenge)
                            return baseShareLink(link);
                        return (async () => {
                            if (!pendingChallengeUpdate) {
                                const up = await new Promise((resolve) => {
                                    try {
                                        manager.update({
                                            scoreKey: rankScoreKey,
                                            score: lastRankScore,
                                            success: () => resolve(true),
                                            fail: () => resolve(false),
                                        });
                                    }
                                    catch {
                                        resolve(false);
                                    }
                                });
                                if (!up)
                                    return baseShareLink(link);
                                pendingChallengeUpdate = true;
                            }
                            const ch = await new Promise((resolve) => {
                                try {
                                    manager.createChallenge({
                                        scoreKey: rankScoreKey,
                                        success: () => resolve({ ok: true, errMsg: '' }),
                                        fail: (e) => resolve({ ok: false, errMsg: e?.errMsg ?? 'fail' }),
                                    });
                                }
                                catch (e) {
                                    resolve({ ok: false, errMsg: e instanceof Error ? e.message : String(e) });
                                }
                            });
                            if (ch.ok) {
                                pendingChallengeUpdate = false;
                                return ok('opened');
                            }
                            if (/cancel|取消/i.test(ch.errMsg))
                                return fail('user.cancel');
                            return baseShareLink(link);
                        })();
                    };
                }
            }
        }
        if (rt.has('checkIsAddedToMyMiniProgram') || rt.has('showModal')) {
            let addedToMyMiniProgram = false;
            const refreshAdded = () => {
                if (!rt.has('checkIsAddedToMyMiniProgram'))
                    return;
                void rt.call('checkIsAddedToMyMiniProgram').then((r) => {
                    if (r.ok)
                        addedToMyMiniProgram = Boolean(r.value?.added);
                });
            };
            refreshAdded();
            rt.on('Show', refreshAdded);
            const isRevisitScene = (scene) => {
                const s = String(scene ?? '');
                return s === '1104' || s === '1103' || (addedToMyMiniProgram && s === '1089');
            };
            handlers['revisit.check'] = () => ok(isRevisitScene(rt.currentLaunch().scene) || isRevisitScene(rt.cold.scene));
            handlers['revisit.open'] = async () => {
                if (rt.has('checkIsAddedToMyMiniProgram')) {
                    const chk = await rt.call('checkIsAddedToMyMiniProgram');
                    if (chk.ok)
                        addedToMyMiniProgram = Boolean(chk.value?.added);
                }
                if (isRevisitScene(rt.currentLaunch().scene) || isRevisitScene(rt.cold.scene))
                    return ok(undefined);
                if (rt.has('showModal')) {
                    const guide = typeof options.revisitGuide === 'function' ? options.revisitGuide() : (options.revisitGuide ?? {});
                    const content = addedToMyMiniProgram
                        ? (guide.addedContent ?? '已添加到「我的小程序」！下次从微信聊天页下拉「我的小程序」进来，当天直接免广告。')
                        : (guide.notAddedContent ?? '点右上角「···」→「添加到我的小程序」，再从微信聊天页下拉「我的小程序」进来，当天直接免广告。');
                    const m = await rt.call('showModal', {
                        title: guide.title ?? '常客礼',
                        content,
                        showCancel: false,
                        confirmText: guide.confirmText ?? '知道了',
                    });
                    if (!m.ok)
                        return m;
                }
                return ok(undefined);
            };
        }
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
            handlers['compliance.feedback'] = () => completed(nativeButton(rt, 'createFeedbackButton', {}, { deferDestroyMs: NATIVE_DESTROY_DELAY_MS }));
        const community = {};
        if (rt.has('openCustomerServiceConversation'))
            community.serviceChat = () => completed(rt.call('openCustomerServiceConversation'));
        if (rt.has('createGameClubButton'))
            community.gameClub = () => completed(nativeButton(rt, 'createGameClubButton', { icon: 'green' }, { deferDestroyMs: NATIVE_DESTROY_DELAY_MS }));
        if (rt.has('openPrivacyContract'))
            community.openPrivacy = () => openPrivacyContract(rt, 'wechat');
        if (rt.has('getGameRecorder') && rt.has('operateGameRecorderVideo'))
            Object.assign(handlers, recorder(rt, () => {
                const rec = rt.invoke('getGameRecorder');
                return {
                    start: (duration) => rec.start({ duration }),
                    stop: () => rec.stop(),
                    subscribe(end, error) {
                        const stop = (e) => end(undefined, e?.duration);
                        rec.on('stop', stop);
                        rec.on('error', error);
                        return () => {
                            rec.off?.('stop', stop);
                            rec.off?.('error', error);
                        };
                    },
                };
            }, async (clip, link) => {
                const r = await rt.call('operateGameRecorderVideo', {
                    timeRange: highlightRanges(clip),
                    query: inviteQuery(link?.inviteCode, options.inviteParam),
                });
                return r.ok ? ok('opened') : r;
            }));
        const defaultGrowthTasks = [];
        if (rt.has('createGameClubButton'))
            defaultGrowthTasks.push('community_post');
        if (rt.has('checkIsAddedToMyMiniProgram') || rt.has('showModal'))
            defaultGrowthTasks.push('revisit');
        if (options.adUnits?.rewarded)
            defaultGrowthTasks.push('support_author');
        return {
            handlers,
            community,
            nativeHotspots: createNativeHotspots(rt, ['gameClub', 'feedback', 'profile']),
            studio: {
                platformKeys: ['wechat'],
                catalogMode: 'bundled-only',
                defaultGrowthTasks,
                allowRemoteCatalog: false,
            },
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
                if (entry === 'privacy') {
                    return actions.openPrivacy
                        ? { state: 'available', action: 'openPrivacy' }
                        : { state: 'off', reason: 'WeChat requires wx.openPrivacyContract to open privacy policy in-app' };
                }
                if (entry === 'terms') {
                    return { state: 'off', reason: 'WeChat forbids external legal URL links without an in-app viewer' };
                }
                return { state: 'off', reason: 'WeChat restricts off-platform traffic diversion' };
            },
        };
    }, {
        privacyPolicy: {
            mode: 'platform',
            gatedScopes: ['personal'],
            autoPromptScopes: ['personal'],
            allowAccountProbeBeforeConsent: false,
        },
    });
}
