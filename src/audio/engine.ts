import { GRASS } from '../car/surface';
import type { CarState, GameMode } from '../types';
import type { CarSpec } from '../car/specs';

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Car level while a song plays: about 6 dB down, clearly behind the music but still there to drive by. */
const UNDER_MUSIC = 0.5;
/** Seconds from the turn of the key until the engine catches, in every recording in public/sounds. */
export const CATCH = 0.72;

/**
 * Game audio. The car itself (engine, exhaust, tyres, road, wind) is synthesised in an AudioWorklet from
 * live physics; this class feeds it and plays the engine start and the few one-shot cues on top. Music comes from src/music.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music = false;
  /** The car alone, so that the countdown and checkpoint sounds keep their level under music. */
  private carLevel: GainNode | null = null;
  private cues: GainNode | null = null;
  private car: AudioWorkletNode | null = null;
  /** The live engine, held back while a recording of its start plays. */
  private live: GainNode | null = null;
  private readonly starts = new Map<CarSpec['start'], AudioBuffer>();
  private noise: AudioBuffer | null = null;
  private spec: CarSpec;
  private muted = false;
  private volume = 0.8;
  private disposed = false;
  private echo: GainNode | null = null;
  private indoors = false;
  private lastGear = 1;
  private cutTimer = 0;

  constructor(spec: CarSpec) {
    this.spec = spec;
  }

  /** Must follow a user gesture: browsers keep audio locked until then. */
  unlock(fromGesture = false): void {
    if (this.disposed) return;
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (!fromGesture && activation && !activation.hasBeenActive) return;
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
      } catch {
        return;
      }
      void this.build(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  private async build(ctx: AudioContext): Promise<void> {
    // Glue only: slow and gentle, so gear changes keep their punch
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 8;
    limiter.ratio.value = 4;
    limiter.attack.value = 0.012;
    limiter.release.value = 0.22;
    limiter.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(limiter);
    this.carLevel = ctx.createGain();
    this.carLevel.gain.value = this.music ? UNDER_MUSIC : 1;
    this.carLevel.connect(this.master);
    this.cues = ctx.createGain();
    this.cues.gain.value = 0.7;
    this.cues.connect(this.master);

    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.applyMute();
    void this.loadStart();

    try {
      await ctx.audioWorklet.addModule('./engine-worklet.js');
      if (this.disposed) return;
      this.car = new AudioWorkletNode(ctx, 'car-sound', { numberOfInputs: 0, outputChannelCount: [2] });
      this.car.port.postMessage({ engine: this.spec.sound });

      // Heard from just behind the car: exhaust note off the road surface and nearby walls
      const slap = ctx.createDelay(0.2);
      slap.delayTime.value = 0.043;
      const slapTone = ctx.createBiquadFilter();
      slapTone.type = 'lowpass';
      slapTone.frequency.value = 1700;
      const slapGain = ctx.createGain();
      slapGain.gain.value = this.indoors ? 0.62 : 0.16;
      this.echo = slapGain;
      // Under a roof some of it keeps going round
      const again = ctx.createGain();
      again.gain.value = 0.42;
      slapTone.connect(again).connect(slap);
      this.live = ctx.createGain();
      this.car.connect(this.live).connect(this.carLevel);
      this.live.connect(slap).connect(slapTone).connect(slapGain).connect(this.carLevel);
    } catch (err) {
      console.warn('[axlr8] car sound unavailable:', err);
    }
  }

  setCar(spec: CarSpec): void {
    this.spec = spec;
    this.car?.port.postMessage({ engine: spec.sound });
    void this.loadStart();
  }

  private applyMute(): void {
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 1.06 * this.volume, this.ctx.currentTime, 0.03);
  }

  /** The embedded player has no volume control, so the car makes room for the music instead. */
  setMusicPlaying(playing: boolean): void {
    if (this.music === playing) return;
    this.music = playing;
    // Down quickly enough to hear the first bar, back up gently, so a gap between songs does not make it jump
    if (this.ctx) this.carLevel?.gain.setTargetAtTime(playing ? UNDER_MUSIC : 1, this.ctx.currentTime, playing ? 0.25 : 0.7);
  }

  /** 0..1, where 0.8 is the level the sounds were balanced at. */
  setVolume(volume: number): void {
    this.volume = volume;
    this.applyMute();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMute();
  }

  /** What the car is playing at right now, for checking. */
  getCarLevel(): number {
    return this.carLevel?.gain.value ?? 1;
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  update(car: CarState, throttle: number, mode: GameMode, dt: number): void {
    if (!this.car || this.ctx?.state !== 'running') return;
    const live = mode === 'racing' || mode === 'countdown';
    if (car.gear !== this.lastGear) {
      if (mode === 'racing' && car.gear > 1) this.cutTimer = 0.11;
      this.lastGear = car.gear;
    }
    this.cutTimer = Math.max(0, this.cutTimer - dt);
    const moving = mode === 'racing';
    const tyres = Math.max(...car.wheelSlip);
    const slip = moving ? clamp01((tyres - 1.05) / 1.8) * clamp01(car.speedAbs / 7) * (car.surface === GRASS ? 0.1 : 1) : 0;
    const lock = moving && car.braking && tyres > 1.1 && car.speedAbs > 4 ? 0.25 : 0;
    this.car.port.postMessage({
      state: {
        rpm: Math.max(this.spec.idle, car.rpm * this.spec.redline),
        load: throttle,
        engine: live ? 1 : mode === 'lot' ? 0.35 : 0,
        slip: Math.max(slip, lock),
        lock: lock > 0 ? 1 : 0,
        speed: moving ? car.speedAbs : 0,
        air: mode === 'paused' ? 0.3 : 1,
        cut: this.cutTimer > 0 ? 1 : 0,
      },
    });
  }

  private tone(freq: number, at: number, length: number, level: number): void {
    if (!this.ctx || !this.cues) return;
    const t = this.ctx.currentTime + at;
    const osc = this.ctx.createOscillator();
    const over = this.ctx.createOscillator();
    const overGain = this.ctx.createGain();
    const g = this.ctx.createGain();
    osc.frequency.value = freq;
    over.frequency.value = freq * 2.01;
    overGain.gain.value = 0.18;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(g);
    over.connect(overGain).connect(g);
    g.connect(this.cues);
    for (const o of [osc, over]) {
      o.start(t);
      o.stop(t + length + 0.02);
    }
  }

  private burst(hz: number, q: number, length: number, level: number, type: BiquadFilterType): void {
    if (!this.ctx || !this.cues || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(hz, t);
    f.frequency.exponentialRampToValueAtTime(hz * 0.35, t + length);
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    src.connect(f).connect(g).connect(this.cues);
    src.start(t, Math.random() * 0.4, length + 0.05);
  }

  playCountdown(step: number): void {
    if (step <= 0) this.tone(784, 0, 0.7, 0.2);
    else this.tone(392, 0, 0.22, 0.17);
  }

  playCheckpoint(isFinish: boolean): void {
    if (isFinish) [523, 659, 784].forEach((f, i) => this.tone(f, i * 0.09, 0.7, 0.13));
    else this.tone(988, 0, 0.16, 0.08);
  }

  /** Bodywork against concrete: a low thump, a crunch of panels, then scraping debris. */
  playCollision(intensity: number): void {
    const k = clamp01(intensity);
    if (k < 0.1) return;
    this.burst(170, 0.8, 0.16 + 0.12 * k, 1.1 * k, 'lowpass');
    this.burst(1100, 0.9, 0.09 + 0.16 * k, 0.55 * k, 'bandpass');
    if (k > 0.35) this.burst(4200, 0.7, 0.3, 0.16 * k, 'bandpass');
  }

  /** Between bare walls everything rings. */
  setIndoors(on: boolean): void {
    if (this.indoors === on) return;
    this.indoors = on;
    if (this.ctx) this.echo?.gain.setTargetAtTime(on ? 0.62 : 0.16, this.ctx.currentTime, 0.4);
  }

  playStep(left: boolean): void {
    this.burst(left ? 240 : 280, 0.9, 0.07, 0.16, 'lowpass');
    this.burst(left ? 2100 : 2500, 1.2, 0.035, 0.035, 'bandpass');
  }

  /** The handle, then the door falling shut. */
  playDoor(): void {
    this.burst(2600, 2.5, 0.04, 0.16, 'bandpass');
    window.setTimeout(() => {
      this.burst(130, 0.9, 0.2, 1.0, 'lowpass');
      this.burst(900, 0.8, 0.07, 0.28, 'bandpass');
    }, 430);
  }

  /** The starter turns, the engine catches after CATCH seconds, flares, and hands over to the live engine. */
  playStart(): void {
    if (!this.ctx || !this.carLevel || !this.live) return;
    const t = this.ctx.currentTime;
    const clip = this.starts.get(this.spec.start);
    const level = this.live.gain;
    level.cancelScheduledValues(t);
    level.setValueAtTime(0, t);
    level.setValueAtTime(0, t + CATCH);
    level.linearRampToValueAtTime(clip ? 0.35 : 1, t + CATCH + 0.12);
    level.linearRampToValueAtTime(1, t + CATCH + 1.5);
    if (!clip) return;
    const src = this.ctx.createBufferSource();
    src.buffer = clip;
    src.connect(this.carLevel);
    src.start(t);
  }

  private async loadStart(): Promise<void> {
    const name = this.spec.start;
    if (!this.ctx || this.starts.has(name)) return;
    try {
      const file = await fetch(`./sounds/start-${name}.mp3`);
      if (file.ok) this.starts.set(name, await this.ctx.decodeAudioData(await file.arrayBuffer()));
    } catch {
      // The live engine fades in by itself instead
    }
  }

  playReset(): void {
    this.burst(900, 0.6, 0.25, 0.12, 'lowpass');
  }

  dispose(): void {
    this.disposed = true;
    this.car?.disconnect();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
