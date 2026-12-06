/* ─── RHYTHM ───
   basic-pitch returns note onsets in raw seconds. Sheet music needs musical
   time: a tempo, a beat grid, note values and bar lines. This module does that
   conversion, and nothing else — it is pure functions over numbers so it can be
   tested without a browser. */

/** Playing techniques the backend can detect and the editor can mark. */
export type Technique = "harmonic" | "hammer_on" | "pull_off" | "vibrato" | "tremolo";
export const TECHNIQUES: Technique[] = ["harmonic", "hammer_on", "pull_off", "vibrato", "tremolo"];

export interface ApiNote {
  start: number;
  end: number;
  pitch_midi: number;
  pitch: string;
  amplitude: number;
  /** 0-1, calibrated: at 0.85+ about 19 notes in 20 are right. Absent from older servers. */
  confidence?: number;
  techniques?: string[];
  /** Natural harmonics: the fret touched (12, 7, 5 or 4). */
  harmonic_fret?: number;
  /** Server-side id, and for a hammer-on / pull-off the id of the note it slurs from. */
  id?: number;
  legato_from?: number;
  tremolo_rate?: number;
  vibrato_rate?: number;
  vibrato_cents?: number;
  /** The player stopped the note before the next one (a rest follows). Absent from older servers. */
  damped?: boolean;
}

/** Below this a note is shown as "unsure" for the user to check. Notes at or above
    it were right 95-99% of the time on the test recordings. */
export const UNSURE_BELOW = 0.92;

/** Note values we are willing to write, longest first, measured in quarter beats. */
export type Glyph = "w" | "h." | "h" | "q." | "q" | "e." | "e" | "s";

export const NOTE_VALUES: { beats: number; glyph: Glyph }[] = [
  { beats: 4,    glyph: "w"  },
  { beats: 3,    glyph: "h." },
  { beats: 2,    glyph: "h"  },
  { beats: 1.5,  glyph: "q." },
  { beats: 1,    glyph: "q"  },
  { beats: 0.75, glyph: "e." },
  { beats: 0.5,  glyph: "e"  },
  { beats: 0.25, glyph: "s"  },
];

/* ─── TIME SIGNATURE ───
   All rhythm maths is in quarter-note beats. A time signature only changes how
   many of them make a bar (2/4 → 2, 3/4 → 3, 4/4 → 4, 6/8 → 3) and what the
   player counts: quarters, or eighths in 6/8. */
export interface Meter { num: number; den: number }
export const DEFAULT_METER: Meter = { num: 4, den: 4 };
export const METERS: Meter[] = [{ num: 4, den: 4 }, { num: 3, den: 4 }, { num: 2, den: 4 }, { num: 6, den: 8 }];

export const meterLabel = (m: Meter) => `${m.num}/${m.den}`;
export function parseMeter(text: unknown): Meter | null {
  const hit = typeof text === "string" ? METERS.find(m => meterLabel(m) === text) : undefined;
  return hit ? { ...hit } : null;
}
/** Quarter-note beats in one bar. */
export function barBeats(m: Meter = DEFAULT_METER) { return (m.num * 4) / m.den; }
/** What one counted beat (one metronome click) lasts, in quarter beats. */
export function pulseBeats(m: Meter = DEFAULT_METER) { return 4 / m.den; }
/** Rests and beaming group in dotted quarters in 6/8, otherwise by the bar. */
export const groupBeats = (m: Meter = DEFAULT_METER) => (m.den === 8 && m.num % 3 === 0 ? 1.5 : barBeats(m));
/** Clicks per bar: 4 in 4/4, 3 in 3/4, 6 in 6/8. */
export const pulsesPerBar = (m: Meter = DEFAULT_METER) => m.num;
/** Accented clicks: the downbeat, and beat 4 of 6/8. */
export const isStrongPulse = (m: Meter, i: number) => i === 0 || (m.num === 6 && i === 3);
/** The metronome marking for a quarter-note tempo: ♩ = 90, or ♪ = 180 in 6/8. */
export function pulseBpm(quarterBpm: number, m: Meter = DEFAULT_METER) { return quarterBpm / pulseBeats(m); }
export function quarterBpm(pulse: number, m: Meter = DEFAULT_METER) { return pulse * pulseBeats(m); }

