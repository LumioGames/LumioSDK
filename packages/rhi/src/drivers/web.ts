import {
  embeddedHints,
  type CommunityActions,
  type Driver,
  type Handlers,
  type ShareImage,
  type UiHints,
} from '../contract.js';
import { fail, ok, type Result } from '../result.js';

export interface WebOptions {
  /** Public game listing or canonical game URL, without launch credentials. */
  readonly publicUrl?: string;
  readonly navigator?: Pick<Navigator, 'language'> & Partial<Pick<Navigator, 'share' | 'canShare' | 'clipboard'>>;
  readonly window?: Window;
  readonly uiHints?: Partial<UiHints>;
  readonly saveImage?: (image: ShareImage) => Promise<Result<'saved'>>;
}
export function createWebDriver(options: WebOptions = {}): Driver {
  const win = options.window ?? globalThis.window;
  const nav = options.navigator ?? globalThis.navigator;
  const topLevel = !!win && win.top === win;
  const hints = {
    ...embeddedHints,
    shellControlsFullscreen: !topLevel,
    allowsPopups: topLevel,
    allowsDownloads: topLevel,
    ...options.uiHints,
  };
  return {
    id: 'web',
    uiHints: hints,
    connect(ctx) {
      const updateLocale = () => ctx.setLocale(nav?.language);
      updateLocale();
      win?.addEventListener('languagechange', updateLocale);
      ctx.onCleanup(() => win?.removeEventListener('languagechange', updateLocale));
      const community: CommunityActions = {};
      if (nav?.clipboard?.writeText)
        community.copyUrl = async (l) => {
          await nav.clipboard!.writeText(l.url!);
          return ok(undefined);
        };
      if (win?.open && hints.allowsPopups)
        community.openUrl = (l) => {
          const popup = win.open('about:blank', '_blank');
          if (!popup) return fail('platform.not_granted', 'Popup blocked');
          popup.opener = null;
          popup.location.replace(l.url!);
          return ok(undefined);
        };
      const handlers: Handlers = {
        'share.invite': () => ok(new URLSearchParams(win?.location.search).get('inv')),
      };
      if (nav?.share || nav?.clipboard?.writeText)
        handlers['share.link'] = async (p) => {
          const raw = p.url || options.publicUrl;
          if (!raw) return fail('input.invalid', 'Provide a public share URL');
          let url: URL;
          try {
            url = new URL(raw);
          } catch {
            return fail('input.invalid', 'Expected an absolute share URL');
          }
          if (!['http:', 'https:'].includes(url.protocol)) return fail('input.invalid', 'Expected HTTP(S) URL');
          if (p.inviteCode) url.searchParams.set('inv', p.inviteCode);
          const data = { title: p.title, text: p.text, url: url.href };
          if (nav.share && (!nav.canShare || nav.canShare(data))) {
            try {
              await nav.share(data);
              return ok('shared');
            } catch (e) {
              if ((e as Error)?.name !== 'NotAllowedError' || !nav.clipboard?.writeText) throw e;
            }
          }
          if (!nav.clipboard?.writeText) return fail('platform.not_wired');
          await nav.clipboard.writeText([p.text, url.href].filter(Boolean).join(' '));
          return ok('copied');
        };
      if ((nav?.share && nav.canShare) || (hints.allowsDownloads && options.saveImage))
        handlers['share.image'] = async (image) => {
          if (image.file && nav?.share && nav.canShare?.({ files: [image.file] })) {
            await nav.share({ title: image.title, files: [image.file] });
            return ok('shared');
          }
          return hints.allowsDownloads && options.saveImage
            ? options.saveImage(image)
            : fail('platform.not_wired', 'Image sharing unavailable');
        };
      return { handlers, community };
    },
  };
}
