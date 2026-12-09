import {
  embeddedHints,
  type CommunityActions,
  type Driver,
  type ShareOptions,
  type UiHints,
} from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { allowsDownload, downloadHandler, type SaveImage } from '../internal/download.js';
import { browserStorage, browserStorageKind, localHandlers, memoryStorage } from '../internal/local.js';
import { clipboard, copyLink, inviteFrom, publicLink, type CopyText } from '../internal/share.js';
import { fail, ok } from '../result.js';

export interface WebOptions extends ShareOptions {
  readonly navigator?: Pick<Navigator, 'language'> & Partial<Pick<Navigator, 'share' | 'canShare' | 'clipboard'>>;
  readonly window?: Window;
  readonly uiHints?: Partial<UiHints>;
  readonly saveImage?: SaveImage;
  readonly manualCopy?: CopyText;
  readonly storage?: 'local' | 'memory';
  readonly host?: 'youtube-playables';
}
export function createWebDriver(options: WebOptions = {}): Driver {
  const win = options.window ?? globalThis.window;
  const nav = options.navigator ?? win?.navigator ?? globalThis.navigator;
  const topLevel = !!win && win.top === win;
  const shell = options.host === 'youtube-playables';
  const memory =
    shell || options.storage === 'memory' || browserStorageKind(win) === 'memory' ? memoryStorage() : undefined;
  const hints = {
    ...embeddedHints,
    shellControlsFullscreen: !topLevel,
    allowsPopups: topLevel,
    ...options.uiHints,
    allowsDownloads:
      options.uiHints?.allowsDownloads !== false && allowsDownload(win, options.uiHints?.allowsDownloads),
  };
  return {
    id: 'web',
    uiHints: shell ? { ...embeddedHints, shellHandlesPrivacy: true } : hints,
    exclusive: shell,
    nativeCommunityOnly: shell,
    externalAnalytics: !shell,
    connect(ctx) {
      const handlers = {
        ...browserRuntime(ctx, { window: win, locale: () => nav?.language, fullscreen: !shell }),
        ...(memory ? localHandlers(memory) : browserStorage(win)),
      };
      if (shell) return { handlers, storageKind: 'memory' };
      const copy = clipboard(nav as Navigator, win?.document, options.manualCopy);
      const community: CommunityActions = {};
      if (copy) {
        handlers['share.copyLink'] = copyLink(options, copy);
        community.copyUrl = async (l) => {
          await copy(l.url!);
          return ok(undefined);
        };
      }
      if (win?.open && hints.allowsPopups)
        community.openUrl = (l) => {
          const popup = win.open('about:blank', '_blank');
          if (!popup) return fail('platform.not_granted', 'Popup blocked');
          popup.opener = null;
          popup.location.replace(l.url!);
          return ok(undefined);
        };
      const doc = win?.document as
        | (Document & {
            permissionsPolicy?: { allowsFeature(key: string): boolean };
            featurePolicy?: { allowsFeature(key: string): boolean };
          })
        | undefined;
      const policy = doc?.permissionsPolicy ?? doc?.featurePolicy;
      const canShare = !!nav?.share && (policy?.allowsFeature('web-share') ?? true);
      handlers['share.invite'] = () =>
        ok(inviteFrom((k) => new URLSearchParams(win?.location?.search).get(k), options.inviteParam));
      if (canShare || copy)
        handlers['share.link'] = async (p) => {
          const url = publicLink(options, p);
          if (!url.ok) return url;
          const data = { title: p.title, text: p.text, url: url.value };
          if (canShare && nav.share && (!nav.canShare || nav.canShare(data))) {
            try {
              await nav.share(data);
              return ok('shared');
            } catch (e) {
              if ((e as Error)?.name !== 'NotAllowedError' || !copy) throw e;
            }
          }
          return handlers['share.copyLink']?.(p) ?? fail('platform.not_wired');
        };
      if (canShare && nav.canShare)
        handlers['share.image'] = async (image) => {
          if (!image.file || !nav.canShare!({ files: [image.file] })) return fail('platform.not_wired');
          await nav.share!({ title: image.title, files: [image.file] });
          return ok('shared');
        };
      if (hints.allowsDownloads) handlers['media.saveImage'] = downloadHandler(win, options.saveImage);
      return { handlers, community, storageKind: memory ? 'memory' : 'local' };
    },
  };
}
