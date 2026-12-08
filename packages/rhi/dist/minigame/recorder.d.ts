import type { Clip, Handlers, Unsubscribe } from '../contract.js';
import { type Result } from '../result.js';
import type { MiniRuntime } from './runtime.js';
export interface RecorderPort {
    start(): unknown;
    stop(): unknown;
    subscribe(end: (path?: string, durationMs?: number) => void, error: (e: unknown) => void): Unsubscribe;
}
export declare function recorder(rt: MiniRuntime, create: () => RecorderPort, share: (clip: Clip) => Promise<Result<'opened'>>): Handlers;
