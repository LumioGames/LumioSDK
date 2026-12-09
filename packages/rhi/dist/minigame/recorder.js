import { fail, mapError, ok } from '../result.js';
/** Merge overlapping highlight windows, then keep the most recent 60 seconds. */
export function highlightRanges(clip) {
    const end = clip.durationMs ?? 0;
    const merged = [];
    for (const mark of clip.marks ?? []) {
        const start = Math.max(0, mark.atMs - 5000), stop = Math.min(end, mark.atMs + 3000);
        if (stop <= start)
            continue;
        const prev = merged.at(-1);
        if (prev && start <= prev[1])
            prev[1] = Math.max(stop, prev[1]);
        else
            merged.push([start, stop]);
    }
    if (!merged.length)
        return [[Math.max(0, end - 60000), end]];
    let remaining = 60000;
    const ranges = [];
    for (const range of merged.reverse()) {
        if (!remaining)
            break;
        const stop = range[1], length = Math.min(remaining, stop - range[0]);
        ranges.unshift([stop - length, stop]);
        remaining -= length;
    }
    return ranges;
}
export function recorder(rt, create, share, limits = { minMs: 0, maxSeconds: 7200, minSeconds: 5 }) {
    let port;
    let finish;
    let pending;
    let stopped;
    let stopping = false;
    let marks = [];
    let duration = 60;
    let startAt = 0, seq = 0;
    function settle(r) {
        if (!finish)
            return;
        stopped = r;
        finish(r);
        finish = undefined;
    }
    rt.ctx.onCleanup(() => {
        const recording = !!finish;
        settle(fail('session.disposed'));
        if (recording)
            void Promise.resolve(port?.stop()).catch(() => { });
    });
    return {
        async 'recordVideo.start'(config) {
            if (finish)
                return fail('platform.error', 'Recording in progress');
            duration = config?.durationSeconds ?? rt.options.recordDurationSeconds ?? 60;
            if (!Number.isInteger(duration) || duration < limits.minSeconds || duration > limits.maxSeconds)
                return fail('input.invalid', 'Recording duration outside host limits');
            marks = [];
            if (!port) {
                port = create();
                rt.ctx.onCleanup(port.subscribe((path, ms) => {
                    const durationMs = Math.min(ms ?? Date.now() - startAt, duration * 1000);
                    settle(Number.isFinite(durationMs) && durationMs >= limits.minMs
                        ? ok({ id: path ?? String(seq), durationMs, marks: [...marks] })
                        : fail('input.invalid', 'Recording too short'));
                }, (e) => settle(mapError(e))));
            }
            stopped = undefined;
            stopping = false;
            startAt = Date.now();
            seq++;
            pending = new Promise((resolve) => {
                finish = resolve;
            });
            try {
                await port.start(duration);
                return ok(undefined);
            }
            catch (e) {
                const r = mapError(e);
                settle(r);
                return r;
            }
        },
        async 'recordVideo.mark'(kind) {
            if (!finish || stopping || !kind)
                return fail('input.invalid', 'No active recording or mark');
            const active = marks;
            const atMs = Date.now() - startAt;
            if (port?.mark) {
                const marked = await port.mark();
                if (!marked.ok)
                    return marked;
            }
            if (active !== marks || !finish || stopping)
                return fail('input.invalid', 'Recording ended before mark');
            active.push({ kind, atMs });
            return ok(undefined);
        },
        async 'recordVideo.stop'() {
            if (!pending || !port)
                return fail('platform.error', 'No recording');
            if (!stopped && !stopping) {
                stopping = true;
                try {
                    void Promise.resolve(port.stop()).catch((e) => settle(mapError(e)));
                }
                catch (e) {
                    settle(mapError(e));
                }
            }
            return pending;
        },
        'recordVideo.share': (clip, link) => stopped?.ok && stopped.value.id === clip.id
            ? share(stopped.value, link)
            : fail('input.invalid', 'Expired clip'),
    };
}
