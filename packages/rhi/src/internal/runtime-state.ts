import type { AudioInterruption, Insets, Orientation, ViewportMetrics } from '../contract.js';
import { EventList } from './events.js';

const zero: Insets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });
export const emptyViewport: ViewportMetrics = Object.freeze({ width: 0, height: 0, dpr: 1, insets: zero });
const size = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0);

export class RuntimeState {
  metrics = emptyViewport;
  orientation: Orientation = 'portrait';
  fullscreen = false;
  readonly viewportChanges = new EventList<[ViewportMetrics]>();
  readonly orientationChanges = new EventList<[Orientation]>();
  readonly fullscreenChanges = new EventList<[boolean]>();
  readonly visibilityChanges = new EventList<[boolean]>();
  readonly pauses = new EventList<[]>();
  readonly resumes = new EventList<[]>();
  readonly blurs = new EventList<[]>();
  readonly interruptions = new EventList<[AudioInterruption]>();
  readonly muteChanges = new EventList<[boolean]>();
  readonly hostMuteChanges = new EventList<[boolean]>();
  readonly backs = new EventList<[]>();
  #muted = new Set<string>();
  #hidden = new Set<string>();
  #blurred = new Set<string>();
  #interrupted = false;

  get muted() {
    return this.#muted.size > 0;
  }
  get hostMuted() {
    for (const source of this.#muted) {
      if (source !== 'blur' && source !== 'visibility' && source !== 'audio') return true;
    }
    return false;
  }
  get visible() {
    return this.#hidden.size === 0;
  }
  setViewport(m: ViewportMetrics, orientation?: Orientation) {
    const width = size(m.width),
      height = size(m.height);
    const next = Object.freeze({
      width,
      height,
      dpr: size(m.dpr) || 1,
      insets: Object.freeze({
        top: size(m.insets.top),
        right: size(m.insets.right),
        bottom: size(m.insets.bottom),
        left: size(m.insets.left),
      }),
    });
    const old = this.metrics;
    const changed =
      old.width !== width ||
      old.height !== height ||
      old.dpr !== next.dpr ||
      (Object.keys(zero) as (keyof Insets)[]).some((edge) => old.insets[edge] !== next.insets[edge]);
    const direction = orientation ?? (width > height ? 'landscape' : 'portrait');
    const rotated = this.orientation !== direction;
    this.metrics = next;
    this.orientation = direction;
    if (changed || rotated) this.viewportChanges.emit(next);
    if (rotated) this.orientationChanges.emit(direction);
  }
  setFullscreen(active: boolean) {
    if (this.fullscreen === active) return;
    this.fullscreen = active;
    this.fullscreenChanges.emit(active);
  }
  setMuted(value: boolean, source = 'host') {
    const before = this.muted;
    const beforeHost = this.hostMuted;
    if (value) this.#muted.add(source);
    else this.#muted.delete(source);
    if (this.muted !== before) this.muteChanges.emit(this.muted);
    if (this.hostMuted !== beforeHost) this.hostMuteChanges.emit(this.hostMuted);
  }
  setVisibility(visible: boolean, source = 'host') {
    const before = this.visible;
    if (visible) this.#hidden.delete(source);
    else this.#hidden.add(source);
    if (this.visible === before) return;
    this.setMuted(!this.visible, 'visibility');
    this.visibilityChanges.emit(this.visible);
    (this.visible ? this.resumes : this.pauses).emit();
  }
  setFocus(focused: boolean, source = 'host') {
    const wasBlurred = this.#blurred.size > 0;
    if (focused) this.#blurred.delete(source);
    else this.#blurred.add(source);
    const blurred = this.#blurred.size > 0;
    if (blurred === wasBlurred) return;
    this.setMuted(blurred, 'blur');
    if (blurred) this.blurs.emit();
  }
  audioInterruption(phase: AudioInterruption) {
    const interrupted = phase === 'begin';
    if (interrupted === this.#interrupted) return;
    this.#interrupted = interrupted;
    this.setMuted(interrupted, 'audio');
    this.interruptions.emit(phase);
  }
  reset() {
    const muted = this.muted;
    const hostMuted = this.hostMuted;
    this.#muted.clear();
    this.#hidden.clear();
    this.#blurred.clear();
    this.#interrupted = false;
    this.setFullscreen(false);
    this.setViewport(emptyViewport);
    if (muted) this.muteChanges.emit(false);
    if (hostMuted) this.hostMuteChanges.emit(false);
  }
}
