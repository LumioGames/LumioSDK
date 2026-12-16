import type { GrowthTaskKind, Session, StudioCatalog, StudioGameCard, StudioPlatformTarget } from '../contract.js';
export type StudioFetch = (url: string, init?: {
    readonly signal?: unknown;
}) => Promise<{
    readonly ok: boolean;
    json(): Promise<unknown>;
}>;
/** Host KV keys may only contain ASCII letters, digits, underscores and hyphens. */
export declare function growthClaimKey(driver: string, game: string, session: Session): string;
export declare function validTaskId(kind: unknown): kind is GrowthTaskKind;
export declare function parseGrowthClaims(value: string | null): GrowthTaskKind[] | undefined;
/** Pick a localized string from either a plain string or locale-keyed dictionary. */
export declare function pickLocalizedText(value: string | Readonly<Record<string, string>> | undefined, locale: string): string;
/** Sanitize query params into safe string key-value pairs (drops blank or malformed keys). */
export declare function sanitizeLaunchParams(raw: Readonly<Record<string, unknown>> | null | undefined): Record<string, string>;
/** Read all sanitized launch query parameters from a URL query string. */
export declare function readSearchParams(search: string | null | undefined): Record<string, string>;
/** Build a URL query string combining inviteCode and extra params without duplicates. */
export declare function buildQueryString(inviteCode?: string | null, inviteParam?: string, params?: Readonly<Record<string, string>>): string;
/** Append query params to a relative path (e.g. 'index.html'). */
export declare function appendQueryToPath(path: string, inviteCode?: string | null, inviteParam?: string, params?: Readonly<Record<string, string>>): string;
/** Resolve whether a StudioPlatformTarget has enough fields to jump on a platform. */
export declare function hasTargetDestination(target: StudioPlatformTarget): boolean;
/** Filter and normalize a studio catalog for the active driver's allowed platform keys. */
export declare function resolveStudioGames(catalog: StudioCatalog | null | undefined, options: {
    readonly platformKeys: readonly string[];
    readonly currentGameId?: string;
    readonly locale: string;
    readonly canJump: boolean;
}): StudioGameCard[];
/** Validate an untrusted remote studio catalog payload. */
export declare function parseRemoteStudioCatalog(raw: unknown): StudioCatalog | null;
/** Fetch remote studio catalog with bounded timeout; returns null on any network/schema error. */
export declare function fetchRemoteStudioCatalog(url: string, fetcher?: StudioFetch, timeoutMs?: number): Promise<StudioCatalog | null>;
