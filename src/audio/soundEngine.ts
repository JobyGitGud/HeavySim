import {
  DEFAULT_SETTINGS,
  type EnemyClassId,
  type EnemyWeaponSlot,
  type GameSettings,
  type MinigunState,
} from '../types';

type WebkitWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

const AUDIO_BASE = './audio/';

/** Per-layer gain for real minigun spin/spinup/spindown samples (bus + compressor keep it ear-safe). */
const MINIGUN_LAYER_LEVEL = 0.5;
const MINIGUN_FIRE_LEVEL = 0.55;

function smooth01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Real CC0 / CC-BY sample files (see CREDITS.md). */
const SAMPLE_FILES = {
  minigun_spinup: 'minigun_spinup.mp3',
  minigun_spin: 'minigun_spin.wav',
  minigun_fire: 'minigun_fire.wav',
  minigun_spindown: 'minigun_spindown.mp3',
  rocket_fire: 'rocket_fire.mp3',
  explosion: 'explosion.mp3',
  grenade_fire: 'grenade_fire.mp3',
  shotgun_fire: 'shotgun_fire.mp3',
  flame_burst: 'flame_burst.mp3',
  voice_pain_1: 'voice_pain_1.mp3',
  voice_pain_2: 'voice_pain_2.mp3',
  voice_death_1: 'voice_death_1.mp3',
  voice_death_2: 'voice_death_2.mp3',
  hitsound: 'hitsound.mp3',
  killsound: 'killsound.mp3',
  medkit: 'medkit.mp3',
} as const;

type SampleName = keyof typeof SAMPLE_FILES;

const CLASS_VOICE_RATE: Record<EnemyClassId, number> = {
  scout: 1.22,
  pyro: 1.12,
  medic: 1.06,
  soldier: 0.98,
  demoman: 0.92,
  heavy: 0.74,
};

interface OneShotOptions {
  bus: AudioNode | null;
  gain: number;
  rate?: number;
  /** Optional filter inserted before the gain stage. */
  filter?: BiquadFilterNode | null;
  offset?: number;
  duration?: number;
  /** Extra fade-out applied when `duration` truncates the sample. */
  fadeOut?: number;
  onEnded?: () => void;
}

/**
 * Ear-safe Web Audio sound engine for TF2 Heavy Arena.
 *
 * Plays real CC0 / CC-BY AudioBuffer samples (pre-fetched on construction,
 * decoded on unlock()) with a seamless procedural synthesis fallback whenever a
 * sample is missing / still decoding / failed to load.
 *
 * Master bus architecture:
 *   sub-buses -> masterGain -> muteGain -> warmLowpass (5200 Hz, Q=0.6)
 *   -> DynamicsCompressor (-14 dB, knee 14, ratio 8, attack 3ms, release 120ms)
 *   -> safetyGain (0.78) -> AudioContext.destination
 *
 * The minigun-fire bus additionally runs through a warm ~3 kHz low-pass so real
 * rapid-fire samples stay thick and meaty without fatiguing high frequencies.
 */
export class SoundEngine {
  // Eagerly pre-fetched raw (undecoded) sample bytes, ready for instant decode on unlock()
  private rawSamples = new Map<SampleName, ArrayBuffer>();
  private prefetchPromise: Promise<void> | null = null;
  private buffers = new Map<SampleName, AudioBuffer>();
  private decodeStarted = false;

  // Real minigun layers
  private spinLoopSrc: AudioBufferSourceNode | null = null;
  private spinLoopGain: GainNode | null = null;
  private fireLoopSrc: AudioBufferSourceNode | null = null;
  private fireLoopGain: GainNode | null = null;
  private fireWarmLowpass: BiquadFilterNode | null = null;
  private transSrc: AudioBufferSourceNode | null = null;
  private transGain: GainNode | null = null;
  private lastMinigunState: MinigunState = 'idle';

  private enemyBus: GainNode | null = null;
  private voiceBus: GainNode | null = null;
  private deathSoundBus: GainNode | null = null;
  private activeEnemyVoices = 0;
  private lastEnemyWeaponMs = -1000;
  private lastEnemyWeaponByClass: Record<EnemyClassId, number> = {
    scout: -1000,
    soldier: -1000,
    pyro: -1000,
    demoman: -1000,
    heavy: -1000,
    medic: -1000,
  };
  private lastEnemyPainMs = -1000;
  private lastEnemyDeathMs = -1000;
  private lastPainIdx = 0;
  private lastDeathIdx = 0;

  constructor() {
    this.prefetchSamples();
  }

  /**
   * Eagerly fetch raw sample bytes so decoding + first playback is near-instant after the
   * first user gesture. Never throws; missing files simply leave the procedural fallback.
   */
  private prefetchSamples(): void {
    if (this.prefetchPromise) return;
    if (typeof fetch !== 'function') {
      this.prefetchPromise = Promise.resolve();
      return;
    }
    const names = Object.keys(SAMPLE_FILES) as SampleName[];
    this.prefetchPromise = Promise.all(
      names.map(async (name) => {
        try {
          const res = await fetch(AUDIO_BASE + SAMPLE_FILES[name]);
          if (!res.ok) return;
          const type = res.headers.get('content-type') ?? '';
          if (type.includes('text/html')) return; // SPA fallback page, not audio
          const ab = await res.arrayBuffer();
          if (ab.byteLength > 2048 && !this.disposed) this.rawSamples.set(name, ab);
        } catch {
          // offline / headless: procedural fallback stays active
        }
      })
    ).then(() => {
      if (this.ctx && !this.disposed) void this.decodeSamples();
    });
  }

  /** Decode every pre-fetched raw sample into an AudioBuffer (failures are ignored). */
  private async decodeSamples(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.decodeStarted || this.disposed) return;
    this.decodeStarted = true;
    if (this.prefetchPromise) await this.prefetchPromise.catch(() => undefined);

