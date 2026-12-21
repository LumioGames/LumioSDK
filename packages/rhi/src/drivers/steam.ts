import {
  embeddedHints,
  type Achievement,
  type BoardPage,
  type BoardQuery,
  type PlayerProfile,
  type ScoreExtra,
  type ScoreReceipt,
  type ShareImage,
  type ImageSaveOutcome,
  type Unsubscribe,
  type Driver,
  type Friend,
  type Handlers,
  type UiHints,
} from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { isValidHttpUrl } from '../internal/community.js';
import { fail, mapError, ok, type Result } from '../result.js';

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
/** Implement this in the desktop preload using your native Steam binding. */
export interface SteamBridge {
  status(): Promise<
    | {
        ok: true;
        language: string;
        playerId?: string;
        cloudAccount?: boolean;
        cloudApp?: boolean;
        profile?: PlayerProfile;
      }
    | { ok: false; error: string }
  >;
  onLanguageChange?(listener: (language: string) => void): Unsubscribe;
  getProfile?(): Promise<Reply<PlayerProfile>>;
  submitScore?(board: string, score: number, extra?: ScoreExtra): Promise<Reply<ScoreReceipt>>;
  queryLeaderboard?(query: BoardQuery): Promise<Reply<BoardPage>>;
  saveScreenshot?(image: ShareImage): Promise<Reply<ImageSaveOutcome>>;
  markTimeline?(kind: string): Promise<Reply<void>>;
  /** Keys are opaque. The preload scopes them to a game-owned preferences file. */
  readPreference?(key: string): Promise<Reply<string | null>>;
  writePreference?(key: string, value: string): Promise<Reply<void>>;
  removePreference?(key: string): Promise<Reply<void>>;
  unlockAchievement?(id: string): Promise<Reply<'unlocked' | 'already'>>;
  listAchievements?(): Promise<Reply<readonly Achievement[]>>;
  setRichPresence?(text: string): Promise<Reply<unknown>>;
  listFriends?(): Promise<Reply<readonly Friend[]>>;
  openUrl?(url: string): Promise<Reply<unknown>>;
  verifyOwnership?(id?: string): Promise<Reply<{ owned: boolean }>>;
}
const languages: Record<string, string> = {
  schinese: 'zh-CN',
  tchinese: 'zh-TW',
  english: 'en',
  japanese: 'ja',
  koreana: 'ko',
  french: 'fr',
  german: 'de',
  spanish: 'es',
  latam: 'es-419',
  brazilian: 'pt-BR',
  portuguese: 'pt',
  russian: 'ru',
  italian: 'it',
  polish: 'pl',
  turkish: 'tr',
  thai: 'th',
  ukrainian: 'uk',
  vietnamese: 'vi',
  arabic: 'ar',
  bulgarian: 'bg',
  czech: 'cs',
  danish: 'da',
  dutch: 'nl',
  finnish: 'fi',
  greek: 'el',
  hungarian: 'hu',
  indonesian: 'id',
  norwegian: 'no',
  romanian: 'ro',
  swedish: 'sv',
};
function result<T>(r: Reply<T>): Result<T> {
  return r.ok ? ok(r.value) : mapError(new Error(r.error));
}
export function createSteamDriver(bridge: SteamBridge, hints: Partial<UiHints> = {}): Driver {
  return {
    id: 'steam',
    privacyPolicy: hints.privacy ? { mode: hints.privacy } : noPrivacyGate,
    uiHints: { ...embeddedHints, shellControlsFullscreen: false, allowsPopups: true, ...hints },
    async connect(ctx) {
      const status = await Promise.resolve()
        .then(() => bridge.status())
        .catch((e: unknown) => ({ ok: false as const, error: String(e) }));
      let language = status.ok ? status.language : undefined;
      const resolveLocale = () => language && (languages[language] ?? language);
      const handlers: Handlers = browserRuntime(ctx, { locale: resolveLocale });
      if (status.ok && bridge.onLanguageChange) {
        try {
          ctx.onCleanup(
            bridge.onLanguageChange((value) => {
              language = value;
              ctx.setLocale(resolveLocale());
            }),
          );
        } catch {
          // Older preloads can expose the subscription while Steam callbacks are unavailable.
        }
      }
      if (status.ok)
        ctx.setSession({ signedIn: true, playerId: status.playerId ?? null, profile: status.profile });
      const unwrap = <T>(r: Reply<T>) => {
        if (!r.ok) throw new Error(r.error);
        return r.value;
      };
      if (bridge.readPreference && bridge.writePreference)
        Object.assign(
          handlers,
          localHandlers({
            get: async (key) => unwrap(await bridge.readPreference!(key)),
            set: async (key, value) => unwrap(await bridge.writePreference!(key, value)),
            remove: bridge.removePreference
              ? async (key) => unwrap(await bridge.removePreference!(key))
              : undefined,
          }),
        );
      if (!handlers['storage.get']) Object.assign(handlers, localHandlers(memoryStorage()));
      if (bridge.getProfile && status.ok)
        handlers.profile = handlers['profile.refresh'] = async () => {
          const r = result(await bridge.getProfile!());
          if (r.ok) ctx.setSession({ signedIn: true, playerId: status.playerId ?? null, profile: r.value });
          return r;
        };
      if (status.ok && status.profile && !handlers.profile) handlers.profile = () => ok(status.profile!);
      if (bridge.submitScore)
        handlers['leaderboard.submit'] = async (...args) => result(await bridge.submitScore!(...args));
      if (bridge.queryLeaderboard)
        handlers['leaderboard.query'] = async (q) => result(await bridge.queryLeaderboard!(q));
      if (bridge.saveScreenshot)
        handlers['media.saveImage'] = async (image) => result(await bridge.saveScreenshot!(image));
      if (bridge.markTimeline)
        handlers['recordVideo.mark'] = async (kind) => result(await bridge.markTimeline!(kind));
      if (bridge.unlockAchievement)
        handlers['achievements.unlock'] = async (id) => result(await bridge.unlockAchievement!(id));
      if (bridge.listAchievements)
        handlers['achievements.list'] = async () => result(await bridge.listAchievements!());
      if (bridge.listFriends) handlers['friends.list'] = async () => result(await bridge.listFriends!());
      if (bridge.setRichPresence)
        handlers['friends.presence'] = async (text) => {
          const r = result(await bridge.setRichPresence!(text));
          return r.ok ? ok(undefined) : r;
        };
      if (bridge.verifyOwnership)
        handlers['purchase.verifyOwnership'] = async (id) => {
          const r = result(await bridge.verifyOwnership!(id));
          return r.ok ? ok(r.value.owned) : r;
        };
      if (bridge.openUrl) {
        handlers['studio.openGame'] = async (req) => {
          const url =
            req.target.url ??
            (req.target.appId ? `https://store.steampowered.com/app/${encodeURIComponent(req.target.appId)}` : undefined);
          if (!isValidHttpUrl(url)) return fail('input.invalid', 'Missing Steam store URL or appId');
          const r = result(await bridge.openUrl!(url));
          return r.ok ? ok({ gameId: req.gameId, method: 'storeUrl' as const }) : r;
        };
      }
      return {
        handlers,
        storageKind: bridge.readPreference && bridge.writePreference ? 'local' : 'memory',
        studio: {
          platformKeys: ['steam'],
          catalogMode: 'bundled-only',
          defaultGrowthTasks: ['community_post'],
          allowRemoteCatalog: false,
        },
        autoCloud:
          status.ok && status.cloudApp !== undefined && status.cloudAccount !== undefined
            ? status.cloudApp && status.cloudAccount
            : undefined,
        community: bridge.openUrl
          ? {
              openUrl: async (l) => {
                const r = result(await bridge.openUrl!(l.url!));
                return r.ok ? ok(undefined) : r;
              },
            }
          : {},
        describe: (f) =>
          !status.ok &&
          !f.startsWith('storage.') &&
          !['community.link', 'locale', 'session', 'fullscreen.toggle', 'orientation.request'].includes(f)
            ? { state: 'not_wired', reason: status.error }
            : f.startsWith('cloudSave.')
              ? { state: 'not_wired', reason: 'Steam Auto-Cloud synchronizes configured files' }
              : undefined,
      };
    },
  };
}
