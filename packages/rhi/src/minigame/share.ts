import type { Handlers } from '../contract.js';
import { fail, ok } from '../result.js';
import type { MiniRuntime } from './runtime.js';

export function inviteQuery(code?: string, key = 'inv'): string {
  return code ? encodeURIComponent(key) + '=' + encodeURIComponent(code).replace(/%20/g, '+') : '';
}
export function inviteFromLaunch(query?: Record<string, string>, key = 'inv'): string | null {
  return query?.[key] || query?.inv || query?.invite || null;
}
export function readInviteQuery(query?: string, key = 'inv'): string | null {
  for (const name of [key, 'inv', 'invite']) {
    const prefix = encodeURIComponent(name) + '=';
    const part = query?.split('&').find((item) => item.startsWith(prefix));
    if (part)
      try {
        return decodeURIComponent(part.slice(prefix.length).replace(/\+/g, ' ')) || null;
      } catch {
        return null;
      }
  }
  return null;
}
export function album(rt: MiniRuntime): Handlers {
  if (!rt.has('saveImageToPhotosAlbum')) return {};
  return {
    async 'media.saveImage'(image) {
      if (!image.path) return fail('input.invalid', 'Expected a native image path');
      const save = () => rt.call('saveImageToPhotosAlbum', { filePath: image.path });
      let r = await save();
      if (
        !r.ok &&
        (r.code === 'platform.not_granted' || /auth.*den(y|ied)|permission|authorize:fail/i.test(r.detail ?? ''))
      ) {
        if (!rt.has('openSetting')) return { ...r, code: 'platform.not_granted' };
        const settings = await rt.call<{ authSetting?: Record<string, boolean> }>('openSetting');
        if (!settings.ok) return settings.code === 'user.cancel' ? ok('cancelled') : settings;
        if (
          !settings.value.authSetting?.['scope.writePhotosAlbum'] &&
          !settings.value.authSetting?.['scope.album']
        )
          return { ...r, code: 'platform.not_granted' };
        r = await save();
      }
      return r.ok ? ok('saved') : r.code === 'user.cancel' ? ok('cancelled') : r;
    },
  };
}
