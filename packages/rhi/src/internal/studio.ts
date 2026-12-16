import type {
  GrowthTaskKind,
  Session,
  StudioCatalog,
  StudioGameCard,
  StudioGameEntry,
  StudioPlatformTarget,
} from '../contract.js';
import { isValidHttpUrl } from './community.js';

export type StudioFetch = (
  url: string,
  init?: { readonly signal?: unknown },
) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>;

const SAFE_KEY_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** Host KV keys may only contain ASCII letters, digits, underscores and hyphens. */
export function growthClaimKey(driver: string, game: string, session: Session): string {
  const part = (s: string) =>
    s.replace(/[^A-Za-z0-9-]/g, (c) => '_' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return ['growth_v1', part(driver), part(game), session.signedIn ? 'user' : 'guest', part(session.playerId ?? '')].join('__');
}

const taskIds: Record<GrowthTaskKind, true> = {
  follow_author: true,
  video_like: true,
  video_favorite: true,
  video_coin: true,
  post_like: true,
  post_favorite: true,
  try_sibling_game: true,
  revisit: true,
  shortcut: true,
  share_challenge: true,
  community_post: true,
  record_video: true,
  support_author: true,
};

export function validTaskId(kind: unknown): kind is GrowthTaskKind {
  return typeof kind === 'string' && Object.hasOwn(taskIds, kind);
}

export function parseGrowthClaims(value: string | null): GrowthTaskKind[] | undefined {
  if (value === null) return [];
  try {
    const tasks = JSON.parse(value);
    if (Array.isArray(tasks) && tasks.every(validTaskId)) return tasks;
  } catch {
    // Don't overwrite unreadable data during a read-modify-write.
  }
}

/** Pick a localized string from either a plain string or locale-keyed dictionary. */
export function pickLocalizedText(
  value: string | Readonly<Record<string, string>> | undefined,
  locale: string,
): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  const norm = locale.replace(/_/g, '-');
  if (value[norm]) return value[norm]!;
  const lower = norm.toLowerCase();
  for (const [k, v] of Object.entries(value)) {
    if (k.replace(/_/g, '-').toLowerCase() === lower && v) return v;
  }
  const base = lower.split('-')[0]!;
  for (const [k, v] of Object.entries(value)) {
    if (k.toLowerCase().startsWith(base) && v) return v;
  }
  return value['zh-CN'] || value.en || Object.values(value).find(Boolean) || '';
}

/** Sanitize query params into safe string key-value pairs (drops blank or malformed keys). */
export function sanitizeLaunchParams(
  raw: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!SAFE_KEY_RE.test(key)) continue;
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 128);
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = String(v);
  }
  return out;
}

/** Read all sanitized launch query parameters from a URL query string. */
export function readSearchParams(search: string | null | undefined): Record<string, string> {
  if (!search) return {};
  try {
    const params = new URLSearchParams(search);
    const out: Record<string, string> = {};
    params.forEach((value, key) => {
      const k = key.trim();
      const v = value.trim();
      if (SAFE_KEY_RE.test(k) && v) out[k] = v.slice(0, 128);
    });
    return out;
  } catch {
    return {};
  }
}

/** Build a URL query string combining inviteCode and extra params without duplicates. */
export function buildQueryString(
  inviteCode?: string | null,
  inviteParam = 'inv',
  params?: Readonly<Record<string, string>>,
): string {
  const merged = sanitizeLaunchParams(params);
  if (inviteCode && inviteCode.trim() && !merged[inviteParam]) {
    merged[inviteParam] = inviteCode.trim();
  }
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(merged)) {
    pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v).replace(/%20/g, '+'));
  }
  return pairs.join('&');
}

/** Append query params to a relative path (e.g. 'index.html'). */
export function appendQueryToPath(
  path: string,
  inviteCode?: string | null,
  inviteParam = 'inv',
  params?: Readonly<Record<string, string>>,
): string {
  const query = buildQueryString(inviteCode, inviteParam, params);
  if (!query) return path;
  return path + (path.includes('?') ? '&' : '?') + query;
}