/** Kept for code that only ever means 4/4. */
export const BEATS_PER_MEASURE = 4;
export const GRID = 0.25;             // quantize to sixteenth notes
export const SLOTS_PER_MEASURE = BEATS_PER_MEASURE / GRID;

export interface Tempo {
  /** Quarter notes per minute, whatever the time signature. */
  bpm: number;
  /** Seconds at which beat 0 (the first downbeat) falls. */
  offset: number;
  /** 0-1; how tightly the onsets landed on the grid. 1 when the player set it. */
  confidence: number;
  /** Time signature; absent means 4/4. */
  meter?: Meter;
  /** The player chose the tempo (and played to a count-in or metronome). */
  fixed?: boolean;
}

export const meterOf = (t: Pick<Tempo, "meter">) => t.meter ?? DEFAULT_METER;

const DEFAULT_TEMPO: Tempo = { bpm: 120, offset: 0, confidence: 0 };

/** Onsets closer together than this are one musical event (a chord). */
const CHORD_WINDOW = 0.045;

export function distinctOnsets(times: number[]): number[] {
  const sorted = [...times].sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) {
    if (out.length === 0 || t - out[out.length - 1] > CHORD_WINDOW) out.push(t);
  }
  return out;
}

/* How far each onset sits from its nearest grid line, as a fraction of one
   grid cell (0 = dead on, 0.5 = maximally off). Normalizing by the cell is what
   stops the search from always preferring a faster grid, which would fit
   anything. */
function gridError(onsets: number[], bpm: number, offset: number) {
  const cell = (60 / bpm) * GRID;
  let sum = 0;
  for (const t of onsets) {
    const pos = (t - offset) / cell;
    const d = Math.abs(pos - Math.round(pos));
    sum += d * d;
  }
  return sum / onsets.length;
}

/** Best phase for a given tempo: shift the grid to sit under the onsets. */
function refineOffset(onsets: number[], bpm: number, offset: number) {
  const cell = (60 / bpm) * GRID;
  let sum = 0;
  for (const t of onsets) {
    const pos = (t - offset) / cell;
    sum += (pos - Math.round(pos)) * cell;
  }
  return offset + sum / onsets.length;
}

/* Grid error alone is not enough to pick a tempo. A steady stream of onsets
   fits *every* tempo whose sixteenth cell divides the gap evenly — 0.4167s
   apart fits 72 BPM (eighths), 144 BPM (quarters) AND 108 BPM (dotted
   eighths). Two more terms decide between them:

   1. Metre. Real music puts notes on beats and half-beats far more often than
      on odd sixteenths. The 108 BPM reading above makes every single note
      syncopated, which is why it loses even though it fits perfectly.
   2. A gentle prior around 110 BPM, which settles the genuine octave
      ambiguity (72 vs 144 are the same music written two ways). */
const TEMPO_CENTER = 110;
const PRIOR_WEIGHT = 0.03;
const SYNCOPATION_WEIGHT = 0.02;

/** Average metrical awkwardness of where the onsets land: 0 = all on beats. */
function metricalPenalty(onsets: number[], bpm: number, offset: number) {
  const cell = (60 / bpm) * GRID;
  let sum = 0;
  for (const t of onsets) {
    const slot = ((Math.round((t - offset) / cell) % 4) + 4) % 4;
    sum += slot === 0 ? 0 : slot === 2 ? 0.25 : 1;
  }
  return sum / onsets.length;
}

function objective(onsets: number[], bpm: number, offset: number) {
  const prior = Math.log(bpm / TEMPO_CENTER);
  return gridError(onsets, bpm, offset)
    + PRIOR_WEIGHT * prior * prior
    + SYNCOPATION_WEIGHT * metricalPenalty(onsets, bpm, offset);
}

export interface TempoOptions {
  /** A tempo from another source (an audio beat tracker): the search only
      considers it, half it and double it, so it can't pick an odd multiple. */
  hint?: number;
  /** Internal: search only around this tempo (and half / double it). */
  only?: number;
}

