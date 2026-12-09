export class EventList {
    listeners = new Set();
    add(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    emit(...args) {
        for (const fn of [...this.listeners]) {
            try {
                fn(...args);
            }
            catch (error) {
                globalThis.reportError?.(error);
            }
        }
    }
}
