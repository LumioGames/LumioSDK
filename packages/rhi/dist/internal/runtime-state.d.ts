import type { AudioInterruption, Orientation, ViewportMetrics } from '../contract.js';
import { EventList } from './events.js';
export declare const emptyViewport: ViewportMetrics;
export declare class RuntimeState {
    #private;
    metrics: ViewportMetrics;
    orientation: Orientation;
    fullscreen: boolean;
    readonly viewportChanges: EventList<[ViewportMetrics]>;
    readonly orientationChanges: EventList<[Orientation]>;
    readonly fullscreenChanges: EventList<[boolean]>;
    readonly visibilityChanges: EventList<[boolean]>;
    readonly pauses: EventList<[]>;
    readonly resumes: EventList<[]>;
    readonly blurs: EventList<[]>;
    readonly interruptions: EventList<[AudioInterruption]>;
    readonly muteChanges: EventList<[boolean]>;
    readonly backs: EventList<[]>;
    get muted(): boolean;
    get visible(): boolean;
    setViewport(m: ViewportMetrics, orientation?: Orientation): void;
    setFullscreen(active: boolean): void;
    setMuted(value: boolean, source?: string): void;
    setVisibility(visible: boolean, source?: string): void;
    setFocus(focused: boolean, source?: string): void;
    audioInterruption(phase: AudioInterruption): void;
    reset(): void;
}
