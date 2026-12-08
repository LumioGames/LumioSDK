import { setImmediate as tick } from 'node:timers/promises';
import { createRhiHub } from '@lumiogames/rhi';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';

export const yes = (value) => ({ ok: true, value });
export const no = (code, detail = {}) => ({ ok: false, failure: { code, ...detail } });
export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function event() {
  const listeners = new Set();
  return {
    on(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    emit(...args) {
      for (const fn of [...listeners]) fn(...args);
    },
    get size() {
      return listeners.size;
    },
  };
}
/** Reproduce the live player's single revision counter and the seq-only chat acknowledgement. */
export function fixture() {
  const sessions = event(),
    locales = event(),
    disposed = event(),
    messages = event();
  const self = {
    playerId: 'gp_1',
    nickname: 'temporary',
    avatar: { url: '', sizes: [] },
    isSelf: true,
    profileGrant: 'unasked',
  };
  const calls = {
    list: 0,
    unlock: [],
    writes: [],
    boards: [],
    queries: [],
    players: [],
    overlays: [],
    profile: 0,
    ready: 0,
    analytics: [],
    maxWrites: 0,
  };
  const state = { revision: 0, slots: new Map(), unlocked: new Set(), busy: 0 };
  const slotView = (slot) => ({
    value: structuredClone(state.slots.get(slot) ?? {}),
    revision: state.revision,
    updatedAt: state.revision ? 123 : 0,
    writer: state.revision ? 'player' : 'unknown',
  });
  async function write(fn) {
    state.busy++;
    calls.maxWrites = Math.max(calls.maxWrites, state.busy);
    try {
      await tick();
      return state.busy > 1 ? no('account.conflict') : fn();
    } finally {
      state.busy--;
    }
  }
  const sdk = {
    disposed: false,
    session: {
      self,
      signedIn: true,
      gameLocale: 'zh-CN',
      locale: 'en-US',
      jurisdiction: 'cn',
      gm: false,
      capabilities: {
        'identity.basic': 'available',
        'identity.profile': 'not_granted',
        save: 'available',
        achievement: 'available',
        leaderboard: 'available',
        'chat.game': 'available',
        overlay: 'available',
        analytics: 'available',
      },
    },
    onSessionChange: sessions.on,
    onLocaleChange: locales.on,
    onDisposed: disposed.on,
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        disposed.emit();
      }
    },
    setSession(patch) {
      this.session = { ...this.session, ...patch };
      sessions.emit(this.session);
    },
    players: {
      async get(ids) {
        calls.players.push(ids);
        return yes(ids.map((id) => ({ ...self, playerId: id, isSelf: false, nickname: 'Public ' + id })));
      },
      async requestProfile() {
        calls.profile++;
        const next = { ...sdk.session.self, profileGrant: 'always', nickname: '云端昵称' };
        sdk.setSession({ self: next });
        return yes(next);
      },
    },
    save: {
      async read(slot) {
        return yes(slotView(slot));
      },
      async write(slot, value, query) {
        calls.writes.push({ slot, value, ...query });
        return write(() => {
          if ((query.expectedRevision ?? 0) !== state.revision) return yes({ conflict: slotView(slot) });
          state.slots.set(slot, structuredClone(value));
          return yes({ revision: ++state.revision });
        });
      },
    },
    achievements: {
      async list() {
        calls.list++;
        await tick();
        return yes([...state.unlocked].map((achievement) => ({ achievement, unlockedAt: 123 })));
      },
      async unlock(id) {
        calls.unlock.push(id);
        return write(() => {
          state.unlocked.add(id);
          state.revision++;
          return yes({ unlockedAt: 123 });
        });
      },
    },
    leaderboard: {
      async submit(board, score) {
        calls.boards.push([board, score]);
        return write(() => {
          state.revision++;
          return yes({ stored: score, improved: true });
        });
      },
      async query(board, q) {
        calls.queries.push([board, q]);
        return yes({
          entries: [sdk.session.self.playerId, 'gp_2'].map((playerId, i) => ({
            rank: i + 1,
            playerId,
            score: 10 - i,
            isSelf: i === 0,
            verified: false,
          })),
          nextCursor: 'cursor',
        });
      },
    },
    chat: {
      onMessage: messages.on,
      async send() {
        return yes({ seq: 42 });
      },
      async history() {
        return yes([]);
      },
    },
    overlay: {
      async open(panel) {
        calls.overlays.push(panel);
        return yes({ opened: true });
      },
    },
    loading: {
      async ready() {
        calls.ready++;
        return yes({ ok: true });
      },
    },
    analytics: {
      track(...args) {
        calls.analytics.push(args);
      },
      async flush() {
        return yes({ accepted: calls.analytics.length, dropped: 0 });
      },
    },
  };
  return { sdk, calls, state, messages, locales, disposed, sessions };
}
export async function connected(t, f = fixture(), options = {}, hubOptions = {}) {
  const hub = createRhiHub(createLumioDriver({ connect: async () => f.sdk, ...options }), hubOptions);
  t.after(() => hub.dispose());
  const r = await hub.init();
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { ...f, hub };
}
