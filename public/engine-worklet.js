/*
 * Car sound, synthesised from what the car is doing. No samples.
 * Each cylinder fires a pressure pulse at its crank angle; pulses travel down two exhaust banks into a
 * shared tailpipe, modelled as delay lines whose open ends reflect. Intake, gears, turbo, tyres, road and
 * wind are layered on top.
 */
class Pipe {
  constructor(metres, reflect, damp) {
    this.buf = new Float32Array(4096);
    this.len = Math.max(2, Math.min(4000, ((2 * metres) / 480) * sampleRate)); // hot gas, ~480 m/s
    this.reflect = reflect;
    this.damp = damp;
    this.lp = 0;
    this.i = 0;
  }
  run(x) {
    let r = this.i - this.len;
    if (r < 0) r += 4096;
    const a = Math.floor(r);
    const f = r - a;
    const back = this.buf[a] * (1 - f) + this.buf[(a + 1) & 4095] * f;
    this.lp += (back - this.lp) * this.damp;
    const y = x - this.lp * this.reflect;
    this.buf[this.i] = y;
    this.i = (this.i + 1) & 4095;
    return y;
  }
}

/** Two-pole state-variable filter; read .low / .band after run(). */
class Svf {
  constructor() {
    this.low = 0;
    this.band = 0;
  }
  run(x, hz, q) {
    const f = Math.min(1.2, 2 * Math.sin((Math.PI * Math.min(hz, sampleRate * 0.16)) / sampleRate));
    this.low += f * this.band;
    const high = x - this.low - this.band / q;
    this.band += f * high;
  }
}

class CarSound extends AudioWorkletProcessor {
  constructor() {
    super();
    this.target = { rpm: 900, load: 0, engine: 0, slip: 0, lock: 0, speed: 0, air: 0.15, boost: 0, cut: 0 };
    this.now = { ...this.target };
    this.phase = 0;
    this.spool = 0;
    this.blow = 0;
    this.lastLoad = 0;
    this.gearPhase = 0;
    this.turboPhase = 0;
    this.squealPhase = [0, 0];
    this.wander = [0, 0];
    this.pink = [0, 0, 0, 0];
    this.pop = 0;
    this.seed = 22222;
    this.dc = [0, 0, 0, 0];
    this.f = Array.from({ length: 9 }, () => new Svf());
    this.setEngine({ firing: [[0, 0], [0.25, 1], [0.5, 0], [0.75, 1]], pipe: 0.8, tail: 2, rasp: 0.5, intake: 0.5, turbo: 0 });
    this.port.onmessage = (e) => {
      if (e.data.engine) this.setEngine(e.data.engine);
      if (e.data.state) Object.assign(this.target, e.data.state);
    };
  }

  setEngine(e) {
    this.eng = e;
    // Real engines never fire evenly: every cylinder has its own strength and timing
    this.cyl = e.firing.map(([at, bank], i) => ({
      at: (at + 0.0035 * Math.sin(i * 7.3) + 1) % 1,
      bank,
      amp: 1 + 0.13 * Math.sin(i * 3.7 + 1),
      shot: 1,
      x: 1,
    }));
    this.bank = [new Pipe(e.pipe, 0.62, 0.42), new Pipe(e.pipe * 1.09, 0.62, 0.42)];
    this.tail = [new Pipe(e.tail, 0.55, 0.3), new Pipe(e.tail * 1.05, 0.55, 0.3)];
  }

