import type { Channel, ChatMessage, ChatReceipt, Json, SaveWrite } from './contract.js';
import { fail, mapError, ok, type Result } from './result.js';

/** Sorted object keys, ordered arrays, and the exact JSON value the transport can represent. */
export function canonicalJson(value: Json): string {
  const ancestors = new Set<object>();
  function encode(v: Json): string {
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)) return JSON.stringify(v);
    if (typeof v !== 'object' || ancestors.has(v)) throw new TypeError('Expected acyclic finite JSON');
    ancestors.add(v);
    let out: string;
    if (Array.isArray(v)) {
      out = '[' + Array.from(v, encode).join(',') + ']';
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== null && proto !== Object.prototype) throw new TypeError('Expected a JSON object');
      const record = v as Record<string, Json>;
      out =
        '{' +
        Object.keys(record)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + encode(record[k]!))
          .join(',') +
        '}';
    }
    ancestors.delete(v);
    return out;
  }
  return encode(value);
}
export class SerialQueue {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work);
    this.#tail = next.catch(() => {});
    return next;
  }
}
type Write = (value: Json, expectedRevision: number | null) => Promise<Result<SaveWrite>>;
type Waiter = (result: Result<SaveWrite>) => void;

/** One instance per slot and account. A real conflict stops all waiting writes for explicit resolution. */
export class SaveCoalescer {
  #running = false;
  #pending?: { value: Json; waiters: Waiter[] };
  #conflict?: Result<SaveWrite>;
  constructor(
    private readonly write: Write,
    private revision: number | null,
  ) {}
  enqueue(value: Json): Promise<Result<SaveWrite>> {
    if (this.#conflict) return Promise.resolve(this.#conflict);
    let snapshot: Json;
    try {
      snapshot = JSON.parse(canonicalJson(value));
    } catch (error) {
      return Promise.resolve(fail('input.invalid', String(error)));
    }
    return new Promise((resolve) => {
      if (this.#pending) {
        this.#pending.value = snapshot;
        this.#pending.waiters.push(resolve);
      } else {
        this.#pending = { value: snapshot, waiters: [resolve] };
      }
      if (!this.#running) void this.#drain();
    });
  }
  async #drain(): Promise<void> {
    this.#running = true;
    while (this.#pending) {
      const batch = this.#pending;
      this.#pending = undefined;
      let result: Result<SaveWrite>;
      try {
        result = this.#conflict ?? (await this.write(batch.value, this.revision));
      } catch (error) {
        result = mapError(error);
      }
      if (result.ok) {
        if ('conflict' in result.value) this.#conflict = result;
        else this.revision = result.value.revision;
      }
      for (const resolve of batch.waiters) resolve(result);
    }
    this.#running = false;
  }
}

/** Keep server echoes, even when the send acknowledgement used the same sequence number. */
export class ChatTimeline {
  #messages = new Map<Channel, Map<number, ChatMessage>>();
  constructor(private readonly limit = 100) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('limit');
  }
  upsert(channel: Channel, message: ChatMessage): void {
    const items = this.#messages.get(channel) ?? new Map<number, ChatMessage>();
    items.set(message.seq, message);
    if (items.size > this.limit) items.delete(Math.min(...items.keys()));
    this.#messages.set(channel, items);
  }
  list(channel: Channel): readonly ChatMessage[] {
    return [...(this.#messages.get(channel)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
  }
}

/** Bind both form submit and the mobile keyboard action here. Blur never clears a draft. */
export class ChatDraft {
  text = '';
  #sending?: Promise<Result<ChatReceipt>>;
  submit(send: (text: string) => Promise<Result<ChatReceipt>>): Promise<Result<ChatReceipt>> {
    if (this.#sending) return this.#sending;
    const body = this.text;
    if (!body.trim()) return Promise.resolve(fail('input.invalid', 'Empty chat message'));
    this.#sending = Promise.resolve()
      .then(() => send(body))
      .then((r) => {
        if (r.ok && this.text === body) this.text = '';
        return r;
      })
      .catch(mapError)
      .finally(() => {
        this.#sending = undefined;
      });
    return this.#sending;
  }
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export function snapshot(value: Json, maxBytes?: number): Result<Json> {
  try {
    const raw = canonicalJson(value);
    if (maxBytes !== undefined && utf8ByteLength(raw) > maxBytes) return fail('save.too_large');
    return ok(JSON.parse(raw) as Json);
  } catch (error) {
    return fail('input.invalid', String(error));
  }
}
