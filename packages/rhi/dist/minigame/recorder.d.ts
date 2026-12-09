import type { Clip, Handlers, ShareLink, Unsubscribe } from '../contract.js';
import { type Result } from '../result.js';
import type { MiniRuntime } from './runtime.js';
/** Merge overlapping highlight windows, then keep the most recent 60 seconds. */
export declare function highlightRanges(clip: Clip): number[][];
export interface RecorderPort {
    start(durationSeconds: number): unknown;
    stop(): unknown;
    mark?(): Promise<Result<void>>;
    subscribe(end: (path?: string, durationMs?: number) => void, error: (e: unknown) => void): Unsubscribe;
}
export declare function recorder(rt: MiniRuntime, create: () => RecorderPort, share: (clip: Clip, link?: ShareLink) => Promise<Result<'opened'>>, limits?: {
    minMs: number;
    maxSeconds: number;
    minSeconds: number;
}): Handlers;
