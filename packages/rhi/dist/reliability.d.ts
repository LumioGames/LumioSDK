import type { Channel, ChatMessage, ChatReceipt, Json, SaveWrite } from './contract.js';
import { type Result } from './result.js';
/** Sorted object keys, ordered arrays, and the exact JSON value the transport can represent. */
export declare function canonicalJson(value: Json): string;
export declare class SerialQueue {
    #private;
    run<T>(work: () => Promise<T>): Promise<T>;
}
type Write = (value: Json, expectedRevision: number | null) => Promise<Result<SaveWrite>>;
/** One instance per slot and account. A real conflict stops all waiting writes for explicit resolution. */
export declare class SaveCoalescer {
    #private;
    private readonly write;
    private revision;
    constructor(write: Write, revision: number | null);
    enqueue(value: Json): Promise<Result<SaveWrite>>;
}
/** Keep server echoes, even when the send acknowledgement used the same sequence number. */
export declare class ChatTimeline {
    #private;
    private readonly limit;
    constructor(limit?: number);
    upsert(channel: Channel, message: ChatMessage): void;
    list(channel: Channel): readonly ChatMessage[];
}
/** Bind both form submit and the mobile keyboard action here. Blur never clears a draft. */
export declare class ChatDraft {
    #private;
    text: string;
    submit(send: (text: string) => Promise<Result<ChatReceipt>>): Promise<Result<ChatReceipt>>;
}
export declare function utf8ByteLength(text: string): number;
export declare function snapshot(value: Json, maxBytes?: number): Result<Json>;
export {};
