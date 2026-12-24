import type { CarState, GameMode } from '../types';

function createSoftClipCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 512;
  const buffer = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buffer);
  const k = Math.max(0.1, amount);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  return curve;
}

function createNoiseBuffer(ctx: AudioContext, seconds: number, pink: boolean, droplets: boolean): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    // Deterministic seeded PRNG per channel for repeatable clean texture
    let seed = ch === 0 ? 0x13579bdf : 0x2468ace1;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let i = 0; i < length; i++) {
      const white = rand() * 2 - 1;
      if (pink) {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.085;
        b6 = white * 0.115926;
      } else {
        out[i] = white * 0.4;
      }

      if (droplets && rand() > 0.9993) {
        // Subtle crisp raindrop crackle burst
        const dropAmp = 0.08 + rand() * 0.14;
        const dropLen = Math.min(length - i, Math.floor(sampleRate * (0.004 + rand() * 0.008)));
        for (let k = 0; k < dropLen; k++) {
          const env = Math.exp(-k / (sampleRate * 0.0018));
          out[i + k] += (rand() * 2 - 1) * dropAmp * env;
        }
      }
    }
  }
  return buffer;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// 104 BPM nocturnal outrun progression: Dm -> Bb -> Gm -> A
const BPM = 104;
const SIXTEENTH_SEC = 60 / BPM / 4;
const STEPS_PER_BAR = 16;
const TOTAL_STEPS = STEPS_PER_BAR * 4;

