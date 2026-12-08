import type { DriverSignal } from '../contract.js';
/** A mini-game VM need not provide DOM events. Browser transports also receive a native fetch signal. */
export declare class Lifetime {
    #private;
    readonly native: AbortController | undefined;
    readonly signal: DriverSignal;
    constructor();
    abort(): void;
}
