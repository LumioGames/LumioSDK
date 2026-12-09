import type { Unsubscribe } from '../contract.js';
export declare class EventList<T extends unknown[]> {
    readonly listeners: Set<(...args: T) => void>;
    add(listener: (...args: T) => void): Unsubscribe;
    emit(...args: T): void;
}