  noise() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) | 0;
    return this.seed / 2147483648;
  }

  process(_inputs, outputs) {
    const L = outputs[0][0];
    const R = outputs[0][1] || L;
    const n = this.now;
    const t = this.target;
    const dt = 1 / sampleRate;
    const quick = 1 - Math.exp(-dt / 0.018);
    const slow = 1 - Math.exp(-dt / 0.07);
    const e = this.eng;
    const count = this.cyl.length;

    for (let s = 0; s < L.length; s++) {
      n.rpm += (t.rpm - n.rpm) * quick;
      n.load += (t.load - n.load) * quick;
      n.cut += (t.cut - n.cut) * quick;
      n.engine += (t.engine - n.engine) * slow;
      n.slip += (t.slip - n.slip) * slow;
      n.lock += (t.lock - n.lock) * slow;
      n.speed += (t.speed - n.speed) * slow;
      n.air += (t.air - n.air) * slow;
      n.boost += (t.boost - n.boost) * slow;

      const white = this.noise();
      const white2 = this.noise();
      const p = this.pink;
      p[0] = 0.997 * p[0] + white * 0.03;
      p[1] = 0.96 * p[1] + white * 0.08;
      p[2] = 0.997 * p[2] + white2 * 0.03;
      p[3] = 0.96 * p[3] + white2 * 0.08;
      const pinkL = p[0] + p[1];
      const pinkR = p[2] + p[3];

      let left = 0;
      let right = 0;

      if (n.engine > 0.001) {
        const revs = Math.min(1, n.rpm / 8500);
        const cycles = n.rpm / 120; // four-stroke: one cycle is two turns
        const prev = this.phase;
        this.phase = (this.phase + cycles * dt) % 1;
        const load = n.load * (1 - n.cut);
        const drive = [0, 0];
        for (let i = 0; i < count; i++) {
          const c = this.cyl[i];
          const fired = prev <= this.phase ? c.at > prev && c.at <= this.phase : c.at > prev || c.at <= this.phase;
          if (fired) {
            c.x = 0;
            c.shot = c.amp * (1 + 0.09 * white2) * (0.3 + 0.7 * load);
            // Unburnt fuel cracks in the pipe when you lift at high revs
            if (load < 0.12 && revs > 0.5 && this.noise() > 0.93) this.pop = 0.8 + 0.6 * Math.abs(white);
          }
          c.x += cycles * dt;
          const open = 0.055 + 0.02 * revs;
          if (c.x < open * 9) {
            const k = c.x / open;
            const pulse = k * Math.exp(1 - k) * c.shot;
            drive[c.bank] += pulse * (1 + e.rasp * (0.35 + 0.65 * load) * white * 0.55);
          }
        }
        this.pop *= 0.9988;
        const crack = this.pop * white * 0.9;
        const hot = 1.1 + 2.2 * load;
        const a = this.tail[0].run(this.bank[0].run(drive[0] + crack * 0.7));
        const b = this.tail[1].run(this.bank[1].run(drive[1] + crack));
        // An open pipe radiates the change in pressure, not the pressure itself
        const d = this.dc;
        const ra = a - d[0];
        d[0] += ra * 0.022;
        const rb = b - d[1];
        d[1] += rb * 0.022;
        const bright = 700 + 1500 * revs + 3000 * load * (0.4 + 0.6 * revs);
        this.f[0].run(Math.tanh(ra * hot * 0.75), bright, 0.75);
        this.f[1].run(Math.tanh(rb * hot * 0.75), bright, 0.75);
        const exA = this.f[0].low;
        const exB = this.f[1].low;
        this.f[2].run(exA + exB, 95 + 40 * revs, 1.1);
        const body = this.f[2].band * 0.42;

        // Intake: air gulped once per cylinder, resonating in the airbox
        const gulp = 0.5 + 0.5 * Math.sin(2 * Math.PI * this.phase * count + 0.8);
        this.f[3].run((white * 0.5 + gulp * 0.7) * gulp * load, 330 + 420 * revs, 2.2);
        const intake = this.f[3].band * e.intake * 0.3 * (0.3 + 0.7 * revs);

        // Straight-cut gear whine rises with road speed
        this.gearPhase = (this.gearPhase + n.speed * 21 * dt) % 1;
        const whine = Math.sin(2 * Math.PI * this.gearPhase) * 0.011 * Math.min(1, n.speed / 25) * (0.35 + 0.65 * load);

        let turbo = 0;
        if (e.turbo > 0) {
          const want = load * (0.25 + 0.75 * revs);
          this.spool += (want - this.spool) * dt * (want > this.spool ? 2.6 : 1.3);
          if (this.lastLoad > 0.5 && load < 0.35 && this.spool > 0.3) this.blow = this.spool;
          this.blow *= 1 - dt * 8.5;
          this.turboPhase = (this.turboPhase + (2600 + 5200 * this.spool) * dt) % 1;
          this.f[4].run(white2, 1900 + 2600 * this.blow, 0.9);
          turbo = (Math.sin(2 * Math.PI * this.turboPhase) * 0.008 * this.spool * this.spool + this.f[4].band * this.blow * 0.16) * e.turbo;
        }
        this.lastLoad += (load - this.lastLoad) * dt * 30;
        this.f[5].run(white, 2400, 0.7);
        const hiss = this.f[5].band * n.boost * 0.07;

        const common = body + intake + whine + turbo + hiss;
        const quiet = Math.max(0, 1 - n.rpm / 4200);
        const level = n.engine * (0.34 + 0.2 * revs + 0.14 * load) * (1 + 4.5 * quiet * (1 - 0.5 * load));
        left += (exA * 0.62 + exB * 0.38 + common) * level;
        right += (exA * 0.38 + exB * 0.62 + common) * level;
      }

      // Tyres: rubber sticking and releasing, two tyres never quite in tune
      if (n.slip > 0.004) {
        for (let k = 0; k < 2; k++) {
          this.wander[k] += (this.noise() - this.wander[k]) * 0.0016;
          const hz = (k ? 742 : 655) * (0.9 + 0.22 * n.slip - 0.12 * n.lock) * (1 + this.wander[k] * 1.6);
          this.squealPhase[k] = (this.squealPhase[k] + hz * dt) % 1;
          const ph = this.squealPhase[k];
          const saw = Math.tanh(3 * Math.sin(2 * Math.PI * ph)) * 0.6 + Math.sin(4 * Math.PI * ph) * 0.35;
          const scrub = this.noise();
          this.f[6 + k].run(saw * 0.30 + scrub * 0.55, hz * 1.55, 1.5);
          const y = this.f[6 + k].band * n.slip * n.slip * 0.2;
          left += y * (k ? 0.45 : 0.9);
          right += y * (k ? 0.9 : 0.45);
        }
      }

      // Road roar and wind
      const v = Math.min(1.2, n.speed / 65);
      const d = this.dc;
      d[2] += (pinkL - d[2]) * (0.025 + 0.05 * v);
      d[3] += (pinkR - d[3]) * (0.025 + 0.05 * v);
      const roar = v * 0.19;
      const wind = n.air * 0.05 + v * v * 0.15;
      this.f[8].run(white, 900 + 900 * v, 0.6);
      left += d[2] * roar + (pinkL - d[2]) * wind + this.f[8].band * v * v * 0.012;
      right += d[3] * roar + (pinkR - d[3]) * wind + this.f[8].band * v * v * 0.012;

      L[s] = Math.tanh(left * 1.15);
      R[s] = Math.tanh(right * 1.15);
    }
    return true;
  }
}

registerProcessor('car-sound', CarSound);