export function estimateTempo(noteStarts: number[], opts: TempoOptions = {}): Tempo {
  if (opts.hint) {
    // The audio beat tracker only breaks ties: its tempo is used when the notes
    // fit it about as well as the best tempo the notes suggest on their own.
    const free = estimateTempo(noteStarts);
    const hinted = estimateTempo(noteStarts, { ...opts, hint: undefined, only: opts.hint });
    return hinted.confidence >= free.confidence - 0.05 ? hinted : free;
  }
  const onsets = distinctOnsets(noteStarts);
  if (onsets.length < 3) {
    return { ...DEFAULT_TEMPO, offset: onsets[0] ?? 0 };
  }

  let best = { bpm: DEFAULT_TEMPO.bpm, offset: onsets[0], score: Infinity };

  // Coarse sweep across every plausible tempo, then a fine pass around the winner.
  const near = (bpm: number) => !opts.only || [0.5, 1, 2].some(k => Math.abs(bpm / (opts.only! * k) - 1) <= 0.04);
  for (let bpm = 50; bpm <= 200; bpm += 0.5) {
    if (!near(bpm)) continue;
    let offset = onsets[0];
    offset = refineOffset(onsets, bpm, offset);
    const score = objective(onsets, bpm, offset);
    if (score < best.score) best = { bpm, offset, score };
  }

  for (let bpm = best.bpm - 0.5; bpm <= best.bpm + 0.5; bpm += 0.05) {
    if (bpm < 40) continue;
    const offset = refineOffset(onsets, bpm, onsets[0]);
    const score = objective(onsets, bpm, offset);
    if (score < best.score) best = { bpm, offset, score };
  }

  // Report fit quality on the grid alone, without the tempo prior mixed in.
  // Damped by how many onsets backed the estimate: a search this free can fit
  // four stray notes perfectly, and that deserves no confidence at all.
  const err = gridError(onsets, best.bpm, best.offset);
  const fit = Math.max(0, Math.min(1, 1 - err / 0.08));
  const support = Math.min(1, Math.max(0, (onsets.length - 2) / 10));
  return {
    bpm: Math.round(best.bpm * 10) / 10,
    offset: best.offset,
    confidence: fit * support,
  };
}

/* ─── WHEN THE PLAYER SET THE TEMPO ───
   With a chosen tempo the bar lines are known; only where beat 1 falls may need
   finding. After a count-in that's known too: the first downbeat is the end of
   the count-in. Without one, the grid's phase is fitted to the notes and beat 1
   is put on the first note. */
export function fixedTempo(noteStarts: number[], bpm: number, meter: Meter, downbeat?: number): Tempo {
  const onsets = distinctOnsets(noteStarts);
  let offset = downbeat ?? onsets[0] ?? 0;
  if (downbeat !== undefined && onsets.length >= 4) {
    // Players sit a little ahead of or behind the click, and speakers, the mic
    // and especially Bluetooth headphones add a steady delay. Let the grid
    // follow the notes by up to 0.3 of a beat, preferring the reading that puts
    // notes on beats (and, all else equal, the one closest to the count-in).
    const beat = 60 / bpm;
    let best = { score: Infinity, off: downbeat };
    for (let k = -0.3; k <= 0.3001; k += 0.005) {
      const off = downbeat + k * beat;
      const score = gridError(onsets, bpm, off) + SYNCOPATION_WEIGHT * 2 * metricalPenalty(onsets, bpm, off) + 0.004 * Math.abs(k) / 0.3;
      if (score < best.score) best = { score, off };
    }
    offset = refineOffset(onsets, bpm, best.off);
    if (Math.abs(offset - downbeat) > 0.32 * beat) offset = best.off;
  } else if (downbeat === undefined && onsets.length) {
    // fit the sixteenth grid's phase, then put beat 1 on the beat nearest the first note
    const fitted = refineOffset(onsets, bpm, onsets[0]);
    const beat = 60 / bpm;
    offset = fitted + Math.round((onsets[0] - fitted) / beat) * beat;
  }
  // music that started before the given beat 1 (a metronome switched on mid-take):
  // move beat 1 back whole bars so nothing falls before the first bar
  const barSec = barBeats(meter) * 60 / bpm;
  while (onsets.length && offset > onsets[0] + 0.12 * 60 / bpm) offset -= barSec;
  const err = onsets.length ? gridError(onsets, bpm, offset) : 0;
  return { bpm, offset, confidence: Math.max(0.6, 1 - err / 0.08), meter, fixed: true };
}

/** Drop whole bars of silence before the first note (e.g. a slow start after
    the count-in), so the score begins where the music does. */
