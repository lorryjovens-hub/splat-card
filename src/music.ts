/**
 * 本地生成式配乐（WebAudio，无需密钥/音频文件）：
 * 每次按「风格 + 提示词」做确定性种子，实时合成无限循环的氛围音乐（静谧/梦境/史诗/雨夜），
 * 并输出 AnalyserNode 频段数据供环形频谱与氛围粒子联动。
 */
export type MusicStyle = 'calm' | 'dream' | 'epic' | 'rain';
export const MUSIC_STYLES: MusicStyle[] = ['calm', 'dream', 'epic', 'rain'];
export const MUSIC_LABELS: Record<MusicStyle, string> = {
  calm: '静谧',
  dream: '梦境',
  epic: '史诗',
  rain: '雨夜',
};

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StyleSpec {
  bpm: number;
  root: number;
  scale: number[];
  wave: OscillatorType;
  melProb: number;
  padChord: number[][];
  padGain: number;
  melGain: number;
  bassGain: number;
  kick: boolean;
  rain: number;
}

const SPECS: Record<MusicStyle, StyleSpec> = {
  calm: {
    bpm: 64, root: 110, scale: [0, 3, 5, 7, 10], wave: 'sine', melProb: 0.4,
    padChord: [[0, 7, 12], [0, 7, 10], [-2, 5, 10], [0, 5, 12]],
    padGain: 0.045, melGain: 0.085, bassGain: 0.11, kick: false, rain: 0,
  },
  dream: {
    bpm: 78, root: 130.81, scale: [0, 2, 4, 7, 9], wave: 'triangle', melProb: 0.55,
    padChord: [[0, 4, 7, 11], [0, 4, 9, 14], [2, 5, 9, 12], [0, 7, 11, 16]],
    padGain: 0.04, melGain: 0.08, bassGain: 0.09, kick: false, rain: 0,
  },
  epic: {
    bpm: 92, root: 73.42, scale: [0, 2, 3, 5, 7, 8, 10], wave: 'sawtooth', melProb: 0.5,
    padChord: [[0, 3, 7, 12], [0, 3, 10, 12], [-2, 3, 7, 10], [0, 5, 8, 12]],
    padGain: 0.035, melGain: 0.07, bassGain: 0.14, kick: true, rain: 0,
  },
  rain: {
    bpm: 58, root: 92.5, scale: [0, 2, 3, 5, 7, 9, 10], wave: 'sine', melProb: 0.34,
    padChord: [[0, 7, 12], [0, 7, 10], [-2, 5, 10], [0, 5, 12]],
    padGain: 0.04, melGain: 0.075, bassGain: 0.09, kick: false, rain: 0.07,
  },
};

const midi = (root: number, semi: number) => root * Math.pow(2, semi / 12);

