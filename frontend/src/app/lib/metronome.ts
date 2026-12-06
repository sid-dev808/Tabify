/* ─── TEMPO, COUNT-IN AND METRONOME ───
   The player can choose the tempo and time signature before recording, get a
   count-in (on screen, and as clicks if they like) and keep a metronome going
   while they play. Knowing the beat grid in advance is the single biggest gain
   in rhythm accuracy: the notation no longer has to guess the tempo, and after
   a count-in it knows exactly where beat 1 is.

   Clicks are scheduled on the recorder's own AudioContext, so the time of
   every click is known on the recording's clock to the sample. That lets the
   server skip the count-in, and lets stray clicks the mic picked up (when the
   player isn't on headphones) be removed from the transcription. */

import { pulseBeats, pulsesPerBar, isStrongPulse, type Meter } from "./rhythm";

export type MetronomeMode = "off" | "visual" | "sound";

/** What the player chose on the setup screen. */
export interface TempoSetup {
  /** The tempo as the player counts it (♩ = …, or ♪ = … in 6/8). null = detect. */
  bpm: number | null;
  /** null = detect. */
  meter: Meter | null;
  /** Bars of count-in before playing. */
  countIn: 0 | 1 | 2;
  countInSound: boolean;
  metronome: MetronomeMode;
}

export const DEFAULT_SETUP: TempoSetup = { bpm: null, meter: null, countIn: 1, countInSound: true, metronome: "off" };

/** The classic metronome markings (Maelzel), 40 – 208. */
export const TEMPO_MARKS: number[] = (() => {
  const out: number[] = [];
  for (let t = 40; t < 60; t += 2) out.push(t);
  for (let t = 60; t < 72; t += 3) out.push(t);
  for (let t = 72; t < 120; t += 4) out.push(t);
  for (let t = 120; t < 144; t += 6) out.push(t);
  for (let t = 144; t <= 208; t += 8) out.push(t);
  return out;
})();

/** Common Italian names, to help someone who knows "andante" but not 76. */
export function tempoName(bpm: number) {
  if (bpm < 60) return "Largo";
  if (bpm < 66) return "Larghetto";
  if (bpm < 76) return "Adagio";
  if (bpm < 108) return "Andante";
  if (bpm < 120) return "Moderato";
  if (bpm < 168) return "Allegro";
  return "Presto";
}

const SETUP_KEY = "tabify.tempoSetup";