export function skipEmptyBars(noteStarts: number[], tempo: Tempo): Tempo {
  if (!noteStarts.length) return tempo;
  const first = Math.min(...noteStarts);
  const bar = barBeats(meterOf(tempo)) * 60 / tempo.bpm;
  // a note played a little early for beat 1 still counts as beat 1
  const bars = Math.floor((first - tempo.offset + 0.12 * 60 / tempo.bpm) / bar);
  return bars > 0 ? { ...tempo, offset: tempo.offset + bars * bar } : tempo;
}

/* ─── TIME SIGNATURE FROM THE NOTES ───
   Strong beats get the longer, louder and lower notes. For each candidate bar
   length, every way of putting beat 1 is tried; a bar length that makes some
   beat clearly stronger than the others wins. Only 3/4 vs 4/4 is decided here —
   2/4 reads the same as 4/4, and 6/8 needs triplet timing this grid can't see.
   Returns the meter and where beat 1 falls (in beats from tempo.offset). */
export function detectMeter(notes: { start: number; end: number; midi: number; amplitude?: number }[], tempo: Tempo): { meter: Meter; shift: number; confidence: number } {
  const beatLen = 60 / tempo.bpm;
  const weights = new Map<number, number>();
  const lowest = notes.length ? Math.min(...notes.map(n => n.midi)) : 0;
  for (const n of notes) {
    const pos = (n.start - tempo.offset) / beatLen;
    const b = Math.round(pos);
    if (Math.abs(pos - b) > 0.2 || b < 0) continue;          // only notes on a beat
    const len = Math.min(4, Math.max(0.25, (n.end - n.start) / beatLen));
    const bass = n.midi - lowest < 7 ? 1.5 : 1;
    weights.set(b, (weights.get(b) ?? 0) + len * (n.amplitude ?? 0.7) * bass);
  }
  const beats = [...weights.keys()];
  if (beats.length < 6) return { meter: DEFAULT_METER, shift: 0, confidence: 0 };
  const total = Math.max(...beats) + 1;
  const contrast = (L: number) => {
    let best = { c: -Infinity, p: 0 };
    for (let p = 0; p < L; p++) {
      let on = 0, onN = 0, off = 0, offN = 0;
      for (let b = 0; b < total; b++) {
        const w = weights.get(b) ?? 0;
        if ((b - p) % L === 0) { on += w; onN++; } else { off += w; offN++; }
      }
      const c = on / Math.max(1, onN) - off / Math.max(1, offN);
      if (c > best.c) best = { c, p };
    }
    return best;
  };
  const three = contrast(3), four = contrast(4);
  const scale = Math.max(1e-6, [...weights.values()].reduce((a, b) => a + b, 0) / beats.length);
  // 4/4 is far more common: 3/4 has to be clearly better
  if (three.c > four.c * 1.35 + 0.1 * scale) {
    return { meter: { num: 3, den: 4 }, shift: three.p, confidence: Math.min(1, (three.c - four.c) / scale) };
  }
  return { meter: DEFAULT_METER, shift: four.p, confidence: Math.min(1, Math.max(0, (four.c - three.c) / scale)) };
}

/** Snap a duration in beats to the nearest writable note value. */
export function nearestNoteValue(beats: number) {
  let best = NOTE_VALUES[NOTE_VALUES.length - 1];
  let bestDiff = Infinity;
  for (const value of NOTE_VALUES) {
    const diff = Math.abs(Math.log(Math.max(beats, 1e-6) / value.beats));
    if (diff < bestDiff) { bestDiff = diff; best = value; }
  }
  return best;
}

export interface ScoreEvent {
  kind: "note" | "rest";
  id: number;
  measure: number;
  /** Offset within the measure, in quarter beats (0 - 4). */
  beat: number;
  beats: number;
  glyph: Glyph;
  midi: number;
  pitch: string;
  /** Original seconds, kept for playback and for re-saving. */
  start: number;
  end: number;
  /** How sure the transcriber was (1 once the user has touched the note). */
  confidence: number;
  /** 0-1 loudness the note was played at. */
  amplitude: number;
  techniques: Technique[];
  harmonicFret?: number;
  /** String the user chose for this note in TAB (0 = high e). Unset = automatic. */
  string?: number;
  /** Event id of the note a hammer-on / pull-off slurs from, when known. */
  legatoFrom?: number;
  /** From the server: the player stopped this note (a rest follows). Kept so a
      rebuild (playability fixes, edits) writes the same lengths. */
  damped?: boolean;
  /** Beats the note keeps sounding past its bar line, written as tied notes
      in the following bar(s). `beats` is the part inside its own bar. */
  tie?: number;
}

