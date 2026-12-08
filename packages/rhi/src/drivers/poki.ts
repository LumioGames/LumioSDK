import { embeddedHints, type Driver, type Handlers } from '../contract.js';
import { gameplay } from '../internal/gameplay.js';
import { fail, ok } from '../result.js';

export interface PokiSdk {
  init(): Promise<void>;
  gameLoadingFinished(): void;
  gameplayStart(): void;
  gameplayStop(): void;
  rewardedBreak?(onStart?: () => void): Promise<boolean>;
  commercialBreak?(onStart?: () => void): Promise<unknown>;
  shareableURL?(params: Record<string, string>): Promise<string>;
  getURLParam?(name: string): string | null;
}
export interface PokiOptions {
  sdk?: PokiSdk;
  copy?: (url: string) => Promise<void>;
}
export function createPokiDriver(options: PokiOptions = {}): Driver {
  return {
    id: 'poki',
    uiHints: embeddedHints,
    async connect(ctx) {
      const sdk: PokiSdk | undefined = options.sdk ?? Reflect.get(globalThis, 'PokiSDK');
      if (!sdk) throw new Error('platform.not_wired');
      await sdk.init();
      let busy = false;
      const handlers: Handlers = {
        'gameplay.active': gameplay(
          () => sdk.gameplayStart(),
          () => sdk.gameplayStop(),
        ),
        'loading.ready': () => {
          sdk.gameLoadingFinished();
          return ok(undefined);
        },
      };
      if (sdk.rewardedBreak)
        handlers['ads.rewarded'] = async () => {
          if (busy) return fail('ad.not_ready');
          busy = true;
          try {
            return (await sdk.rewardedBreak!(() => ctx.setMuted(true))) ? ok('rewarded') : fail('ad.no_fill');
          } finally {
            busy = false;
            ctx.setMuted(false);
          }
        };
      if (sdk.commercialBreak)
        handlers['ads.interstitial'] = async () => {
          if (busy) return fail('ad.not_ready');
          busy = true;
          try {
            await sdk.commercialBreak!(() => ctx.setMuted(true));
            return ok('finished');
          } finally {
            busy = false;
            ctx.setMuted(false);
          }
        };
      const copy = options.copy ?? globalThis.navigator?.clipboard?.writeText?.bind(globalThis.navigator.clipboard);
      if (sdk.shareableURL && copy)
        handlers['share.link'] = async (p) => {
          const url = await sdk.shareableURL!(p.inviteCode ? { inv: p.inviteCode } : {});
          if (!url) return fail('platform.error', 'Empty invitation URL');
          await copy(url);
          return ok('copied');
        };
      if (sdk.getURLParam) handlers['share.invite'] = () => ok(sdk.getURLParam!('inv'));
      return { handlers };
    },
  };
}
