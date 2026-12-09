import type { Handler, ShareLink, ShareOptions } from '../contract.js';
import { type Result } from '../result.js';
export declare function inviteFrom(read: (name: string) => string | null | undefined, name?: string): string | null;
export declare function publicLink(options: ShareOptions, link: ShareLink): Result<string>;
export type CopyText = (text: string) => Promise<void>;
export declare function clipboard(nav?: Pick<Navigator, "clipboard"> | undefined, doc?: Document, manual?: CopyText): CopyText | undefined;
export declare function copyLink(options: ShareOptions, copy: CopyText): Handler<'share.copyLink'>;
