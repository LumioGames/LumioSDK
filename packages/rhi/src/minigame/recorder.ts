import type { Clip, Handlers, Unsubscribe } from '../contract.js';
import { fail, mapError, ok, type Result } from '../result.js';
import type { MiniRuntime } from './runtime.js';

export interface RecorderPort {
  start(): unknown;
  stop(): unknown;
  subscribe(end: (path?: string, durationMs?: number) => void, error: (e: unknown) => void): Unsubscribe;
}
export function recorder(
  rt: MiniRuntime,
  create: () => RecorderPort,
  share: (clip: Clip) => Promise<Result<'opened'>>,
): Handlers {
  let port: RecorderPort | undefined;
  let finish: ((r: Result<Clip>) => void) | undefined;
  let pending: Promise<Result<Clip>> | undefined;
  let stopped: Result<Clip> | undefined;
  let stopping = false;
  let startAt = 0,
    seq = 0;
  function settle(r: Result<Clip>) {
    if (!finish) return;
    stopped = r;
    finish(r);
    finish = undefined;
  }
  rt.ctx.onCleanup(() => {
    const recording = !!finish;
    settle(fail('session.disposed'));
    if (recording) void Promise.resolve(port?.stop()).catch(() => {});
  });
  return {
    async 'recordVideo.start'() {
      if (finish) return fail('platform.error', 'Recording in progress');
      if (!port) {
        port = create();
        rt.ctx.onCleanup(
          port.subscribe(
            (path, ms) => settle(ok({ id: path ?? String(seq), durationMs: ms ?? Date.now() - startAt })),
            (e) => settle(mapError(e)),
          ),
        );
      }
      stopped = undefined;
      stopping = false;
      startAt = Date.now();
      seq++;
      pending = new Promise((resolve) => {
        finish = resolve;
      });
      try {
        await port.start();
        return ok(undefined);
      } catch (e) {
        const r = mapError(e);
        settle(r);
        return r;
      }
    },
    async 'recordVideo.stop'() {
      if (!pending || !port) return fail('platform.error', 'No recording');
      if (!stopped && !stopping) {
        stopping = true;
        try {
          void Promise.resolve(port.stop()).catch((e) => settle(mapError(e)));
        } catch (e) {
          settle(mapError(e));
        }
      }
      return pending;
    },
    'recordVideo.share': (clip) =>
      stopped?.ok && stopped.value.id === clip.id ? share(stopped.value) : fail('input.invalid', 'Expired clip'),
  };
}
