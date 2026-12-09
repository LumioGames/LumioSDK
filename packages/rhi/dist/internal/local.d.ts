import type { Handlers, MaybePromise } from '../contract.js';
export interface LocalStoragePort {
    get(key: string): MaybePromise<string | null | undefined>;
    set(key: string, value: string): MaybePromise<unknown>;
    remove?(key: string): MaybePromise<unknown>;
}
export declare function localHandlers(port: LocalStoragePort): Handlers;
export declare function memoryStorage(): LocalStoragePort;
export declare const browserStorageKind: (win?: Window) => "memory" | "local";
export declare function browserStorage(win?: Window): Handlers;
