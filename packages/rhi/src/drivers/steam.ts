import {
  embeddedHints,
  type Achievement,
  type Driver,
  type Friend,
  type Handlers,
  type UiHints,
} from '../contract.js';
import { fail, ok, type Result } from '../result.js';

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
/** Implement this in the desktop preload using your native Steam binding. */
export interface SteamBridge {
  status(): Promise<{ ok: true; language: string; playerId?: string } | { ok: false; error: string }>;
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
  return r.ok ? ok(r.value) : fail('platform.error', r.error);
}
export function createSteamDriver(bridge: SteamBridge, hints: Partial<UiHints> = {}): Driver {
  return {
    id: 'steam',
    uiHints: { ...embeddedHints, shellControlsFullscreen: false, allowsPopups: true, ...hints },
    async connect(ctx) {
      const status = await bridge.status();
      if (!status.ok) throw new Error(status.error);
      ctx.setSession({ signedIn: true, playerId: status.playerId ?? null });
      ctx.setLocale(languages[status.language]);
      const handlers: Handlers = {};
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
      return {
        handlers,
        community: bridge.openUrl
          ? {
              openUrl: async (l) => {
                const r = result(await bridge.openUrl!(l.url!));
                return r.ok ? ok(undefined) : r;
              },
            }
          : {},
        describe: (f) =>
          f.startsWith('cloudSave.')
            ? { state: 'not_wired', reason: 'Steam Auto-Cloud synchronizes configured files' }
            : undefined,
      };
    },
  };
}
