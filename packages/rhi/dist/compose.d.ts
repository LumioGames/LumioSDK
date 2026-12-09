import type { Driver } from './contract.js';
/** Primary owns identity, lifecycle, permissions and session failures. Fallback only fills omitted operations. */
export declare function composeDrivers(primary: Driver, fallback: Driver): Driver;
