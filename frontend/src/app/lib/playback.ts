/* ─── PLAYBACK ───
   Plays the transcription back through Web Audio, in the voice of the instrument
   it was recorded on: plucked strings (guitar, bass, ukulele) are physically
   modelled with the Karplus-Strong string algorithm, piano with decaying
   partials, and violin, sax and voice as shaped, sustained tones. The point is
   verification — a player who hears the transcription next to what they played
   can tell in two seconds whether it got the notes right — so it should sound
   like their instrument, not a beep. Reports which events are sounding so the
   score can highlight them. */

export interface PlayableNote {
  id: number;
  midi: number;
  start: number;
  end: number;
  /** harmonic, hammer_on, pull_off, vibrato, tremolo — each changes how it sounds. */
  techniques?: string[];
  /** 0-1 loudness from crescendo / decrescendo markings (default 0.7). */
  level?: number;
}

/** Beyond this, scheduling every note at once starts to cost more than it's worth. */
const MAX_VOICES = 800;

const VIBRATO_HZ = 5.5;
const VIBRATO_CENTS = 30;
const TREMOLO_HZ = 12;

export function midiToFrequency(midi: number) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/* ─── INSTRUMENT VOICES ─── */
type Family = "plucked" | "piano" | "bowed" | "reed" | "voice" | "drums";

interface Voice {
  family: Family;
  /** Seconds a plucked / struck note keeps ringing if nothing stops it. */
  ring: number;
  /** Karplus-Strong: how bright the pick is (0-1) and where on the string it lands. */
  brightness: number;
  pickPos: number;
  /** A gentle body resonance (Hz, gain dB) shaping the whole instrument. */
  body: [number, number][];
  lowpass: number;
  gain: number;
}

const VOICES: Record<string, Voice> = {
  guitar:  { family: "plucked", ring: 3.2, brightness: 0.75, pickPos: 0.14, body: [[110, 4], [220, 3], [2800, 2]], lowpass: 7000, gain: 0.9 },
  bass:    { family: "plucked", ring: 3.8, brightness: 0.45, pickPos: 0.22, body: [[80, 4], [700, -3]], lowpass: 2500, gain: 1.1 },
  ukulele: { family: "plucked", ring: 1.4, brightness: 0.85, pickPos: 0.18, body: [[350, 4], [3000, 2]], lowpass: 8000, gain: 0.85 },
  piano:   { family: "piano", ring: 3.0, brightness: 0.6, pickPos: 0, body: [], lowpass: 9000, gain: 0.75 },
  violin:  { family: "bowed", ring: 0, brightness: 0, pickPos: 0, body: [[300, 3], [3000, 5]], lowpass: 5500, gain: 0.35 },
  sax:     { family: "reed", ring: 0, brightness: 0, pickPos: 0, body: [[600, 3], [1600, 4]], lowpass: 3500, gain: 0.35 },
  voice:   { family: "voice", ring: 0, brightness: 0, pickPos: 0, body: [], lowpass: 4000, gain: 0.45 },
  drums:   { family: "drums", ring: 0.4, brightness: 0, pickPos: 0, body: [], lowpass: 12000, gain: 0.9 },
};

export function voiceFor(instrument?: string): Voice {
  return VOICES[instrument ?? ""] ?? VOICES.piano;
}

/** One plucked string, Karplus-Strong: a burst of filtered noise circulating in a
    delay line one period long, losing a little energy (mostly treble) each pass. */
export function pluckBuffer(ctx: BaseAudioContext, midi: number, voice: Voice, soft: boolean) {
  const sr = ctx.sampleRate;
  const f = midiToFrequency(midi);
  // loop delay = N samples + half a sample from the averaging filter + the
  // allpass's fractional delay (kept in 0.1-1.1, where it is accurate)
  const period = sr / f - 0.5;
  let N = Math.max(2, Math.floor(period));
  let frac = period - N;
  if (frac < 0.1 && N > 2) { N -= 1; frac += 1; }
  const allpass = (1 - frac) / (1 + frac);
  const length = Math.floor(sr * voice.ring);
  const out = new Float32Array(length);
  const line = new Float32Array(N + 2);

  // excitation: noise, low-passed by brightness, comb-filtered at the pick position
  let lp = 0;
  const bright = soft ? voice.brightness * 0.45 : voice.brightness;
  for (let i = 0; i < N; i++) {
    lp += (Math.random() * 2 - 1 - lp) * bright;
    line[i] = lp;
  }
  const comb = Math.max(1, Math.round(N * voice.pickPos));
  for (let i = N - 1; i >= comb; i--) line[i] -= line[i - comb];

  // loss per period sets how long the string rings (high notes die sooner)
  const t60 = voice.ring * Math.min(1, 220 / f + 0.35);
  const loss = Math.pow(10, -3 / (t60 * f));
  let idx = 0, prev = 0, apState = 0;
  for (let n = 0; n < length; n++) {
    const cur = line[idx];
    const avg = 0.5 * (cur + prev) * loss;
    prev = cur;
    const ap = allpass * avg + apState;
    apState = avg - allpass * ap;
    line[idx] = ap;
    out[n] = cur;
    idx = (idx + 1) % N;
  }
  let peak = 1e-6;
  for (let n = 0; n < Math.min(length, sr * 0.2); n++) peak = Math.max(peak, Math.abs(out[n]));
  for (let n = 0; n < length; n++) out[n] /= peak;
  const buffer = ctx.createBuffer(1, length, sr);
  buffer.copyToChannel(out, 0);
  return buffer;
}

