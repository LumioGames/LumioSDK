/** A mini-game VM need not provide DOM events. Browser transports also receive a native fetch signal. */
export class Lifetime {
    native = typeof AbortController === 'function' ? new AbortController() : undefined;
    signal;
    #closed = false;
    #listeners = new Set();
    constructor() {
        const lifetime = this;
        this.signal = this.native?.signal ?? {
            get aborted() {
                return lifetime.#closed;
            },
            addEventListener: (_, fn) => {
                this.#listeners.add(fn);
            },
            removeEventListener: (_, fn) => {
                this.#listeners.delete(fn);
            },
        };
    }
    abort() {
        if (this.#closed)
            return;
        this.#closed = true;
        this.native?.abort();
        for (const fn of this.#listeners) {
            try {
                fn();
            }
            catch (error) {
                globalThis.reportError?.(error);
            }
        }
        this.#listeners.clear();
    }
}
