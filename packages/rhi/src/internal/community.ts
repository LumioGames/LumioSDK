import type { CommunityActions, CommunityLink, CommunityReceipt } from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';

export async function openCommunity(
  actions: CommunityActions,
  link: CommunityLink,
): Promise<Result<CommunityReceipt>> {
  const { action, url } = link;
  if (url !== undefined) {
    try {
      const valid =
        typeof URL === 'function'
          ? ['https:', 'http:'].includes(new URL(url).protocol)
          : /^https?:\/\/[^/\s?#\\]+(?:[/?#][^\s\\]*)?$/i.test(url);
      if (!valid) return fail('input.invalid', 'Expected HTTP(S) URL');
    } catch {
      return fail('input.invalid', 'Expected absolute URL');
    }
  }
  if ((action === 'copyUrl' || action === 'openUrl') && !url) return fail('input.invalid', 'Missing URL');
  async function attempt(which: typeof action): Promise<Result<void>> {
    try {
      return (await actions[which]?.({ ...link, action: which })) ?? fail('platform.not_wired', which);
    } catch (error) {
      return mapError(error);
    }
  }
  const primary = await attempt(action);
  if (primary.ok) return ok({ action });
  if (!url || action === 'copyUrl' || !actions.copyUrl) return primary;
  const copied = await attempt('copyUrl');
  return copied.ok ? ok({ action: 'copyUrl', fallbackFrom: action }) : copied;
}