/** Piano-ish: a hammer thump and a handful of slightly stretched, decaying partials. */
export function pianoBuffer(ctx: BaseAudioContext, midi: number, voice: Voice) {
  const sr = ctx.sampleRate;
  const f = midiToFrequency(midi);
  const length = Math.floor(sr * voice.ring);
  const out = new Float32Array(length);
  const partials = [1, 0.55, 0.3, 0.18, 0.1, 0.06];
  partials.forEach((amp, k) => {
    const n = k + 1;
    const fk = f * n * Math.sqrt(1 + 0.0004 * n * n);
    if (fk > sr / 2.2) return;
    const decay = (1.2 + n * 1.1) * (f / 260 + 0.6);
    for (let i = 0; i < length; i++) out[i] += amp * Math.sin(2 * Math.PI * fk * i / sr) * Math.exp(-decay * i / sr);
  });
  for (let i = 0; i < Math.min(length, sr * 0.01); i++) out[i] += (Math.random() * 2 - 1) * 0.3 * (1 - i / (sr * 0.01));
  let peak = 1e-6;
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(out[i]));
  for (let i = 0; i < length; i++) out[i] /= peak;
  const buffer = ctx.createBuffer(1, length, sr);
  buffer.copyToChannel(out, 0);
  return buffer;
}

/** A natural harmonic: an almost pure, bell-like tone that rings on. */
function harmonicBuffer(ctx: BaseAudioContext, midi: number) {
  const sr = ctx.sampleRate;
  const f = midiToFrequency(midi);
  const length = Math.floor(sr * 3);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const env = Math.min(1, t / 0.006) * Math.exp(-1.3 * t);
    out[i] = env * (Math.sin(2 * Math.PI * f * t) + 0.12 * Math.sin(4 * Math.PI * f * t));
  }
  const buffer = ctx.createBuffer(1, length, sr);
  buffer.copyToChannel(out, 0);
  return buffer;
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** Master gain plus the instrument's body: a few resonances and a top-end
    roll-off, shared by every note. Notes connect to `input`. */
function instrumentChain(ctx: BaseAudioContext, voice: Voice, noteCount: number) {
  const master = ctx.createGain();
  // Keep the mix from clipping when a dense chord lands.
  master.gain.value = voice.gain / Math.max(1, Math.sqrt(Math.min(noteCount, 8)));
  const chain: AudioNode[] = [];
  for (const [freq, db] of voice.body) {
    const peq = ctx.createBiquadFilter();
    peq.type = "peaking"; peq.frequency.value = freq; peq.Q.value = 1.1; peq.gain.value = db;
    chain.push(peq);
  }
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = "lowpass"; lowpass.frequency.value = voice.lowpass; lowpass.Q.value = 0.5;
  chain.push(lowpass);
  const bus = ctx.createGain();
  let node: AudioNode = bus;
  for (const c of chain) { node.connect(c); node = c; }
  node.connect(master);
  master.connect(ctx.destination);
  return { input: bus as AudioNode, master };
}