/** A note's whole written length, including what's tied into later bars. */
export const totalBeats = (e: { beats: number; tie?: number }) => e.beats + (e.tie ?? 0);

export function cleanTechniques(list: string[] | undefined): Technique[] {
  return (list ?? []).filter((t): t is Technique => (TECHNIQUES as string[]).includes(t));
}

/** The longest note value no longer than `room` beats (the value itself if it fits). */
export function fitInBar(value: { beats: number; glyph: Glyph }, room: number) {
  if (value.beats <= room + 1e-9) return value;
  return NOTE_VALUES.find(v => v.beats <= room + 1e-9) ?? NOTE_VALUES[NOTE_VALUES.length - 1];
}

function snap(beats: number) {
  return Math.round(beats / GRID) * GRID;
}

/** Turn raw note events into quantized, measure-positioned score events. */
export function quantizeNotes(apiNotes: ApiNote[], tempo: Tempo): ScoreEvent[] {
  if (apiNotes.length === 0) return [];
  const beatsPerSecond = tempo.bpm / 60;
  const bar = barBeats(meterOf(tempo));
  const sorted = [...apiNotes].sort((a, b) => a.start - b.start || a.pitch_midi - b.pitch_midi);

  const events: ScoreEvent[] = [];
  let id = 0;

  // Each note's onset on the grid, and the next later onset (for filling, below).
  const onsets = sorted.map(n => Math.max(0, snap((n.start - tempo.offset) * beatsPerSecond)));
  const distinct = [...new Set(onsets.map(o => Math.round(o / GRID)))].sort((a, b) => a - b).map(k => k * GRID);
  const nextOnset = (o: number) => distinct.find(d => d > o + 1e-6);
  // A note left to ring is written up to the next one, as copyists do: the tail of
  // a pick fades (on a noisy mic, into the noise) before the next note, but the
  // player meant it to last until then. A note the player damped is followed by a
  // rest. Only gaps up to a beat (a dotted quarter in 6/8) are filled. Without the
  // server's damped flag, a note sounding under 72% of the gap counts as damped
  // (Dec 2026 bench: filled notes sound ≥ 0.89 of the gap in 90% of cases, notes
  // before a rest ≤ 0.67 on clean takes).
  const fillLimit = meterOf(tempo).den === 8 ? 3 : 2;
  const FILL_MIN_SHARE = 0.72;

  for (const [k, n] of sorted.entries()) {
    const startBeats = onsets[k];
    const next = nextOnset(startBeats);
    const sounding = Math.max(n.end - n.start, 1e-3) * beatsPerSecond;
    const gap = next === undefined ? Infinity : next - startBeats;
    // the server hears whether the note was damped; older servers don't say, so
    // fall back on how much of the gap the note sounded for
    const fill = typeof n.damped === "boolean" ? !n.damped : sounding >= FILL_MIN_SHARE * gap;
    // A bass note ringing under higher notes (all a fifth or more above it) is its
    // own voice and keeps its length; otherwise a note lasts until the next one.
    // A real bass voice is held until the next bass note (within half a beat);
    // a low note of an arpeggio left to ring just fades somewhere in between and
    // is written as part of the line.
    const nextNotes = next === undefined ? [] : sorted.filter((_, j) => Math.abs(onsets[j] - next) < 1e-6);
    const nextLow = sorted.find((m, j) => onsets[j] > startBeats + 1e-6 && m.pitch_midi - n.pitch_midi < 7);
    const heldToNextLow = !nextLow || Math.abs(n.end - nextLow.start) * beatsPerSecond <= 0.5;
    const bassVoice = sounding > gap && nextNotes.length > 0 && nextNotes.every(m => m.pitch_midi - n.pitch_midi >= 7)
      && heldToNextLow;
    const rawDuration = gap <= fillLimit + 1e-6 && fill && !bassVoice ? gap : sounding;
    const measure = Math.floor(startBeats / bar + 1e-9);
    const beat = startBeats - measure * bar;
    // a note longer than what's left of its bar is tied over the bar line
    const full = nearestNoteValue(rawDuration);
    const value = fitInBar(full, bar - beat);
    const tie = full.beats - value.beats > 1e-6 ? Math.min(full.beats - value.beats, 2 * bar) : 0;

    events.push({
      kind: "note",
      id: id++,
      measure,
      beat,
      beats: value.beats,
      glyph: value.glyph,
      ...(tie ? { tie } : {}),
      midi: Math.round(n.pitch_midi),
      pitch: n.pitch,
      start: n.start,
      end: n.end,
      confidence: n.confidence ?? 1,
      amplitude: n.amplitude ?? 0.7,
      techniques: cleanTechniques(n.techniques),
      ...(n.harmonic_fret ? { harmonicFret: n.harmonic_fret } : {}),
      ...(typeof n.damped === "boolean" ? { damped: n.damped } : {}),
    });
  }

  // a slur names its source by the server's id; translate that to our event id
  const byServerId = new Map<number, number>();
  sorted.forEach((n, i) => { if (typeof n.id === "number") byServerId.set(n.id, events[i].id); });
  sorted.forEach((n, i) => {
    const from = typeof n.legato_from === "number" ? byServerId.get(n.legato_from) : undefined;
    if (from !== undefined && events[i].techniques.some(t => t === "hammer_on" || t === "pull_off")) events[i].legatoFrom = from;
  });

  return events;
}

