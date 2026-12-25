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
    let near = 0;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (route[i].x - this.smoothX) ** 2 + (route[i].z - this.smoothZ) ** 2;
      if (d < best) {
        best = d;
        near = i;
      }
    }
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

/**
 * Draws the 2.0-second intro overlay:
 * Starts as a flat, crisp, plain top-down map of the track's real OSM data
 * (water, parks, streets, building blocks, highlighted circuit loop, key labels),
 * then zooms toward the start line and snaps cleanly into the 3D city.
 */
export function drawIntroMapOverlay(
  canvas: HTMLCanvasElement,
  data: CityData,
  progress: number,
  title: string,
  country: string,
): void {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect.width || window.innerWidth));
  const h = Math.max(240, Math.round(rect.height || window.innerHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const p = Math.max(0, Math.min(1, progress));
  const reduced = isReducedMotion();

  // Phase 1 (0..0.46): Hold crisp plain flat map so geography reads cleanly.
  // Phase 2 (0.46..1.0): Zoom & rotate subtly into start line while fading into 3D city.
  const zoomT = reduced ? 0 : easeInCubic(Math.max(0, Math.min(1, (p - 0.40) / 0.58)));
  const fadeT = easeInOutCubic(Math.max(0, Math.min(1, (p - 0.54) / 0.46)));
  const warmT = easeInOutCubic(Math.max(0, Math.min(1, (p - 0.48) / 0.36)));

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (fadeT >= 0.999) {
    ctx.restore();
    return;
  }

  ctx.globalAlpha = 1 - fadeT;

  // Crisp light architectural cartographic palette — a plain paper map
  const landColor = '#dfe4ea';
  const waterColor = '#a6c0d6';
  const waterShore = '#7a9ab5';
  const parkColor = '#c4d5c3';
  const bldgColor = '#c7ced6';
  const bldgEdge = '#b1bac4';
  const roadColor = '#f7f9fb';
  const roadCasing = '#c3ccd6';

  ctx.fillStyle = landColor;
  ctx.fillRect(0, 0, w, h);

  // Fit the whole circuit + margins on screen at t=0
  const worldW = data.bounds.maxX - data.bounds.minX;
  const worldH = data.bounds.maxZ - data.bounds.minZ;
  const fitScale = Math.min((w * 0.88) / worldW, (h * 0.84) / worldH);

  const startPt = data.route[0] ?? { x: 0, z: 0, tx: 0, tz: 1 };
  const centerX0 = (data.bounds.minX + data.bounds.maxX) * 0.5;
  const centerZ0 = (data.bounds.minZ + data.bounds.maxZ) * 0.5;

  const focusX = centerX0 + (startPt.x - centerX0) * zoomT;
  const focusZ = centerZ0 + (startPt.z - centerZ0) * zoomT;
  const scale = fitScale * (1 + zoomT * 5.2);

  // Gentle alignment rotation toward start direction near end of zoom
  const startYaw = Math.atan2(-startPt.tx, -startPt.tz);
  const rot = reduced ? 0 : startYaw * zoomT * 0.22;

  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.translate(-focusX, -focusZ);

  const trace = (ring: FlatRing) => {
    if (ring.length < 6) return;
    ctx.moveTo(ring[0], ring[1]);
    for (let i = 2; i < ring.length; i += 2) {
      ctx.lineTo(ring[i], ring[i + 1]);
    }
    ctx.closePath();
  };

  // Parks
  ctx.fillStyle = parkColor;
  for (const park of data.parks) {
    ctx.beginPath();
    trace(park.outer);
    if (park.holes) for (const hole of park.holes) trace(hole);
    ctx.fill('evenodd');
  }

  // Water polygons 
  ctx.fillStyle = waterColor;
  ctx.strokeStyle = waterShore;
  ctx.lineWidth = Math.max(0.8 / scale, 2.2);
  for (const water of data.water) {
    ctx.beginPath();
    trace(water.outer);
    if (water.holes) for (const hole of water.holes) trace(hole);
    ctx.fill('evenodd');
    ctx.stroke();
  }

  // Subtle architectural footprint blocks
  ctx.fillStyle = bldgColor;
  ctx.strokeStyle = bldgEdge;
  ctx.lineWidth = 0.65 / scale;
  for (const b of data.buildings) {
    if (b.minHeight > 4 || b.height < 5) continue;
    ctx.beginPath();
    trace(b.outer);
    ctx.fill();
    ctx.stroke();
  }

  // Non-route roads (casing then crisp white road fill)
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const r of data.roads) {
    if (r.isRoute || r.points.length < 4) continue;
    const rw = Math.max(6, Math.min(22, r.width * 0.9));
    ctx.strokeStyle = roadCasing;
    ctx.lineWidth = rw + 2.4 / scale;
    ctx.beginPath();
    ctx.moveTo(r.points[0], r.points[1]);
    for (let i = 2; i < r.points.length; i += 2) ctx.lineTo(r.points[i], r.points[i + 1]);
    ctx.stroke();

    ctx.strokeStyle = r.elevated ? '#ebeff4' : roadColor;
    ctx.lineWidth = rw;
    ctx.stroke();
  }

  // Highlighted circuit loop (progressive draw-in over first 0.55s!)
  if (data.route.length > 2) {
    const drawFrac = Math.min(1, 0.35 + (p / 0.38) * 0.65);
    const segCount = Math.max(2, Math.floor(data.route.length * drawFrac));

    const traceCircuit = () => {
      ctx.beginPath();
      ctx.moveTo(data.route[0].x, data.route[0].z);
      for (let i = 1; i < segCount; i++) {
        ctx.lineTo(data.route[i].x, data.route[i].z);
      }
      if (drawFrac >= 0.999) ctx.closePath();
    };

    ctx.strokeStyle = '#0c1626';
    ctx.lineWidth = 22;
    traceCircuit();
    ctx.stroke();

    ctx.strokeStyle = warmT > 0.25 ? '#ffb020' : '#e07a00';
    ctx.lineWidth = 11.5;
    traceCircuit();
    ctx.stroke();

    // Start/Finish amber pin
    const sx = startPt.x;
    const sz = startPt.z;
    const pulse = 1 + 0.16 * Math.sin(p * Math.PI * 6);
    ctx.fillStyle = '#0c1626';
    ctx.beginPath();
    ctx.arc(sx, sz, 24 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffb020';
    ctx.beginPath();
    ctx.arc(sx, sz, 15, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp plain street labels placed cleanly along the circuit route with zero overlap
  const labelAlpha = Math.max(0, 1 - zoomT * 2.5);
  if (labelAlpha > 0.04 && data.route.length > 4) {
    // One label per street, half way along it and pushed outward from the middle of the lap
    const byStreet = new Map<string, RoutePoint[]>();
    for (const pt of data.route) byStreet.set(pt.street, [...(byStreet.get(pt.street) ?? []), pt]);
    let midX = 0;
    let midZ = 0;
    for (const pt of data.route) {
      midX += pt.x / data.route.length;
      midZ += pt.z / data.route.length;
    }
    const streetSpecs = [...byStreet.entries()]
      .filter(([, pts]) => pts.length > 6)
      .map(([text, pts]) => {
        const c = pts[pts.length >> 1];
        const out = Math.sign((c.x - midX) * -c.tz + (c.z - midZ) * c.tx) || 1;
        return { text, c, offX: -c.tz * out, offZ: c.tx * out };
      });

    const fontScreenPx = Math.max(11, Math.min(13, w * 0.012));
    const fontPx = fontScreenPx / scale;
    ctx.font = `600 ${fontPx}px "Oxanium", ui-sans-serif, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const placedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];

    for (const spec of streetSpecs) {
      const textW = ctx.measureText(spec.text).width;
      const gap = 40 + (textW / 2) * Math.abs(spec.offX);
      const lx = spec.c.x + spec.offX * gap;
      let lz = spec.c.z + spec.offZ * gap;

      const textH = fontPx * 1.45;
      const pad = 10 / scale;

      // Guard against any residual overlap at narrow viewports by nudging vertically
      for (let attempt = 0; attempt < 4; attempt++) {
        const box = {
          minX: lx - textW * 0.5 - pad,
          maxX: lx + textW * 0.5 + pad,
          minY: lz - textH * 0.5 - pad,
          maxY: lz + textH * 0.5 + pad,
        };
        const overlaps = placedBoxes.some(
          (b) => !(box.maxX < b.minX || box.minX > b.maxX || box.maxY < b.minY || box.minY > b.maxY),
        );
        if (!overlaps) {
          placedBoxes.push(box);
          break;
        }
        lz += (spec.offZ >= 0 ? 1 : -1) * textH * 1.4;
      }

      ctx.save();
      ctx.globalAlpha = (1 - fadeT) * labelAlpha * 0.94;
      ctx.lineWidth = 3.8 / scale;
      ctx.strokeStyle = 'rgba(247, 249, 251, 0.95)';
      ctx.strokeText(spec.text, lx, lz);
      ctx.fillStyle = '#182436';
      ctx.fillText(spec.text, lx, lz);
      ctx.restore();
    }
  }

  ctx.restore(); // end map transform

  // Warm sunlight washes over the map just before the 3D city appears
  if (warmT > 0.01) {
    ctx.fillStyle = `rgba(255, 246, 228, ${warmT * 0.6})`;
    ctx.fillRect(0, 0, w, h);
  }

  // Cartographic hairline frame & minimal header caption (fades cleanly as zoom begins)
  const chromeAlpha = (1 - fadeT) * Math.max(0, 1 - zoomT * 2.2);
  if (chromeAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha = chromeAlpha;

    const pad = Math.max(18, Math.min(34, w * 0.03));
    ctx.strokeStyle = 'rgba(12, 22, 38, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    // Top-left minimal cartographic legend plate
    ctx.fillStyle = 'rgba(247, 249, 251, 0.88)';
    ctx.fillRect(pad + 12, pad + 12, Math.min(280, w - pad * 2 - 24), 48);
    ctx.strokeStyle = 'rgba(12, 22, 38, 0.24)';
    ctx.strokeRect(pad + 12, pad + 12, Math.min(280, w - pad * 2 - 24), 48);

    ctx.fillStyle = '#0c1626';
    ctx.font = '700 13px "Oxanium", ui-sans-serif, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`${title}, ${country}`, pad + 24, pad + 21);

    ctx.fillStyle = '#475569';
    ctx.font = '600 10.5px "Oxanium", ui-sans-serif, sans-serif';
    ctx.fillText(
      `${data.bounds.centerLat.toFixed(4)}° N  ${data.bounds.centerLon.toFixed(4)}° E, ${(data.routeLength / 1000).toFixed(2)} km`,
      pad + 24,
      pad + 40,
    );

    // Bottom-left 500 m cartographic scale bar
    const barPx = Math.max(40, Math.min(180, 500 * fitScale));
    const bx = pad + 14;
    const by = h - pad - 18;
    ctx.strokeStyle = '#0c1626';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx, by - 5);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.lineTo(bx + barPx, by - 5);
    ctx.stroke();

    ctx.fillStyle = '#0c1626';
    ctx.font = '700 10px "Oxanium", ui-sans-serif, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('500 m', bx, by - 6);

    // Subtle skip cue top-right
    ctx.fillStyle = 'rgba(12, 22, 38, 0.58)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('TAP OR PRESS ANY KEY', w - pad - 14, pad + 16);

    ctx.restore();
  }

  ctx.restore();
}
