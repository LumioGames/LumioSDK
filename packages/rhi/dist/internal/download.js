import { fail, ok } from '../result.js';
/** A cross-origin child cannot inspect frameElement. Its launcher can declare the sandbox grant. */
export function allowsDownload(win, declared = false) {
    if (!win)
        return declared;
    try {
        if (win === win.top)
            return true;
        const frame = win.frameElement;
        if (!frame)
            return declared;
        return (!frame.hasAttribute('sandbox') ||
            (frame.getAttribute('sandbox') ?? '').split(/\s+/).includes('allow-downloads'));
    }
    catch {
        return declared;
    }
}
export function downloadHandler(win, save) {
    if (save)
        return save;
    if (!win?.document?.createElement)
        return;
    return (image) => {
        let url = image.dataUrl ?? image.path;
        const object = image.file && URL.createObjectURL(image.file);
        if (object)
            url = object;
        try {
            if (!url)
                return fail('input.invalid', 'Expected a local image');
            if (!/^(data:image\/|blob:)/i.test(url)) {
                const resource = new URL(url, win.location.href);
                if (!['http:', 'https:', 'file:'].includes(resource.protocol) ||
                    resource.protocol !== win.location.protocol ||
                    resource.origin !== win.location.origin)
                    return fail('input.invalid', 'Expected a local image');
            }
            const link = win.document.createElement('a');
            if (!('download' in link))
                return fail('platform.not_wired');
            link.href = url;
            link.download = image.file?.name || 'image.png';
            win.document.body.appendChild(link);
            try {
                link.click();
            }
            finally {
                link.remove();
            }
            return ok('requested');
        }
        finally {
            if (object)
                setTimeout(() => URL.revokeObjectURL(object), 1000);
        }
    };
}
