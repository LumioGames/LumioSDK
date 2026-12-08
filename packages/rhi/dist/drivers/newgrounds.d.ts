import { type Driver } from '../contract.js';
export interface NewgroundsOptions {
    readonly appId: string;
    readonly sessionId?: string;
    readonly fetch?: typeof globalThis.fetch;
}
export declare function createNewgroundsDriver(options: NewgroundsOptions): Driver;