/** Resolve whether a StudioPlatformTarget has enough fields to jump on a platform. */
export function hasTargetDestination(target: StudioPlatformTarget): boolean {
  return Boolean(
    target.appId ||
      target.toyId ||
      target.slug ||
      target.gameId ||
      target.packageName ||
      target.placeId ||
      target.postId !== undefined ||
      isValidHttpUrl(target.url),
  );
}

/** Filter and normalize a studio catalog for the active driver's allowed platform keys. */
export function resolveStudioGames(
  catalog: StudioCatalog | null | undefined,
  options: {
    readonly platformKeys: readonly string[];
    readonly currentGameId?: string;
    readonly locale: string;
    readonly canJump: boolean;
  },
): StudioGameCard[] {
  if (!catalog || !Array.isArray(catalog.games) || options.platformKeys.length === 0) return [];
  const cards: StudioGameCard[] = [];
  for (const game of catalog.games) {
    if (!game || typeof game.id !== 'string' || !game.id.trim() || !game.targets) continue;
    let matched: StudioPlatformTarget | undefined;
    for (const key of options.platformKeys) {
      const candidate = game.targets[key];
      if (candidate && candidate.live === true) {
        matched = candidate;
        break;
      }
    }
    if (!matched) continue;
    const current = Boolean(options.currentGameId && game.id === options.currentGameId);
    cards.push({
      id: game.id,
      title: pickLocalizedText(game.title, options.locale) || game.id,
      tagline: pickLocalizedText(game.tagline, options.locale),
      category: game.category || 'game',
      coverUrl: typeof game.coverUrl === 'string' && game.coverUrl.trim() ? game.coverUrl.trim() : null,
      ...(game.badge ? { badge: game.badge } : {}),
      current,
      canOpen: !current && options.canJump && hasTargetDestination(matched),
      target: matched,
    });
  }
  cards.sort((a, b) => Number(b.current) - Number(a.current));
  return cards;
}

/** Validate an untrusted remote studio catalog payload. */
export function parseRemoteStudioCatalog(raw: unknown): StudioCatalog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const studio = rec.studio as Record<string, unknown> | undefined;
  if (!studio || typeof studio !== 'object' || typeof studio.name !== 'string' || !studio.name.trim()) return null;
  if (!Array.isArray(rec.games)) return null;
  const games: StudioGameEntry[] = [];
  for (const item of rec.games) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const g = item as Record<string, unknown>;
    if (typeof g.id !== 'string' || !g.id.trim()) continue;
    if (!g.targets || typeof g.targets !== 'object' || Array.isArray(g.targets)) continue;
    if (typeof g.title !== 'string' && (!g.title || typeof g.title !== 'object')) continue;
    games.push(g as unknown as StudioGameEntry);
  }
  return {
    ...(typeof rec.version === 'number' ? { version: rec.version } : {}),
    studio: {
      name: studio.name.trim(),
      avatarUrl: typeof studio.avatarUrl === 'string' ? studio.avatarUrl : null,
      accountId: typeof studio.accountId === 'string' ? studio.accountId : null,
      fans: typeof studio.fans === 'number' && Number.isFinite(studio.fans) ? Math.floor(studio.fans) : null,
      canFollow: typeof studio.canFollow === 'boolean' ? studio.canFollow : undefined,
    },
    games,
  };
}

/** Fetch remote studio catalog with bounded timeout; returns null on any network/schema error. */
export async function fetchRemoteStudioCatalog(
  url: string,
  fetcher?: StudioFetch,
  timeoutMs = 3500,
): Promise<StudioCatalog | null> {
  if (!isValidHttpUrl(url)) return null;
  const fn = fetcher ?? (typeof globalThis.fetch === 'function' ? (globalThis.fetch.bind(globalThis) as StudioFetch) : null);
  if (!fn) return null;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fn(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res?.ok) return null;
    return parseRemoteStudioCatalog(await res.json());
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
