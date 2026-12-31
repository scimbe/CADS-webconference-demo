// Quality governor: holds about 24 fps by stepping quality down quickly and up again carefully.
export const LEVELS = [
  { maxSide: 1280, detectGap: 0, detectSide: 640, detail: 2 },
  { maxSide: 960, detectGap: 45, detectSide: 512, detail: 2 },
  { maxSide: 640, detectGap: 62, detectSide: 448, detail: 1 },
  { maxSide: 480, detectGap: 95, detectSide: 320, detail: 0 },
];
const WINDOW_MS = 1500;
const TARGET_FPS = 24;
const FIRST_UP_MS = 6000;

export class Governor {
  constructor(level = 0) { this.level = level; this.upAfter = FIRST_UP_MS; this.lastUp = -Infinity; this.reset(); }

  reset() { this.start = null; this.frames = 0; this.source = 0; this.cost = 0; this.goodSince = null; }

  get settings() { return LEVELS[this.level]; }

  // One call per drawn frame. `arrived`: camera frames since the last call (1 = none skipped), `cost`: ms of page time.
  sample(now, arrived, cost) {
    if (this.start === null) { this.start = now; this.goodSince ??= now; return false; }
    this.frames++; this.source += Math.max(1, arrived); this.cost += cost;
    const span = now - this.start;
    if (span < WINDOW_MS) return false;
    const fps = this.frames * 1000 / span, camera = this.source * 1000 / span, avg = this.cost / this.frames;
    this.fps = fps; this.cameraFps = camera; this.avgCost = avg;
    this.start = now; this.frames = this.source = this.cost = 0;
    // A camera that itself delivers 15 fps in a dark room is no reason to draw worse.
    const wanted = Math.min(TARGET_FPS, camera * 0.92);
    if (span > 4 * WINDOW_MS) { this.goodSince = now; return false; } // the page was asleep
    if (fps < wanted - 1 || avg > 34) {
      this.goodSince = now;
      if (now - this.lastUp < 12000) this.upAfter = Math.min(120000, this.upAfter * 2.5); // the last step up was a mistake
      if (this.level < LEVELS.length - 1) { this.level++; return true; }
    } else if (avg < 15 && now - this.goodSince > this.upAfter && this.level > 0) {
      this.level--; this.lastUp = now; this.goodSince = now;
      return true;
    }
    return false;
  }
}
