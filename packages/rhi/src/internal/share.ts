import type { Handler, ShareLink, ShareOptions } from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';
import { sanitizeLaunchParams } from './studio.js';

export function inviteFrom(read: (name: string) => string | null | undefined, name = 'inv') {
  return read(name) || read('inv') || read('invite') || null;
}
export function publicLink(options: ShareOptions, link: ShareLink): Result<string> {
  try {
    const url = new URL(options.publicUrl || link.url || '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error();
    const extra = sanitizeLaunchParams(link.params);
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
    if (link.inviteCode) url.searchParams.set(options.inviteParam || 'inv', link.inviteCode);
    return ok(url.href);
  } catch {
    return fail('input.invalid', 'Expected a public HTTP(S) share URL');
  }
}
export type CopyText = (text: string) => Promise<void>;
export function clipboard(
  nav = globalThis.navigator as Pick<Navigator, 'clipboard'> | undefined,
  doc = globalThis.document,
  manual?: CopyText,
): CopyText | undefined {
  if (!nav?.clipboard?.writeText && !doc?.execCommand && !manual) return;
  return async (text) => {
    let failure: unknown;
    try {
      if (nav?.clipboard?.writeText) return await nav.clipboard.writeText(text);
    } catch (e) {
      failure = e;
    }
    if (doc?.execCommand && doc.body) {
      const field = doc.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;opacity:0';
      const focus = doc.activeElement as HTMLElement | null;
      doc.body.appendChild(field);
      try {
        field.select();
        if (doc.execCommand('copy')) return;
      } catch (e) {
        failure = e;
      } finally {
        field.remove();
        focus?.focus?.();
      }
    }
    if (manual) return manual(text);
    throw failure ?? new Error('platform.not_granted');
  };
}
export function copyLink(options: ShareOptions, copy: CopyText): Handler<'share.copyLink'> {
  return async (link) => {
    const url = publicLink(options, link);
    if (!url.ok) return url;
    try {
      await copy([link.text, url.value].filter(Boolean).join(' '));
      return ok('copied');
    } catch (e) {
      return mapError(e);
    }
  };
}
