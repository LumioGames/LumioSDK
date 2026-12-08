import type { Achievement } from '../contract.js';
import { type Result } from '../result.js';
import { SerialQueue } from '../reliability.js';
type Unlock = 'unlocked' | 'already';
/** Lifetime is one signed-in identity. Queue admission is checked again after every await. */
export declare class AccountAchievements {
    #private;
    private readonly current;
    private readonly queue;
    private readonly fetchList;
    private readonly sendUnlock;
    private readonly supportsList;
    constructor(current: () => boolean, queue: SerialQueue, fetchList: () => Promise<Result<readonly Achievement[]>>, sendUnlock: (id: string) => Promise<Result<Unlock>>, supportsList: () => boolean);
    list(): Promise<Result<readonly Achievement[]>>;
    unlock(id: string): Promise<Result<Unlock>>;
}
export {};
