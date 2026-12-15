import { buildQueryString, sanitizeLaunchParams } from '../internal/studio.js';
import { fail, ok } from '../result.js';
export function inviteQuery(code, key = 'inv', params) {
    return buildQueryString(code, key, params);
}
export function launchParamsFrom(query) {
    return sanitizeLaunchParams(query);
}
export function inviteFromLaunch(query, key = 'inv') {
    return query?.[key] || query?.inv || query?.invite || null;
}
export function readInviteQuery(query, key = 'inv') {
    for (const name of [key, 'inv', 'invite']) {
        const prefix = encodeURIComponent(name) + '=';
        const part = query?.split('&').find((item) => item.startsWith(prefix));
        if (part)
            try {
                return decodeURIComponent(part.slice(prefix.length).replace(/\+/g, ' ')) || null;
            }
            catch {
                return null;
            }
    }
    return null;
}
export function album(rt) {
    if (!rt.has('saveImageToPhotosAlbum'))
        return {};
    return {
        async 'media.saveImage'(image) {
            if (!image.path)
                return fail('input.invalid', 'Expected a native image path');
            const save = () => rt.call('saveImageToPhotosAlbum', { filePath: image.path });
            let r = await save();
            if (!r.ok &&
                (r.code === 'platform.not_granted' || /auth.*den(y|ied)|permission|authorize:fail/i.test(r.detail ?? ''))) {
                if (!rt.has('openSetting'))
                    return { ...r, code: 'platform.not_granted' };
                const settings = await rt.call('openSetting');
                if (!settings.ok)
                    return settings.code === 'user.cancel' ? ok('cancelled') : settings;
                if (!settings.value.authSetting?.['scope.writePhotosAlbum'] &&
                    !settings.value.authSetting?.['scope.album'])
                    return { ...r, code: 'platform.not_granted' };
                r = await save();
            }
            return r.ok ? ok('saved') : r.code === 'user.cancel' ? ok('cancelled') : r;
        },
    };
}
