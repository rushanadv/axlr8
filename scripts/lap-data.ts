/**
 * Drives one simulated lap of every track with each car, using the game's own physics,
 * and writes what the landing page draws: road outline, street names and lap timing.
 *
 *   npm run lap-data
 */
import fs from 'node:fs';
import { CarPhysics } from '../src/car/physics';
import { SpatialGrid } from '../src/car/spatialGrid';
import { CAR_SPECS } from '../src/car/specs';
import { railBarriers } from '../src/game/circuit';
import { closeSideRoads } from '../src/game/closedRoads';
import { buildRacingLine } from '../src/game/racingLine';
import { TRACKS } from '../src/tracks';
import type { CityData } from '../src/types';

/** Straight-line figures on an endless empty road. */
function measure(spec: (typeof CAR_SPECS)[number]) {
  const data = JSON.parse(fs.readFileSync(`public/${TRACKS[0].file}`, 'utf8')) as CityData;
  const open = { ...data, mountain: undefined, buildings: [], barriers: [], water: [], checkpoints: [data.checkpoints[0]] } as unknown as CityData;
  const p = new CarPhysics(open);
  p.setSpec(spec);
  p.resetToCheckpoint(open.checkpoints[0]);
  const drive = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  let to100 = 0;
  let to200 = 0;
  // Standing start over 400 m
  let to400 = 0;
  const from = { ...p.getState() };
  for (let i = 1; i <= 120 * 45; i++) {
    p.stepFixed(drive);
    const v = p.getState().speedKmh;
    if (!to100 && v >= 100) to100 = i / 120;
    if (!to200 && v >= 200) to200 = i / 120;
    if (!to400) {
      const s = p.getState();
      const metres = Math.hypot(s.x - from.x, s.z - from.z);
      if (metres >= 400) to400 = i / 120;
    }
  }
  return { to100: Math.round(to100 * 10) / 10, to200: Math.round(to200 * 10) / 10, top: Math.round(p.getState().speedKmh), to400: Math.round(to400 * 100) / 100 };
}

const out: Record<string, unknown> = {};
let failed = false;

for (const track of TRACKS) {
  const data = JSON.parse(fs.readFileSync(`public/${track.file}`, 'utf8')) as CityData;
  data.roads = closeSideRoads(data);
  const route = data.route;
  const n = route.length;
  const line = buildRacingLine(route);
  const laps: Record<string, number> = {};
  let passed: number[] = [];

  for (const spec of CAR_SPECS) {
    const p = new CarPhysics(data, new SpatialGrid(data.buildings, [...data.barriers, ...railBarriers(data)]));
    p.setSpec(spec);
    p.resetToCheckpoint(data.checkpoints[0]);
    let t = 0;
    let prog = 0;
    let last = -1;
    let hits = 0;
    let resets = 0;
    let top = 0;
    let past = 0;
    const at: number[] = [];
    while (t < 1200 && prog < n) {
      const s = p.getState();
      let b = 0;
      let bs = Infinity;
      // Only the stretch the car is on: the lap crosses over its own tunnel
      for (let k = last < 0 ? 0 : last - 12; k < (last < 0 ? n : last + 13); k++) {
        const i = (k + n) % n;
        const q = (route[i].x - s.x) ** 2 + (route[i].z - s.z) ** 2;
        if (q < bs) {
          bs = q;
          b = i;
        }
      }
      if (last < 0) last = b;
      let step = b - last;
      if (step < -n / 2) step += n;
      if (step > n / 2) step -= n;
      prog += step;
      last = b;
      while (at.length <= prog && at.length < n) at.push(t);
      top = Math.max(top, s.speedKmh);
      past = Math.max(past, Math.sqrt(bs) - route[b].halfWidth);
      const aim = (b + Math.max(1, Math.round((5 + s.speedAbs * 0.34) / 8))) % n;
      let err = Math.atan2(-(line.x[aim] - s.x), -(line.z[aim] - s.z)) - s.yaw;
      while (err > Math.PI) err -= 2 * Math.PI;
      while (err < -Math.PI) err += 2 * Math.PI;
      const over = s.speedAbs - line.speed[(b + 1) % n] * 0.95;
      for (let k = 0; k < 2; k++) {
        const r = p.stepFixed({
          throttle: over > 0.5 ? 0 : over > -1.5 ? 0.45 : 1,
          brake: over > 1.2 ? Math.min(1, over * 0.3) : 0,
          steer: Math.max(-1, Math.min(1, err * 5 - s.angularVel * 0.25)),
          handbrake: false,
        });
        if (r.collided > 0.08) hits++;
        if (r.autoReset) resets++;
      }
      t += 1 / 60;
    }
    const done = prog >= n && hits === 0 && resets === 0;
    if (!done) failed = true;
    console.log(`${done ? 'ok  ' : 'FAIL'} ${track.name.padEnd(13)} ${spec.name.padEnd(12)} ${t.toFixed(1)} s  top ${top.toFixed(0)} km/h  hits ${hits}  resets ${resets}  past edge ${past.toFixed(1)} m`);
    laps[spec.id] = Math.round(t * 10) / 10;
    if (spec.id === 'gt') passed = at;
  }

  const streets: Array<{ name: string; from: number; to: number }> = [];
  route.forEach((p, i) => {
    const prev = streets[streets.length - 1];
    if (prev && prev.name === p.street) prev.to = i;
    else streets.push({ name: p.street, from: i, to: i });
  });
  out[track.id] = {
    metres: Math.round(data.routeLength),
    laps,
    // x east, y south, metres; every other sample is enough at this size
    points: route.filter((_, i) => i % 2 === 0).flatMap((p) => [Math.round(p.x), Math.round(p.z)]),
    // Heights, where the lap has any: the landing page draws its climbs
    ...(data.mountain ? { heights: route.filter((_, i) => i % 2 === 0).map((p) => Math.round(p.y!)) } : {}),
    times: passed.filter((_, i) => i % 2 === 0).map((t) => Math.round(t * 100) / 100),
    streets: streets.filter((s) => s.name && s.to - s.from > 5).map((s) => ({ name: s.name, at: Math.round((s.from + s.to) / 4), length: (s.to - s.from) * 8 })),
  };
}

const cars = Object.fromEntries(CAR_SPECS.map((c) => [c.id, measure(c)]));
console.log(cars);
fs.writeFileSync('src/landing/circuits.json', JSON.stringify({ cars, tracks: out }));
console.log(`src/landing/circuits.json ${(fs.statSync('src/landing/circuits.json').size / 1024).toFixed(0)} KB`);
// The game only needs the lap times: they are what the gold medals ask for
const par = Object.fromEntries(Object.entries(out).map(([id, t]) => [id, (t as { laps: Record<string, number> }).laps]));
fs.writeFileSync('src/game/parTimes.json', `${JSON.stringify(par, null, 2)}\n`);
if (failed) process.exitCode = 1;
