import { fail, ok } from '../result.js';
import { SerialQueue } from '../reliability.js';
/** Lifetime is one signed-in identity. Queue admission is checked again after every await. */
export class AccountAchievements {
    current;
    queue;
    fetchList;
    sendUnlock;
    supportsList;
    #loaded;
    #items;
    constructor(current, queue, fetchList, sendUnlock, supportsList) {
        this.current = current;
        this.queue = queue;
        this.fetchList = fetchList;
        this.sendUnlock = sendUnlock;
        this.supportsList = supportsList;
    }
    list() {
        if (this.#items)
            return Promise.resolve(ok([...this.#items.values()]));
        return (this.#loaded ??= this.fetchList()
            .then((r) => {
            if (!this.current())
                return fail('session.changed');
            if (!r.ok)
                return r;
            this.#items = new Map(r.value.map((item) => [item.id, Object.freeze({ ...item })]));
            return ok([...this.#items.values()]);
        })
            .finally(() => {
            this.#loaded = undefined;
        }));
    }
    async unlock(id) {
        if (this.supportsList()) {
            const listed = await this.list();
            if (!listed.ok)
                return listed;
        }
        return this.queue.run(async () => {
            if (!this.current())
                return fail('session.changed');
            if (this.#items?.get(id)?.unlocked)
                return ok('already');
            for (let retry = 0;; retry++) {
                if (!this.current())
                    return fail('session.changed');
                const r = await this.sendUnlock(id);
                if (!this.current())
                    return fail('session.changed');
                if (r.ok)
                    this.#items?.set(id, Object.freeze({ id, unlocked: true }));
                if (r.ok || r.code !== 'account.conflict' || retry === 3)
                    return r;
                await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** retry));
            }
        });
    }
}
