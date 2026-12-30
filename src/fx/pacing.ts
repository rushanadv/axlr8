/** Sharpness of the picture in pixels per CSS pixel, best first. Few steps, because each change holds up one frame. */
const SHARPNESS = [1.35, 1.15, 1, 0.85];
/** Frames looked at before anything is decided. */
const WINDOW = 90;
/** Share of late frames that the eye notices. */
const LATE = 0.05;

/**
 * Keeps the picture moving evenly. What reads as stutter is the odd frame that misses its turn, long before the average
 * falls, so this counts late frames: a fast screen that cannot be kept up with gets every second turn, and after that
 * the picture is drawn a little less sharp until frames are on time.
 */
export class Pacing {
  private step = 0;
  private readonly gaps: number[] = [];
  private every = 1;
  private turn = 0;
  private settle = 0;
  /** Share of late frames before the last step down, while its effect is being judged. */
  private before = 0;
  private stuck = false;

  sharpness(screen: number): number {
    return Math.min(screen, SHARPNESS[this.step]);
  }

  /** Whether to leave this turn of the screen out. */
  skips(): boolean {
    this.turn = (this.turn + 1) % this.every;
    return this.turn !== 0;
  }

  /** Forgets what it has seen: after a pause, or when what is drawn has changed. */
  restart(): void {
    this.gaps.length = 0;
    this.settle = 20;
  }

  /** Takes the time since the last frame (ms). Returns true when the sharpness has changed. */
  note(gap: number, screen: number): boolean {
    if (gap >= 250) this.restart();
    if (this.settle > 0) {
      this.settle--;
      return false;
    }
    this.gaps.push(gap);
    if (this.gaps.length < WINDOW) return false;
    const sorted = [...this.gaps].sort((a, b) => a - b);
    this.gaps.length = 0;
    const beat = sorted[Math.floor(WINDOW * 0.25)];
    const late = sorted.filter((g) => g > beat * 1.45).length / WINDOW;

    if (beat < 12 && this.every === 1) {
      if (late > LATE * 2) {
        this.every = 2;
        this.restart();
      }
      return false;
    }
    if (this.before > 0) {
      const helped = late < this.before * 0.8;
      this.before = 0;
      if (!helped) {
        // Something other than the number of pixels is in the way, so give them back
        this.stuck = true;
        this.step--;
        this.restart();
        return true;
      }
    }
    // Each step only counts if this screen is sharp enough to notice it
    let next = this.step + 1;
    while (next < SHARPNESS.length && SHARPNESS[next] >= screen) next++;
    if (late <= LATE || this.stuck || next >= SHARPNESS.length) return false;
    this.before = late;
    this.step = next;
    this.restart();
    return true;
  }
}