// Root bass MIDI notes per bar (D1=26, Bb0=22/34, G0=31, A0=33 — crisp audible sub-bass range)
const BASS_ROOTS = [38, 34, 31, 33];
// Lush glassy arpeggio MIDI chords (4 bars)
const ARP_CHORDS: number[][] = [
  [50, 57, 62, 65, 69, 65, 62, 57], // Dm9 / Dm
  [46, 53, 58, 62, 65, 62, 58, 53], // Bbmaj
  [43, 50, 55, 58, 62, 58, 55, 50], // Gm
  [45, 52, 57, 61, 64, 61, 57, 52], // A
];

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engOsc1: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private engSub: OscillatorNode | null = null;
  private screechGain: GainNode | null = null;
  private screechFilterA: BiquadFilterNode | null = null;
  private screechFilterB: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private musicBus: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private musicDelayL: DelayNode | null = null;
  private musicDelayR: DelayNode | null = null;
  private sfxBus: GainNode | null = null;
  private whiteNoise: AudioBuffer | null = null;
  private pinkNoise: AudioBuffer | null = null;
  private rainNoise: AudioBuffer | null = null;
  private activeSources: AudioBufferSourceNode[] = [];

  private muted = false;
  private unlocked = false;
  private disposed = false;
  private lastGear = 1;
  private wasBoosting = false;
  private shiftDipTimer = 0;

  // Synthwave scheduler state
  private nextStepTime = 0;
  private currentStep = 0;
  private currentMode: GameMode = 'title';

  /** Must be called from a user gesture (click / pointerdown / keydown) to start/resume audio. */
  unlock(fromGesture = false): void {
    if (this.disposed) return;

    // Never construct or resume AudioContext without active user activation (avoids autoplay warnings).
    if (!fromGesture && typeof navigator !== 'undefined' && 'userActivation' in navigator) {
      const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
      if (activation && !activation.hasBeenActive) return;
    }

    if (!this.ctx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      try {
        this.ctx = new AudioCtor();
        this.buildGraph(this.ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Retry allowed on next user gesture.
      });
    }

    if (!this.unlocked && this.ctx) {
      this.unlocked = true;
      this.nextStepTime = this.ctx.currentTime + 0.08;
      this.applyMuteGain(true);
    }
  }

  private buildGraph(ctx: AudioContext): void {
    this.whiteNoise = createNoiseBuffer(ctx, 2.0, false, false);
    this.pinkNoise = createNoiseBuffer(ctx, 2.5, true, false);
    this.rainNoise = createNoiseBuffer(ctx, 4.0, true, true);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 14;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0;
    this.masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    // SFX bus (one-shot chimes, countdown, impacts, boost whoosh)
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.85;
    this.sfxBus.connect(this.masterGain);

    // Ambient rain stereo bed
    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = 'bandpass';
    this.rainFilter.frequency.value = 1350;
    this.rainFilter.Q.value = 0.42;

    const rainHigh = ctx.createBiquadFilter();
    rainHigh.type = 'highpass';
    rainHigh.frequency.value = 260;

    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0.16;

    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.rainNoise;
    rainSrc.loop = true;
    rainSrc.connect(rainHigh);
    rainHigh.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.masterGain);
    rainSrc.start();
    this.activeSources.push(rainSrc);

    // Engine synth (saw + triangle + sub sine -> soft waveshaper -> lowpass)
    const engineShaper = ctx.createWaveShaper();
    engineShaper.curve = createSoftClipCurve(2.2);
    engineShaper.oversample = '2x';

    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 2.6;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;

    this.engOsc1 = ctx.createOscillator();
    this.engOsc1.type = 'sawtooth';
    this.engOsc1.frequency.value = 65;

    this.engOsc2 = ctx.createOscillator();
    this.engOsc2.type = 'triangle';
    this.engOsc2.frequency.value = 130;
    this.engOsc2.detune.value = 7;

    this.engSub = ctx.createOscillator();
    this.engSub.type = 'sine';
    this.engSub.frequency.value = 32.5;

    const engMix1 = ctx.createGain();
    engMix1.gain.value = 0.36;
    const engMix2 = ctx.createGain();
    engMix2.gain.value = 0.28;
    const engMixSub = ctx.createGain();
    engMixSub.gain.value = 0.42;

    this.engOsc1.connect(engMix1).connect(engineShaper);
    this.engOsc2.connect(engMix2).connect(engineShaper);
    this.engSub.connect(engMixSub).connect(engineShaper);
    engineShaper.connect(this.engineFilter).connect(this.engineGain).connect(this.masterGain);

    this.engOsc1.start();
    this.engOsc2.start();
    this.engSub.start();

    // Tyre screech dual resonant bandpass loop
    this.screechFilterA = ctx.createBiquadFilter();
    this.screechFilterA.type = 'bandpass';
    this.screechFilterA.frequency.value = 1180;
    this.screechFilterA.Q.value = 7.2;

    this.screechFilterB = ctx.createBiquadFilter();
    this.screechFilterB.type = 'bandpass';
    this.screechFilterB.frequency.value = 1690;
    this.screechFilterB.Q.value = 6.0;

    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0;

    const screechSrc = ctx.createBufferSource();
    screechSrc.buffer = this.whiteNoise;
    screechSrc.loop = true;

    const screechSumA = ctx.createGain();
    screechSumA.gain.value = 0.55;
    const screechSumB = ctx.createGain();
    screechSumB.gain.value = 0.45;

    screechSrc.connect(this.screechFilterA).connect(screechSumA).connect(this.screechGain);
    screechSrc.connect(this.screechFilterB).connect(screechSumB).connect(this.screechGain);
    this.screechGain.connect(this.masterGain);
    screechSrc.start();
    this.activeSources.push(screechSrc);

    // Synthwave music bus with dynamic lowpass + stereo ping-pong delay
    this.musicFilter = ctx.createBiquadFilter();
    this.musicFilter.type = 'lowpass';
    this.musicFilter.frequency.value = 1100;
    this.musicFilter.Q.value = 0.9;

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0.42;

    this.musicFilter.connect(this.musicBus).connect(this.masterGain);

    // Stereo ping-pong echo for arpeggios
    this.musicDelayL = ctx.createDelay(1.0);
    this.musicDelayR = ctx.createDelay(1.0);
    this.musicDelayL.delayTime.value = SIXTEENTH_SEC * 3;
    this.musicDelayR.delayTime.value = SIXTEENTH_SEC * 3;

    const fbL = ctx.createGain();
    fbL.gain.value = 0.34;
    const fbR = ctx.createGain();
    fbR.gain.value = 0.34;

    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2600;

    const panL = ctx.createStereoPanner();
    panL.pan.value = -0.6;
    const panR = ctx.createStereoPanner();
    panR.pan.value = 0.6;

    const delayOut = ctx.createGain();
    delayOut.gain.value = 0.32;

    this.musicDelayL.connect(fbL).connect(this.musicDelayR);
    this.musicDelayR.connect(damp).connect(fbR).connect(this.musicDelayL);
    this.musicDelayL.connect(panL).connect(delayOut).connect(this.musicFilter);
    this.musicDelayR.connect(panR).connect(delayOut);
  }

  private applyMuteGain(immediate = false): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.muted || !this.unlocked ? 0 : 0.72;
    this.masterGain.gain.cancelScheduledValues(now);
    if (immediate) {
      this.masterGain.gain.setTargetAtTime(target, now, 0.04);
    } else {
      this.masterGain.gain.setTargetAtTime(target, now, 0.025);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMuteGain(false);
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  update(car: CarState | null, mode: GameMode, dt: number): void {
    if (this.disposed || !this.ctx || !this.unlocked || this.ctx.state !== 'running') return;
    this.currentMode = mode;

    const now = this.ctx.currentTime;
    const racing = mode === 'racing';
    const countdown = mode === 'countdown';

    // Update engine synth
    if (this.engOsc1 && this.engOsc2 && this.engSub && this.engineFilter && this.engineGain) {
      if (car && (racing || countdown)) {
        const gear = car.gear;
        if (racing && gear > this.lastGear && car.speedKmh > 25) {
          this.shiftDipTimer = 0.095;
          this.playShiftPop();
        }
        this.lastGear = gear;

        // Rising edge boost SFX
        if (racing && car.boosting && !this.wasBoosting) {
          this.playBoost();
        }
        this.wasBoosting = racing && car.boosting;

        if (this.shiftDipTimer > 0) {
          this.shiftDipTimer = Math.max(0, this.shiftDipTimer - dt);
        }

        const rpm = Math.max(0, Math.min(1, car.rpm));
        const absSpeed = Math.min(1, car.speedKmh / 250);
        // Simulate slightly higher harmonic base in upper gears for sporty wedge-coupe roar
        const gearLift = gear > 0 ? (gear - 1) * 9 : 4;
        const baseFreq = countdown
          ? 62 + Math.sin(now * 9) * 3
          : 54 + rpm * 128 + gearLift + (car.boosting ? 22 : 0);

        this.engOsc1.frequency.setTargetAtTime(baseFreq, now, 0.032);
        this.engOsc2.frequency.setTargetAtTime(baseFreq * 1.995, now, 0.032);
        this.engSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.04);

        const cutoff = countdown
          ? 290
          : 260 + rpm * 1450 + absSpeed * 900 + (car.boosting ? 800 : 0);
        this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);

        const dipScale = this.shiftDipTimer > 0 ? 0.52 : 1.0;
        const targetGain = (countdown ? 0.09 : 0.14 + rpm * 0.13 + (car.boosting ? 0.06 : 0)) * dipScale;
        this.engineGain.gain.setTargetAtTime(targetGain, now, 0.025);
      } else {
        this.engineGain.gain.setTargetAtTime(0, now, 0.09);
        this.wasBoosting = false;
      }
    }

    // Update tyre screech
    if (this.screechGain && this.screechFilterA && this.screechFilterB) {
      let slip = 0;
      if (car && racing && car.speedAbs > 5.5) {
        const slipMag = Math.abs(car.slipAngle);
        const raw = car.drifting
          ? Math.max(0.45, Math.min(1, slipMag * 1.85))
          : Math.max(0, (slipMag - 0.18) * 1.6);
        slip = raw * Math.min(1, car.speedAbs / 18);
      }
      this.screechGain.gain.setTargetAtTime(slip * 0.24, now, 0.035);
      const pitchShift = car ? Math.min(1, car.speedKmh / 220) * 260 : 0;
      this.screechFilterA.frequency.setTargetAtTime(1080 + pitchShift, now, 0.05);
      this.screechFilterB.frequency.setTargetAtTime(1580 + pitchShift * 1.2, now, 0.05);
    }

    // Dynamic music filter & rain balance per game mode
    if (this.musicFilter && this.musicBus) {
      const boostOpen = car && racing && car.boosting ? 2600 : 0;
      const targetCutoff = racing
        ? 4600 + Math.min(1, (car?.speedKmh ?? 0) / 240) * 1600 + boostOpen
        : mode === 'countdown'
          ? 1850
          : mode === 'results'
            ? 2400
            : mode === 'paused'
              ? 580
              : 1350;
      const targetMusicGain = mode === 'paused' ? 0.22 : racing ? 0.44 : 0.34;
      this.musicFilter.frequency.setTargetAtTime(targetCutoff, now, 0.18);
      this.musicBus.gain.setTargetAtTime(targetMusicGain, now, 0.14);
    }

    if (this.rainGain && this.rainFilter) {
      const speedAir = car && racing ? Math.min(1, car.speedKmh / 240) : 0;
      this.rainGain.gain.setTargetAtTime(mode === 'paused' ? 0.09 : 0.15 + speedAir * 0.07, now, 0.18);
      this.rainFilter.frequency.setTargetAtTime(1250 + speedAir * 750, now, 0.2);
    }

    // Lookahead synthwave clock scheduler
    if (this.nextStepTime < now - 0.15) {
      this.nextStepTime = now + 0.05;
    }
    const scheduleAhead = 0.14;
    while (this.nextStepTime < now + scheduleAhead) {
      this.scheduleStep(this.currentStep, this.nextStepTime);
      this.nextStepTime += SIXTEENTH_SEC;
      this.currentStep = (this.currentStep + 1) % TOTAL_STEPS;
    }
  }

  private scheduleStep(step: number, time: number): void {
    if (!this.ctx || !this.musicFilter) return;
    const bar = Math.floor(step / STEPS_PER_BAR);
    const inBar = step % STEPS_PER_BAR;
    const racing = this.currentMode === 'racing' || this.currentMode === 'results';

    // Four-on-the-floor punchy kick (quiet during paused/intro)
    if (inBar % 4 === 0 && this.currentMode !== 'paused') {
      this.triggerKick(time, racing ? 0.65 : 0.32);
    }

    // Gated-reverb snare on beats 2 & 4
    if ((inBar === 4 || inBar === 12) && this.currentMode !== 'intro' && this.currentMode !== 'paused') {
      this.triggerSnare(time, racing ? 0.34 : 0.16);
    }

    // Crisp offbeat hi-hats during racing
    if (racing && (inBar % 2 === 0)) {
      const accent = inBar % 4 === 2 ? 0.11 : 0.05;
      this.triggerHat(time, accent);
    }

    // Driving eighth-note synthwave bassline
    if (inBar % 2 === 0) {
      const rootMidi = BASS_ROOTS[bar];
      const octaveBump = inBar % 4 === 2 && racing ? 12 : 0;
      this.triggerBass(time, midiToFreq(rootMidi + octaveBump), SIXTEENTH_SEC * 1.85, racing ? 0.25 : 0.16);
    }

    // Glassy arpeggio lead (8th notes with ping-pong delay)
    if (inBar % 2 === 0) {
      const chord = ARP_CHORDS[bar];
      const note = chord[Math.floor(inBar / 2) % chord.length];
      this.triggerArp(time, midiToFreq(note), SIXTEENTH_SEC * 2.1, racing ? 0.1 : 0.075);
    }
  }

  private triggerKick(time: number, gainAmp: number): void {
    if (!this.ctx || !this.musicFilter) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.095);

    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainAmp, time + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);

    osc.connect(g).connect(this.musicFilter);
    osc.start(time);
    osc.stop(time + 0.24);
  }

  private triggerSnare(time: number, gainAmp: number): void {
    if (!this.ctx || !this.musicFilter || !this.whiteNoise) return;
    // Noise gated burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1750, time);
    bp.Q.value = 0.85;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainAmp, time + 0.003);
    g.gain.setValueAtTime(gainAmp * 0.72, time + 0.09);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.175); // classic gated cut

    src.connect(bp).connect(g).connect(this.musicFilter);
    src.start(time, (time * 13) % 1.2, 0.2);

    // Body tone
    const body = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(195, time);
    body.frequency.exponentialRampToValueAtTime(115, time + 0.08);
    bg.gain.setValueAtTime(gainAmp * 0.55, time);
    bg.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
    body.connect(bg).connect(this.musicFilter);
    body.start(time);
    body.stop(time + 0.1);
  }

  private triggerHat(time: number, gainAmp: number): void {
    if (!this.ctx || !this.musicFilter || !this.whiteNoise) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(7200, time);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmp, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    src.connect(hp).connect(g).connect(this.musicFilter);
    src.start(time, (time * 19) % 1.4, 0.06);
  }

  private triggerBass(time: number, freq: number, dur: number, gainAmp: number): void {
    if (!this.ctx || !this.musicFilter) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(920, time);
    filt.frequency.exponentialRampToValueAtTime(180, time + dur * 0.85);
    filt.Q.value = 3.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainAmp, time + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(filt).connect(g).connect(this.musicFilter);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private triggerArp(time: number, freq: number, dur: number, gainAmp: number): void {
    if (!this.ctx || !this.musicFilter || !this.musicDelayL) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainAmp, time + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(g);
    g.connect(this.musicFilter);
    g.connect(this.musicDelayL);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private playShiftPop(): void {
    if (!this.ctx || !this.sfxBus || !this.pinkNoise) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420, now);
    bp.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    src.connect(bp).connect(g).connect(this.sfxBus);
    src.start(now, Math.random(), 0.09);
  }

  playCountdown(step: number): void {
    if (this.disposed || !this.ctx || !this.sfxBus || this.muted) return;
    const now = this.ctx.currentTime;
    const isGo = step <= 0;

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sine';
    if (isGo) {
      osc1.frequency.setValueAtTime(880, now);
      osc2.frequency.setValueAtTime(1320, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.28, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    } else {
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(442, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.2, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
    }

    osc1.connect(g);
    osc2.connect(g);
    g.connect(this.sfxBus);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + (isGo ? 0.45 : 0.22));
    osc2.stop(now + (isGo ? 0.45 : 0.22));
  }

  playCheckpoint(isFinish: boolean): void {
    if (this.disposed || !this.ctx || !this.sfxBus || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = isFinish ? [587.33, 880, 1174.66, 1760] : [587.33, 880];

    notes.forEach((freq, i) => {
      if (!this.ctx || !this.sfxBus) return;
      const t = now + i * (isFinish ? 0.065 : 0.055);
      // Simple FM bell voice
      const carrier = this.ctx.createOscillator();
      const mod = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();
      const g = this.ctx.createGain();

      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(freq, t);
      mod.type = 'sine';
      mod.frequency.setValueAtTime(freq * 2.0, t);
      modGain.gain.setValueAtTime(freq * 0.45, t);
      modGain.gain.exponentialRampToValueAtTime(1, t + 0.28);

      const dur = isFinish ? 0.55 : 0.34;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(isFinish ? 0.18 : 0.13, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      mod.connect(modGain).connect(carrier.frequency);
      carrier.connect(g).connect(this.sfxBus);
      carrier.start(t);
      mod.start(t);
      carrier.stop(t + dur + 0.03);
      mod.stop(t + dur + 0.03);
    });
  }

  playBoost(): void {
    if (this.disposed || !this.ctx || !this.sfxBus || !this.pinkNoise || this.muted) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(360, now);
    bp.frequency.exponentialRampToValueAtTime(2400, now + 0.38);
    bp.frequency.exponentialRampToValueAtTime(680, now + 0.72);
    bp.Q.value = 1.6;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.76);

    src.connect(bp).connect(g).connect(this.sfxBus);
    src.start(now, Math.random(), 0.8);

    const turbine = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    turbine.type = 'sine';
    turbine.frequency.setValueAtTime(210, now);
    turbine.frequency.exponentialRampToValueAtTime(640, now + 0.36);
    turbine.frequency.exponentialRampToValueAtTime(420, now + 0.65);
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.linearRampToValueAtTime(0.09, now + 0.05);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.68);
    turbine.connect(tg).connect(this.sfxBus);
    turbine.start(now);
    turbine.stop(now + 0.7);
  }

  playCollision(intensity: number): void {
    if (this.disposed || !this.ctx || !this.sfxBus || !this.whiteNoise || this.muted) return;
    const power = Math.max(0.12, Math.min(1, intensity));
    const now = this.ctx.currentTime;

    // Low metallic thud
    const thud = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(118 + power * 45, now);
    thud.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    tg.gain.setValueAtTime(0.32 * power, now);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    thud.connect(tg).connect(this.sfxBus);
    thud.start(now);
    thud.stop(now + 0.24);

    // Metallic crunch burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(620 + power * 600, now);
    bp.Q.value = 1.5;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.24 * power, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    src.connect(bp).connect(ng).connect(this.sfxBus);
    src.start(now, Math.random(), 0.22);
  }

  playReset(): void {
    if (this.disposed || !this.ctx || !this.sfxBus || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(185, now + 0.16);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2200, now);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc.connect(lp).connect(g).connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped.
      }
    }
    this.activeSources.length = 0;

    for (const osc of [this.engOsc1, this.engOsc2, this.engSub]) {
      if (osc) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // Already stopped.
        }
      }
    }

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
