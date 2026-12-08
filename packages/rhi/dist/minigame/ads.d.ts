import type { Handlers } from '../contract.js';
import { type FailureCode } from '../result.js';
import { type MiniRuntime } from './runtime.js';
type ErrorTable = Readonly<Record<string, FailureCode>>;
export declare function rewardedAds(rt: MiniRuntime, errors?: ErrorTable): Handlers;
export declare function interstitialAds(rt: MiniRuntime, errors?: ErrorTable): Handlers;
export declare function bannerAds(rt: MiniRuntime, method: string, args?: object, errors?: ErrorTable): Handlers;
export {};
