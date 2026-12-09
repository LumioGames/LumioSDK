import { type Driver, type ShareOptions, type UiHints } from '../contract.js';
import { type SaveImage } from '../internal/download.js';
import { type CopyText } from '../internal/share.js';
export interface WebOptions extends ShareOptions {
    readonly navigator?: Pick<Navigator, 'language'> & Partial<Pick<Navigator, 'share' | 'canShare' | 'clipboard'>>;
    readonly window?: Window;
    readonly uiHints?: Partial<UiHints>;
    readonly saveImage?: SaveImage;
    readonly manualCopy?: CopyText;
    readonly storage?: 'local' | 'memory';
    readonly host?: 'youtube-playables';
}
export declare function createWebDriver(options?: WebOptions): Driver;
