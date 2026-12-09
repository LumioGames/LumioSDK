import assert from 'node:assert/strict';
import { createRhiHub, ok } from '@lumiogames/rhi';

export async function start(t, driver, options) {
  const hub = createRhiHub(driver, options);
  t.after(() => hub.dispose());
  assert.deepEqual(await hub.init(), ok(undefined));
  return hub;
}
export const query = { board: '1', limit: 10, kind: 'top', period: 'all', scope: 'global' };
export const frame = () => new Promise((resolve) => setImmediate(resolve));
export function browser(language = 'en') {
  const window = new EventTarget();
  const document = new EventTarget();
  let removed = 0;
  Object.assign(window, {
    document,
    top: window,
    innerWidth: 360,
    innerHeight: 640,
    devicePixelRatio: 2,
    navigator: { language },
    location: new URL('https://private.example/cdn?invite=cold'),
    screen: { orientation: new EventTarget() },
    getComputedStyle: () => ({ paddingTop: '8px' }),
    history: { back() {} },
  });
  Object.assign(document, {
    hidden: false,
    fullscreenEnabled: true,
    documentElement: {
      lang: '',
      async requestFullscreen() {
        document.fullscreenElement = this;
        document.dispatchEvent(new Event('fullscreenchange'));
      },
    },
    async exitFullscreen() {
      document.fullscreenElement = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    },
    body: { appendChild() {} },
    createElement: (tag) => ({
      style: {},
      ...(tag === 'a' && { download: '', click() {} }),
      remove() {
        removed++;
      },
    }),
  });
  return {
    window,
    document,
    removed: () => removed,
    emit: (event, target = window) => target.dispatchEvent(new Event(event)),
  };
}
export function events(names) {
  const listeners = new Map(),
    methods = {};
  for (const name of names) {
    const set = new Set();
    listeners.set(name, set);
    methods['on' + name] = (fn) => set.add(fn);
    methods['off' + name] = (fn) => set.delete(fn);
  }
  return {
    methods,
    emit: (name, ...args) => Array.from(listeners.get(name), (fn) => fn(...args)),
    count: (name) => listeners.get(name).size,
  };
}
