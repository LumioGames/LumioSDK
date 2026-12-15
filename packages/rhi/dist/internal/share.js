import { fail, mapError, ok } from '../result.js';
import { sanitizeLaunchParams } from './studio.js';
export function inviteFrom(read, name = 'inv') {
    return read(name) || read('inv') || read('invite') || null;
}
export function publicLink(options, link) {
    try {
        const url = new URL(options.publicUrl || link.url || '');
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
            throw Error();
        const extra = sanitizeLaunchParams(link.params);
        for (const [k, v] of Object.entries(extra))
            url.searchParams.set(k, v);
        if (link.inviteCode)
            url.searchParams.set(options.inviteParam || 'inv', link.inviteCode);
        return ok(url.href);
    }
    catch {
        return fail('input.invalid', 'Expected a public HTTP(S) share URL');
    }
}
export function clipboard(nav = globalThis.navigator, doc = globalThis.document, manual) {
    if (!nav?.clipboard?.writeText && !doc?.execCommand && !manual)
        return;
    return async (text) => {
        let failure;
        try {
            if (nav?.clipboard?.writeText)
                return await nav.clipboard.writeText(text);
        }
        catch (e) {
            failure = e;
        }
        if (doc?.execCommand && doc.body) {
            const field = doc.createElement('textarea');
            field.value = text;
            field.style.cssText = 'position:fixed;opacity:0';
            const focus = doc.activeElement;
            doc.body.appendChild(field);
            try {
                field.select();
                if (doc.execCommand('copy'))
                    return;
            }
            catch (e) {
                failure = e;
            }
            finally {
                field.remove();
                focus?.focus?.();
            }
        }
        if (manual)
            return manual(text);
        throw failure ?? new Error('platform.not_granted');
    };
}
export function copyLink(options, copy) {
    return async (link) => {
        const url = publicLink(options, link);
        if (!url.ok)
            return url;
        try {
            await copy([link.text, url.value].filter(Boolean).join(' '));
            return ok('copied');
        }
        catch (e) {
            return mapError(e);
        }
    };
}