export class ScorePlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private raf = 0;
  private startedAt = 0;
  private notes: PlayableNote[] = [];
  private duration = 0;
  private playing = false;
  private cache = new Map<string, AudioBuffer>();

  get isPlaying() { return this.playing; }

  private buffer(key: string, make: () => AudioBuffer) {
    let b = this.cache.get(key);
    if (!b) { b = make(); this.cache.set(key, b); }
    return b;
  }

  /**
   * @param onTick     called each frame with the ids sounding right now
   * @param onEnd      called once playback runs off the end (not on stop())
   * @param instrument the instrument the notes were recorded on (guitar, piano…)
   */
  async play(
    notes: PlayableNote[],
    onTick: (activeIds: number[], elapsed: number) => void,
    onEnd: () => void,
    instrument?: string,
  ) {
    this.stop();
    if (notes.length === 0) return;

    const ctx = this.ctx ?? new AudioContext();
    this.ctx = ctx;
    // Browsers start the context suspended until a user gesture.
    if (ctx.state === "suspended") await ctx.resume();

    const voice = voiceFor(instrument);
    const { input, master } = instrumentChain(ctx, voice, notes.length);
    this.master = master;

    const ordered = [...notes].sort((a, b) => a.start - b.start).slice(0, MAX_VOICES);
    const origin = ordered[0].start;
    this.notes = ordered.map(n => ({ ...n, start: n.start - origin, end: n.end - origin }));
    this.duration = Math.max(...this.notes.map(n => n.end), 0.1) + (voice.family === "plucked" ? 0.4 : 0);

    const t0 = ctx.currentTime + 0.1;
    for (const note of this.notes) this.schedule(ctx, input, voice, note, t0, instrument);

    this.startedAt = t0;
    this.playing = true;

    const tick = () => {
      if (!this.playing || !this.ctx) return;
      const elapsed = this.ctx.currentTime - this.startedAt;
      if (elapsed > this.duration + 0.15) {
        this.stop();
        onEnd();
        return;
      }
      const active = this.notes
        .filter(n => elapsed >= n.start - 0.02 && elapsed < n.end)
        .map(n => n.id);
      onTick(active, Math.max(0, elapsed));
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  /** Play one note straight away — the editor sounds every note you change. */
  async audition(note: Omit<PlayableNote, "id"> & { id?: number }, instrument?: string) {
    try {
      const ctx = this.ctx ?? new AudioContext();
      this.ctx = ctx;
      if (ctx.state === "suspended") await ctx.resume();
      const voice = voiceFor(instrument);
      const { input, master } = instrumentChain(ctx, voice, 1);
      const length = Math.min(1.2, Math.max(0.15, note.end - note.start));
      this.schedule(ctx, input, voice, { ...note, id: note.id ?? -1, start: 0, end: length }, ctx.currentTime + 0.01, instrument);
      setTimeout(() => master.disconnect(), (length + 1) * 1000);
    } catch { /* no audio device: editing still works */ }
  }

  /** Render notes to audio offline, as fast as the machine allows. */
  async render(notes: PlayableNote[], instrument?: string, sampleRate = 44100): Promise<AudioBuffer> {
    const voice = voiceFor(instrument);
    const ordered = [...notes].sort((a, b) => a.start - b.start).slice(0, MAX_VOICES);
    const origin = ordered.length ? ordered[0].start : 0;
    const shifted = ordered.map(n => ({ ...n, start: n.start - origin + 0.05, end: n.end - origin + 0.05 }));
    const seconds = Math.max(0.5, ...shifted.map(n => n.end)) + 1.5;
    const ctx = new OfflineAudioContext(1, Math.ceil(seconds * sampleRate), sampleRate);
    const { input } = instrumentChain(ctx, voice, notes.length);
    const cache = this.cache;
    this.cache = new Map();                  // buffers belong to one context
    try {
      for (const note of shifted) this.schedule(ctx, input, voice, note, 0, instrument);
      return await ctx.startRendering();
    } finally {
      this.cache = cache;
    }
  }

  private schedule(ctx: BaseAudioContext, out: AudioNode, voice: Voice, note: PlayableNote, t0: number, instrument?: string) {
    const tech = new Set(note.techniques ?? []);
    const length = Math.max(0.08, note.end - note.start);
    const on = t0 + note.start;
    const off = on + length;
    const level = (note.level ?? 0.7) / 0.7;
    const legato = tech.has("hammer_on") || tech.has("pull_off");
    const gain = ctx.createGain();
    gain.connect(out);

    const vibrato = (param: AudioParam, depthCents: number) => {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = VIBRATO_HZ;
      depth.gain.setValueAtTime(0, on);
      depth.gain.linearRampToValueAtTime(depthCents, on + Math.min(0.2, length / 2));
      lfo.connect(depth); depth.connect(param);
      lfo.start(on); lfo.stop(off + 0.6);
    };

    if (voice.family === "drums") {
      // low notes = kick, middle = snare, high = hi-hat
      const src = ctx.createBufferSource();
      src.buffer = this.buffer("noise", () => noiseBuffer(ctx, 0.5));
      const filter = ctx.createBiquadFilter();
      const kind = note.midi < 45 ? "kick" : note.midi < 60 ? "snare" : "hat";
      filter.type = kind === "hat" ? "highpass" : kind === "snare" ? "bandpass" : "lowpass";
      filter.frequency.value = kind === "hat" ? 7000 : kind === "snare" ? 1800 : 120;
      src.connect(filter); filter.connect(gain);
      const decay = kind === "hat" ? 0.05 : kind === "snare" ? 0.18 : 0.3;
      gain.gain.setValueAtTime(0.9 * level, on);
      gain.gain.exponentialRampToValueAtTime(0.001, on + decay);
      src.start(on); src.stop(on + decay + 0.05);
      if (kind === "kick") {
        const thump = ctx.createOscillator();
        thump.frequency.setValueAtTime(120, on);
        thump.frequency.exponentialRampToValueAtTime(45, on + 0.15);
        thump.connect(gain); thump.start(on); thump.stop(on + 0.3);
      }
      return;
    }

    if (voice.family === "plucked" || voice.family === "piano") {
      const harmonic = tech.has("harmonic");
      const key = harmonic ? `h:${note.midi}` : `${instrument}:${note.midi}:${legato ? "soft" : "pick"}`;
      const buf = this.buffer(key, () => harmonic
        ? harmonicBuffer(ctx, note.midi)
        : voice.family === "piano" ? pianoBuffer(ctx, note.midi, voice) : pluckBuffer(ctx, note.midi, voice, legato));
      // let a plucked note ring a little past its written end, like a real string
      const release = harmonic ? 0.6 : voice.family === "plucked" ? 0.12 : 0.25;
      const peak = 0.5 * level * (legato ? 0.75 : 1);

      const starts = tech.has("tremolo")
        ? Array.from({ length: Math.max(1, Math.floor(length * TREMOLO_HZ)) }, (_, i) => on + i / TREMOLO_HZ)
        : [on];
      starts.forEach((s, i) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        const stopAt = tech.has("tremolo") ? (starts[i + 1] ?? off) : off;
        g.gain.setValueAtTime(0, s);
        g.gain.linearRampToValueAtTime(peak * (tech.has("tremolo") ? 0.85 : 1), s + (legato ? 0.006 : 0.002));
        g.gain.setValueAtTime(peak, Math.max(s + 0.01, stopAt - 0.005));
        g.gain.linearRampToValueAtTime(0, stopAt + release);
        if (tech.has("vibrato")) vibrato(src.detune, VIBRATO_CENTS);
        src.connect(g); g.connect(gain);
        // a hammer-on or pull-off sounds without the pick's attack: start past it
        src.start(s, legato ? 0.012 : 0);
        src.stop(stopAt + release + 0.05);
      });
      gain.gain.value = 1;
      return;
    }

    // sustained instruments: oscillators shaped into violin, sax or voice
    const f = midiToFrequency(note.midi);
    const osc = ctx.createOscillator();
    osc.type = voice.family === "reed" ? "square" : "sawtooth";
    osc.frequency.value = f;
    let src: AudioNode = osc;
    if (voice.family === "voice") {
      // two vowel formants ("ah")
      const merge = ctx.createGain();
      for (const [freq, q, g] of [[750, 8, 1], [1200, 10, 0.6]] as [number, number, number][]) {
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = q;
        const bg = ctx.createGain(); bg.gain.value = g * 3;
        osc.connect(bp); bp.connect(bg); bg.connect(merge);
      }
      src = merge;
    }
    const attack = voice.family === "bowed" ? 0.07 : voice.family === "reed" ? 0.04 : 0.06;
    const peak = 0.5 * level * (legato ? 0.8 : 1);
    gain.gain.setValueAtTime(0, on);
    if (tech.has("tremolo")) {
      const step = 1 / TREMOLO_HZ;
      for (let t = on; t < off - 0.02; t += step) {
        gain.gain.setValueAtTime(peak * 0.25, t);
        gain.gain.linearRampToValueAtTime(peak, t + 0.01);
        gain.gain.linearRampToValueAtTime(peak * 0.4, Math.min(off, t + step - 0.004));
      }
    } else {
      gain.gain.linearRampToValueAtTime(peak, on + (legato ? 0.01 : attack));
      gain.gain.setValueAtTime(peak, Math.max(on + attack, off - 0.06));
    }
    gain.gain.linearRampToValueAtTime(0, off + 0.06);
    // bowed and sung notes carry a little natural vibrato; marked vibrato is wider
    const depth = tech.has("vibrato") ? VIBRATO_CENTS * 1.3 : voice.family === "reed" ? 0 : 8;
    if (depth) vibrato(osc.detune, depth);
    src.connect(gain);
    osc.start(on);
    osc.stop(off + 0.1);
  }

  stop() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    if (this.master) {
      try {
        // Fade rather than cut, so stopping mid-note doesn't pop.
        const now = this.ctx!.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setValueAtTime(this.master.gain.value, now);
        this.master.gain.linearRampToValueAtTime(0, now + 0.03);
        const dying = this.master;
        setTimeout(() => dying.disconnect(), 80);
      } catch {
        this.master.disconnect();
      }
      this.master = null;
    }
  }

  /** Release the audio device entirely. */
  dispose() {
    this.stop();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.cache.clear();
  }
}
