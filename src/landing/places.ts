import type { TrackInfo } from '../tracks';

/** One piece of ground, as a map and as the game from above, with a line between them that scrolling or a hand moves. */
export class Places {
  private readonly table = document.querySelector<HTMLElement>('#table')!;
  private readonly section = document.querySelector<HTMLElement>('#places')!;
  private readonly seam = document.querySelector<HTMLInputElement>('#seam')!;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)');
  private heldAt = -1; // scroll position when the line was last moved by hand

  constructor() {
    this.seam.addEventListener('input', () => {
      this.heldAt = scrollY;
      this.place(Number(this.seam.value));
    });
    addEventListener('scroll', this.follow, { passive: true });
    addEventListener('resize', this.follow);
    this.place(this.still.matches ? 50 : 80);
  }

  show(track: TrackInfo): void {
    const map = this.table.querySelector<HTMLImageElement>('#map')!;
    const above = this.table.querySelector<HTMLImageElement>('#above')!;
    map.src = `./landing/map-${track.id}.svg`;
    map.alt = `Street map of part of the ${track.name} lap`;
    above.src = `./landing/above-${track.id}.jpg`;
    above.alt = `The same streets in the game, seen from above`;
  }

  private readonly follow = (): void => {
    if (this.still.matches) return;
    const box = this.section.getBoundingClientRect();
    if (box.top > innerHeight || box.bottom < 0) return;
    // A hand on the line wins until the page has clearly moved on
    if (this.heldAt >= 0 && Math.abs(scrollY - this.heldAt) < 60) return;
    this.heldAt = -1;
    const t = Math.min(1, Math.max(0, -box.top / Math.max(1, box.height - innerHeight)));
    this.place(88 - 76 * t);
  };

  private place(percent: number): void {
    this.seam.value = String(percent);
    this.table.style.setProperty('--seam', `${percent}%`);
  }
}
