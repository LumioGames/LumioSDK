import type { CommunityActions, CommunityDecision, CommunityLink, CommunityPolicyContext, CommunityReceipt } from '../contract.js';
import { type Result } from '../result.js';
export declare function isValidHttpUrl(url: string | null | undefined): url is string;
export declare function resolveCommunityDecision(ctx: CommunityPolicyContext, custom?: (ctx: CommunityPolicyContext) => CommunityDecision | undefined): CommunityDecision;
export declare function openCommunity(actions: CommunityActions, link: CommunityLink): Promise<Result<CommunityReceipt>>;
