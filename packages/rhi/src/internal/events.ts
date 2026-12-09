import type { Unsubscribe } from '../contract.js';
export class EventList<T extends unknown[]> {
  readonly listeners = new Set<(...args: T) => void>();
  add(listener: (...args: T) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(...args: T): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(...args);
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  }
}