/* ─── RESTS ───
   A measure holding one note on beat 1 should not look like a measure of
   silence with a stray notehead. Anywhere nothing sounds for an eighth note or
   longer, write the rest a copyist would. */
export function addRests(events: ScoreEvent[], measureCount: number, bar = BEATS_PER_MEASURE, group = bar): ScoreEvent[] {
  const rests: ScoreEvent[] = [];
  let id = 100000;
  const SLOTS_PER_MEASURE = Math.round(bar / GRID);

  for (let m = 0; m < measureCount; m++) {
    const slots = new Array<boolean>(SLOTS_PER_MEASURE).fill(false);
    for (const e of events) {
      if (e.kind !== "note") continue;
      // where the note (and anything tied on from it) sounds, in slots from this bar's start
      const startSlot = Math.round(((e.measure - m) * bar + e.beat) / GRID);
      const endSlot = startSlot + Math.round(totalBeats(e) / GRID);
      for (let i = Math.max(0, startSlot); i < Math.min(SLOTS_PER_MEASURE, endSlot); i++) slots[i] = true;
    }

    // an empty bar gets one whole-bar rest, in any time signature
    if (!slots.some(Boolean)) {
      rests.push({
        kind: "rest", id: id++, measure: m, beat: 0, beats: bar, glyph: "w", midi: 0, pitch: "",
        start: 0, end: 0, confidence: 1, amplitude: 0, techniques: [],
      });
      continue;
    }

    let i = 0;
    while (i < SLOTS_PER_MEASURE) {
      if (slots[i]) { i++; continue; }
      let end = i;
      while (end < SLOTS_PER_MEASURE && !slots[end]) end++;
      let cursor = i;

      // Fill the silent run with the longest rests that fit and stay aligned.
      while (cursor < end) {
        const remaining = (end - cursor) * GRID;
        const value = NOTE_VALUES.find(v => {
          if (v.beats > remaining) return false;
          const beatPos = cursor * GRID;
          // A rest may not straddle a boundary coarser than its own value,
          // nor (in 6/8) the middle of the bar.
          if (Math.floor(beatPos / group + 1e-9) !== Math.floor((beatPos + v.beats) / group - 1e-9)) return false;
          return Math.abs((beatPos / v.beats) - Math.round(beatPos / v.beats)) < 1e-6
            || (group !== bar && Math.abs(beatPos / group - Math.round(beatPos / group)) < 1e-6);
        });
        if (!value) break;
        if (value.beats >= 0.5) {
          rests.push({
            kind: "rest", id: id++, measure: m, beat: cursor * GRID,
            beats: value.beats, glyph: value.glyph, midi: 0, pitch: "",
            start: 0, end: 0, confidence: 1, amplitude: 0, techniques: [],
          });
        }
        cursor += Math.round(value.beats / GRID);
      }
      i = end;
    }
  }

  return [...events, ...rests];
}

export function measureCountOf(events: ScoreEvent[], bar = BEATS_PER_MEASURE) {
  // a note tied over the bar line needs the next bar to exist
  return events.length === 0 ? 1 : Math.max(...events.map(e =>
    e.measure + (e.tie ? Math.ceil((e.beat + totalBeats(e)) / bar - 1e-9) - 1 : 0))) + 1;
}
