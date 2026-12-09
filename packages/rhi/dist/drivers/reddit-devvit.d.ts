import { type Driver } from '../contract.js';
import type { DevvitRequest } from '../internal/devvit-server.js';
import { type Result } from '../result.js';
export { handleDevvitRequest, type DevvitRequest, type DevvitRedis, type DevvitServerOptions, } from '../internal/devvit-server.js';
interface Receipt {
    receipt?: {
        status: string;
        message?: string;
    };
}
export interface DevvitJourneys {
    appReady(): Promise<Receipt | void>;
    startJourney(): Promise<Receipt | void>;
    progress(args: {
        progress: number;
        action?: string;
    }): Promise<Receipt | void>;
    interaction(args: {
        action: string;
    }): Promise<Receipt | void>;
    endJourney(args: {
        complete?: boolean;
        game?: {
            win?: boolean;
            score?: number;
        };
    }): Promise<Receipt | void>;
}
export interface RedditDevvitOptions {
    window?: Window;
    request?: (request: DevvitRequest) => Promise<Result<unknown>>;
    navigateTo?: (url: string) => unknown;
    showForm?: () => unknown;
    telemetry?: DevvitJourneys;
}
export declare function createRedditDevvitDriver(options?: RedditDevvitOptions): Driver;