/** The last setup, so the next take starts from it. Never trusts what it reads. */
export function loadSetup(): TempoSetup {
  try {
    const raw = JSON.parse(localStorage.getItem(SETUP_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return DEFAULT_SETUP;
    const bpm = typeof raw.bpm === "number" && raw.bpm >= 30 && raw.bpm <= 260 ? raw.bpm : null;
    const meter = raw.meter && [2, 3, 4, 6].includes(raw.meter.num) && [4, 8].includes(raw.meter.den)
      ? { num: raw.meter.num, den: raw.meter.den } : null;
    return {
      bpm, meter,
      countIn: raw.countIn === 0 || raw.countIn === 2 ? raw.countIn : 1,
      countInSound: raw.countInSound !== false,
      metronome: raw.metronome === "visual" || raw.metronome === "sound" ? raw.metronome : "off",
    };
  } catch {
    return DEFAULT_SETUP;
  }
}

export function saveSetup(setup: TempoSetup) {
  try { localStorage.setItem(SETUP_KEY, JSON.stringify(setup)); } catch { /* storage blocked: fine */ }
}

/** Tap tempo: the average of the last few gaps between taps, in BPM. */
export function tapTempo(taps: number[]): number | null {
  const recent = taps.slice(-6);
  if (recent.length < 3) return null;
  const gaps = recent.slice(1).map((t, i) => t - recent[i]).filter(g => g > 0.2 && g < 2);
  if (gaps.length < 2) return null;
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  return Math.max(30, Math.min(260, Math.round(60 / avg)));
}

/* ─── THE CLOCK ─── */

/** A click as it happened, on the AudioContext's clock. */
export interface ClickRecord { time: number; strong: boolean; countIn: boolean }

export interface BeatState {
  /** 0-based pulse in the bar (what the 1 2 3 4 display bolds). */
  pulse: number;
  /** Count-in pulses still to go (0 once playing). */
  countInLeft: number;
  /** Whole count-in finished. */
  playing: boolean;
}

/** Click sound: a short, bright, unpitched-sounding blip, well above most
    instruments' range so it's easy to tell apart from the music. */
function click(ctx: AudioContext, when: number, strong: boolean) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = strong ? 2000 : 1600;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(strong ? 0.5 : 0.32, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

/** Schedules a count-in and/or metronome on an AudioContext.
    Pulse i falls at origin + i × pulse length; the first `countInPulses` are
    the count-in. */
export class BeatClock {
  readonly origin: number;
  readonly pulseSec: number;
  readonly countInPulses: number;
  readonly meter: Meter;
  /** Count-in clicks audible. */
  countInSound: boolean;
  /** Metronome running after the count-in (on screen at least). */
  metronomeOn: boolean;
  /** Metronome clicks audible. */
  metronomeSound: boolean;
  /** Every click actually played, for removing them from the transcription. */
  readonly clicks: ClickRecord[] = [];
  private next = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private skippedCountIn: number | null = null;

  constructor(private ctx: AudioContext, opts: {
    /** Quarter-note BPM. */
    bpm: number; meter: Meter; countInBars: number; countInSound: boolean;
    metronome: MetronomeMode; startIn?: number;
  }) {
    this.meter = opts.meter;
    this.pulseSec = (60 / opts.bpm) * pulseBeats(opts.meter);
    this.countInPulses = opts.countInBars * pulsesPerBar(opts.meter);
    this.countInSound = opts.countInSound;
    this.metronomeOn = opts.metronome !== "off";
    this.metronomeSound = opts.metronome === "sound";
    this.origin = ctx.currentTime + (opts.startIn ?? 0.15);
  }

  start() {
    if (this.timer) return;
    // the classic look-ahead scheduler: a JS timer that books clicks slightly
    // ahead on the audio clock, so timing never depends on the JS timer itself
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private schedule() {
    const until = this.ctx.currentTime + 0.12;
    for (;;) {
      const t = this.origin + this.next * this.pulseSec;
      if (t > until) break;
      const i = this.next++;
      if (t < this.ctx.currentTime - 0.01) continue;      // fell behind (tab hidden): skip, don't burst
      const inCountIn = i < this.countInPulses && this.skippedCountIn === null;
      const strong = isStrongPulse(this.meter, ((i % this.meter.num) + this.meter.num) % this.meter.num);
      const audible = inCountIn ? this.countInSound : this.metronomeOn && this.metronomeSound;
      if (!audible) continue;
      click(this.ctx, t, strong);
      this.clicks.push({ time: t, strong, countIn: inCountIn });
    }
  }

  /** Where the count-in ends: beat 1 of the music, on the audio clock. */
  get downbeat() {
    return this.skippedCountIn ?? this.origin + this.countInPulses * this.pulseSec;
  }

  /** Stop counting in and start now (the bar starts at the next pulse). */
  skipCountIn() {
    if (this.state().playing) return;
    const now = this.ctx.currentTime;
    const nextPulse = Math.ceil((now - this.origin) / this.pulseSec);
    // beat 1 moves to the next bar line after now
    const bar = this.meter.num;
    this.skippedCountIn = this.origin + Math.ceil(nextPulse / bar) * bar * this.pulseSec;
  }

  state(now = this.ctx.currentTime): BeatState {
    const i = Math.floor((now - this.origin) / this.pulseSec + 1e-6);
    const playingFrom = Math.round((this.downbeat - this.origin) / this.pulseSec);
    const pulse = ((i % this.meter.num) + this.meter.num) % this.meter.num;
    const left = Math.max(0, playingFrom - i);
    return { pulse: i < 0 ? -1 : pulse, countInLeft: i < 0 ? playingFrom : left, playing: now >= this.downbeat - 1e-3 };
  }
}

/* ─── REMOVING CLICKS FROM A TRANSCRIPTION ───
   With speakers instead of headphones the mic hears the metronome. Its clicks
   are 1.6 and 2 kHz blips (MIDI ≈ 91 and 95) lasting a few hundredths of a
   second, at known times — so a very short, very high note that starts right
   on a click is the click, not the music. */
export function removeClicks<N extends { start: number; end: number; pitch_midi: number }>(notes: N[], clickTimes: number[]): N[] {
  if (!clickTimes.length) return notes;
  const sorted = [...clickTimes].sort((a, b) => a - b);
  const nearClick = (t: number) => {
    let lo = 0, hi = sorted.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < t - 0.1) lo = mid + 1; else hi = mid; }
    for (let k = lo; k < sorted.length && sorted[k] <= t + 0.04; k++) if (t - sorted[k] >= -0.04 && t - sorted[k] <= 0.1) return true;
    return false;
  };
  return notes.filter(n => !(n.pitch_midi >= 86 && n.end - n.start < 0.25 && nearClick(n.start)));
}
