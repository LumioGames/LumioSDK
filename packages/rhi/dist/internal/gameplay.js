import { ok } from '../result.js';
export function gameplay(start, stop) {
    let active = false;
    return (next) => {
        if (next !== active) {
            (next ? start : stop)();
            active = next;
        }
        return ok(undefined);
    };
}
