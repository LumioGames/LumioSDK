import type {
  CommunityAction,
  CommunityActions,
  CommunityDecision,
  CommunityLink,
  CommunityPolicyContext,
  CommunityReceipt,
} from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';

export function isValidHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    return typeof URL === 'function'
      ? ['https:', 'http:'].includes(new URL(url).protocol)
      : /^https?:\/\/[^/\s?#\\]+(?:[/?#][^\s\\]*)?$/i.test(url);
  } catch {
    return false;
  }
}

export function resolveCommunityDecision(
  ctx: CommunityPolicyContext,
  custom?: (ctx: CommunityPolicyContext) => CommunityDecision | undefined,
): CommunityDecision {
  const override = custom?.(ctx);
  if (override) return override;

  const { entry, target, actions, uiHints, hasFeedback, hasDirectHandler, nativeCommunityOnly } = ctx;
  const hasUrl = isValidHttpUrl(target?.url);
  const hasQr = typeof target?.qrImage === 'string' && target.qrImage.length > 0;
  const canOpenUrl = !nativeCommunityOnly && uiHints.allowsPopups && typeof actions.openUrl === 'function';
  const canCopyUrl = !nativeCommunityOnly && typeof actions.copyUrl === 'function';
  const canShowQr = !nativeCommunityOnly && typeof actions.showQr === 'function';

  if (entry === 'feedback' && hasFeedback) {
    return { state: 'available', action: 'feedback' };
  }

  if (entry === 'group') {
    if (typeof actions.gameClub === 'function') return { state: 'available', action: 'gameClub' };
    if (typeof actions.openPost === 'function') return { state: 'available', action: 'openPost' };
    if (typeof actions.followAccount === 'function') return { state: 'available', action: 'followAccount' };
  }

  if (entry === 'site' && typeof actions.serviceChat === 'function') {
    return { state: 'available', action: 'serviceChat' };
  }

  if (nativeCommunityOnly) {
    return { state: 'off', reason: 'Platform forbids external off-platform community links' };
  }

  if (hasUrl) {
    if (canOpenUrl || hasDirectHandler) return { state: 'available', action: 'openUrl' };
    if (canCopyUrl) return { state: 'available', action: 'copyUrl' };
  }

  if (hasQr && canShowQr) {
    return { state: 'available', action: 'showQr' };
  }

  return { state: 'not_wired', reason: hasUrl ? 'No compatible community link transport' : 'Missing community URL' };
}

export async function openCommunity(
  actions: CommunityActions,
  link: CommunityLink,
): Promise<Result<CommunityReceipt>> {
  const { action, url } = link;
  if (url !== undefined) {
    if (!isValidHttpUrl(url)) {
      return fail('input.invalid', 'Expected HTTP(S) URL');
    }
  }
  if ((action === 'copyUrl' || action === 'openUrl') && !url) return fail('input.invalid', 'Missing URL');
  async function attempt(which: CommunityAction): Promise<Result<void>> {
    try {
      return (await actions[which]?.({ ...link, action: which })) ?? fail('platform.not_wired', which);
    } catch (error) {
      return mapError(error);
    }
  }
  const primary = await attempt(action);
  if (primary.ok) return ok({ action });
  if (primary.code === 'user.cancel') return primary;
  if (!url || action === 'copyUrl' || action === 'openPrivacy' || !actions.copyUrl) return primary;
  const copied = await attempt('copyUrl');
  return copied.ok ? ok({ action: 'copyUrl', fallbackFrom: action }) : copied;
}