export class MusicEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private delay: DelayNode | null = null;
  private wet: GainNode | null = null;
  private noiseSrc: AudioBufferSourceNode | null = null;
  private noiseGain: GainNode | null = null;
  private timer: number | null = null;
  private nextTime = 0;
  private step = 0;
  private rng: () => number = Math.random;
  private style: MusicStyle = 'calm';
  private seedText = '';
  private playing = false;
  private volume = 0.7;
  private freq: Uint8Array<ArrayBuffer> | null = null;

  get isPlaying(): boolean {
    return this.playing;
  }
  get currentStyle(): MusicStyle {
    return this.style;
  }

  freqData(): Uint8Array | null {
    if (!this.analyser) return null;
    if (!this.freq || this.freq.length !== this.analyser.frequencyBinCount) {
      this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    }
    this.analyser.getByteFrequencyData(this.freq);
    return this.freq;
  }

  /** 0..1 的低频能量（节拍/整体响度感） */
  level(): number {
    if (!this.playing) return 0;
    const f = this.freqData();
    if (!f) return 0;
    const n = Math.min(24, f.length);
    let s = 0;
    for (let i = 0; i < n; i++) s += f[i];
    return Math.min(1, s / (n * 255));
  }

  async start(style: MusicStyle, seedText = ''): Promise<void> {
    this.style = style;
    this.seedText = seedText;
    if (!this.ctx) this.initGraph();
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') await ctx.resume();
    this.rng = mulberry32(hashString(seedText + '|' + style + '|v2'));
    this.playing = true;
    this.step = 0;
    this.nextTime = ctx.currentTime + 0.08;
    this.master!.gain.cancelScheduledValues(ctx.currentTime);
    this.master!.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.08);
    this.startNoise();
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 60);
    this.tick();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.playing = false;
    if (this.ctx && this.master) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
    }
    this.stopNoise();
  }

  setStyle(style: MusicStyle): void {
    if (style === this.style) return;
    const was = this.playing;
    const seed = this.seedText;
    this.stop();
    this.style = style;
    if (was) void this.start(style, seed);
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.ctx && this.master && this.playing) {
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  private initGraph(): void {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.82;
    this.master.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    // 空间感：短反馈延迟（wet 低用量）
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = 0.34;
    const fb = ctx.createGain();
    fb.gain.value = 0.3;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.32;
    this.master.connect(this.delay);
    this.delay.connect(lp);
    lp.connect(fb);
    fb.connect(this.delay);
    this.delay.connect(this.wet);
    this.wet.connect(this.analyser);
  }

  private startNoise(): void {
    const ctx = this.ctx!;
    const spec = SPECS[this.style];
    this.stopNoise();
    if (spec.rain <= 0) return;
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 600;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 5200;
    const g = ctx.createGain();
    g.gain.value = spec.rain;
    src.connect(hp);
    hp.connect(lp);
    lp.connect(g);
    g.connect(this.master!);
    src.start();
    this.noiseSrc = src;
    this.noiseGain = g;
  }

  private stopNoise(): void {
    if (this.noiseSrc) {
      try { this.noiseSrc.stop(); } catch {}
      try { this.noiseSrc.disconnect(); } catch {}
      this.noiseSrc = null;
    }
    this.noiseGain = null;
  }

  private tick(): void {
    if (!this.ctx || !this.playing) return;
    const spec = SPECS[this.style];
    const stepDur = 60 / spec.bpm / 4;
    while (this.nextTime < this.ctx.currentTime + 0.3) {
      this.scheduleStep(this.step, this.nextTime, stepDur, spec);
      this.nextTime += stepDur;
      this.step++;
    }
  }

  private scheduleStep(step: number, t: number, stepDur: number, spec: StyleSpec): void {
    const S = 16; // 一个和弦 16 步
    const chordIdx = Math.floor(step / S) % spec.padChord.length;
    if (step % S === 0) {
      const chord = spec.padChord[chordIdx];
      chord.forEach((semi, i) => this.note(midi(spec.root, semi), t, stepDur * S * 1.05, spec.wave, spec.padGain * (i === 0 ? 1 : 0.7), { attack: 1.1, release: 1.6, filter: this.style === 'epic' ? 1100 : 2600 }));
    }
    if (step % 8 === 0) {
      this.note(midi(spec.root, spec.padChord[chordIdx][0] - 12), t, stepDur * 6, 'sine', spec.bassGain, { attack: 0.05, release: 0.5 });
    }
    if (spec.kick && step % 4 === 0) this.kick(t);
    if (this.rng() < spec.melProb) {
      const scale = spec.scale;
      const semi = scale[Math.floor(this.rng() * scale.length)] + 12 + (this.rng() < 0.3 ? 12 : 0);
      const dur = stepDur * (2 + Math.floor(this.rng() * 4));
      this.note(midi(spec.root, semi), t, dur, this.style === 'rain' ? 'sine' : spec.wave, spec.melGain, { attack: 0.02, release: 0.6, filter: 4200, send: 0.5 });
    }
    if (this.style === 'epic' && this.rng() < 0.35) {
      const semi = spec.scale[Math.floor(this.rng() * spec.scale.length)] + 24;
      this.note(midi(spec.root, semi), t, stepDur * 3, 'triangle', spec.melGain * 0.8, { attack: 0.02, release: 0.5, filter: 5000, send: 0.4 });
    }
  }

  private kick(t: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(90, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.16);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(g);
    g.connect(this.master!);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  private note(
    freq: number,
    t: number,
    dur: number,
    wave: OscillatorType,
    gain: number,
    opts: { attack?: number; release?: number; filter?: number; send?: number } = {},
  ): void {
    const ctx = this.ctx!;
    if (!this.master) return;
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, t);
    const g = ctx.createGain();
    const a = Math.min(dur * 0.5, opts.attack ?? 0.02);
    const r = Math.min(dur * 0.9, opts.release ?? 0.3);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.max(0.005, a));
    g.gain.setValueAtTime(gain, t + Math.max(0.006, dur - r));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let out: AudioNode = osc;
    if (opts.filter) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(opts.filter, t);
      out.connect(f);
      out = f;
    }
    out.connect(g);
    g.connect(this.master);
    if (opts.send && this.delay) {
      const s = ctx.createGain();
      s.gain.value = opts.send;
      g.connect(s);
      s.connect(this.delay);
    }
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }
}
