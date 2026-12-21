import {
  embeddedHints,
  type DecodeLegacyEnvelope,
  type Driver,
  type Handlers,
  type ShareOptions,
} from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { clipboard, copyLink, inviteFrom } from '../internal/share.js';
import { gameplay } from '../internal/gameplay.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok, type Result } from '../result.js';

interface User {
  username: string;
  profilePictureUrl?: string;
  __dangerousUserId?: string;
}
interface Settings {
  muteAudio: boolean;
}
export interface CrazyGamesSdk {
  init(): Promise<void>;
  readonly environment: string;
  game: {
    gameplayStart(): void;
    gameplayStop(): void;
    loadingStart?(): void;
    loadingStop?(): void;
    settings?: Settings;
    addSettingsChangeListener?(fn: (s: Settings) => void): void;
    removeSettingsChangeListener?(fn: (s: Settings) => void): void;
    inviteLink?(p: Record<string, string>): string;
    getInviteParam?(key: string): string | null;
  };
  user?: {
    isUserAccountAvailable: boolean;
    systemInfo?: { locale?: string };
    getUser(): Promise<User | null>;
    showAuthPrompt(): Promise<User | null>;
    addAuthListener?(fn: (u: User | null) => void): void;
    removeAuthListener?(fn: (u: User | null) => void): void;
  };
  ad?: {
    requestAd(
      kind: 'midgame' | 'rewarded',
      cb: { adStarted(): void; adFinished(): void; adError(e: unknown): void },
    ): void;
  };
  banner?: { requestResponsiveBanner(id: string): Promise<unknown>; clearBanner(id: string): void };
  data?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
}
export interface CrazyGamesOptions extends ShareOptions {
  window?: Window;
  decodeLegacyEnvelope?: DecodeLegacyEnvelope;
  sdk?: CrazyGamesSdk;
  copy?: (text: string) => Promise<void>;
}
export function createCrazyGamesDriver(options: CrazyGamesOptions = {}): Driver {
  return {
    id: 'crazygames',
    nativeCommunityOnly: true,
    privacyForExternalAnalytics: true,
    privacyPolicy: { gatedScopes: ['analytics'], autoPromptScopes: [], allowAccountProbeBeforeConsent: true },
    uiHints: embeddedHints,
    async connect(ctx) {
      const sdk: CrazyGamesSdk | undefined = options.sdk ?? Reflect.get(globalThis, 'CrazyGames')?.SDK;
      if (!sdk) throw new Error('platform.not_wired');
      await sdk.init();
      if (sdk.environment === 'disabled') throw new Error('platform.not_wired');
      const { user, game, ad, data, banner } = sdk;
      let loadingStopped = false;
      game.loadingStart?.();
      let current: User | null = null;
      const apply = (u: User | null) => {
        current = u;
        ctx.setSession({
          signedIn: !!u,
          playerId: u?.__dangerousUserId ?? null,
          profile: u ? { nickname: u.username, avatarUrl: u.profilePictureUrl || null } : null,
        });
      };
      const handlers: Handlers = data
        ? storageHandlers(
            ctx,
            { get: (k) => data.getItem(k), set: (k, v) => data.setItem(k, v) },
            undefined,
            undefined,
            options.decodeLegacyEnvelope,
          )
        : {};
      const win = options.window ?? globalThis.window;
      Object.assign(
        handlers,
        browserRuntime(ctx, { window: win, locale: () => user?.systemInfo?.locale, fullscreen: false }),
        browserStorage(win),
      );
      if (user?.isUserAccountAvailable) {
        try {
          apply(await user.getUser());
        } catch {
          apply(null);
        }
        user.addAuthListener?.(apply);
        ctx.onCleanup(() => user.removeAuthListener?.(apply));
        handlers.profile = async () => {
          try {
            apply((await user.getUser()) ?? (await user.showAuthPrompt()));
          } catch (e) {
            return mapError(e, { userCancelled: 'user.cancel' });
          }
          return current
            ? ok({ nickname: current.username, avatarUrl: current.profilePictureUrl || null })
            : fail('user.cancel');
        };
      }
      const settings = (s: Settings) => ctx.setMuted(s.muteAudio);
      if (game.settings) settings(game.settings);
      game.addSettingsChangeListener?.(settings);
      ctx.onCleanup(() => game.removeSettingsChangeListener?.(settings));
      handlers['gameplay.active'] = gameplay(
        () => game.gameplayStart(),
        () => game.gameplayStop(),
      );
      handlers['loading.ready'] = () => {
        if (!loadingStopped) {
          loadingStopped = true;
          game.loadingStop?.();
        }
        return ok(undefined);
      };
      const copy = options.copy ?? clipboard(win?.navigator, win?.document);
      if (copy && options.publicUrl) handlers['share.copyLink'] = handlers['share.link'] = copyLink(options, copy);
      if (!options.publicUrl && game.inviteLink && copy)
        handlers['share.copyLink'] = handlers['share.link'] = async (p) => {
          const url = game.inviteLink!(p.inviteCode ? { [options.inviteParam ?? 'inv']: p.inviteCode } : {});
          if (!url) return fail('platform.error', 'Empty invitation URL');
          await copy([p.text, url].filter(Boolean).join(' '));
          return ok('copied');
        };
      if (game.getInviteParam)
        handlers['share.invite'] = () => ok(inviteFrom((k) => game.getInviteParam!(k), options.inviteParam));
      if (ad) {
        let busy = false;
        function request<T>(kind: 'midgame' | 'rewarded', receipt: T): Promise<Result<T>> {
          if (busy) return Promise.resolve(fail('ad.not_ready'));
          busy = true;
          return new Promise<Result<T>>((resolve) => {
            let settled = false;
            const done = (r: Result<T>) => {
              if (settled) return;
              settled = true;
              ctx.setMuted(false, 'ad');
              ctx.signal.removeEventListener('abort', abort);
              resolve(r);
            };
            const abort = () => done(fail('session.disposed'));
            ctx.signal.addEventListener('abort', abort, { once: true });
            try {
              ad!.requestAd(kind, {
                adStarted: () => {
                  if (!settled) ctx.setMuted(true, 'ad');
                },
                adFinished: () => done(ok(receipt)),
                adError: (e) =>
                  done(mapError(e, { unfilled: 'ad.no_fill', adblock: 'ad.no_fill', adCooldown: 'rate.limited' })),
              });
            } catch (e) {
              done(mapError(e));
            }
          }).finally(() => {
            busy = false;
          });
        }
        handlers['ads.rewarded'] = () => request('rewarded', 'rewarded' as const);
        handlers['ads.interstitial'] = () => request('midgame', 'finished' as const);
      }
      if (banner) {
        const shown = new Set<string>();
        ctx.onCleanup(() => {
          for (const id of shown) banner.clearBanner(id);
        });
        handlers['ads.banner'] = async (visible, id) => {
          if (!id) return fail('input.invalid', 'Expected banner container ID');
          if (visible) {
            await banner.requestResponsiveBanner(id);
            shown.add(id);
          } else {
            banner.clearBanner(id);
            shown.delete(id);
          }
          return ok(undefined);
        };
      }
      return {
        handlers,
        storageKind: browserStorageKind(win),
        studio: {
          platformKeys: [],
          catalogMode: 'bundled-only',
          defaultGrowthTasks: ['share_challenge', 'support_author'],
          allowRemoteCatalog: false,
        },
        describe: (f) => (f === 'profile' && handlers.profile && !current ? { state: 'need_consent' } : undefined),
      };
    },
  };
}
