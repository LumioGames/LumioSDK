import type { DecodeLegacyEnvelope, DriverContext, Handlers, MaybePromise } from '../contract.js';
import { type FailureCode } from '../result.js';
export interface StoragePort {
    get(key: string): MaybePromise<string | null | undefined>;
    set(key: string, value: string): MaybePromise<void>;
}
/** Platforms without a conditional-put API can detect observed stale data, but cannot offer server CAS. */
export declare function storageHandlers(ctx: DriverContext, port: StoragePort, maxBytes?: number, errors?: Readonly<Record<string, FailureCode>>, decodeLegacyEnvelope?: DecodeLegacyEnvelope): Handlers;
