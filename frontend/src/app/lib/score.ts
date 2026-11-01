/* ─── SCORE MODEL ───
   Takes the quantized events from rhythm.ts and places them on paper: which
   system, which measure, what x, what staff position. Pitch/staff maths and the
   instrument catalogue live here too. Everything is pure so the renderers, the
   editor and the saved-project viewer all agree on one representation. */

import {
  BEATS_PER_MEASURE, UNSURE_BELOW, addRests, cleanTechniques, estimateTempo, measureCountOf,
  quantizeNotes,
  type ApiNote, type Glyph, type ScoreEvent, type Technique, type Tempo,
} from "./rhythm";

export type { ApiNote, Glyph, ScoreEvent, Technique, Tempo } from "./rhythm";
export { BEATS_PER_MEASURE, TECHNIQUES, UNSURE_BELOW } from "./rhythm";

/* ─── PAGE GEOMETRY ─── */
export const MEASURES_PER_SYSTEM = 4;
export const CONTENT_X0 = 102;          // right of the clef and time signature
export const CONTENT_X1 = 678;
export const MEASURE_W = (CONTENT_X1 - CONTENT_X0) / MEASURES_PER_SYSTEM;
const MEASURE_PAD = 11;                 // keeps beat 1 off the bar line

export const FIRST_STAFF_Y = 78;
export const STAFF_SPACING = 122;
export const FIRST_TAB_Y = 90;
export const TAB_SPACING = 130;

export function staffTop(system: number) { return FIRST_STAFF_Y + system * STAFF_SPACING; }
export function tabTop(system: number)   { return FIRST_TAB_Y + system * TAB_SPACING; }
export function measureX(measureInSystem: number) { return CONTENT_X0 + measureInSystem * MEASURE_W; }

/* ─── PITCH ↔ STAFF POSITION ───
   Transcriptions span an arbitrary chromatic range. Accidentals are spelled
   with a sharp but share the line or space of their natural letter, the same
   as real engraving. */
const CHROMA = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const LETTER_STEP: Record<string, number> = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
const E4_DIATONIC = 4 * 7 + LETTER_STEP.E;

