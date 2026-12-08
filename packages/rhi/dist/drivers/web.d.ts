import { type Driver, type ShareImage, type UiHints } from '../contract.js';
import { type Result } from '../result.js';
export interface WebOptions {
    /** Public game listing or canonical game URL, without launch credentials. */
    readonly publicUrl?: string;
    readonly navigator?: Pick<Navigator, 'language'> & Partial<Pick<Navigator, 'share' | 'canShare' | 'clipboard'>>;
    readonly window?: Window;
    readonly uiHints?: Partial<UiHints>;
    readonly saveImage?: (image: ShareImage) => Promise<Result<'saved'>>;
}
export declare function createWebDriver(options?: WebOptions): Driver;
