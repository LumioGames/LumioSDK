import { type DecodeLegacyEnvelope, type Driver, type ShareOptions } from '../contract.js';
import { type CopyText } from '../internal/share.js';
export interface NewgroundsOptions extends ShareOptions {
    readonly window?: Window;
    readonly copy?: CopyText;
    readonly decodeLegacyEnvelope?: DecodeLegacyEnvelope;
    readonly scoreOrder?: 'asc' | 'desc';
    readonly appId: string;
    readonly sessionId?: string;
    readonly fetch?: typeof globalThis.fetch;
}
export declare function createNewgroundsDriver(options: NewgroundsOptions): Driver;