    const jobs: Promise<void>[] = [];
    for (const [name, raw] of this.rawSamples) {
      jobs.push(
        new Promise<void>((resolve) => {
          try {
            const copy = raw.slice(0);
            const p = ctx.decodeAudioData(
              copy,
              (buf) => {
                if (!this.disposed) this.buffers.set(name, buf);
                resolve();
              },
              () => resolve()
            );
            // Modern browsers also return a promise; swallow its rejection.
            if (p && typeof (p as Promise<AudioBuffer>).catch === 'function') {
              (p as Promise<AudioBuffer>).catch(() => undefined);
            }
          } catch {
            resolve();
          }
        })
      );
    }
    await Promise.all(jobs);
    if (!this.disposed) this.rawSamples.clear();
  }

  private buf(name: SampleName): AudioBuffer | null {
    return this.buffers.get(name) ?? null;
  }

  private ctx: AudioContext | null = null;
  private disposed = false;
  private muted = false;

  private masterVolume = DEFAULT_SETTINGS.masterVolume;
  private minigunVolume = DEFAULT_SETTINGS.minigunVolume;
  private hitsoundEnabled = DEFAULT_SETTINGS.hitsoundEnabled;
  private hitsoundVolume = DEFAULT_SETTINGS.hitsoundVolume;
  private deathSoundEnabled = DEFAULT_SETTINGS.deathSoundEnabled;
  private deathSoundVolume = DEFAULT_SETTINGS.deathSoundVolume;

  // Master bus nodes
  private masterGain: GainNode | null = null;
  private muteGain: GainNode | null = null;
  private warmLowpass: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private safetyGain: GainNode | null = null;

  // Sub-buses
  private minigunBus: GainNode | null = null;
  private hitsoundBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;

  // Continuous Sasha minigun motor nodes
  private motorOscMain: OscillatorNode | null = null;
  private motorOscSub: OscillatorNode | null = null;
  private motorSubFilter: BiquadFilterNode | null = null;
  private motorGain: GainNode | null = null;
  private chugAccum = 0;

  // Pre-baked warm brown/pink filtered noise buffer (zero harsh high-freq hiss)
  private warmNoiseBuffer: AudioBuffer | null = null;

  // Rate-limiting timestamps (performance.now() ms)
  private lastHitSoundMs = -1000;
  private lastKillSoundMs = -1000;
  private lastHurtSoundMs = -1000;
  private lastHealTickMs = -1000;
  private lastExplosionMs = -1000;

  /**
   * Create or resume the Web Audio context. Must be called from a user gesture
   * (click / keydown) to satisfy browser autoplay policy.
   */
  public unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as WebkitWindow).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        this.ctx = new AudioCtx();
        this.buildAudioGraph(this.ctx);
        void this.decodeSamples();
      } catch {
        this.ctx = null;
        this.enemyBus = null;
        this.voiceBus = null;
        this.deathSoundBus = null;
        this.decodeStarted = false;
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Ignore transient autoplay errors; next gesture will retry
      });
    }
  }

  private buildAudioGraph(ctx: AudioContext): void {
    const now = ctx.currentTime;

    // Master ear-safe bus chain
    this.masterGain = ctx.createGain();
    this.masterGain.gain.setValueAtTime(this.masterVolume, now);

    this.muteGain = ctx.createGain();
    this.muteGain.gain.setValueAtTime(this.muted ? 0.0001 : 1.0, now);

    this.warmLowpass = ctx.createBiquadFilter();
    this.warmLowpass.type = 'lowpass';
    this.warmLowpass.frequency.setValueAtTime(5200, now);
    this.warmLowpass.Q.setValueAtTime(0.6, now);

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.setValueAtTime(-14, now);
    this.compressor.knee.setValueAtTime(14, now);
    this.compressor.ratio.setValueAtTime(8, now);
    this.compressor.attack.setValueAtTime(0.003, now);
    this.compressor.release.setValueAtTime(0.12, now);

    this.safetyGain = ctx.createGain();
    this.safetyGain.gain.setValueAtTime(0.78, now);

    this.masterGain.connect(this.muteGain);
    this.muteGain.connect(this.warmLowpass);
    this.warmLowpass.connect(this.compressor);
    this.compressor.connect(this.safetyGain);
    this.safetyGain.connect(ctx.destination);

    // Sub-buses
    this.minigunBus = ctx.createGain();
    this.minigunBus.gain.setValueAtTime(this.minigunVolume * 0.45, now);
    this.minigunBus.connect(this.masterGain);

    this.hitsoundBus = ctx.createGain();
    this.hitsoundBus.gain.setValueAtTime(this.hitsoundVolume * 0.58, now);
    this.hitsoundBus.connect(this.masterGain);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.setValueAtTime(0.55, now);
    this.sfxBus.connect(this.masterGain);

    this.enemyBus = ctx.createGain();
    this.enemyBus.gain.setValueAtTime(0.5, now);
    this.enemyBus.connect(this.masterGain);

    this.voiceBus = ctx.createGain();
    this.voiceBus.gain.setValueAtTime(0.62, now);
    this.voiceBus.connect(this.masterGain);

    this.deathSoundBus = ctx.createGain();
    this.deathSoundBus.gain.setValueAtTime(
      this.deathSoundEnabled ? this.deathSoundVolume * 0.62 : 0.0001,
      now
    );
    this.deathSoundBus.connect(this.masterGain);

    // Pre-generate warm smoothed noise buffer (1.5s, 2-pass low-passed in sample domain)
    this.warmNoiseBuffer = this.createWarmNoiseBuffer(ctx, 1.5);

    // Continuous Sasha motor hum graph:
    // triangle (95 -> 260 Hz) + soft lowpassed sawtooth (48 -> 130 Hz @ LP 480 Hz)
    this.motorGain = ctx.createGain();
    this.motorGain.gain.setValueAtTime(0.0001, now);
    this.motorGain.connect(this.minigunBus);

    this.motorSubFilter = ctx.createBiquadFilter();
    this.motorSubFilter.type = 'lowpass';
    this.motorSubFilter.frequency.setValueAtTime(480, now);
    this.motorSubFilter.Q.setValueAtTime(0.9, now);
    this.motorSubFilter.connect(this.motorGain);

    const mainOscMix = ctx.createGain();
    mainOscMix.gain.setValueAtTime(0.55, now);
    mainOscMix.connect(this.motorGain);

    const subOscMix = ctx.createGain();
    subOscMix.gain.setValueAtTime(0.45, now);
    subOscMix.connect(this.motorSubFilter);

    this.motorOscMain = ctx.createOscillator();
    this.motorOscMain.type = 'triangle';
    this.motorOscMain.frequency.setValueAtTime(95, now);
    this.motorOscMain.connect(mainOscMix);

    this.motorOscSub = ctx.createOscillator();
    this.motorOscSub.type = 'sawtooth';
    this.motorOscSub.frequency.setValueAtTime(47.5, now);
    this.motorOscSub.connect(subOscMix);

    this.motorOscMain.start(now);
    this.motorOscSub.start(now);
  }

  /**
   * Generate a smooth, warm low-passed noise buffer with zero digital white-noise fizz.
   */
  private createWarmNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // 2-stage leaky integrator (soft pink/brown slope) for warm mechanical/explosion textures
    let lp1 = 0;
    let lp2 = 0;
    const alpha = 0.16;
    for (let i = 0; i < length; i++) {
      const r = Math.random() * 2 - 1;
      lp1 += alpha * (r - lp1);
      lp2 += alpha * (lp1 - lp2);
      data[i] = clamp(lp2 * 3.2, -1, 1);
    }
    return buffer;
  }

  public applySettings(settings: GameSettings): void {
    this.masterVolume = clamp(settings.masterVolume, 0, 1);
    this.minigunVolume = clamp(settings.minigunVolume, 0, 1);
    this.hitsoundEnabled = settings.hitsoundEnabled;
    this.hitsoundVolume = clamp(settings.hitsoundVolume, 0, 1);
    this.deathSoundEnabled = settings.deathSoundEnabled;
    this.deathSoundVolume = clamp(settings.deathSoundVolume, 0, 1);

    if (!this.ctx || this.disposed) return;
    const now = this.ctx.currentTime;
    const effectiveHitsound = this.hitsoundEnabled ? this.hitsoundVolume * 0.58 : 0.0001;
    const effectiveDeathSound = this.deathSoundEnabled ? this.deathSoundVolume * 0.62 : 0.0001;
    this.masterGain?.gain.setTargetAtTime(this.masterVolume, now, 0.025);
    this.minigunBus?.gain.setTargetAtTime(this.minigunVolume * 0.45, now, 0.025);
    this.hitsoundBus?.gain.setTargetAtTime(effectiveHitsound, now, 0.025);
    this.deathSoundBus?.gain.setTargetAtTime(effectiveDeathSound, now, 0.025);
  }

  /**
   * Smoothly mute/unmute all output (e.g. pause/menu silences continuous minigun hum).
   */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || this.disposed) return;

    const now = this.ctx.currentTime;
    this.muteGain?.gain.setTargetAtTime(muted ? 0.0001 : 1.0, now, 0.02);
    if (muted) {
      this.motorGain?.gain.setTargetAtTime(0.0001, now, 0.02);
      this.spinLoopGain?.gain.setTargetAtTime(0.0001, now, 0.02);
      this.fireLoopGain?.gain.setTargetAtTime(0.0001, now, 0.02);
      this.stopTransition(0.03);
      this.chugAccum = 0;
    }
  }

  /** Start the always-running spin & fire loop sources once their buffers have decoded. */
  private ensureMinigunLoops(): void {
    const ctx = this.ctx;
    if (!ctx || !this.minigunBus || this.disposed) return;
    const spinBuf = this.buf('minigun_spin');
    const fireBuf = this.buf('minigun_fire');
    if (!spinBuf || !fireBuf) return;
    const now = ctx.currentTime;

    if (!this.spinLoopSrc) {
      this.spinLoopGain = ctx.createGain();
      this.spinLoopGain.gain.setValueAtTime(0.0001, now);
      this.spinLoopGain.connect(this.minigunBus);
      const src = ctx.createBufferSource();
      src.buffer = spinBuf;
      src.loop = true;
      src.connect(this.spinLoopGain);
      src.start(now);
      this.spinLoopSrc = src;
    }

    if (!this.fireLoopSrc) {
      // Warm ~3 kHz low-pass: thick, punchy, meaty Sasha without fatiguing highs
      this.fireWarmLowpass = ctx.createBiquadFilter();
      this.fireWarmLowpass.type = 'lowpass';
      this.fireWarmLowpass.frequency.setValueAtTime(3000, now);
      this.fireWarmLowpass.Q.setValueAtTime(0.7, now);

      this.fireLoopGain = ctx.createGain();
      this.fireLoopGain.gain.setValueAtTime(0.0001, now);
      this.fireWarmLowpass.connect(this.fireLoopGain);
      this.fireLoopGain.connect(this.minigunBus);

      const src = ctx.createBufferSource();
      src.buffer = fireBuf;
      src.loop = true;
      src.connect(this.fireWarmLowpass);
      src.start(now);
      this.fireLoopSrc = src;
    }
  }

  /** Fade out and release the current spinup/spindown one-shot (if any). */
  private stopTransition(fade: number): void {
    const ctx = this.ctx;
    const src = this.transSrc;
    const g = this.transGain;
    this.transSrc = null;
    this.transGain = null;
    if (!ctx || !src || !g) return;
    const now = ctx.currentTime;
    try {
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), now);
      g.gain.linearRampToValueAtTime(0.0001, now + fade);
      src.stop(now + fade + 0.01);
    } catch {
      // already stopped
    }
  }

  private startTransition(name: SampleName, offsetFrac: number): void {
    const ctx = this.ctx;
    const buf = this.buf(name);
    if (!ctx || !buf || !this.minigunBus) return;
    this.stopTransition(0.04);

    const now = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(MINIGUN_LAYER_LEVEL, now + 0.02);
    g.connect(this.minigunBus);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(g);
    const offset = clamp(offsetFrac, 0, 0.92) * buf.duration;
    src.start(now, offset);
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
      } catch {
        // already disconnected
      }
      if (this.transSrc === src) {
        this.transSrc = null;
        this.transGain = null;
      }
    };
    this.transSrc = src;
    this.transGain = g;
  }

  /**
   * Crossfade real minigun layers based on MinigunState & spinProgress:
   * spinup sample -> looping spin -> looping fire (over spin) -> spindown sample.
   */
  private updateRealMinigun(now: number, state: MinigunState, spin: number): void {
    if (!this.spinLoopGain || !this.fireLoopGain) return;

    if (this.muted) {
      this.spinLoopGain.gain.setTargetAtTime(0.0001, now, 0.03);
      this.fireLoopGain.gain.setTargetAtTime(0.0001, now, 0.03);
      this.stopTransition(0.03);
      this.lastMinigunState = state;
      return;
    }

    const prev = this.lastMinigunState;
    if (state !== prev) {
      if (state === 'spinning_up') {
        if (this.buf('minigun_spinup')) this.startTransition('minigun_spinup', spin);
        else this.stopTransition(0.04);
      } else if (state === 'spinning_down') {
        if (this.buf('minigun_spindown')) this.startTransition('minigun_spindown', 1 - spin);
        else this.stopTransition(0.04);
      } else if (state === 'idle') {
        this.stopTransition(0.06);
      } else if (prev === 'spinning_down' || prev === 'spinning_up') {
        // loops take over from the one-shot ramp smoothly
        this.stopTransition(0.1);
      }
      this.lastMinigunState = state;
    }

    let spinTarget = 0.0001;
    let fireTarget = 0.0001;
    let spinTau = 0.04;
    let fireTau = 0.035;
    const haveUp = this.transSrc !== null;

    switch (state) {
      case 'idle':
        spinTau = 0.05;
        break;
      case 'spinning_up':
        // spinup sample carries the ramp; loop fades in over the last 20% of spin
        spinTarget = haveUp
          ? MINIGUN_LAYER_LEVEL * smooth01((spin - 0.8) / 0.2)
          : MINIGUN_LAYER_LEVEL * Math.pow(spin, 1.6);
        spinTau = 0.06;
        break;
      case 'spun_up':
        spinTarget = MINIGUN_LAYER_LEVEL;
        spinTau = 0.07;
        break;
      case 'firing':
        spinTarget = MINIGUN_LAYER_LEVEL * 0.42;
        fireTarget = MINIGUN_FIRE_LEVEL;
        spinTau = 0.05;
        fireTau = 0.02;
        break;
      case 'spinning_down':
        spinTarget = haveUp ? 0.0001 : MINIGUN_LAYER_LEVEL * Math.pow(spin, 1.4);
        spinTau = 0.05;
        break;
    }

    this.spinLoopGain.gain.setTargetAtTime(Math.max(0.0001, spinTarget), now, spinTau);
    this.fireLoopGain.gain.setTargetAtTime(Math.max(0.0001, fireTarget), now, fireTau);
    // Slightly slower loop pitch while spin is still ramping
    this.spinLoopSrc?.playbackRate.setTargetAtTime(0.9 + 0.1 * spin, now, 0.05);
  }

  /**
   * Update continuous Sasha rotary motor hum and rhythmic 10 Hz low-mid firing chug.
   * Uses real spinup/spin/fire/spindown samples when available; procedural otherwise.
   */
  public updateMinigun(dt: number, state: MinigunState, spinProgress: number): void {
    if (!this.ctx || !this.motorGain || !this.motorOscMain || !this.motorOscSub || this.disposed) {
      return;
    }
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const spin = clamp(spinProgress, 0, 1);

    // Real sampled minigun (spinup / spin loop / fire loop / spindown) when decoded
    this.ensureMinigunLoops();
    if (this.spinLoopSrc && this.fireLoopSrc) {
      this.motorGain.gain.setTargetAtTime(0.0001, now, 0.03); // silence procedural fallback
      this.chugAccum = 0;
      this.updateRealMinigun(now, state, spin);
      return;
    }

    if (this.muted || (state === 'idle' && spin <= 0.005)) {
      this.motorGain.gain.setTargetAtTime(0.0001, now, 0.045);
      this.chugAccum = 0;
      return;
    }

    // Smooth pitch sweep 95 Hz -> 260 Hz with spinProgress
    const mainFreq = 95 + spin * 165;
    this.motorOscMain.frequency.setTargetAtTime(mainFreq, now, 0.03);
    this.motorOscSub.frequency.setTargetAtTime(mainFreq * 0.5, now, 0.03);

    // Subtle filter opening up to 480 Hz max as barrels reach full RPM
    this.motorSubFilter?.frequency.setTargetAtTime(220 + spin * 260, now, 0.035);

    // Gentle, pleasant continuous motor hum volume
    const baseLevel = state === 'firing' ? 0.3 : 0.23;
    const targetGain = Math.max(0.0001, Math.pow(spin, 0.75) * baseLevel);
    this.motorGain.gain.setTargetAtTime(targetGain, now, 0.04);

    // Rhythmic 10 Hz low-mid mechanical chug while firing
    if (state === 'firing') {
      const safeDt = Math.min(Math.max(dt, 0), 0.12);
      this.chugAccum += safeDt;
      const interval = 0.1; // Exact 10 Hz TF2 volley cadence
      if (this.chugAccum >= interval) {
        this.chugAccum %= interval;
        this.triggerMinigunChugPulse(now);
      }
    } else {
      // Prime accumulator near threshold so first shot triggers an immediate punchy chug
      this.chugAccum = 0.085;
    }
  }

  /**
   * Single warm, punchy low-mid mechanical firing pulse (160-750 Hz, zero piercing hiss).
   */
  private triggerMinigunChugPulse(now: number): void {
    if (!this.ctx || !this.minigunBus) return;

    // 1. Warm mechanical body thump (triangle 195 Hz -> 92 Hz)
    const bodyOsc = this.ctx.createOscillator();
    bodyOsc.type = 'triangle';
    const jitter = (Math.random() - 0.5) * 14;
    bodyOsc.frequency.setValueAtTime(195 + jitter, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(88, now + 0.058);

    const bodyBand = this.ctx.createBiquadFilter();
    bodyBand.type = 'bandpass';
    bodyBand.frequency.setValueAtTime(340, now);
    bodyBand.Q.setValueAtTime(0.75, now);

    const bodyEnv = this.ctx.createGain();
    bodyEnv.gain.setValueAtTime(0.0001, now);
    bodyEnv.gain.linearRampToValueAtTime(0.32, now + 0.006);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.068);

    bodyOsc.connect(bodyBand);
    bodyBand.connect(bodyEnv);
    bodyEnv.connect(this.minigunBus);

    bodyOsc.start(now);
    bodyOsc.stop(now + 0.075);

    // 2. Tactile mid-range rotary chamber transient using pre-filtered warm noise
    if (this.warmNoiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.warmNoiseBuffer;
      const offset = Math.random() * Math.max(0.05, this.warmNoiseBuffer.duration - 0.1);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(560 + (Math.random() - 0.5) * 90, now);
      bp.Q.setValueAtTime(1.15, now);

      const nEnv = this.ctx.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.18, now + 0.005);
      nEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.052);

      src.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(this.minigunBus);

      src.start(now, offset, 0.06);
    }
  }

  /**
   * Iconic TF2 warm bell/ding hitsound.
   * Pitch scales TF2-style: low dmg (~10) -> ~920 Hz, high dmg (~54+) -> ~520 Hz.
   * Strictly rate-limited (>= 75ms) so 40 bullets/sec never turns into a buzz.
   */
  public playHitSound(damageInVolley: number): void {
    if (!this.hitsoundEnabled || this.hitsoundVolume <= 0.001) return;
    if (!this.canPlayOneShot() || !this.hitsoundBus) return;

    const nowMs = performance.now();
    if (nowMs - this.lastHitSoundMs < 75) return;
    this.lastHitSoundMs = nowMs;

    const ctx = this.ctx!;
    const now = ctx.currentTime;

    const dmgNorm = clamp((damageInVolley - 10) / (54 - 10), 0, 1);
    const freq = 920 - dmgNorm * (920 - 520);

    // Real metallic bell ding: low damage -> brighter/higher, high damage -> deeper
    if (
      this.playSample('hitsound', {
        bus: this.hitsoundBus,
        gain: 0.62,
        rate: 1.12 - dmgNorm * 0.3,
        duration: 0.42,
        fadeOut: 0.12,
      })
    ) {
      return;
    }

    // Fundamental warm sine bell
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);

    // Soft triangle harmonic overtone (warm metallic ring, lowpassed)
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2.0, now);

    const overtoneFilter = ctx.createBiquadFilter();
    overtoneFilter.type = 'lowpass';
    overtoneFilter.frequency.setValueAtTime(2200, now);

    const env1 = ctx.createGain();
    env1.gain.setValueAtTime(0.0001, now);
    env1.gain.linearRampToValueAtTime(0.28, now + 0.003);
    env1.gain.exponentialRampToValueAtTime(0.0008, now + 0.088);

    const env2 = ctx.createGain();
    env2.gain.setValueAtTime(0.0001, now);
    env2.gain.linearRampToValueAtTime(0.07, now + 0.003);
    env2.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);

    osc1.connect(env1);
    env1.connect(this.hitsoundBus);

    osc2.connect(overtoneFilter);
    overtoneFilter.connect(env2);
    env2.connect(this.hitsoundBus);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.095);
    osc2.stop(now + 0.075);
  }

  /**
   * Warm resonant two-tone TF2 kill chime (440 Hz + 660 Hz).
   */
  public playKillSound(): void {
    if (!this.hitsoundEnabled || this.hitsoundVolume <= 0.001) return;
    if (!this.canPlayOneShot() || !this.hitsoundBus) return;

    const nowMs = performance.now();
    if (nowMs - this.lastKillSoundMs < 65) return;
    this.lastKillSoundMs = nowMs;

    const ctx = this.ctx!;
    const now = ctx.currentTime;

    if (
      this.playSample('killsound', { bus: this.hitsoundBus, gain: 0.7, rate: 1.0, duration: 1.1, fadeOut: 0.3 })
    ) {
      return;
    }

    const notes: Array<{ freq: number; delay: number; gain: number; dur: number }> = [
      { freq: 440, delay: 0, gain: 0.24, dur: 0.24 },
      { freq: 660, delay: 0.04, gain: 0.22, dur: 0.28 },
    ];

    for (const n of notes) {
      const start = now + n.delay;
      const sine = ctx.createOscillator();
      sine.type = 'sine';
      sine.frequency.setValueAtTime(n.freq, start);

      const tri = ctx.createOscillator();
      tri.type = 'triangle';
      tri.frequency.setValueAtTime(n.freq * 1.5, start);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(n.gain, start + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0008, start + n.dur);

      const triGain = ctx.createGain();
      triGain.gain.setValueAtTime(0.22, start);

      sine.connect(env);
      tri.connect(triGain);
      triGain.connect(env);
      env.connect(this.hitsoundBus);

      sine.start(start);
      tri.start(start);
      sine.stop(start + n.dur + 0.02);
      tri.stop(start + n.dur + 0.02);
    }
  }

  /**
   * Soft low-frequency impact thump when the player takes damage (130 Hz -> 55 Hz).
   */
  public playPlayerHurt(amount: number): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;

    const nowMs = performance.now();
    if (nowMs - this.lastHurtSoundMs < 110) return;
    this.lastHurtSoundMs = nowMs;

    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const strength = clamp(0.18 + (amount / 90) * 0.22, 0.16, 0.4);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.11);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(92, now);
    osc2.frequency.exponentialRampToValueAtTime(46, now + 0.1);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(280, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(strength, now + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0008, now + 0.13);

    osc.connect(env);
    osc2.connect(lp);
    lp.connect(env);
    env.connect(this.sfxBus);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.14);
    osc2.stop(now + 0.14);
  }

  /**
   * Ultra-subtle, heavily rate-limited (>= 450ms) warm heal-on-hit shimmer.
   */
  public playHealTick(): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;

    const nowMs = performance.now();
    if (nowMs - this.lastHealTickMs < 450) return;
    this.lastHealTickMs = nowMs;

    const ctx = this.ctx!;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(740, now + 0.11);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.042, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0006, now + 0.13);

    osc.connect(env);
    env.connect(this.sfxBus);

    osc.start(now);
    osc.stop(now + 0.14);
  }

  /**
   * Pleasant TF2-inspired rising two-note medkit pickup chime.
   */
  public playMedkitPickup(): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;

    const ctx = this.ctx!;
    const now = ctx.currentTime;

    if (this.playSample('medkit', { bus: this.sfxBus, gain: 0.7, rate: 1.0 })) return;

    const notes = [
      { freq: 523.25, delay: 0.0, dur: 0.22, amp: 0.22 }, // C5
      { freq: 659.25, delay: 0.075, dur: 0.28, amp: 0.24 }, // E5
      { freq: 783.99, delay: 0.13, dur: 0.26, amp: 0.12 }, // soft G5 tail
    ];

    for (const n of notes) {
      const start = now + n.delay;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, start);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(n.amp, start + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0008, start + n.dur);

      osc.connect(env);
      env.connect(this.sfxBus);

      osc.start(start);
      osc.stop(start + n.dur + 0.02);
    }
  }

  /**
   * Warm TF2 brassy horn cue on wave start.
   */
  public playWaveStart(wave: number): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;

    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const transpose = wave % 2 === 0 ? 1.06 : 1.0;

    this.playBrassNote(ctx, now, 196 * transpose, 0.22, 0.24);
    this.playBrassNote(ctx, now + 0.19, 293.66 * transpose, 0.48, 0.28);
  }

  /**
   * Warm triumphant brass triad cue on wave clear.
   */
  public playWaveClear(): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;

    const ctx = this.ctx!;
    const now = ctx.currentTime;

    this.playBrassNote(ctx, now, 261.63, 0.2, 0.2); // C4
    this.playBrassNote(ctx, now + 0.14, 329.63, 0.22, 0.22); // E4
    this.playBrassNote(ctx, now + 0.28, 392.0, 0.52, 0.26); // G4
  }

  private playBrassNote(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    duration: number,
    peakGain: number
  ): void {
    if (!this.sfxBus) return;

    // Detuned sawtooth pair heavily low-passed for warm TF2 brass horn timbre
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(freq, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(freq * 1.006, startTime);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, startTime);
    lp.frequency.linearRampToValueAtTime(980, startTime + 0.06);
    lp.frequency.exponentialRampToValueAtTime(520, startTime + duration);
    lp.Q.setValueAtTime(1.1, startTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.045);
    env.gain.setValueAtTime(peakGain * 0.85, startTime + duration * 0.6);
    env.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    oscA.connect(lp);
    oscB.connect(lp);
    lp.connect(env);
    env.connect(this.sfxBus);

    oscA.start(startTime);
    oscB.start(startTime);
    oscA.stop(startTime + duration + 0.03);
    oscB.stop(startTime + duration + 0.03);
  }

  /**
   * Deep low-passed explosion boom smoothly attenuated by distance in Hammer Units.
   */
  public playExplosion(distanceHU: number): void {
    if (!this.canPlayOneShot() || !this.sfxBus) return;
    if (distanceHU > 2200) return;

    const nowMs = performance.now();
    if (nowMs - this.lastExplosionMs < 90) return;
    this.lastExplosionMs = nowMs;

    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const d = Math.max(0, distanceHU);
    const atten = clamp(1 / (1 + Math.pow(d / 420, 1.4)), 0.05, 1.0);

    // Real punchy explosion boom, distance attenuated + progressively muffled
    {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900 + 4200 * atten, now);
      lp.Q.setValueAtTime(0.6, now);
      lp.connect(this.sfxBus);
      if (
        this.playSample('explosion', {
          bus: lp,
          gain: 0.75 * atten,
          rate: 0.96 + Math.random() * 0.08,
          onEnded: () => lp.disconnect(),
        })
      ) {
        return;
      }
      lp.disconnect();
    }

    // 1. Deep sub-bass thump (110 Hz -> 32 Hz)
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(112, now);
    sub.frequency.exponentialRampToValueAtTime(32, now + 0.3);

    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(0.0001, now);
    subEnv.gain.linearRampToValueAtTime(0.42 * atten, now + 0.01);
    subEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.34);

    sub.connect(subEnv);
    subEnv.connect(this.sfxBus);
    sub.start(now);
    sub.stop(now + 0.36);

    // 2. Warm low-passed rumble body
    if (this.warmNoiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.warmNoiseBuffer;
      const offset = Math.random() * Math.max(0.05, this.warmNoiseBuffer.duration - 0.45);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(420, now);
      lp.frequency.exponentialRampToValueAtTime(105, now + 0.38);
      lp.Q.setValueAtTime(0.7, now);

      const rEnv = ctx.createGain();
      rEnv.gain.setValueAtTime(0.0001, now);
      rEnv.gain.linearRampToValueAtTime(0.35 * atten, now + 0.012);
      rEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.4);

      src.connect(lp);
      lp.connect(rEnv);
      rEnv.connect(this.sfxBus);

      src.start(now, offset, 0.44);
    }
  }

  /**
   * Play a decoded sample once: source -> [filter] -> gain -> bus.
   * Returns false (so callers can fall back to synthesis) if the buffer isn't decoded yet.
   */
  private playSample(name: SampleName, opts: OneShotOptions): boolean {
    const ctx = this.ctx;
    const buf = this.buf(name);
    if (!ctx || !buf || !opts.bus || this.disposed) return false;

    try {
      const now = ctx.currentTime;
      const rate = clamp(opts.rate ?? 1, 0.25, 3);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.setValueAtTime(rate, now);

      const g = ctx.createGain();
      const peak = Math.max(0.0001, opts.gain);
      const maxDur = buf.duration / rate;
      const offset = opts.offset ?? 0;
      const playDur = Math.max(0.03, Math.min(opts.duration ?? maxDur, maxDur - offset / rate));
      const fade = Math.min(opts.fadeOut ?? 0, playDur * 0.9);
      g.gain.setValueAtTime(peak, now);
      if (fade > 0) {
        g.gain.setValueAtTime(peak, now + playDur - fade);
        g.gain.linearRampToValueAtTime(0.0001, now + playDur);
      }

      if (opts.filter) {
        src.connect(opts.filter);
        opts.filter.connect(g);
      } else {
        src.connect(g);
      }
      g.connect(opts.bus);

      src.onended = () => {
        try {
          src.disconnect();
          g.disconnect();
          opts.filter?.disconnect();
        } catch {
          // already disconnected
        }
        opts.onEnded?.();
      };
      src.start(now, offset, Math.min(playDur * rate, Math.max(0.03, buf.duration - offset)));
      return true;
    } catch {
      return false;
    }
  }

  /** Smooth distance attenuation in Hammer Units (0..1). */
  private enemyAttenuation(distanceHU: number): number {
    const d = Math.max(0, Number.isFinite(distanceHU) ? distanceHU : 3000);
    return clamp(1 / (1 + Math.pow(d / 520, 1.5)), 0, 1);
  }

  /** Create a distance-aware low-pass (farther = more muffled). */
  private createDistanceFilter(atten: number, baseHz = 6500): BiquadFilterNode | null {
    if (!this.ctx) return null;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(clamp(baseHz * (0.2 + 0.8 * atten), 900, baseHz), this.ctx.currentTime);
    f.Q.setValueAtTime(0.6, this.ctx.currentTime);
    return f;
  }

  public playEnemyWeapon(
    classId: EnemyClassId,
    distanceHU: number,
    slot: EnemyWeaponSlot = 'primary'
  ): void {
    if (!this.canPlayOneShot() || !this.enemyBus) return;
    if (distanceHU > 2600) return;
    const atten = this.enemyAttenuation(distanceHU);
    if (atten < 0.04) return;

    const nowMs = performance.now();
    if (nowMs - this.lastEnemyWeaponMs < 55) return;
    if (nowMs - (this.lastEnemyWeaponByClass[classId] ?? -1000) < 120) return;
    if (this.activeEnemyVoices >= 6) return;
    this.lastEnemyWeaponMs = nowMs;
    this.lastEnemyWeaponByClass[classId] = nowMs;

    const ctx = this.ctx!;
    if (slot === 'melee') {
      this.playProceduralMeleeSwing(ctx, atten);
      return;
    }

    const filter = this.createDistanceFilter(atten, classId === 'pyro' && slot === 'primary' ? 3200 : 6000);
    const jitter = 0.97 + Math.random() * 0.06;
    this.activeEnemyVoices++;
    const done = (): void => {
      this.activeEnemyVoices = Math.max(0, this.activeEnemyVoices - 1);
    };

    let ok = false;
    if (slot === 'secondary' && (classId === 'soldier' || classId === 'pyro' || classId === 'heavy')) {
      ok = this.playSample('shotgun_fire', {
        bus: this.enemyBus,
        filter,
        gain: 0.52 * atten,
        rate: 0.96 * jitter,
        duration: 0.65,
        fadeOut: 0.22,
        onEnded: done,
      });
    } else if (slot === 'secondary' && classId === 'scout') {
      ok = this.playSample('shotgun_fire', {
        bus: this.enemyBus,
        filter,
        gain: 0.34 * atten,
        rate: 1.65 * jitter,
        duration: 0.22,
        fadeOut: 0.08,
        onEnded: done,
      });
    } else if (slot === 'secondary' && classId === 'demoman') {
      ok = this.playSample('grenade_fire', {
        bus: this.enemyBus,
        filter,
        gain: 0.55 * atten,
        rate: 1.18 * jitter,
        onEnded: done,
      });
    } else if (classId === 'medic') {
      done();
      filter?.disconnect();
      this.playProceduralEnemyShot(ctx, 'medic', atten);
      return;
    } else {
      switch (classId) {
        case 'scout':
          ok = this.playSample('shotgun_fire', {
            bus: this.enemyBus,
            filter,
            gain: 0.55 * atten,
            rate: 1.08 * jitter,
            duration: 0.7,
            fadeOut: 0.25,
            onEnded: done,
          });
          break;
        case 'soldier':
          ok = this.playSample('rocket_fire', {
            bus: this.enemyBus,
            filter,
            gain: 0.6 * atten,
            rate: jitter,
            duration: 1.0,
            fadeOut: 0.4,
            onEnded: done,
          });
          break;
        case 'pyro':
          ok = this.playSample('flame_burst', {
            bus: this.enemyBus,
            filter,
            gain: 0.5 * atten,
            rate: jitter,
            duration: 0.8,
            fadeOut: 0.35,
            onEnded: done,
          });
          break;
        case 'demoman':
          ok = this.playSample('grenade_fire', {
            bus: this.enemyBus,
            filter,
            gain: 0.65 * atten,
            rate: 0.9 * jitter,
            onEnded: done,
          });
          break;
        case 'heavy': {
          const fire = this.buf('minigun_fire');
          const off = fire ? Math.random() * Math.max(0.05, fire.duration - 0.5) : 0;
          ok = this.playSample('minigun_fire', {
            bus: this.enemyBus,
            filter,
            gain: 0.42 * atten,
            rate: 0.88 * jitter,
            offset: off,
            duration: 0.32,
            fadeOut: 0.1,
            onEnded: done,
          });
          break;
        }
      }
    }

    if (!ok) {
      done();
      filter?.disconnect();
      this.playProceduralEnemyShot(ctx, classId, atten);
    }
  }

  private playProceduralMeleeSwing(ctx: AudioContext, atten: number): void {
    if (!this.enemyBus) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.12);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, 0.28 * atten), now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0008, now + 0.13);
    osc.connect(env);
    env.connect(this.enemyBus);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  private playProceduralEnemyShot(ctx: AudioContext, classId: EnemyClassId, atten: number): void {
    if (!this.enemyBus) return;
    const now = ctx.currentTime;
    const cfg: Record<EnemyClassId, { lp: number; dur: number; amp: number; f0: number }> = {
      scout: { lp: 1800, dur: 0.16, amp: 0.34, f0: 150 },
      soldier: { lp: 900, dur: 0.38, amp: 0.34, f0: 90 },
      pyro: { lp: 1400, dur: 0.32, amp: 0.2, f0: 70 },
      demoman: { lp: 700, dur: 0.2, amp: 0.38, f0: 80 },
      heavy: { lp: 1600, dur: 0.07, amp: 0.26, f0: 130 },
      medic: { lp: 2400, dur: 0.06, amp: 0.22, f0: 420 },
    };
    const c = cfg[classId];
    const peak = c.amp * atten;
    if (this.warmNoiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.warmNoiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(c.lp * (0.4 + 0.6 * atten), now);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(Math.max(0.0002, peak), now + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0008, now + c.dur);
      src.connect(lp);
      lp.connect(env);
      env.connect(this.enemyBus);
      src.start(now, Math.random() * 0.5, c.dur + 0.02);
    }
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(c.f0 * 1.8, now);
    osc.frequency.exponentialRampToValueAtTime(c.f0 * 0.6, now + c.dur);
    const oEnv = ctx.createGain();
    oEnv.gain.setValueAtTime(0.0001, now);
    oEnv.gain.linearRampToValueAtTime(Math.max(0.0002, peak * 0.7), now + 0.006);
    oEnv.gain.exponentialRampToValueAtTime(0.0008, now + c.dur);
    osc.connect(oEnv);
    oEnv.connect(this.enemyBus);
    osc.start(now);
    osc.stop(now + c.dur + 0.02);
  }

  /**
   * Enemy pain grunt (real male voice, pitch-shifted per TF2 class). Global cooldown >= 380 ms.
   */
  public playEnemyPain(classId: EnemyClassId, distanceHU: number): void {
    if (!this.canPlayOneShot() || !this.voiceBus) return;
    if (distanceHU > 2400) return;
    const atten = this.enemyAttenuation(distanceHU);
    if (atten < 0.05) return;

    const nowMs = performance.now();
    if (nowMs - this.lastEnemyPainMs < 380) return;
    this.lastEnemyPainMs = nowMs;

    this.lastPainIdx = 1 + ((this.lastPainIdx + (Math.random() < 0.5 ? 0 : 1)) % 2);
    const name: SampleName = this.lastPainIdx === 1 ? 'voice_pain_1' : 'voice_pain_2';
    this.playEnemyVoice(name, classId, atten, 0.78, false);
  }

  public playEnemyDeath(classId: EnemyClassId, distanceHU: number): void {
    if (!this.deathSoundEnabled || this.deathSoundVolume <= 0.001 || !this.canPlayOneShot() || !this.deathSoundBus) {
      return;
    }
    if (distanceHU > 2800) return;
    const atten = this.enemyAttenuation(distanceHU);
    if (atten < 0.05) return;

    const nowMs = performance.now();
    if (nowMs - this.lastEnemyDeathMs < 180) return;
    this.lastEnemyDeathMs = nowMs;

    this.lastDeathIdx = 1 + ((this.lastDeathIdx + (Math.random() < 0.5 ? 0 : 1)) % 2);
    const name: SampleName = this.lastDeathIdx === 1 ? 'voice_death_1' : 'voice_death_2';
    this.playEnemyVoice(name, classId, atten, 0.85, true);
  }

  private playEnemyVoice(
    name: SampleName,
    classId: EnemyClassId,
    atten: number,
    baseGain: number,
    death: boolean
  ): void {
    const ctx = this.ctx;
    const bus = death ? this.deathSoundBus : this.voiceBus;
    if (!ctx || !bus) return;
    const now = ctx.currentTime;
    const rate = (CLASS_VOICE_RATE[classId] ?? 1) * (0.98 + Math.random() * 0.04);

    let filter: BiquadFilterNode;
    let makeup = 1;
    if (classId === 'pyro') {
      filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(900 + 500 * atten, now);
      filter.Q.setValueAtTime(0.75, now);
      makeup = 1.5;
    } else {
      filter = this.createDistanceFilter(atten, 5200)!;
    }

    const ok = this.playSample(name, {
      bus,
      filter,
      gain: baseGain * atten * makeup,
      rate,
      fadeOut: death ? 0.2 : 0.08,
    });
    if (!ok) {
      filter.disconnect();
      this.playProceduralVoice(ctx, rate, atten, death);
    }
  }

  private playProceduralVoice(ctx: AudioContext, rate: number, atten: number, death: boolean): void {
    const bus = death ? this.deathSoundBus : this.voiceBus;
    if (!bus) return;
    const now = ctx.currentTime;
    const dur = death ? 0.7 : 0.22;
    const f0 = (death ? 190 : 150) * rate;
    const peak = Math.max(0.0002, (death ? 0.2 : 0.17) * atten);

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(f0, now);
    oscA.frequency.exponentialRampToValueAtTime(f0 * (death ? 0.55 : 0.8), now + dur);
    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(f0 * 1.01, now);
    oscB.frequency.exponentialRampToValueAtTime(f0 * (death ? 0.55 : 0.8) * 1.01, now + dur);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(700 * rate, now);
    formant.frequency.linearRampToValueAtTime(450 * rate, now + dur);
    formant.Q.setValueAtTime(1.2, now);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1600, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0008, now + dur);

    oscA.connect(formant);
    oscB.connect(formant);
    formant.connect(lp);
    lp.connect(env);
    env.connect(bus);
    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + dur + 0.02);
    oscB.stop(now + dur + 0.02);
  }

  private canPlayOneShot(): boolean {
    return (
      !this.disposed &&
      !this.muted &&
      this.ctx !== null &&
      this.ctx.state === 'running'
    );
  }

  /**
   * Tear down oscillators and release the Web Audio context cleanly.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    try {
      this.motorOscMain?.stop();
    } catch {
      // Oscillator may already be stopped
    }
    try {
      this.motorOscSub?.stop();
    } catch {
      // Oscillator may already be stopped
    }

    for (const s of [this.spinLoopSrc, this.fireLoopSrc, this.transSrc]) {
      try {
        s?.stop();
      } catch {
        // source may already be stopped
      }
      s?.disconnect();
    }
    this.spinLoopGain?.disconnect();
    this.fireLoopGain?.disconnect();
    this.fireWarmLowpass?.disconnect();
    this.transGain?.disconnect();
    this.enemyBus?.disconnect();
    this.voiceBus?.disconnect();
    this.deathSoundBus?.disconnect();

    this.motorOscMain?.disconnect();
    this.motorOscSub?.disconnect();
    this.motorSubFilter?.disconnect();
    this.motorGain?.disconnect();
    this.minigunBus?.disconnect();
    this.hitsoundBus?.disconnect();
    this.sfxBus?.disconnect();
    this.masterGain?.disconnect();
    this.muteGain?.disconnect();
    this.warmLowpass?.disconnect();
    this.compressor?.disconnect();
    this.safetyGain?.disconnect();

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }

    this.ctx = null;
    this.spinLoopSrc = null;
    this.fireLoopSrc = null;
    this.transSrc = null;
    this.spinLoopGain = null;
    this.fireLoopGain = null;
    this.fireWarmLowpass = null;
    this.transGain = null;
    this.enemyBus = null;
    this.voiceBus = null;
    this.deathSoundBus = null;
    this.buffers.clear();
    this.rawSamples.clear();
    this.motorOscMain = null;
    this.motorOscSub = null;
    this.motorSubFilter = null;
    this.motorGain = null;
    this.minigunBus = null;
    this.hitsoundBus = null;
    this.sfxBus = null;
    this.masterGain = null;
    this.muteGain = null;
    this.warmLowpass = null;
    this.compressor = null;
    this.safetyGain = null;
    this.warmNoiseBuffer = null;
  }
}