export function midiToPitchLabel(midi: number) {
  const m = Math.round(midi);
  return `${CHROMA[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

export function midiToStaffY(midi: number) {
  const m = Math.round(midi);
  const letter = CHROMA[((m % 12) + 12) % 12][0];
  const diatonic = (Math.floor(m / 12) - 1) * 7 + LETTER_STEP[letter];
  return Math.max(-42, Math.min(90, 48 - 6 * (diatonic - E4_DIATONIC)));
}

export function isSharp(midi: number) {
  return CHROMA[((Math.round(midi) % 12) + 12) % 12].includes("#");
}

/* ─── LAID-OUT EVENTS ─── */
export interface LaidOutEvent extends ScoreEvent {
  sys: number;
  x: number;
  y: number;
}

/** A crescendo or decrescendo hairpin. Anchored in seconds, like the notes, so it
    stays over the same music when the score is re-quantized or re-opened. */
export interface Hairpin {
  id: number;
  kind: "cresc" | "decresc";
  /** Start time of the first note under the hairpin. */
  start: number;
  /** Start time of the last note under it. */
  end: number;
  /** Found by the server rather than drawn by the user. */
  detected?: boolean;
}

/** Hairpins as the API returns them. */
export interface ApiHairpin { kind: "cresc" | "decresc"; start: number; end: number }

export function fromApiHairpins(list: ApiHairpin[] | undefined): Hairpin[] {
  return (list ?? []).map((h, i) => ({ id: i + 1, kind: h.kind, start: h.start, end: h.end, detected: true }));
}

export interface Score {
  events: LaidOutEvent[];
  tempo: Tempo;
  measures: number;
  systems: number;
  noteCount: number;
  hairpins: Hairpin[];
  /** How good the take was as a recording (fresh transcriptions only). */
  recording?: RecordingQuality;
}

export interface RecordingQuality {
  peak_db: number;
  snr_db: number;
  clipped_pct: number;
  advice: "clipping" | "quiet" | "noisy" | null;
}

export const EMPTY_SCORE: Score = {
  events: [], tempo: { bpm: 120, offset: 0, confidence: 0 },
  measures: 1, systems: 1, noteCount: 0, hairpins: [],
};

function place(event: ScoreEvent): LaidOutEvent {
  const sys = Math.floor(event.measure / MEASURES_PER_SYSTEM);
  const inSystem = event.measure % MEASURES_PER_SYSTEM;
  const usable = MEASURE_W - MEASURE_PAD * 2;

  // A rest covering the whole bar is centred in it, the way it is engraved,
  // rather than sitting on beat one like an ordinary event.
  const wholeBarRest = event.kind === "rest" && event.beats >= BEATS_PER_MEASURE;
  const x = wholeBarRest
    ? measureX(inSystem) + MEASURE_W / 2
    : measureX(inSystem) + MEASURE_PAD + (event.beat / BEATS_PER_MEASURE) * usable;

  return {
    ...event,
    sys,
    x,
    // Rests hang around the middle of the staff; notes use their real pitch.
    y: event.kind === "note" ? midiToStaffY(event.midi) : 18,
  };
}

/** Re-place events after an edit changed a pitch. */
export function layout(events: ScoreEvent[]): LaidOutEvent[] {
  return events.map(place);
}

function assemble(events: ScoreEvent[], tempo: Tempo, hairpins: Hairpin[] = []): Score {
  const measures = Math.max(measureCountOf(events),
    ...hairpins.map(h => timeToPosition(h.end, tempo).measure + 1));
  const withRests = addRests(events, measures);
  const laid = layout(withRests).sort((a, b) =>
    a.measure - b.measure || a.beat - b.beat || b.midi - a.midi);
  return {
    events: laid,
    tempo,
    measures,
    systems: Math.max(1, Math.ceil(measures / MEASURES_PER_SYSTEM)),
    noteCount: laid.filter(e => e.kind === "note").length,
    hairpins: [...hairpins].sort((a, b) => a.start - b.start),
  };
}

/** The full pipeline: raw backend notes to a placed, bar-lined score. */
export function buildScore(apiNotes: ApiNote[], hairpins: Hairpin[] = [], strings?: (number | undefined)[]): Score {
  if (apiNotes.length === 0) return EMPTY_SCORE;
  const tempo = estimateTempo(apiNotes.map(n => n.start));
  let events = quantizeNotes(apiNotes, tempo);
  if (strings) {
    // quantizeNotes sorts by time; carry each stored string choice across by its note
    const order = apiNotes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start || a.n.pitch_midi - b.n.pitch_midi);
    events = events.map((e, k) => {
      const st = strings[order[k].i];
      return typeof st === "number" ? { ...e, string: st } : e;
    });
  }
  return assemble(events, tempo, hairpins);
}

/* ─── STORAGE ───
   Saved projects keep notes compactly: s/e/m (start, end, MIDI) as before, plus
   optional c (confidence), a (amplitude), t (technique letters) and hf (harmonic
   fret). Older saves without them still load. */
export interface StoredNote {
  s: number;
  e: number;
  m: number;
  c?: number;
  a?: number;
  t?: string;
  hf?: number;
  /** String chosen by the user (0 = high e). */
  st?: number;
  /** For a hammer-on / pull-off: index (in this list) of the note it slurs from. */
  lf?: number;
}

export interface StoredHairpin { k: "<" | ">"; s: number; e: number; d?: 1 }

const TECH_CODE: Record<Technique, string> = {
  harmonic: "N", hammer_on: "H", pull_off: "P", vibrato: "V", tremolo: "T",
};
const CODE_TECH = Object.fromEntries(Object.entries(TECH_CODE).map(([k, v]) => [v, k])) as Record<string, Technique>;

/** Rebuild from the compact form saved in Firestore. */
export function buildScoreFromStoredNotes(stored: StoredNote[], hairpins: StoredHairpin[] = []): Score {
  return buildScore(stored.map((n, i) => ({
    id: i, ...(typeof n.lf === "number" ? { legato_from: n.lf } : {}),
    start: n.s, end: n.e, pitch_midi: n.m, pitch: midiToPitchLabel(n.m),
    amplitude: n.a ?? 0.7,
    confidence: n.c ?? 1,
    techniques: [...(n.t ?? "")].map(ch => CODE_TECH[ch]).filter(Boolean),
    ...(n.hf ? { harmonic_fret: n.hf } : {}),
  })), fromStoredHairpins(hairpins), stored.map(n => n.st));
}

/** Shrink back to the compact storage form — rests are derived, so they're dropped.
    Keys with no value are left out entirely: Firestore rejects `undefined`. */
export function toStoredNotes(events: LaidOutEvent[]): StoredNote[] {
  const notes = events.filter(e => e.kind === "note");
  const index = new Map(notes.map((e, i) => [e.id, i]));
  return notes
    .map(e => {
      const out: StoredNote = { s: e.start, e: e.end, m: e.midi };
      if (e.confidence < 1) out.c = Number(e.confidence.toFixed(2));
      if (e.amplitude !== undefined) out.a = Number(e.amplitude.toFixed(2));
      const t = (e.techniques ?? []).map(x => TECH_CODE[x]).join("");
      if (t) out.t = t;
      if (e.harmonicFret) out.hf = e.harmonicFret;
      if (typeof e.string === "number") out.st = e.string;
      if (typeof e.legatoFrom === "number" && index.has(e.legatoFrom)) out.lf = index.get(e.legatoFrom);
      return out;
    });
}

export function toStoredHairpins(hairpins: Hairpin[]): StoredHairpin[] {
  return hairpins.map(h => {
    const out: StoredHairpin = {
      k: h.kind === "cresc" ? "<" : ">",
      s: Number(h.start.toFixed(3)),
      e: Number(h.end.toFixed(3)),
    };
    if (h.detected) out.d = 1;
    return out;
  });
}

export function fromStoredHairpins(stored: StoredHairpin[] | undefined): Hairpin[] {
  return (stored ?? []).map((h, i) => ({
    id: i + 1, kind: h.k === "<" ? "cresc" : "decresc", start: h.s, end: h.e,
    ...(h.d ? { detected: true } : {}),
  }));
}

/** Move one note by semitones and re-place it. An edited note counts as checked. */
export function transposeEvent(event: LaidOutEvent, semitones: number): LaidOutEvent {
  if (event.kind !== "note") return event;
  const midi = Math.max(21, Math.min(108, Math.round(event.midi) + semitones));
  const moved: LaidOutEvent = { ...event, midi, pitch: midiToPitchLabel(midi), y: midiToStaffY(midi), confidence: 1 };
  // a chosen string stays chosen while the note still fits on it (so ↑/↓ moves along the string)
  if (typeof moved.string === "number") {
    const fret = midi - STANDARD_TUNING[moved.string].midi;
    if (fret < 0 || fret > MAX_FRET) delete moved.string;
  }
  if (moved.techniques.includes("harmonic")) moved.harmonicFret = naturalHarmonicFor(midi)?.fret;
  return moved;
}

/** Rebuild a score after the editor changed notes, so rests and bars stay right. */
export function rebuildAfterEdit(events: LaidOutEvent[], tempo: Tempo, hairpins: Hairpin[] = []): Score {
  const notes = events.filter(e => e.kind === "note")
    .map(({ sys: _s, x: _x, y: _y, ...rest }) => rest as ScoreEvent);
  return assemble(notes, tempo, hairpins);
}

export function isUnsure(event: ScoreEvent) {
  return event.kind === "note" && event.confidence < UNSURE_BELOW;
}

/* ─── TECHNIQUES ─── */
export const TECHNIQUE_INFO: Record<Technique, { label: string; short: string; key: string }> = {
  harmonic:  { label: "Harmonic",  short: "harm.", key: "N" },
  hammer_on: { label: "Hammer-on", short: "H",     key: "H" },
  pull_off:  { label: "Pull-off",  short: "P",     key: "P" },
  vibrato:   { label: "Vibrato",   short: "~",     key: "V" },
  tremolo:   { label: "Tremolo",   short: "trem.", key: "T" },
};

/** Natural harmonics: sounding interval above the open string → fret touched. */
const HARMONIC_NODES: [number, number][] = [[12, 12], [19, 7], [24, 5], [28, 4]];

/** Where a pitch can be played as a natural harmonic on a standard-tuned guitar,
    preferring the 12th fret, then 7th, 5th, 4th. */
export function naturalHarmonicFor(midi: number): { string: number; fret: number } | null {
  for (const [interval, fret] of HARMONIC_NODES) {
    const si = STANDARD_TUNING.findIndex(s => s.midi + interval === Math.round(midi));
    if (si >= 0) return { string: si, fret };
  }
  return null;
}

/** Turn a technique on or off for one note. A note is a hammer-on or a pull-off,
    never both; toggling either one counts as the user checking the note. */
export function toggleTechnique(event: LaidOutEvent, technique: Technique): LaidOutEvent {
  if (event.kind !== "note") return event;
  const has = event.techniques.includes(technique);
  let techniques = has
    ? event.techniques.filter(t => t !== technique)
    : [...event.techniques, technique];
  if (!has && technique === "hammer_on") techniques = techniques.filter(t => t !== "pull_off");
  if (!has && technique === "pull_off") techniques = techniques.filter(t => t !== "hammer_on");
  const next: LaidOutEvent = { ...event, techniques, confidence: 1 };
  if (technique === "hammer_on" || technique === "pull_off") delete next.legatoFrom;
  if (technique === "harmonic") {
    if (has) delete next.harmonicFret;
    else {
      const spot = naturalHarmonicFor(event.midi);
      if (spot) next.harmonicFret = spot.fret; else delete next.harmonicFret;
    }
  }
  return next;
}

/** For a hammer-on or pull-off: the note it slurs from — the latest earlier note. */
export function legatoSource(events: LaidOutEvent[], event: LaidOutEvent): LaidOutEvent | null {
  // the server says which note it heard the slur from; only guess when it didn't
  if (typeof event.legatoFrom === "number") {
    const named = events.find(e => e.id === event.legatoFrom && e.kind === "note");
    if (named) return named;
  }
  let best: LaidOutEvent | null = null;
  for (const e of events) {
    if (e.kind !== "note" || e.id === event.id || e.start >= event.start - 0.01) continue;
    if (!best || e.start > best.start || (e.start === best.start && Math.abs(e.midi - event.midi) < Math.abs(best.midi - event.midi))) best = e;
  }
  return best;
}

/* ─── TIME ↔ PAGE ─── */
export function timeToPosition(t: number, tempo: Tempo) {
  const beats = Math.max(0, (t - tempo.offset) * (tempo.bpm / 60));
  const measure = Math.floor(beats / BEATS_PER_MEASURE);
  return { measure, beat: beats - measure * BEATS_PER_MEASURE };
}

/** x on the page for a position in seconds, plus which system it lands on. */
export function timeToX(t: number, tempo: Tempo) {
  const { measure, beat } = timeToPosition(t, tempo);
  const usable = MEASURE_W - MEASURE_PAD * 2;
  return {
    sys: Math.floor(measure / MEASURES_PER_SYSTEM),
    x: measureX(measure % MEASURES_PER_SYSTEM) + MEASURE_PAD + (Math.min(beat, BEATS_PER_MEASURE) / BEATS_PER_MEASURE) * usable,
  };
}

/** The notes a hairpin covers: every note starting between its first and last note. */
export function hairpinNotes(h: Hairpin, events: LaidOutEvent[]) {
  return events.filter(e => e.kind === "note" && e.start >= h.start - 0.02 && e.start <= h.end + 0.02);
}

/** A hairpin drawn as one wedge per system it crosses, from the first note it
    covers to the last — anchored to the noteheads, not to raw time, so it starts
    and ends exactly on the notes the user picked. `from`/`to` are 0-1 of the full
    wedge's opening, so a hairpin broken across a line keeps growing. */
export function hairpinSegments(h: Hairpin, score: Score) {
  const covered = hairpinNotes(h, score.events);
  let a: { sys: number; x: number }, b: { sys: number; x: number };
  if (covered.length) {
    const first = covered.reduce((p, c) => (c.sys < p.sys || (c.sys === p.sys && c.x < p.x) ? c : p));
    const last = covered.reduce((p, c) => (c.sys > p.sys || (c.sys === p.sys && c.x > p.x) ? c : p));
    a = { sys: first.sys, x: first.x - 6 };
    b = { sys: last.sys, x: last.x + 8 };
  } else {
    a = timeToX(h.start, score.tempo);
    b = timeToX(Math.max(h.end, h.start + 0.05), score.tempo);
  }
  const segments: { sys: number; x0: number; x1: number; from: number; to: number }[] = [];
  const total = Math.max(1e-6, (b.sys - a.sys) * (CONTENT_X1 - CONTENT_X0) + (b.x - a.x));
  let done = 0;
  for (let sys = a.sys; sys <= b.sys; sys++) {
    const x0 = sys === a.sys ? a.x : CONTENT_X0;
    const x1 = sys === b.sys ? b.x : CONTENT_X1;
    const from = done / total;
    done += Math.max(0, x1 - x0);
    segments.push({ sys, x0, x1: Math.max(x1, x0 + 14), from, to: Math.min(1, done / total) });
  }
  return segments;
}

/** Distinct note start times, in order — the places a hairpin can begin or end. */
export function noteStarts(events: LaidOutEvent[]) {
  const out: number[] = [];
  for (const t of events.filter(e => e.kind === "note").map(e => e.start).sort((x, y) => x - y)) {
    if (!out.length || t - out[out.length - 1] > 0.03) out.push(t);
  }
  return out;
}

/** Move one end of a hairpin to the previous (-1) or next (+1) note. */
export function nudgeHairpin(h: Hairpin, events: LaidOutEvent[], which: "start" | "end", dir: -1 | 1): Hairpin {
  const starts = noteStarts(events);
  const here = which === "start" ? h.start : h.end;
  let i = starts.findIndex(t => Math.abs(t - here) <= 0.03);
  if (i < 0) i = Math.max(0, starts.findIndex(t => t > here) - (dir > 0 ? 1 : 0));
  const j = Math.max(0, Math.min(starts.length - 1, i + dir));
  const t = starts[j];
  if (which === "start" && t <= h.end) return { ...h, start: t, detected: false };
  if (which === "end" && t >= h.start) return { ...h, end: t, detected: false };
  return h;
}

/* ─── ADDING, LENGTHENING AND MOVING NOTES ─── */
const NOTE_FILL = 0.96;                   // a written length sounds a touch shorter

export function beatsToSeconds(beats: number, tempo: Tempo) { return (beats * 60) / tempo.bpm; }

/** Seconds for a page position: which system and measure an x falls in, and the beat. */
export function xToTime(sys: number, x: number, tempo: Tempo, grid = 0.5) {
  const m = Math.max(0, Math.min(MEASURES_PER_SYSTEM - 1, Math.floor((x - CONTENT_X0) / MEASURE_W)));
  const usable = MEASURE_W - MEASURE_PAD * 2;
  const raw = ((x - measureX(m) - MEASURE_PAD) / usable) * BEATS_PER_MEASURE;
  const beat = Math.max(0, Math.min(BEATS_PER_MEASURE - grid, Math.round(raw / grid) * grid));
  const totalBeats = (sys * MEASURES_PER_SYSTEM + m) * BEATS_PER_MEASURE + beat;
  return tempo.offset + beatsToSeconds(totalBeats, tempo);
}

/** The natural (unsharpened) pitch of a staff position, y measured from the staff top. */
export function staffYToMidi(yFromTop: number) {
  const steps = Math.round((48 - yFromTop) / 6);
  const diatonic = E4_DIATONIC + steps;
  const octave = Math.floor(diatonic / 7);
  const letter = ["C", "D", "E", "F", "G", "A", "B"][((diatonic % 7) + 7) % 7];
  return (octave + 1) * 12 + CHROMA.indexOf(letter);
}

let nextAddedId = 500000;

/** A new note the user placed. It counts as checked (confidence 1). */
export function makeNote(start: number, midi: number, beats: number, tempo: Tempo, string?: number): ScoreEvent {
  const m = Math.max(21, Math.min(108, Math.round(midi)));
  return {
    kind: "note", id: nextAddedId++, measure: 0, beat: 0, beats, glyph: "q",
    midi: m, pitch: midiToPitchLabel(m), start, end: start + beatsToSeconds(beats, tempo) * NOTE_FILL,
    confidence: 1, amplitude: 0.7, techniques: [], ...(typeof string === "number" ? { string } : {}),
  };
}

/** Add a note and lay the score out again. Events are re-quantized from seconds. */
export function addNote(score: Score, note: ScoreEvent): Score {
  const notes = score.events.filter(e => e.kind === "note").map(({ sys: _s, x: _x, y: _y, ...rest }) => rest as ScoreEvent);
  return requantize([...notes, note], score.tempo, score.hairpins);
}

/** Give a note a written length in beats (0.25 = sixteenth … 4 = whole). */
export function setNoteLength(event: LaidOutEvent, beats: number, tempo: Tempo): LaidOutEvent {
  return { ...event, end: event.start + beatsToSeconds(beats, tempo) * NOTE_FILL, confidence: 1 };
}

/** Move a note earlier (-1) or later (+1) by a sixteenth, keeping its length. */
export function shiftNote(event: LaidOutEvent, dir: -1 | 1, tempo: Tempo): LaidOutEvent {
  const step = beatsToSeconds(0.25, tempo) * dir;
  const start = Math.max(tempo.offset, event.start + step);
  return { ...event, start, end: event.end + (start - event.start), confidence: 1 };
}

/** Rebuild from seconds: notes the user moved or added land on the right beat. */
function requantize(notes: ScoreEvent[], tempo: Tempo, hairpins: Hairpin[]): Score {
  const api = notes.map(n => ({
    start: n.start, end: n.end, pitch_midi: n.midi, pitch: n.pitch, amplitude: n.amplitude,
    confidence: n.confidence, techniques: n.techniques, ...(n.harmonicFret ? { harmonic_fret: n.harmonicFret } : {}),
  }));
  const ids = notes.map(n => n.id);
  const strings = notes.map(n => n.string);
  const slurs = notes.map(n => n.legatoFrom);
  const order = api.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start || a.n.pitch_midi - b.n.pitch_midi);
  const events = quantizeNotes(api, tempo).map((e, k) => {
    const src = order[k].i;
    return {
      ...e, id: ids[src],
      ...(typeof strings[src] === "number" ? { string: strings[src] } : {}),
      ...(typeof slurs[src] === "number" ? { legatoFrom: slurs[src] } : {}),
    };
  });
  return assemble(events, tempo, hairpins);
}

/** Like rebuildAfterEdit, but re-derives beats from seconds — use after moving
    or lengthening notes. */
export function rebuildFromTimes(events: LaidOutEvent[], tempo: Tempo, hairpins: Hairpin[] = []): Score {
  const notes = events.filter(e => e.kind === "note").map(({ sys: _s, x: _x, y: _y, ...rest }) => rest as ScoreEvent);
  return requantize(notes, tempo, hairpins);
}

/* ─── DYNAMICS FOR PLAYBACK ───
   Hairpins move a running loudness level: a crescendo raises it across its span,
   a decrescendo lowers it, and the new level holds until the next hairpin. */
const BASE_LEVEL = 0.7;
export function dynamicLevelAt(t: number, hairpins: Hairpin[]) {
  let level = BASE_LEVEL;
  for (const h of [...hairpins].sort((a, b) => a.start - b.start)) {
    if (t < h.start) break;
    const target = h.kind === "cresc" ? Math.min(1, level + 0.3) : Math.max(0.3, level - 0.3);
    const span = Math.max(0.05, h.end - h.start);
    const frac = Math.min(1, (t - h.start) / span);
    level = level + (target - level) * frac;
  }
  return level;
}

/* ─── GUITAR TAB: STRING/FRET ASSIGNMENT ─── */
export const STANDARD_TUNING = [
  { name: "e", midi: 64 }, // string 1 (high E)
  { name: "B", midi: 59 },
  { name: "G", midi: 55 },
  { name: "D", midi: 50 },
  { name: "A", midi: 45 },
  { name: "E", midi: 40 }, // string 6 (low E)
];
const MAX_FRET = 22;

/* ─── TAB: WHERE EACH NOTE IS PLAYED ───
   Most pitches can be played in several places (E3 is the A string's 7th fret or
   the D string's 2nd). The whole piece is fingered at once by dynamic
   programming, choosing the positions that are easiest to play overall:
     · low frets over high ones,
     · small hand shifts between consecutive notes,
     · chords inside a four-fret stretch, one note per string,
     · a hammer-on / pull-off on the same string as the note it slurs from,
       within reach of the hand,
     · fretted notes over open strings — an open string is only chosen when the
       pitch can't be fretted or the alternative is a big stretch. Where a note
       could be an open string, the editor offers it instead of switching it.
   A string the user picked in the editor is always kept. */
export interface FretSpot {
  event: LaidOutEvent;
  string: number;
  fret: number;
  harmonic: boolean;
  /** An open string that plays this pitch, when the note was put somewhere else. */
  openOption: number | null;
}

/** Every (string, fret) that plays a pitch, lowest fret first. */
export function positionsFor(midi: number) {
  return STANDARD_TUNING
    .map((s, si) => ({ string: si, fret: Math.round(midi) - s.midi }))
    .filter(p => p.fret >= 0 && p.fret <= MAX_FRET)
    .sort((a, b) => a.fret - b.fret);
}

const COST = {
  open: 2.0,           // using an open string when the note could be fretted
  fret: 0.08,          // per fret up the neck
  highFret: 0.15,      // extra per fret above the 12th
  stretch: 3.0,        // per fret a chord spans beyond 4
  shift: 0.35,         // per fret the hand moves beyond 3
  bigShift: 1.0,       // a jump of more than 7 frets
  legatoOff: 100,      // hammer-on / pull-off not on the source's string
  legatoReach: 40,     // ...or more than 5 frets away from it
  cutsRinging: 0.8,    // a note on a string that is still ringing the previous note
};

interface Option { string: number; fret: number; harmonic: boolean; cost: number }
interface Combo { picks: Option[]; cost: number; pos: number | null }

function noteOptions(event: LaidOutEvent): Option[] {
  const midi = Math.round(event.midi);
  if (event.techniques?.includes("harmonic")) {
    const spot = naturalHarmonicFor(midi);
    if (spot) return [{ string: spot.string, fret: spot.fret, harmonic: true, cost: 0 }];
  }
  let all = positionsFor(midi);
  if (typeof event.string === "number") {
    const chosen = all.filter(p => p.string === event.string);
    if (chosen.length) all = chosen;
  }
  if (all.length === 0) {
    // outside the neck: nearest playable spot, so the tab still shows something
    const si = midi < STANDARD_TUNING[5].midi ? 5 : 0;
    return [{ string: si, fret: Math.max(0, Math.min(MAX_FRET, midi - STANDARD_TUNING[si].midi)), harmonic: false, cost: 50 }];
  }
  const canFret = all.some(p => p.fret > 0);
  return all.map(p => ({
    ...p, harmonic: false,
    cost: p.fret === 0
      ? (canFret ? COST.open : 0)
      : COST.fret * p.fret + COST.highFret * Math.max(0, p.fret - 12),
  }));
}

/** Hand position for a slice: the lowest fretted note (where the index finger sits). */
function handPos(picks: Option[]): number | null {
  const fretted = picks.filter(p => !p.harmonic && p.fret > 0).map(p => p.fret);
  return fretted.length ? Math.min(...fretted) : null;
}

function sliceCombos(slice: LaidOutEvent[], keep = 40): Combo[] {
  const opts = slice.map(e => noteOptions(e).sort((a, b) => a.cost - b.cost).slice(0, 5));
  const out: Combo[] = [];
  const picks: Option[] = [];
  const walk = (k: number, cost: number) => {
    if (k === slice.length) {
      const fretted = picks.filter(p => !p.harmonic && p.fret > 0).map(p => p.fret);
      const span = fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0;
      const total = cost + COST.stretch * Math.max(0, span - 4);
      out.push({ picks: [...picks], cost: total, pos: handPos(picks) });
      return;
    }
    for (const o of opts[k]) {
      if (picks.some(p => p.string === o.string)) continue;     // one note per string
      picks.push(o); walk(k + 1, cost + o.cost); picks.pop();
    }
  };
  walk(0, 0);
  if (out.length === 0) {
    // more simultaneous notes than strings allow: place each greedily
    return [{ picks: opts.map(o => o[0]), cost: 100, pos: handPos(opts.map(o => o[0])) }];
  }
  return out.sort((a, b) => a.cost - b.cost).slice(0, keep);
}

export function assignFrets(events: LaidOutEvent[]): FretSpot[] {
  const notes = events.filter(e => e.kind === "note");
  if (notes.length === 0) return [];

  // slices: notes struck together (same measure and beat)
  const slices: LaidOutEvent[][] = [];
  for (const e of notes) {
    const last = slices[slices.length - 1];
    if (last && last[0].measure === e.measure && last[0].beat === e.beat) last.push(e);
    else slices.push([e]);
  }
  const combos = slices.map(sl => sliceCombos(sl));

  // legato links: for each slice, which of its notes slur from which note of the previous slice
  const links = slices.map((sl, k) => {
    if (k === 0) return [];
    return sl.flatMap((e, i) => {
      if (!e.techniques?.some(t => t === "hammer_on" || t === "pull_off")) return [];
      const src = legatoSource(notes, e);
      const j = src ? slices[k - 1].findIndex(x => x.id === src.id) : -1;
      return j >= 0 ? [{ i, j }] : [];
    });
  });

  const transition = (prev: Combo, cur: Combo, k: number, prevPos: number | null) => {
    let c = 0;
    const from = prevPos, to = cur.pos;
    if (from !== null && to !== null) {
      const d = Math.abs(to - from);
      c += COST.shift * Math.max(0, d - 3) + (d > 7 ? COST.bigShift : 0);
    }
    // notes left ringing (arpeggios) want their own strings
    const t = slices[k][0].start;
    prev.picks.forEach((a, pi) => {
      if (slices[k - 1][pi].end - t > 0.08 && cur.picks.some(b => b.string === a.string)) c += COST.cutsRinging;
    });
    for (const { i, j } of links[k]) {
      const a = prev.picks[j], b = cur.picks[i];
      if (a.string !== b.string) c += COST.legatoOff;
      else if (Math.abs(a.fret - b.fret) > 5) c += COST.legatoReach;
    }
    return c;
  };

  // Viterbi over slices; the hand position carries through all-open slices
  const score: number[][] = [combos[0].map(c => c.cost)];
  const pos: (number | null)[][] = [combos[0].map(c => c.pos)];
  const back: number[][] = [combos[0].map(() => -1)];
  for (let k = 1; k < slices.length; k++) {
    const row: number[] = [], prow: (number | null)[] = [], brow: number[] = [];
    combos[k].forEach(cur => {
      let best = Infinity, arg = 0;
      combos[k - 1].forEach((prev, pi) => {
        const v = score[k - 1][pi] + transition(prev, cur, k, pos[k - 1][pi]);
        if (v < best) { best = v; arg = pi; }
      });
      row.push(best + cur.cost);
      prow.push(cur.pos ?? pos[k - 1][arg]);
      brow.push(arg);
    });
    score.push(row); pos.push(prow); back.push(brow);
  }
  let idx = score[slices.length - 1].indexOf(Math.min(...score[slices.length - 1]));
  const chosen: Combo[] = new Array(slices.length);
  for (let k = slices.length - 1; k >= 0; k--) {
    chosen[k] = combos[k][idx];
    idx = back[k][idx];
  }

  // notes joined by a hammer-on / pull-off must stay on their string, so they get no open-string offer
  const slurred = new Set<number>();
  links.forEach((ls, k) => ls.forEach(({ i, j }) => { slurred.add(slices[k][i].id); slurred.add(slices[k - 1][j].id); }));

  const out: FretSpot[] = [];
  slices.forEach((sl, k) => {
    const used = new Set(chosen[k].picks.map(p => p.string));
    sl.forEach((event, i) => {
      const p = chosen[k].picks[i];
      const open = p.fret > 0 && !p.harmonic && !slurred.has(event.id)
        ? STANDARD_TUNING.findIndex((s, si) => s.midi === Math.round(event.midi) && !used.has(si))
        : -1;
      out.push({ event, string: p.string, fret: p.fret, harmonic: p.harmonic, openOption: open >= 0 ? open : null });
    });
  });
  return out;
}

/* ─── CATALOGUE ─── */
export const INSTRUMENTS = [
  { id: "guitar",  name: "Guitar",      emoji: "🎸", desc: "Acoustic & Electric" },
  { id: "piano",   name: "Piano",       emoji: "🎹", desc: "Grand & Upright"     },
  { id: "violin",  name: "Violin",      emoji: "🎻", desc: "Classical & Folk"    },
  { id: "bass",    name: "Bass Guitar", emoji: "🎸", desc: "Electric Bass"       },
  { id: "sax",     name: "Saxophone",   emoji: "🎷", desc: "Alto & Tenor"        },
  { id: "drums",   name: "Drums",       emoji: "🥁", desc: "Kit & Percussion"    },
  { id: "voice",   name: "Voice",       emoji: "🎤", desc: "Vocal & Choir"       },
  { id: "ukulele", name: "Ukulele",     emoji: "🪕", desc: "Soprano & Concert"   },
];

export type Format = "sheet" | "tab" | "midi" | "wav";

export const FORMATS: {
  id: Format; name: string; desc: string; ext: string; color: string; symbol: string;
}[] = [
  { id: "sheet", name: "Sheet Music", desc: "Standard notation — PDF, PNG or SVG", ext: "PDF", color: "#f0c040", symbol: "𝄞" },
  { id: "tab",   name: "Guitar TAB",  desc: "Tablature with fret positions",       ext: "PDF", color: "#30d8a0", symbol: "⑥" },
  { id: "midi",  name: "MIDI",        desc: "Digital instrument data file",        ext: ".mid", color: "#a78bfa", symbol: "♫" },
  { id: "wav",   name: "WAV Audio",   desc: "Your take rendered to lossless audio", ext: ".wav", color: "#e8603c", symbol: "◉" },
];

export const CARD_PALETTE = [
  "#4a6fa5", "#7a5a9a", "#9a5a5a", "#4a9a6a", "#9a7a4a", "#4a7a9a", "#8a4a6a",
];

export const STATUS_MSGS = [
  "Uploading your take…",
  "Analyzing audio waveform…",
  "Identifying pitch and rhythm…",
  "Laying out the notation…",
];

/* ─── FORMATTING ─── */
export function pad2(n: number) { return n.toString().padStart(2, "0"); }

export function fmtTime(s: number) {
  const total = Math.max(0, Math.round(s));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

export function fmtDate(ms: number) {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function instrumentById(id: string) { return INSTRUMENTS.find(i => i.id === id); }
export function formatById(id: string) { return FORMATS.find(f => f.id === id) ?? FORMATS[0]; }

/* ─── WHAT PLAYBACK AND MIDI EXPORT HEAR ─── */
export function playableNotes(score: Score) {
  return score.events.filter(e => e.kind === "note").map(e => ({
    id: e.id, midi: e.midi, start: e.start, end: e.end,
    techniques: e.techniques,
    level: dynamicLevelAt(e.start, score.hairpins),
  }));
}

/** Notes for a MIDI file: velocity follows how hard the note was played and any
    crescendo / decrescendo over it. */
export function midiNotesOf(score: Score) {
  return score.events.filter(e => e.kind === "note").map(e => {
    const touch = 0.55 + 0.45 * Math.max(0, Math.min(1, e.amplitude ?? 0.7));
    const level = dynamicLevelAt(e.start, score.hairpins) / 0.85;
    return { start: e.start, end: e.end, midi: e.midi, velocity: Math.round(Math.min(127, 127 * touch * level)) };
  });
}
