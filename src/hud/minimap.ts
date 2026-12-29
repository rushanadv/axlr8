import { HeightField } from '../game/heightField';
import type { CarState, CheckpointDef, CityData, FlatRing, RoutePoint } from '../types';

function traceRing(
  ctx: CanvasRenderingContext2D,
  ring: FlatRing,
  mapX: (x: number) => number,
  mapY: (z: number) => number,
): void {
  if (ring.length < 6) return;
  ctx.moveTo(mapX(ring[0]), mapY(ring[1]));
  for (let i = 2; i < ring.length; i += 2) {
    ctx.lineTo(mapX(ring[i]), mapY(ring[i + 1]));
  }
  ctx.closePath();
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeInCubic(t: number): number {
  return t * t * t;
}

function isReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** How far below the middle the car sits, as a share of the map's height: most of what matters is in front. */
const AHEAD = 0.2;

export class Minimap {
  readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly data: CityData;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly baseScale: number;
  private readonly originX: number;
  private readonly originZ: number;
  private readonly worldPerCssPx = 3.3; // about 600 m across at full size
  private cssWidth = 176;
  private cssHeight = 176;
  private dpr = 1;
  private smoothYaw: number | null = null;
  private smoothX = 0;
  /** Metres along the lap. */
  private along = 0;
  private smoothZ = 0;

  constructor(data: CityData) {
    this.data = data;
    this.element = document.createElement('canvas');
    this.element.className = 'hud-minimap';
    this.element.setAttribute('aria-hidden', 'true');
    const ctx = this.element.getContext('2d');
    if (!ctx) throw new Error('Could not initialize minimap 2D context');
    this.ctx = ctx;

    // Pre-render static world map into offscreen canvas for crisp 60fps rotation
    const pad = 120;
    const minX = data.bounds.minX - pad;
    const minZ = data.bounds.minZ - pad;
    const maxX = data.bounds.maxX + pad;
    const maxZ = data.bounds.maxZ + pad;
    const worldW = Math.max(100, maxX - minX);
    const worldH = Math.max(100, maxZ - minZ);
    const maxPx = 2048;
    this.baseScale = Math.min(maxPx / worldW, maxPx / worldH);
    this.originX = minX;
    this.originZ = minZ;

    this.baseCanvas = document.createElement('canvas');
    this.baseCanvas.width = Math.ceil(worldW * this.baseScale);
    this.baseCanvas.height = Math.ceil(worldH * this.baseScale);
    this.renderStaticLayer();

    this.resize();
  }

  private renderStaticLayer(): void {
    const bctx = this.baseCanvas.getContext('2d');
    if (!bctx) return;

    const mx = (x: number) => (x - this.originX) * this.baseScale;
    const my = (z: number) => (z - this.originZ) * this.baseScale;

    bctx.clearRect(0, 0, this.baseCanvas.width, this.baseCanvas.height);

    this.paintHills(bctx);

    // Subtle park silhouettes
    bctx.fillStyle = 'rgba(104, 140, 78, 0.55)';
    for (const park of this.data.parks) {
      bctx.beginPath();
      traceRing(bctx, park.outer, mx, my);
      if (park.holes) {
        for (const h of park.holes) traceRing(bctx, h, mx, my);
      }
      bctx.fill('evenodd');
    }

    // Real OSM bay water polygons
    bctx.fillStyle = 'rgba(78, 128, 148, 0.8)';
    bctx.strokeStyle = 'rgba(170, 205, 215, 0.4)';
    bctx.lineWidth = Math.max(1, this.baseScale * 3);
    for (const w of this.data.water) {
      bctx.beginPath();
      traceRing(bctx, w.outer, mx, my);
      if (w.holes) {
        for (const h of w.holes) traceRing(bctx, h, mx, my);
      }
      bctx.fill('evenodd');
      bctx.stroke();
    }

    // Subtle building footprints for unmistakable real-city shape
    bctx.fillStyle = 'rgba(196, 198, 194, 0.42)';
    for (const b of this.data.buildings) {
      if (b.minHeight > 4 || b.height < 6) continue;
      bctx.beginPath();
      traceRing(bctx, b.outer, mx, my);
      bctx.fill();
    }

    // Secondary roads (faint)
    bctx.lineCap = 'round';
    bctx.lineJoin = 'round';
    for (const r of this.data.roads) {
      if (r.isRoute || r.elevated || r.points.length < 4) continue;
      bctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      bctx.lineWidth = Math.max(1, Math.min(3.5, r.width * this.baseScale * 0.72));
      bctx.beginPath();
      bctx.moveTo(mx(r.points[0]), my(r.points[1]));
      for (let i = 2; i < r.points.length; i += 2) {
        bctx.lineTo(mx(r.points[i]), my(r.points[i + 1]));
      }
      bctx.stroke();
    }

    // Main circuit loop (dark casing + crisp white line)
    if (this.data.route.length > 2) {
      const traceRoute = () => {
        bctx.beginPath();
        bctx.moveTo(mx(this.data.route[0].x), my(this.data.route[0].z));
        for (let i = 1; i < this.data.route.length; i++) {
          bctx.lineTo(mx(this.data.route[i].x), my(this.data.route[i].z));
        }
        bctx.closePath();
      };

      bctx.strokeStyle = 'rgba(16, 18, 20, 0.9)';
      bctx.lineWidth = Math.max(6, this.baseScale * 24);
      traceRoute();
      bctx.stroke();

      bctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      bctx.lineWidth = Math.max(8, this.baseScale * 20);
      traceRoute();
      bctx.stroke();

      bctx.strokeStyle = '#ffffff';
      bctx.lineWidth = Math.max(2.4, this.baseScale * 8.5);
      traceRoute();
      bctx.stroke();

      // Start/finish line crossbar on minimap
      const p0 = this.data.route[0];
      const rx = -p0.tz;
      const rz = p0.tx;
      const half = Math.max(12, p0.halfWidth * 1.45);
      bctx.strokeStyle = '#ffffff';
      bctx.lineWidth = Math.max(2, this.baseScale * 5);
      bctx.beginPath();
      bctx.moveTo(mx(p0.x - rx * half), my(p0.z - rz * half));
      bctx.lineTo(mx(p0.x + rx * half), my(p0.z + rz * half));
      bctx.stroke();
    }
  }

  /** Hillsides lit from the north-west, as on a walking map. */
  private paintHills(ctx: CanvasRenderingContext2D): void {
    const grid = this.data.mountain?.near;
    if (!grid) return;
    const land = new HeightField(grid);
    const { x0, z0, cell, cols, rows } = grid;
    const tile = document.createElement('canvas');
    tile.width = cols;
    tile.height = rows;
    const c = tile.getContext('2d')!;
    const image = c.createImageData(cols, rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const [x, z] = [x0 + i * cell, z0 + j * cell];
        const sx = land.at(x + cell, z) - land.at(x - cell, z);
        const sz = land.at(x, z + cell) - land.at(x, z - cell);
        const light = Math.max(0, Math.min(1, 0.5 + (sx + sz) * 0.045));
        const high = Math.max(0, Math.min(1, land.at(x, z) / 260));
        image.data.set([52 + 62 * light + 26 * high, 68 + 70 * light + 14 * high, 50 + 46 * light + 22 * high, 235], (j * cols + i) * 4);
      }
    }
    c.putImageData(image, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tile, (x0 - cell / 2 - this.originX) * this.baseScale, (z0 - cell / 2 - this.originZ) * this.baseScale, cols * cell * this.baseScale, rows * cell * this.baseScale);
  }

  /** The stretch of road from the car to the next checkpoint. */
  private traceAhead(ctx: CanvasRenderingContext2D, target: CheckpointDef, scale: number): void {
    const { route, routeLength } = this.data;
    const n = route.length;
    const near = Math.round((this.along / routeLength) * n) % n;
    const left = (((target.s - route[near].s) % routeLength) + routeLength) % routeLength;
    // Past the checkpoint, or facing back along most of the lap: nothing useful to show
    if (left > routeLength * 0.4) return;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let k = 1; k < n; k++) {
      const p = route[(near + k) % n];
      if ((((p.s - route[near].s) % routeLength) + routeLength) % routeLength > left) break;
      ctx.lineTo((p.x - this.smoothX) * scale, (p.z - this.smoothZ) * scale);
    }
    ctx.lineTo((target.x - this.smoothX) * scale, (target.z - this.smoothZ) * scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffb020';
    ctx.stroke();
  }

  resize(): void {
    const rect = this.element.getBoundingClientRect();
    const w = Math.max(96, Math.round(rect.width || 168));
    const h = Math.max(96, Math.round(rect.height || 168));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w !== this.cssWidth || h !== this.cssHeight || dpr !== this.dpr) {
      this.cssWidth = w;
      this.cssHeight = h;
      this.dpr = dpr;
      this.element.width = Math.round(w * dpr);
      this.element.height = Math.round(h * dpr);
    }
  }

  update(car: CarState, checkpoints: CheckpointDef[], nextIndex: number, nowSec: number): void {
    this.along = car.along;
    this.resize();
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const radius = Math.min(w, h) * 0.5 - 3;

    // Smooth shortest-angle heading interpolation so micro-jitter never twitches minimap
    if (this.smoothYaw === null) {
      this.smoothYaw = car.yaw;
      this.smoothX = car.x;
      this.smoothZ = car.z;
    } else {
      let diff = car.yaw - this.smoothYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.smoothYaw += diff * 0.22;
      this.smoothX += (car.x - this.smoothX) * 0.35;
      this.smoothZ += (car.z - this.smoothZ) * 0.35;
    }

    const yaw = this.smoothYaw;
    // Scale slightly dynamically with size (smaller compact map on mobile shows wider view)
    const effectiveWorldPerPx = this.worldPerCssPx * (168 / Math.min(w, h)) * (1 + Math.min(0.28, (car.speedKmh / 260) * 0.28));
    const drawScale = 1 / effectiveWorldPerPx;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Clip to crisp octagonal-chamfered radar frame (subtle motorsport geometry)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    // Base plate
    ctx.fillStyle = 'rgba(38, 42, 44, 0.86)';
    ctx.fillRect(0, 0, w, h);

    // Rotate by +yaw so forward (-sin(yaw), -cos(yaw)) points straight UP (0, -1)
    ctx.save();
    ctx.translate(cx, cy + h * AHEAD);
    ctx.rotate(yaw);

    // Draw pre-rendered static world map
    const srcScale = drawScale / this.baseScale;
    const carOffX = (this.smoothX - this.originX) * this.baseScale * srcScale;
    const carOffZ = (this.smoothZ - this.originZ) * this.baseScale * srcScale;
    ctx.drawImage(
      this.baseCanvas,
      -carOffX,
      -carOffZ,
      this.baseCanvas.width * srcScale,
      this.baseCanvas.height * srcScale,
    );

    const target = checkpoints.find((c) => c.index === nextIndex);
    if (target) this.traceAhead(ctx, target, drawScale);

    // Draw checkpoints in rotated world coordinates
    let nextCp: CheckpointDef | null = null;
    for (const cp of checkpoints) {
      const dx = (cp.x - this.smoothX) * drawScale;
      const dz = (cp.z - this.smoothZ) * drawScale;
      if (cp.index === nextIndex) {
        nextCp = cp;
        continue;
      }
      ctx.fillStyle = cp.isFinish ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.35)';
      ctx.beginPath();
      ctx.arc(dx, dz, cp.isFinish ? 3.2 : 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active next checkpoint pulsing amber beacon
    if (nextCp) {
      const nx = (nextCp.x - this.smoothX) * drawScale;
      const nz = (nextCp.z - this.smoothZ) * drawScale;
      const pulse = 0.5 + 0.5 * Math.sin(nowSec * 6.5);
      ctx.strokeStyle = `rgba(255, 176, 32, ${0.45 + 0.4 * pulse})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(nx, nz, 5.2 + pulse * 4.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ffb020';
      ctx.beginPath();
      ctx.arc(nx, nz, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Directional amber chevron on rim if next checkpoint falls outside radar radius
    if (nextCp) {
      const dx = nextCp.x - this.smoothX;
      const dz = nextCp.z - this.smoothZ;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const rx = (dx * cosY - dz * sinY) * drawScale;
      const rz = (dx * sinY + dz * cosY) * drawScale + h * AHEAD;
      const dist = Math.hypot(rx, rz);
      if (dist > radius - 16) {
        const ang = Math.atan2(rz, rx);
        const mx = cx + Math.cos(ang) * (radius - 10);
        const my = cy + Math.sin(ang) * (radius - 10);
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(ang);
        ctx.fillStyle = '#ffb020';
        ctx.beginPath();
        ctx.moveTo(5, 0);
        ctx.lineTo(-4, -4);
        ctx.lineTo(-2, 0);
        ctx.lineTo(-4, 4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // Soft radial edge vignette inside minimap
    const vig = ctx.createRadialGradient(cx, cy, radius * 0.65, cx, cy, radius);
    vig.addColorStop(0, 'rgba(16, 18, 20, 0)');
    vig.addColorStop(1, 'rgba(16, 18, 20, 0.42)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // Centered player wedge arrow pointing straight UP
    const px = cx;
    const py = cy + h * AHEAD;
    ctx.save();
    ctx.translate(px, py);
    // Dark disc, so that the arrow stands out from the road under it
    ctx.fillStyle = 'rgba(12, 14, 16, 0.85)';
    ctx.beginPath();
    ctx.arc(0, 0, 11.5, 0, Math.PI * 2);
    ctx.fill();

    // Crisp arrow body
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(5.8, 6.2);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-5.8, 6.2);
    ctx.closePath();
    ctx.fill();

    // Amber roof stripe matching car silhouette
    ctx.fillStyle = '#ffb020';
    ctx.fillRect(-1.4, -2.5, 2.8, 3.8);
    ctx.restore();

    ctx.restore(); // end circular clip

    // Outer hairline ring
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating North indicator pill around rim
    // World North (0, -1) rotated by +yaw gives (sin(yaw), -cos(yaw))
    const nAng = Math.atan2(-Math.cos(yaw), Math.sin(yaw));
    const nx = cx + Math.cos(nAng) * (radius - 1);
    const ny = cy + Math.sin(nAng) * (radius - 1);
    ctx.fillStyle = '#14171a';
    ctx.beginPath();
    ctx.arc(nx, ny, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8.5px "Oxanium", ui-sans-serif, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);

    ctx.restore();
  }

  dispose(): void {
    this.element.remove();
  }
}
