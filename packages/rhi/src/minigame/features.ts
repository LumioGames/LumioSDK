import type { Handlers, ShareImage } from '../contract.js';
import { fail, ok } from '../result.js';
import { completed, type LaunchInfo, type MiniRuntime } from './runtime.js';

export function inviteQuery(code?: string): string {
  return code ? 'inv=' + encodeURIComponent(code).replace(/%20/g, '+') : '';
}
export function readInviteQuery(query?: string): string | null {
  const part = query?.split('&').find((item) => item.startsWith('inv='));
  if (!part) return null;
  try {
    return decodeURIComponent(part.slice(4).replace(/\+/g, ' ')) || null;
  } catch {
    return null;
  }
}
export function miniShare(rt: MiniRuntime, callbacks: boolean, imageArgs: (image: ShareImage) => object): Handlers {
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
    'share.link': (p) => invoke({ title: p.title ?? p.text, query: inviteQuery(p.inviteCode) }),
    'share.image': (image) =>
      image.path
        ? invoke({ title: image.title, ...imageArgs(image) })
        : fail('input.invalid', 'Expected a native image path'),
  };
}
export function openData(rt: MiniRuntime, friends: boolean, withOrder: boolean): Handlers {
  const handlers: Handlers = {};
  if (rt.has('setUserCloudStorage'))
    handlers['leaderboard.submit'] = async (board, score) => {
      const r = await rt.call('setUserCloudStorage', {
        KVDataList: [{ key: board, value: String(score), ...(withOrder && { order: score }) }],
      });
      return r.ok ? ok({}) : r;
    };
  const open = rt.options.openDataView;
  if (open && rt.has('getOpenDataContext')) {
    handlers['leaderboard.openView'] = (q) => open(rt.invoke('getOpenDataContext'), q);
    if (friends) handlers['friends.openView'] = () => open(rt.invoke('getOpenDataContext'), 'friends');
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
