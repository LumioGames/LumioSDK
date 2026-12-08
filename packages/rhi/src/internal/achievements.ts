import type { Achievement } from '../contract.js';
import { fail, ok, type Result } from '../result.js';
import { SerialQueue } from '../reliability.js';

type Unlock = 'unlocked' | 'already';

/** Lifetime is one signed-in identity. Queue admission is checked again after every await. */
export class AccountAchievements {
  #loaded?: Promise<Result<readonly Achievement[]>>;
  #items?: Map<string, Achievement>;
  constructor(
    private readonly current: () => boolean,
    private readonly queue: SerialQueue,
    private readonly fetchList: () => Promise<Result<readonly Achievement[]>>,
    private readonly sendUnlock: (id: string) => Promise<Result<Unlock>>,
    private readonly supportsList: () => boolean,
  ) {}
  list(): Promise<Result<readonly Achievement[]>> {
    if (this.#items) return Promise.resolve(ok([...this.#items.values()]));
    return (this.#loaded ??= this.fetchList()
      .then((r) => {
        if (!this.current()) return fail('session.changed');
        if (!r.ok) return r;
        this.#items = new Map(r.value.map((item) => [item.id, Object.freeze({ ...item })]));
        return ok([...this.#items.values()]);
      })
      .finally(() => {
        this.#loaded = undefined;
      }));
  }
  async unlock(id: string): Promise<Result<Unlock>> {
    if (this.supportsList()) {
      const listed = await this.list();
      if (!listed.ok) return listed;
    }
    return this.queue.run(async () => {
      if (!this.current()) return fail('session.changed');
      if (this.#items?.get(id)?.unlocked) return ok('already');
      for (let retry = 0; ; retry++) {
        if (!this.current()) return fail('session.changed');
        const r = await this.sendUnlock(id);
        if (!this.current()) return fail('session.changed');
        if (r.ok) this.#items?.set(id, Object.freeze({ id, unlocked: true }));
        if (r.ok || r.code !== 'account.conflict' || retry === 3) return r;
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** retry));
      }
    });
  }
}
