import type { Handler, ShareImage, ImageSaveOutcome, MaybePromise } from '../contract.js';
import { type Result } from '../result.js';
export type SaveImage = (image: ShareImage) => MaybePromise<Result<ImageSaveOutcome>>;
/** A cross-origin child cannot inspect frameElement. Its launcher can declare the sandbox grant. */
export declare function allowsDownload(win: Window | undefined, declared?: boolean): boolean;
export declare function downloadHandler(win?: Window, save?: SaveImage): Handler<'media.saveImage'> | undefined;
