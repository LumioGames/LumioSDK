import type { Handlers, MaybePromise } from '../contract.js';
import { fail, ok } from '../result.js';

export interface LocalStoragePort {
  get(key: string): MaybePromise<string | null | undefined>;
  set(key: string, value: string): MaybePromise<unknown>;
  remove?(key: string): MaybePromise<unknown>;
}
export function localHandlers(port: LocalStoragePort): Handlers {
  const handlers: Handlers = {
    async 'storage.get'(key) {
      const value = await port.get(key);
      if (value != null && typeof value !== 'string') return fail('input.invalid', 'Expected a stored string');
      return ok(value ?? null);
    },
    async 'storage.set'(key, value) {
      if (typeof value !== 'string') return fail('input.invalid', 'Expected a string');
      await port.set(key, value);
      return ok(undefined);
    },
  };
  if (port.remove)
    handlers['storage.remove'] = async (key) => {
      await port.remove!(key);
      return ok(undefined);
    };
  return handlers;
}
export function memoryStorage(): LocalStoragePort {
  const items = new Map<string, string>();
  return {
    get: (key) => items.get(key),
    set: (key, value) => items.set(key, value),
    remove: (key) => items.delete(key),
  };
}
export const browserStorageKind = (win?: Window) => (win && 'localStorage' in win ? 'local' : 'memory');
export function browserStorage(win?: Window): Handlers {
  if (!win || browserStorageKind(win) === 'memory') return localHandlers(memoryStorage());
  // Even obtaining window.localStorage can throw in an opaque or private frame.
  return localHandlers({
    get: (key) => win.localStorage.getItem(key),
    set: (key, value) => win.localStorage.setItem(key, value),
    remove: (key) => win.localStorage.removeItem(key),
  });
}
