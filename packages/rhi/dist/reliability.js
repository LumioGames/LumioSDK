import { fail, mapError, ok } from './result.js';
/** Sorted object keys, ordered arrays, and the exact JSON value the transport can represent. */
export function canonicalJson(value) {
    const ancestors = new Set();
    function encode(v) {
        if (v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v))
            return JSON.stringify(v);
        if (typeof v !== 'object' || ancestors.has(v))
            throw new TypeError('Expected acyclic finite JSON');
        ancestors.add(v);
        let out;
        if (Array.isArray(v)) {
            out = '[' + Array.from(v, encode).join(',') + ']';
        }
        else {
            const proto = Object.getPrototypeOf(v);
            if (proto !== null && proto !== Object.prototype)
                throw new TypeError('Expected a JSON object');
            const record = v;
            out =
                '{' +
                    Object.keys(record)
                        .sort()
                        .map((k) => JSON.stringify(k) + ':' + encode(record[k]))
                        .join(',') +
                    '}';
        }
        ancestors.delete(v);
        return out;
    }
    return encode(value);
}
export class SerialQueue {
    #tail = Promise.resolve();
    run(work) {
        const next = this.#tail.then(work);
        this.#tail = next.catch(() => { });
        return next;
    }
}
/** One instance per slot and account. A real conflict stops all waiting writes for explicit resolution. */
export class SaveCoalescer {
    write;
    revision;
    #running = false;
    #pending;
    #conflict;
    constructor(write, revision) {
        this.write = write;
        this.revision = revision;
    }
    enqueue(value) {
        if (this.#conflict)
            return Promise.resolve(this.#conflict);
        let snapshot;
        try {
            snapshot = JSON.parse(canonicalJson(value));
        }
        catch (error) {
            return Promise.resolve(fail('input.invalid', String(error)));
        }
        return new Promise((resolve) => {
            if (this.#pending) {
                this.#pending.value = snapshot;
                this.#pending.waiters.push(resolve);
            }
            else {
                this.#pending = { value: snapshot, waiters: [resolve] };
            }
            if (!this.#running)
                void this.#drain();
        });
    }
    async #drain() {
        this.#running = true;
        while (this.#pending) {
            const batch = this.#pending;
            this.#pending = undefined;
            let result;
            try {
                result = this.#conflict ?? (await this.write(batch.value, this.revision));
            }
            catch (error) {
                result = mapError(error);
            }
            if (result.ok) {
                if ('conflict' in result.value)
                    this.#conflict = result;
                else
                    this.revision = result.value.revision;
            }
            for (const resolve of batch.waiters)
                resolve(result);
        }
        this.#running = false;
    }
}
/** Keep server echoes, even when the send acknowledgement used the same sequence number. */
export class ChatTimeline {
    limit;
    #messages = new Map();
    constructor(limit = 100) {
        this.limit = limit;
        if (!Number.isSafeInteger(limit) || limit < 1)
            throw new RangeError('limit');
    }
    upsert(channel, message) {
        const items = this.#messages.get(channel) ?? new Map();
        items.set(message.seq, message);
        if (items.size > this.limit)
            items.delete(Math.min(...items.keys()));
        this.#messages.set(channel, items);
    }
    list(channel) {
        return [...(this.#messages.get(channel)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
    }
}
/** Bind both form submit and the mobile keyboard action here. Blur never clears a draft. */
export class ChatDraft {
    text = '';
    #sending;
    submit(send) {
        if (this.#sending)
            return this.#sending;
        const body = this.text;
        if (!body.trim())
            return Promise.resolve(fail('input.invalid', 'Empty chat message'));
        this.#sending = Promise.resolve()
            .then(() => send(body))
            .then((r) => {
            if (r.ok && this.text === body)
                this.text = '';
            return r;
        })
            .catch(mapError)
            .finally(() => {
            this.#sending = undefined;
        });
        return this.#sending;
    }
}
export function utf8ByteLength(text) {
    let bytes = 0;
    for (const char of text) {
        const code = char.codePointAt(0);
        bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
}
export function snapshot(value, maxBytes) {
    try {
        const raw = canonicalJson(value);
        if (maxBytes !== undefined && utf8ByteLength(raw) > maxBytes)
            return fail('save.too_large');
        return ok(JSON.parse(raw));
    }
    catch (error) {
        return fail('input.invalid', String(error));
    }
}
