import {
  embeddedHints,
  type Achievement,
  type BoardPage,
  type BoardQuery,
  type Driver,
  type Identity,
  type ImageSaveOutcome,
  type Insets,
  type Json,
  type MaybePromise,
  type Orientation,
  type PrivacyPolicyConfig,
  type SaveSlot,
  type SaveWrite,
  type ScoreExtra,
  type ScoreReceipt,
  type ShareImage,
  type ShareOptions,
} from '../contract.js';
import { browserRuntime, listen } from '../internal/browser-runtime.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { mobileAds, type AdMobPlugin, type AdUnits, type PluginListener } from '../internal/mobile-ads.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { publicLink } from '../internal/share.js';
import { isValidHttpUrl } from '../internal/community.js';
import { readSearchParams } from '../internal/studio.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, ok } from '../result.js';
import { sanitizeInsets } from '../viewport.js';
export type { AdMobPlugin } from '../internal/mobile-ads.js';

/** Narrow plugin facade implemented by GameKit / Play Games v2. Saves retain native conflict snapshots. */
export interface MobileGameServices {
  currentPlayer?(): Promise<Identity>;
  signIn?(): Promise<Identity>;
  onPlayerChange?(fn: (identity: Identity) => void): MaybePromise<PluginListener>;
  submitScore?(args: { board: string; score: number; extra?: ScoreExtra }): Promise<ScoreReceipt>;
  queryLeaderboard?(query: BoardQuery): Promise<BoardPage>;
  listAchievements?(): Promise<readonly Achievement[]>;
  unlockAchievement?(args: { id: string }): Promise<'already' | 'unlocked'>;
  readSave?(args: { slot: string }): Promise<SaveSlot | null>;
  writeSave?(args: { slot: string; value: Json; expectedRevision: number | null }): Promise<SaveWrite>;
}
interface PreferencesPlugin {
  get(o: { key: string }): Promise<{ value: string | null }>;
  set(o: { key: string; value: string }): Promise<unknown>;
  remove?(o: { key: string }): Promise<unknown>;
}
export interface MobilePlugins {
  Preferences?: PreferencesPlugin;
  ICloudKV?: PreferencesPlugin;
  GameCenter?: MobileGameServices;
  PlayGames?: MobileGameServices;
  PhotoLibrary?: { saveImage(o: ShareImage): Promise<{ outcome: ImageSaveOutcome }> };
  Share?: { share(o: { title?: string; text?: string; url?: string; files?: string[] }): Promise<unknown> };
  Browser?: { open(o: { url: string }): Promise<unknown> };
  Haptics?: { impact(o: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }): Promise<unknown> };
  Device?: { getLanguageTag(): Promise<{ value: string }> };
  ScreenOrientation?: {
    orientation(): Promise<{ type: string }>;
    lock(o: { orientation: Orientation }): Promise<void>;
    unlock(): Promise<void>;
    addListener(
      event: 'screenOrientationChange',
      listener: (e: { type: string }) => void,
    ): MaybePromise<PluginListener>;
  };
  /** Optional shell plugin for native immersive mode. setActive resolves with the observed state. */
  Fullscreen?: {
    getState(): Promise<{ active: boolean }>;
    setActive(o: { active: boolean }): Promise<{ active: boolean }>;
    addListener(event: 'change', listener: (e: { active: boolean }) => void): MaybePromise<PluginListener>;
  };
  /** Optional native safe-area bridge reporting logical CSS-pixel insets directly from iOS UIKit / Android WindowInsets. */
  SafeArea?: {
    getInsets(): Promise<Partial<Insets>>;
    addListener?(
      event: 'safeAreaChange',
      listener: (insets: Partial<Insets>) => void,
    ): MaybePromise<PluginListener>;
  };
  App?: {
    getState?(): Promise<{ isActive: boolean }>;
    addListener(
      event: 'backButton' | 'appStateChange',
      listener: (event: any) => void,
    ): MaybePromise<PluginListener>;
    minimizeApp?(): Promise<unknown>;
  };
  Audio?: {
    addListener(
      event: 'interruption',
      listener: (e: { phase: 'begin' | 'end' }) => void,
    ): MaybePromise<PluginListener>;
  };
  AdMob?: AdMobPlugin;
}
export interface CapacitorMobileOptions extends ShareOptions {
  readonly platform?: 'ios' | 'android';
  readonly plugins?: MobilePlugins;
  readonly window?: Window;
  readonly adUnits?: AdUnits;
  readonly requestTracking?: boolean;
}
export function createCapacitorMobileDriver(options: CapacitorMobileOptions = {}): Driver {
  const cap = Reflect.get(globalThis, 'Capacitor') as
    | { getPlatform?(): string; Plugins?: MobilePlugins }
    | undefined;
  const platform = options.platform ?? cap?.getPlatform?.();
  const p = options.plugins ?? cap?.Plugins;
  const privacyPolicy: PrivacyPolicyConfig = p?.AdMob
    ? { mode: 'required', gatedScopes: ['ads'], autoPromptScopes: ['ads'], allowAccountProbeBeforeConsent: true }
    : noPrivacyGate;
  const memory = memoryStorage();
  return {
    id: 'capacitor-mobile',
    privacyPolicy,
    uiHints: {
      ...embeddedHints,
      shellControlsFullscreen: !p?.Fullscreen,
      allowsPopups: !!p?.Browser,
      privacy: privacyPolicy.mode,
    },
    async connect(ctx) {
      if (!p || (platform !== 'ios' && platform !== 'android')) throw new Error('platform.not_wired');
      const win = options.window ?? globalThis.window;
      let locale: string | undefined;
      let localeRead = 0;
      async function language() {
        if (!p?.Device) return;
        const seq = ++localeRead;
        const result = await p.Device.getLanguageTag().catch(() => null);
        if (seq === localeRead && !ctx.signal.aborted && result?.value) {
          locale = result.value;
          ctx.setLocale(locale);
          if (win?.document?.documentElement) win.document.documentElement.lang = locale.replace(/_/g, '-');
        }
      }
      let direction: Orientation | undefined;
      let nativeInsets: Insets | null = null;
      let refreshViewport: (() => void) | undefined;
      const syncCssSafeAreaVars = (ins: Insets) => {
        const style = win?.document?.documentElement?.style;
        if (!style?.setProperty) return;
        try {
          style.setProperty('--safe-area-inset-top', `${ins.top}px`);
          style.setProperty('--safe-area-inset-right', `${ins.right}px`);
          style.setProperty('--safe-area-inset-bottom', `${ins.bottom}px`);
          style.setProperty('--safe-area-inset-left', `${ins.left}px`);
        } catch {
          // ignore read-only test stubs
        }
      };
      const applySafeArea = (raw: Partial<Insets> | null | undefined) => {
        if (!raw || ctx.signal.aborted) return;
        nativeInsets = sanitizeInsets(raw);
        syncCssSafeAreaVars(nativeInsets);
        refreshViewport?.();
      };
      const readNativeSafeArea = async () => {
        if (!p?.SafeArea?.getInsets) return;
        const current = await p.SafeArea.getInsets().catch(() => null);
        if (current) applySafeArea(current);
      };
      const handlers = browserRuntime(ctx, {
        window: win,
        locale: () => locale,
        orientation: () => direction,
        nativeInsets: () => nativeInsets,
        onRefreshReady: (refresh) => {
          refreshViewport = refresh;
        },
        fullscreen: !p.Fullscreen,
      });
      await language();
      listen(ctx, win, 'languagechange', () => {
        void language();
      });
      const observe = async (handle: MaybePromise<PluginListener>) => {
        const h = await handle;
        ctx.onCleanup(() => {
          void Promise.resolve(h.remove()).catch(() => {});
        });
      };
      if (p.SafeArea) {
        if (p.SafeArea.addListener) {
          await observe(p.SafeArea.addListener('safeAreaChange', applySafeArea));
        }
        await readNativeSafeArea();
      }
      if (p.ScreenOrientation) {
        const plugin = p.ScreenOrientation;
        const applyOrientation = ({ type }: { type: string }) => {
          if (!type.startsWith('landscape') && !type.startsWith('portrait')) return;
          direction = type.startsWith('landscape') ? 'landscape' : 'portrait';
          ctx.setOrientation(direction);
          refreshViewport?.();
          void readNativeSafeArea();
        };
        await observe(plugin.addListener('screenOrientationChange', applyOrientation));
        const initial = await plugin.orientation().catch(() => null);
        if (!direction && initial) applyOrientation(initial);
        handlers['orientation.request'] = async (value) => {
          if (value === 'auto') await plugin.unlock();
          else await plugin.lock({ orientation: value });
          return ok(undefined);
        };
      }
      if (p.Fullscreen) {
        const plugin = p.Fullscreen;
        let revision = 0;
        const update = ({ active }: { active: boolean }) => {
          revision++;
          ctx.setFullscreen(active);
        };
        await observe(plugin.addListener('change', update));
        const initial = await plugin.getState().catch(() => null);
        if (!revision && initial) update(initial);
        handlers['fullscreen.toggle'] = async (active) => {
          const observed = revision;
          const state = await plugin.setActive({ active });
          if (observed === revision) update(state);
          return ok(undefined);
        };
      }
      if (p.App) {
        let seen = false;
        await observe(
          p.App.addListener('appStateChange', (e) => {
            seen = true;
            ctx.setVisibility(e.isActive, 'app');
            ctx.setFocus(e.isActive);
            if (e.isActive) {
              void language();
              refreshViewport?.();
              void readNativeSafeArea();
            }
          }),
        );
        const state = await p.App.getState?.();
        if (!seen && state) ctx.setVisibility(state.isActive, 'app');
        if (platform === 'android')
          await observe(
            p.App.addListener('backButton', (e) => {
              if (ctx.signal.aborted || ctx.back()) return;
              if (e.canGoBack) win?.history.back();
              else void p.App?.minimizeApp?.().catch(() => {});
            }),
          );
      }
      if (p.Audio) await observe(p.Audio.addListener('interruption', (e) => ctx.audioInterruption(e.phase)));
      const prefs = p.Preferences;
      Object.assign(
        handlers,
        localHandlers(
          prefs
            ? {
                get: async (key) => (await prefs.get({ key })).value,
                set: (key, value) => prefs.set({ key, value }),
                remove: prefs.remove ? (key) => prefs.remove!({ key }) : undefined,
              }
            : memory,
        ),
      );
      const services = platform === 'ios' ? p.GameCenter : p.PlayGames;
      let identity: Identity = { signedIn: false, playerId: null };
      let generation = 0;
      const apply = (value: Identity) => {
        generation++;
        identity = value;
        ctx.setSession(value);
      };
      if (services?.onPlayerChange) await observe(services.onPlayerChange(apply));
      if (services?.currentPlayer) {
        const initial = generation;
        const current = await services.currentPlayer().catch(() => null);
        if (current && initial === generation) apply(current);
      }
      if (services?.signIn || identity.profile)
        handlers.profile = async () => {
          if (!identity.profile && services?.signIn) apply(await services.signIn());
          return identity.profile
            ? ok(identity.profile)
            : fail(identity.signedIn ? 'platform.not_granted' : 'user.guest');
        };
      if (services?.submitScore)
        handlers['leaderboard.submit'] = async (board, score, extra) =>
          ok(await services.submitScore!({ board, score, extra }));
      if (services?.queryLeaderboard)
        handlers['leaderboard.query'] = async (q) => ok(await services.queryLeaderboard!(q));
      if (services?.listAchievements)
        handlers['achievements.list'] = async () => ok(await services.listAchievements!());
      if (services?.unlockAchievement)
        handlers['achievements.unlock'] = async (id) => ok(await services.unlockAchievement!({ id }));
      const useKV = platform === 'ios' && !!p.ICloudKV && !services?.readSave && !services?.writeSave;
      if (useKV)
        Object.assign(
          handlers,
          storageHandlers(ctx, {
            get: async (key) => (await p.ICloudKV!.get({ key })).value,
            set: async (key, value) => {
              await p.ICloudKV!.set({ key, value });
            },
          }),
        );
      if (services?.readSave) handlers['cloudSave.read'] = async (slot) => ok(await services.readSave!({ slot }));
      if (services?.writeSave)
        handlers['cloudSave.write'] = async (slot, value, expectedRevision) =>
          ok(await services.writeSave!({ slot, value, expectedRevision }));
      if (p.PhotoLibrary)
        handlers['media.saveImage'] = async (image) => {
          const r = await p.PhotoLibrary!.saveImage(image);
          return ['saved', 'requested', 'cancelled'].includes(r?.outcome)
            ? ok(r.outcome)
            : fail('platform.error', 'Missing album receipt');
        };
      if (p.Share) {
        handlers['share.link'] = async (link) => {
          const url = publicLink(options, link);
          if (!url.ok) return url;
          await p.Share!.share({ title: link.title, text: link.text, url: url.value });
          return ok('opened');
        };
        handlers['share.image'] = async (image) => {
          if (!image.path) return fail('input.invalid', 'ShareSheet requires a local file URI');
          await p.Share!.share({ title: image.title, files: [image.path] });
          return ok('opened');
        };
      }
      if (p.Haptics)
        handlers['haptics.impact'] = async (style) => {
          await p.Haptics!.impact({
            style: ({ light: 'LIGHT', medium: 'MEDIUM', heavy: 'HEAVY' } as const)[style],
          });
          return ok(undefined);
        };
      if (p.AdMob)
        Object.assign(
          handlers,
          await mobileAds(ctx, p.AdMob, options.adUnits ?? {}, platform === 'ios' && !!options.requestTracking),
        );
      handlers['share.launchParams'] = () => ok(readSearchParams(win?.location?.search));
      if (p.Browser) {
        handlers['studio.openGame'] = async (req) => {
          const url =
            req.target.url ??
            (platform === 'ios' && req.target.appId
              ? `https://apps.apple.com/app/id${encodeURIComponent(req.target.appId)}`
              : platform === 'android' && req.target.packageName
                ? `https://play.google.com/store/apps/details?id=${encodeURIComponent(req.target.packageName)}`
                : undefined);
          if (!isValidHttpUrl(url)) return fail('input.invalid', 'Missing store URL or app ID');
          await p.Browser!.open({ url });
          return ok({ gameId: req.gameId, method: 'storeUrl' as const });
        };
      }
      return {
        handlers,
        storageKind: prefs ? 'local' : 'memory',
        studio: {
          platformKeys: [platform],
          catalogMode: 'bundled-only',
          defaultGrowthTasks: ['share_challenge', 'support_author'],
          allowRemoteCatalog: false,
        },
        community: p.Browser
          ? {
              openUrl: async (l) => {
                await p.Browser!.open({ url: l.url! });
                return ok(undefined);
              },
            }
          : undefined,
        describe(f) {
          if (f === 'profile' && handlers.profile && !identity.profile) return { state: 'need_consent' };
          if (
            !identity.signedIn &&
            Object.hasOwn(handlers, f) &&
            (f.startsWith('leaderboard.') ||
              f.startsWith('achievements.') ||
              (!useKV && f.startsWith('cloudSave.')))
          )
            return { state: 'guest_restricted' };
        },
      };
    },
  };
}
