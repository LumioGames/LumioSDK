import type { Handler } from '../contract.js';
import { ok } from '../result.js';
export function gameplay(start: () => void, stop: () => void): Handler<'gameplay.active'> {
  let active = false;
  return (next) => {
    if (next !== active) {
      (next ? start : stop)();
      active = next;
    }
    return ok(undefined);
  };
}
