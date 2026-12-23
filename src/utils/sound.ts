// Realistic procedural casino foley via Web Audio API (filtered noise bursts + ceramic harmonics, zero external MP3s)
let audioCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const len = Math.floor(ctx.sampleRate * 0.25);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buf;
  return buf;
}

function playFilteredNoise(
  ctx: AudioContext,
  start: number,
  dur: number,
  freq: number,
  q: number,
  peakGain: number,
  filterType: BiquadFilterType = 'bandpass',
): void {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(freq, start);
  filter.Q.setValueAtTime(q, start);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(peakGain, start + Math.min(0.008, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(ctx.destination);
  src.start(start);
  src.stop(start + dur + 0.01);
}

export type SoundEffect = 'deal' | 'chip' | 'check' | 'fold' | 'win' | 'lose' | 'all_in' | 'match';

export function playSound(effect: SoundEffect, enabled: boolean): void {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  if (effect === 'chip') {
    // Crisp ceramic clay chip clink (two staggered resonant partials + click transient)
    [0, 0.028].forEach((offset, i) => {
      const t = now + offset;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc2.type = 'triangle';
      const base = i === 0 ? 3150 : 3820;
      osc.frequency.setValueAtTime(base, t);
      osc.frequency.exponentialRampToValueAtTime(base * 0.86, t + 0.04);
      osc2.frequency.setValueAtTime(base * 1.48, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(i === 0 ? 0.075 : 0.05, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      osc.connect(g);
      osc2.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc2.start(t);
      osc.stop(t + 0.06);
      osc2.stop(t + 0.06);
    });
    playFilteredNoise(ctx, now, 0.025, 4200, 3.0, 0.04, 'highpass');
  } else if (effect === 'check') {
    // Soft double-tap knuckle knock on padded felt
    [0, 0.075].forEach((offset) => {
      const t = now + offset;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(165, t);
      osc.frequency.exponentialRampToValueAtTime(68, t + 0.05);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.065);
      playFilteredNoise(ctx, t, 0.03, 550, 2.0, 0.04);
    });
  } else if (effect === 'fold') {
    // Soft card slide / muck swoosh across felt
    playFilteredNoise(ctx, now, 0.11, 950, 1.4, 0.065, 'bandpass');
    playFilteredNoise(ctx, now + 0.025, 0.08, 420, 1.0, 0.04, 'lowpass');
  } else if (effect === 'deal') {
    // Crisp card flick + riffle snap
    [0, 0.055].forEach((offset) => {
      playFilteredNoise(ctx, now + offset, 0.045, 2400, 1.8, 0.065, 'bandpass');
    });
  } else if (effect === 'all_in') {
    // Deep dramatic sub-bass thump + ceramic chip stack slide
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.28);
    g.gain.setValueAtTime(0.15, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
    playFilteredNoise(ctx, now + 0.04, 0.14, 3200, 2.2, 0.055);
  } else if (effect === 'win') {
    // Warm major-7th casino pot sweep chime + chip splash
    playFilteredNoise(ctx, now, 0.08, 3600, 2.5, 0.035);
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
      const t = now + idx * 0.055;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.065, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.3);
    });
  } else if (effect === 'lose') {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(155, now + 0.18);
    g.gain.setValueAtTime(0.055, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  } else if (effect === 'match') {
    // Crisp 2-tone match-found alert chime
    [660, 880].forEach((freq, i) => {
      const t = now + i * 0.09;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.22);
    });
  }
}
