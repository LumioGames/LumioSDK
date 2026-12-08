import type { CommunityActions, CommunityLink, CommunityReceipt } from '../contract.js';
import { type Result } from '../result.js';
export declare function openCommunity(actions: CommunityActions, link: CommunityLink): Promise<Result<CommunityReceipt>>;
