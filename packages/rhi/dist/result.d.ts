export declare const failureCodes: readonly ["feature.off", "feature.pending", "platform.not_wired", "platform.not_granted", "platform.error", "session.disposed", "session.changed", "user.guest", "user.cancel", "user.denied_privacy", "net.offline", "net.timeout", "rate.limited", "account.conflict", "input.invalid", "save.too_large", "chat.content_rejected", "chat.muted", "chat.unavailable", "ad.no_fill", "ad.closed_early", "ad.not_ready", "ad.daily_cap"];
export type FailureCode = (typeof failureCodes)[number];
export interface Failure {
    readonly ok: false;
    readonly code: FailureCode;
    readonly detail?: string;
    readonly nativeCode?: string;
    readonly retryAt?: number;
    readonly retryable?: boolean;
    readonly clientAction?: string;
}
export type Result<T> = {
    readonly ok: true;
    readonly value: T;
} | Failure;
export declare const ok: <T>(value: T) => Result<T>;
export declare const fail: (code: FailureCode, detail?: string) => Failure;
/** Preserve transport diagnostics while providing stable codes for the game's translations. */
export declare function mapError(error: unknown, overrides?: Readonly<Record<string, FailureCode>>): Failure;
export declare function fromNative<T>(r: {
    ok: true;
    value: T;
} | {
    ok: false;
    failure: unknown;
}): Result<T>;
