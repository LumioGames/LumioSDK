export const failureCodes = Object.freeze([
  'feature.off',
  'feature.pending',
  'platform.not_wired',
  'platform.not_granted',
  'platform.error',
  'session.disposed',
  'session.changed',
  'user.guest',
  'user.cancel',
  'user.denied_privacy',
  'net.offline',
  'net.timeout',
  'rate.limited',
  'account.conflict',
  'input.invalid',
  'save.too_large',
  'chat.content_rejected',
  'chat.muted',
  'chat.unavailable',
  'ad.no_fill',
  'ad.closed_early',
  'ad.not_ready',
  'ad.daily_cap',
] as const);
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
export type Result<T> = { readonly ok: true; readonly value: T } | Failure;
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: FailureCode, detail?: string): Failure =>
  detail === undefined ? { ok: false, code } : { ok: false, code, detail };

function lookup(table: Readonly<Record<string, FailureCode>> | undefined, code: string) {
  return table && Object.prototype.hasOwnProperty.call(table, code) ? table[code] : undefined;
}
const codes: Readonly<Record<string, FailureCode>> = {
  'platform.not_granted': 'platform.not_granted',
  'platform.not_wired': 'platform.not_wired',
  'platform.chat.content_rejected': 'chat.content_rejected',
  'platform.chat.muted': 'chat.muted',
  'platform.chat.unavailable': 'chat.unavailable',
  'account.rate_limited': 'rate.limited',
  'platform.rate_limited': 'rate.limited',
  '429': 'rate.limited',
  '409': 'account.conflict',
  'account.conflict': 'account.conflict',
  'platform.not_signed_in': 'user.guest',
  '401': 'user.guest',
  'platform.bridge_disposed': 'session.disposed',
  'platform.not_ready': 'platform.not_wired',
  'platform.budget': 'net.timeout',
  'platform.timeout': 'net.timeout',
  timeout: 'net.timeout',
  'platform.invalid_input': 'input.invalid',
  'account.invalid': 'input.invalid',
  network_error: 'net.offline',
  AbortError: 'user.cancel',
  NotAllowedError: 'platform.not_granted',
};

/** Preserve transport diagnostics while providing stable codes for the game's translations. */
export function mapError(error: unknown, overrides?: Readonly<Record<string, FailureCode>>): Failure {
  const obj = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  if (obj.ok === false && failureCodes.some((code) => code === obj.code)) return error as Failure;
  const detail = String(obj.detail ?? obj.reason ?? obj.errMsg ?? obj.message ?? error);
  const domName = obj.name === 'AbortError' || obj.name === 'NotAllowedError' ? obj.name : undefined;
  const nativeCode = String(
    domName ??
      obj.code ??
      obj.errCode ??
      obj.errno ??
      obj.errNo ??
      obj.status ??
      obj.type ??
      (lookup(codes, detail) || failureCodes.some((code) => code === detail) ? detail : (obj.name ?? detail)),
  );
  const budgetCode =
    nativeCode === 'platform.budget' && typeof obj.reason === 'string' && obj.reason !== 'timeout'
      ? obj.reason === 'pending'
        ? 'rate.limited'
        : 'input.invalid'
      : undefined;
  const stable = failureCodes.find((code) => code === nativeCode);
  const typeCode = typeof obj.type === 'string' && obj.type ? obj.type : undefined;
  const code =
    lookup(overrides, nativeCode) ??
    budgetCode ??
    lookup(codes, nativeCode) ??
    stable ??
    (typeCode
      ? (lookup(overrides, typeCode) ??
        lookup(codes, typeCode) ??
        failureCodes.find((candidate) => candidate === typeCode))
      : undefined) ??
    (/cancel|auth deny/i.test(detail) ? 'user.cancel' : 'platform.error');
  return {
    ok: false,
    code,
    nativeCode,
    detail,
    ...(typeof obj.retryAt === 'number' && { retryAt: obj.retryAt }),
    ...(typeof obj.retryable === 'boolean' && { retryable: obj.retryable }),
    ...(typeof obj.clientAction === 'string' && { clientAction: obj.clientAction }),
  };
}
export function fromNative<T>(r: { ok: true; value: T } | { ok: false; failure: unknown }): Result<T> {
  return r.ok ? ok(r.value) : mapError(r.failure);
}
