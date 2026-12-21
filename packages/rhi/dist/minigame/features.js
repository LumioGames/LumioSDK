import { fail, ok } from '../result.js';
import { completed } from './runtime.js';
export { inviteQuery, readInviteQuery } from './share.js';
import { inviteQuery } from './share.js';
export async function openPrivacyContract(rt, platform) {
    // The native viewer must start in the original tap, before any settings lookup.
    const r = await completed(rt.call('openPrivacyContract'));
    if (r.ok || r.code === 'user.cancel' || rt.ctx.signal.aborted)
        return r;
    try {
        console.warn(`[rhi:${platform}] openPrivacyContract failed:`, r.detail ?? r.code);
    }
    catch {
        // A host without a working console can still present the summary.
    }
    if (!rt.has('showModal'))
        return r;
    let copy = {};
    try {
        const custom = rt.options.privacyContract;
        copy = (typeof custom === 'function' ? custom() : custom) ?? {};
    }
    catch {
        // A failed localization lookup should still leave the default guidance available.
    }
    let title = copy.title?.trim();
    if (!title && rt.has('getPrivacySetting')) {
        const setting = await rt.call('getPrivacySetting');
        if (setting.ok && typeof setting.value?.privacyContractName === 'string')
            title = setting.value.privacyContractName.trim();
    }
    const host = platform === 'wechat' ? '微信' : '抖音';
    const modal = await rt.call('showModal', {
        title: title || '用户隐私保护指引',
        content: copy.content ??
            `本小游戏严格遵守${host}官方《用户隐私保护指引》，仅在您主动使用昵称头像上榜、好友排行、保存分享图或复制内容时经官方授权处理对应信息，不收集无关个人数据。您也可随时在${host}小游戏右上角「···」→「设置」中查看与管理隐私授权。`,
        showCancel: false,
        confirmText: copy.confirmText ?? '知道了',
    });
    return modal.ok ? ok(undefined) : r;
}
export function miniShare(rt, callbacks, imageArgs) {
    if (!rt.has('shareAppMessage'))
        return {};
    const invoke = async (args) => {
        if (!callbacks) {
            rt.invoke('shareAppMessage', args);
            return ok('requested');
        }
        const r = await rt.call('shareAppMessage', args);
        return r.ok ? ok('opened') : r;
    };
    return {
        'share.link': (p) => {
            const imageUrl = p.imageUrl ?? rt.options.passiveShare?.()?.imageUrl;
            return invoke({
                title: p.title ?? p.text,
                ...(imageUrl ? { imageUrl } : {}),
                query: inviteQuery(p.inviteCode, rt.options.inviteParam, p.params),
            });
        },
        'share.image': (image) => image.path
            ? invoke({ title: image.title, ...imageArgs(image) })
            : fail('input.invalid', 'Expected a native image path'),
    };
}
const MAX_SHARED_CANVAS_PX = 2048;
function probeOpenDataContext(rt, hasCustomView) {
    if (!rt.has('getOpenDataContext'))
        return false;
    try {
        const context = rt.invoke('getOpenDataContext');
        if (!context || typeof context !== 'object')
            return false;
        return hasCustomView ? true : Boolean(context.canvas && typeof context.postMessage === 'function');
    }
    catch {
        return false;
    }
}
export function openData(rt, friends, withOrder) {
    const handlers = {};
    if (rt.has('setUserCloudStorage'))
        handlers['leaderboard.submit'] = async (board, score, extra) => {
            const rows = rt.options.openDataScores?.(board, score, extra) ?? [{ key: board, value: String(score) }];
            if (!rows.length || rows.some((row) => !row.key || typeof row.value !== 'string'))
                return fail('input.invalid', 'Invalid open-data score fields');
            const r = await rt.call('setUserCloudStorage', {
                KVDataList: rows.map((row) => ({
                    key: row.key,
                    value: row.value,
                    ...(withOrder && { order: row.order ?? score }),
                })),
            });
            return r.ok ? ok({}) : r;
        };
    const open = rt.options.openDataView;
    let closeCurrent;
    let generation = 0;
    if (probeOpenDataContext(rt, Boolean(open))) {
        const show = async (view) => {
            let context;
            try {
                context = rt.invoke('getOpenDataContext');
            }
            catch {
                return fail('platform.not_wired', 'Open data context unavailable');
            }
            const cur = rt.currentLaunch();
            const rawTicket = cur.shareTicket ?? rt.cold.shareTicket;
            const shareTicket = typeof rawTicket === 'string' && rawTicket.trim() ? rawTicket.trim() : undefined;
            const active = ++generation;
            closeCurrent?.();
            if (open) {
                if (!context || typeof context !== 'object')
                    return fail('platform.not_wired', 'Missing open data context');
                const r = await open(context, view, { shareTicket });
                if (!r.ok)
                    return r;
                const supplied = r.value;
                if (active !== generation || rt.ctx.signal.aborted) {
                    if (supplied?.mode === 'canvas')
                        supplied.close();
                    return fail('user.cancel');
                }
                if (supplied?.mode !== 'canvas')
                    return ok({ mode: 'native' });
                let closed = false;
                const close = () => {
                    if (closed)
                        return;
                    closed = true;
                    closeCurrent = undefined;
                    rt.ctx.signal.removeEventListener('abort', close);
                    supplied.close();
                };
                closeCurrent = close;
                rt.ctx.onCleanup(close);
                return ok({
                    mode: 'canvas',
                    draw: (target, area) => {
                        if (!closed)
                            supplied.draw(target, area);
                    },
                    page: (delta) => {
                        if (!closed)
                            supplied.page(delta);
                    },
                    close,
                });
            }
            if (!context?.canvas || typeof context.postMessage !== 'function')
                return fail('platform.not_wired', 'Missing shared canvas');
            const odc = context;
            const kind = view === 'friends'
                ? 'friends.list'
                : view.period && view.period !== 'all'
                    ? 'board.' + view.period
                    : view.scope === 'friends'
                        ? 'board.friends'
                        : 'board.global';
            odc.postMessage({
                t: 'show',
                view,
                kind,
                labels: rt.options.openDataLabels?.() ?? {},
                w: odc.canvas.width,
                h: odc.canvas.height,
                ...(shareTicket ? { shareTicket } : {}),
                now: Date.now(),
            });
            let closed = false;
            let lastW = 0;
            let lastH = 0;
            let lastScale = 0;
            const handle = {
                mode: 'canvas',
                draw(target, area) {
                    if (closed)
                        return;
                    const ctx = target;
                    const scaled = rt.options.openDataScale?.(target, area);
                    if (scaled && scaled.scale > 1) {
                        let scale = scaled.scale;
                        const maxDim = Math.max(area.w, area.h);
                        if (maxDim > 0 && maxDim * scale > MAX_SHARED_CANVAS_PX) {
                            scale = Math.max(1, MAX_SHARED_CANVAS_PX / maxDim);
                        }
                        const pw = Math.max(1, Math.round(area.w * scale));
                        const ph = Math.max(1, Math.round(area.h * scale));
                        if (area.w !== lastW ||
                            area.h !== lastH ||
                            Math.abs(scale - lastScale) > 1e-4 ||
                            odc.canvas.width !== pw ||
                            odc.canvas.height !== ph) {
                            lastW = area.w;
                            lastH = area.h;
                            lastScale = scale;
                            odc.canvas.width = pw;
                            odc.canvas.height = ph;
                            odc.postMessage({ t: 'resize', w: area.w, h: area.h, scale });
                        }
                        ctx.imageSmoothingEnabled = false;
                        if (Math.abs(scale - scaled.scale) < 1e-4 &&
                            typeof ctx.save === 'function' &&
                            typeof ctx.setTransform === 'function' &&
                            typeof ctx.restore === 'function') {
                            ctx.save();
                            ctx.setTransform(1, 0, 0, 1, scaled.ox ?? 0, scaled.oy ?? 0);
                            ctx.imageSmoothingEnabled = false;
                            ctx.drawImage(odc.canvas, 0, 0, pw, ph, Math.round(area.x * scale), Math.round(area.y * scale), pw, ph);
                            ctx.restore();
                        }
                        else {
                            ctx.drawImage(odc.canvas, area.x, area.y, area.w, area.h);
                        }
                        return;
                    }
                    if (odc.canvas.width !== area.w || odc.canvas.height !== area.h) {
                        odc.canvas.width = area.w;
                        odc.canvas.height = area.h;
                        odc.postMessage({ t: 'resize', w: area.w, h: area.h });
                    }
                    target.drawImage(odc.canvas, area.x, area.y, area.w, area.h);
                },
                page(delta) {
                    if (!closed)
                        odc.postMessage({ t: 'page', delta });
                },
                close() {
                    if (closed)
                        return;
                    closed = true;
                    closeCurrent = undefined;
                    rt.ctx.signal.removeEventListener('abort', handle.close);
                    odc.postMessage({ t: 'hide' });
                },
            };
            closeCurrent = handle.close;
            rt.ctx.onCleanup(handle.close);
            return ok(handle);
        };
        handlers['leaderboard.openView'] = show;
        if (friends)
            handlers['friends.openView'] = () => show('friends');
    }
    return handlers;
}
export function sidebar(rt, matches) {
    const handlers = { 'revisit.check': () => ok(matches(rt.launch)) };
    if (rt.has('checkScene') && rt.has('navigateToScene'))
        handlers['revisit.open'] = async () => {
            const r = await rt.call('checkScene', { scene: 'sidebar' });
            if (!r.ok)
                return r;
            return r.value.isExist
                ? completed(rt.call('navigateToScene', { scene: 'sidebar' }))
                : fail('platform.not_granted', 'Sidebar unavailable');
        };
    if (rt.has('addShortcut'))
        handlers['shortcut.add'] = () => completed(rt.call('addShortcut'));
    return handlers;
}
