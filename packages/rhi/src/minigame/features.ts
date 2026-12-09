import type { BoardQuery, Handlers, ShareImage, ViewHandle } from '../contract.js';
import { fail, ok } from '../result.js';
import { completed, type LaunchInfo, type MiniRuntime } from './runtime.js';

export { inviteQuery, readInviteQuery } from './share.js';
import { inviteQuery } from './share.js';
export function miniShare(
  rt: MiniRuntime,
  callbacks: boolean,
  imageArgs: (image: ShareImage) => object,
): Handlers {
  if (!rt.has('shareAppMessage')) return {};
  const invoke = async (args: object) => {
    if (!callbacks) {
      rt.invoke('shareAppMessage', args);
      return ok('requested' as const);
    }
    const r = await rt.call('shareAppMessage', args);
    return r.ok ? ok('opened' as const) : r;
  };
  return {
    'share.link': (p) =>
      invoke({ title: p.title ?? p.text, query: inviteQuery(p.inviteCode, rt.options.inviteParam) }),
    'share.image': (image) =>
      image.path
        ? invoke({ title: image.title, ...imageArgs(image) })
        : fail('input.invalid', 'Expected a native image path'),
  };
}
interface OpenDataContext {
  canvas: { width: number; height: number };
  postMessage(message: object): void;
}
export function openData(rt: MiniRuntime, friends: boolean, withOrder: boolean): Handlers {
  const handlers: Handlers = {};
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
  let closeCurrent: (() => void) | undefined;
  let generation = 0;
  if (rt.has('getOpenDataContext')) {
    const show = async (view: BoardQuery | 'friends') => {
      const context = rt.invoke<OpenDataContext>('getOpenDataContext');
      const active = ++generation;
      closeCurrent?.();
      if (open) {
        const r = await open(context, view);
        if (!r.ok) return r;
        const supplied = r.value;
        if (active !== generation || rt.ctx.signal.aborted) {
          if (supplied?.mode === 'canvas') supplied.close();
          return fail('user.cancel');
        }
        if (supplied?.mode !== 'canvas') return ok({ mode: 'native' as const });
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          closeCurrent = undefined;
          rt.ctx.signal.removeEventListener('abort', close);
          supplied.close();
        };
        closeCurrent = close;
        rt.ctx.onCleanup(close);
        return ok({
          mode: 'canvas' as const,
          draw: (target, area) => {
            if (!closed) supplied.draw(target, area);
          },
          page: (delta) => {
            if (!closed) supplied.page(delta);
          },
          close,
        } satisfies ViewHandle);
      }
      if (!context?.canvas || !context.postMessage) return fail('platform.not_wired', 'Missing shared canvas');
      const kind =
        view === 'friends'
          ? 'friends.list'
          : view.period && view.period !== 'all'
            ? 'board.' + view.period
            : view.scope === 'friends'
              ? 'board.friends'
              : 'board.global';
      context.postMessage({
        t: 'show',
        view,
        kind,
        labels: rt.options.openDataLabels?.() ?? {},
        w: context.canvas.width,
        h: context.canvas.height,
        now: Date.now(),
      });
      let closed = false;
      const handle: Extract<ViewHandle, { mode: 'canvas' }> = {
        mode: 'canvas',
        draw(target, area) {
          if (closed) return;
          if (context.canvas.width !== area.w || context.canvas.height !== area.h) {
            context.canvas.width = area.w;
            context.canvas.height = area.h;
            context.postMessage({ t: 'resize', w: area.w, h: area.h });
          }
          target.drawImage(context.canvas, area.x, area.y, area.w, area.h);
        },
        page(delta) {
          if (!closed) context.postMessage({ t: 'page', delta });
        },
        close() {
          if (closed) return;
          closed = true;
          closeCurrent = undefined;
          rt.ctx.signal.removeEventListener('abort', handle.close);
          context.postMessage({ t: 'hide' });
        },
      };
      closeCurrent = handle.close;
      rt.ctx.onCleanup(handle.close);
      return ok(handle);
    };
    handlers['leaderboard.openView'] = show;
    if (friends) handlers['friends.openView'] = () => show('friends');
  }
  return handlers;
}
export function sidebar(rt: MiniRuntime, matches: (info: LaunchInfo) => boolean): Handlers {
  const handlers: Handlers = { 'revisit.check': () => ok(matches(rt.launch)) };
  if (rt.has('checkScene') && rt.has('navigateToScene'))
    handlers['revisit.open'] = async () => {
      const r = await rt.call<{ isExist: boolean }>('checkScene', { scene: 'sidebar' });
      if (!r.ok) return r;
      return r.value.isExist
        ? completed(rt.call('navigateToScene', { scene: 'sidebar' }))
        : fail('platform.not_granted', 'Sidebar unavailable');
    };
  if (rt.has('addShortcut')) handlers['shortcut.add'] = () => completed(rt.call('addShortcut'));
  return handlers;
}
