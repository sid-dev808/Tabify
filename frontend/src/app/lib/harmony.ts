/* ─── HARMONY: KEY AND CHORD SUGGESTIONS ───
   Like the chord symbols MuseScore, Ultimate Guitar or Hooktheory print above a
   melody: for every measure (or half measure, when the harmony clearly moves
   mid-bar) suggest a chord that fits both the notes in it and the key.

   1. Key. Each note's pitch class is weighted by how long it lasts, whether it
      falls on a strong beat and whether it is the bass, and the resulting
      profile is matched against the Krumhansl–Kessler major and minor key
      profiles (the standard key-finding method).
   2. Candidates. The chords that belong to that key: the seven diatonic
      triads, their seventh chords, and in minor the major V / V7 that almost
      every minor-key song borrows.
   3. Fit. A chord scores for each note it contains (weighted as above), loses
      for notes it doesn't, and gains when the measure's bass note is its root.
      Seventh chords only win when the seventh is really played.
   4. Flow. A short dynamic-programming pass prefers progressions real music
      uses (V→I, IV→V, ii→V, vi→IV…) and starting and ending on the tonic, so
      one ambiguous bar doesn't get an odd chord.

   Everything here is pure, so the editor can re-run it the moment a note
   changes. The user can override any chord, and the key. */

import type { LaidOutEvent, Score } from "./score";
import { barBeats, meterOf } from "./rhythm";

export type Quality = "maj" | "min" | "dim" | "7" | "maj7" | "m7" | "m7b5";
export type Mode = "major" | "minor";

export interface Key { tonic: number; mode: Mode }

export interface Chord { root: number; quality: Quality }

export interface ChordMark {
  measure: number;
  /** Beat in the measure where the chord starts (0, or 2 for a mid-bar change). */
  beat: number;
  /** null = no chord ("N.C."), e.g. a bar of rests or the user removed it. */
  chord: Chord | null;
  name: string;
  roman: string;
  /** Other chords that fit this spot, best first (for the editor). */
  alternatives: Chord[];
  /** 0-1: how clearly the notes point to this chord. */
  confidence: number;
  /** The user picked this chord. */
  chosen: boolean;
}

export interface ChordOverride { m: number; b: number; r: number; q: Quality | "" }

/** What a score remembers about its harmony. */
export interface HarmonySettings {
  show?: boolean;                    // default true
  labels?: "names" | "roman";        // default "names"
  key?: Key | null;                  // null/undefined = detect
  overrides?: ChordOverride[];       // r = -1 means "no chord"
}

const INTERVALS: Record<Quality, number[]> = {
  maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6],
  "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10],
};
const SUFFIX: Record<Quality, string> = { maj: "", min: "m", dim: "dim", "7": "7", maj7: "maj7", m7: "m7", m7b5: "m7♭5" };

const SHARP_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const FLAT_NAMES = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];

/** Keys written with flats (F, B♭, E♭… and their relative minors). */
function prefersFlats(key: Key) {
  const majorTonic = key.mode === "major" ? key.tonic : (key.tonic + 3) % 12;
  return [5, 10, 3, 8, 1, 6].includes(majorTonic);
}

export function noteName(pc: number, key?: Key) {
  return (key && prefersFlats(key) ? FLAT_NAMES : SHARP_NAMES)[((pc % 12) + 12) % 12];
}

export function keyName(key: Key) {
  return `${noteName(key.tonic, key)} ${key.mode}`;
}

export function chordName(chord: Chord | null, key?: Key) {
  if (!chord) return "N.C.";
  return noteName(chord.root, key) + SUFFIX[chord.quality];
}

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10];

/** Roman numeral of a chord in a key: V7, vi, ii°, ♭VII… */
export function romanNumeral(chord: Chord | null, key: Key) {
  if (!chord) return "N.C.";
  const rel = (chord.root - key.tonic + 12) % 12;
  const steps = key.mode === "major" ? MAJOR_STEPS : MINOR_STEPS;
  let degree = steps.indexOf(rel);
  let prefix = "";
  if (degree < 0) {
    // chromatic root: name it from the major scale with ♭ / ♯
    const flat = MAJOR_STEPS.indexOf((rel + 1) % 12);
    if (flat >= 0) { degree = flat; prefix = "♭"; }
    else { degree = MAJOR_STEPS.indexOf((rel + 11) % 12); prefix = "♯"; }
  }
  const upper = chord.quality === "maj" || chord.quality === "7" || chord.quality === "maj7";
  let numeral = upper ? ROMAN[degree] : ROMAN[degree].toLowerCase();
  if (chord.quality === "dim") numeral += "°";
  if (chord.quality === "m7b5") numeral += "ø7";
  else if (chord.quality === "7" || chord.quality === "m7") numeral += "7";
  else if (chord.quality === "maj7") numeral += "maj7";
  return prefix + numeral;
}

export function chordPitchClasses(chord: Chord) {
  return INTERVALS[chord.quality].map(i => (chord.root + i) % 12);
}

/* ─── KEY FINDING ─── */
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function metricWeight(beat: number) {
  if (beat === 0) return 1.5;
  if (beat === 2) return 1.2;
  if (Number.isInteger(beat)) return 1.0;
  return 0.8;
}

function noteWeight(e: LaidOutEvent) {
  const sure = e.confidence >= 0.92 ? 1 : 0.5;
  return Math.min(4, Math.max(0.25, e.beats)) * metricWeight(e.beat) * sure;
}

function correlate(a: number[], b: number[]) {
  const ma = a.reduce((s, v) => s + v, 0) / 12, mb = b.reduce((s, v) => s + v, 0) / 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** The most likely key, how sure (0-1), and every key ranked. */
export function detectKey(events: LaidOutEvent[]): { key: Key; confidence: number; ranked: { key: Key; r: number }[] } {
  const notes = events.filter(e => e.kind === "note");
  const profile = new Array(12).fill(0);
  const measures = new Map<number, LaidOutEvent[]>();
  for (const e of notes) {
    profile[((e.midi % 12) + 12) % 12] += noteWeight(e);
    (measures.get(e.measure) ?? measures.set(e.measure, []).get(e.measure)!).push(e);
  }
  // the bass of each bar says a lot about the key
  for (const list of measures.values()) {
    const bass = list.reduce((a, b) => (b.midi < a.midi ? b : a));
    profile[bass.midi % 12] += 0.5 * noteWeight(bass);
  }
  const ranked: { key: Key; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - t + 12) % 12]);
    ranked.push({ key: { tonic: t, mode: "major" }, r: correlate(profile, rot(KK_MAJOR)) });
    ranked.push({ key: { tonic: t, mode: "minor" }, r: correlate(profile, rot(KK_MINOR)) });
  }
  // music usually ends on its tonic: settle major/minor ties with the last bass note
  const last = notes.length ? notes.reduce((a, b) => (b.start > a.start || (b.start === a.start && b.midi < a.midi) ? b : a)) : null;
  if (last) for (const k of ranked) if (k.key.tonic === last.midi % 12) k.r += 0.04;
  ranked.sort((a, b) => b.r - a.r);
  if (!notes.length) return { key: { tonic: 0, mode: "major" }, confidence: 0, ranked };
  const confidence = Math.max(0, Math.min(1, (ranked[0].r - ranked[1].r) * 6 + ranked[0].r * 0.5));
  return { key: ranked[0].key, confidence, ranked };
}

/* ─── CANDIDATE CHORDS ─── */
export function chordsInKey(key: Key): Chord[] {
  const steps = key.mode === "major" ? MAJOR_STEPS : MINOR_STEPS;
  const triads: Quality[] = key.mode === "major"
    ? ["maj", "min", "min", "maj", "maj", "min", "dim"]
    : ["min", "dim", "maj", "min", "min", "maj", "maj"];
  const sevenths: Quality[] = key.mode === "major"
    ? ["maj7", "m7", "m7", "maj7", "7", "m7", "m7b5"]
    : ["m7", "m7b5", "maj7", "m7", "m7", "maj7", "7"];
  const out: Chord[] = [];
  steps.forEach((s, i) => {
    const root = (key.tonic + s) % 12;
    out.push({ root, quality: triads[i] });
    out.push({ root, quality: sevenths[i] });
  });
  if (key.mode === "minor") {
    // harmonic minor's dominant: E / E7 in A minor
    const v = (key.tonic + 7) % 12;
    out.push({ root: v, quality: "maj" }, { root: v, quality: "7" });
  }
  return out;
}

/** How common each chord is in its key (a light prior), by root degree. */
function functionPrior(chord: Chord, key: Key) {
  const rel = (chord.root - key.tonic + 12) % 12;
  const table: Record<number, number> = key.mode === "major"
    ? { 0: 0.09, 5: 0.07, 7: 0.08, 9: 0.03, 2: 0.02, 4: -0.02, 11: -0.08 }
    : { 0: 0.09, 5: 0.06, 7: 0.07, 8: 0.04, 3: 0.03, 10: 0.02, 2: -0.08 };
  return table[rel] ?? 0;
}

/* ─── FITTING CHORDS TO SEGMENTS ─── */
interface Segment { measure: number; beat: number; length: number; weights: number[]; bass: number | null; total: number }

function segmentWeights(notes: LaidOutEvent[], measure: number, from: number, to: number): Segment {
  const weights = new Array(12).fill(0);
  let bass: LaidOutEvent | null = null;
  let high = -Infinity;
  for (const e of notes) {
    if (e.measure !== measure) continue;
    const s = e.beat, end = e.beat + e.beats;
    const overlap = Math.min(end, to) - Math.max(s, from);
    // a note held from earlier in the bar still counts, at half strength
    const startsHere = s >= from && s < to;
    if (overlap <= 0) continue;
    const w = overlap * (startsHere ? metricWeight(s) : 0.5) * (e.confidence >= 0.92 ? 1 : 0.5);
    weights[((e.midi % 12) + 12) % 12] += w;
    if (startsHere && (!bass || e.midi < bass.midi)) bass = e;
    high = Math.max(high, e.midi);
  }
  // A bass note means something when there is a bass line or chord under the
  // tune (a span of a fifth or more). In a single stepwise melody the lowest
  // note is just a melody note, so it gets no say.
  const hasBass = bass !== null && high - bass.midi >= 7;
  return { measure, beat: from, length: to - from, weights, bass: hasBass ? bass!.midi % 12 : null, total: weights.reduce((a, b) => a + b, 0) };
}

/** How well a chord explains a segment's notes (higher is better; roughly -1..1.5). */
function fit(seg: Segment, chord: Chord, key: Key) {
  if (seg.total <= 0) return 0;
  const pcs = chordPitchClasses(chord);
  let s = 0;
  for (let pc = 0; pc < 12; pc++) {
    const w = seg.weights[pc];
    if (!w) continue;
    s += pcs.includes(pc) ? w : -0.6 * w;
  }
  s += 0.35 * seg.weights[chord.root];
  s /= seg.total;
  if (seg.bass !== null) s += seg.bass === chord.root ? 0.25 : pcs.includes(seg.bass) ? 0.05 : -0.1;
  if (pcs.length === 4) {
    // a seventh chord must earn its seventh
    // ...and its root and third must sound too (the fifth may be left out, as
    // it often is): C–E–F without an A is not an Fmaj7
    const seventh = pcs[3];
    const core = seg.weights[pcs[0]] > 0 && seg.weights[pcs[1]] > 0;
    s += seg.weights[seventh] / seg.total >= 0.12 && core ? 0.05 : -1.0;
  }
  return s + functionPrior(chord, key);
}

/** Bonus for common moves between consecutive chords (by root motion and function). */
function transition(a: Chord | null, b: Chord | null, key: Key) {
  if (!a || !b) return 0;
  const ra = (a.root - key.tonic + 12) % 12, rb = (b.root - key.tonic + 12) % 12;
  if (ra === rb && a.quality === b.quality) return 0.02;
  const pair = `${ra}>${rb}`;
  const good: Record<string, number> = key.mode === "major"
    ? { "7>0": 0.12, "5>7": 0.06, "2>7": 0.08, "5>0": 0.05, "9>5": 0.05, "9>2": 0.05, "0>5": 0.04, "0>7": 0.04, "0>9": 0.04, "7>9": 0.05, "4>9": 0.04, "11>0": 0.06 }
    : { "7>0": 0.12, "5>7": 0.06, "2>7": 0.07, "5>0": 0.05, "8>5": 0.04, "8>7": 0.05, "0>5": 0.04, "0>8": 0.04, "10>3": 0.06, "3>8": 0.04, "0>10": 0.03, "7>8": 0.04 };
  return good[pair] ?? 0;
}

export interface Suggestion { key: Key; keyConfidence: number; detectedKey: Key; marks: ChordMark[] }

/** Chord suggestions for a whole score. */
export function suggestChords(score: Score, settings: HarmonySettings = score.harmony ?? {}): Suggestion {
  const notes = score.events.filter(e => e.kind === "note");
  const found = detectKey(score.events);
  const key = settings.key ?? found.key;
  const candidates = chordsInKey(key);
  if (!notes.length) return { key, keyConfidence: found.confidence, detectedKey: found.key, marks: [] };

  // segments: one per measure, or two when the harmony clearly changes mid-bar
  // (half way in 4/4, after the first dotted quarter in 6/8; 2/4 and 3/4 bars are too short)
  const bar = barBeats(meterOf(score.tempo));
  const half = bar === 4 ? 2 : meterOf(score.tempo).den === 8 ? bar / 2 : null;
  const segments: Segment[] = [];
  for (let m = 0; m < score.measures; m++) {
    const full = segmentWeights(notes, m, 0, bar);
    if (full.total <= 0) { segments.push(full); continue; }
    if (half === null) { segments.push(full); continue; }
    const a = segmentWeights(notes, m, 0, half), b = segmentWeights(notes, m, half, bar);
    const best = (seg: Segment) => candidates.reduce((x, c) => Math.max(x, fit(seg, c, key)), -Infinity);
    const bestOf = (seg: Segment) => candidates.reduce((x, c) => (fit(seg, c, key) > fit(seg, x, key) ? c : x), candidates[0]);
    // only split when both halves have real substance and clearly want different chords
    // (two different notes, or a melody note doubled by a real bass an octave+ below)
    const solid = (seg: Segment) => seg.weights.filter(w => w > 0).length >= 2 || seg.bass !== null;
    const split = a.total >= 1.5 && b.total >= 1.5 && solid(a) && solid(b)
      && (best(a) * a.total + best(b) * b.total) / full.total > best(full) + 0.25
      && chordName(bestOf(a)) !== chordName(bestOf(b));
    // a user's chord on beat 3 forces the split
    const forced = (settings.overrides ?? []).some(o => o.m === m && o.b === half);
    if (split || forced) segments.push(a, b); else segments.push(full);
  }

  // Viterbi over segments; empty segments carry no chord
  const states = segments.map(seg => (seg.total > 0 ? candidates : [null]));
  const local = segments.map((seg, i) => states[i].map(c => (c ? fit(seg, c, key) : 0)));
  const last = segments.length - 1;
  // songs tend to start, and especially end, on the tonic chord
  const tonicBonus = (c: Chord | null, i: number) => {
    if (!c || c.root !== key.tonic || (c.quality !== "maj" && c.quality !== "min")) return 0;
    return i === last ? 0.1 : i === 0 ? 0.04 : 0;
  };
  const forcedChord = (i: number): Chord | null | undefined => {
    const o = (settings.overrides ?? []).find(x => x.m === segments[i].measure && x.b === segments[i].beat);
    if (!o) return undefined;
    return o.r < 0 || !o.q ? null : { root: o.r, quality: o.q };
  };
  const score_: number[][] = [], back: number[][] = [];
  states.forEach((st, i) => {
    const row: number[] = [], brow: number[] = [];
    st.forEach((c, j) => {
      const own = local[i][j] + tonicBonus(c, i);
      if (i === 0) { row.push(own); brow.push(-1); return; }
      let best = -Infinity, arg = 0;
      states[i - 1].forEach((p, k) => {
        const v = score_[i - 1][k] + transition(p, c, key);
        if (v > best) { best = v; arg = k; }
      });
      row.push(best + own); brow.push(arg);
    });
    score_.push(row); back.push(brow);
  });
  const path: (Chord | null)[] = new Array(segments.length);
  let j = score_[last].indexOf(Math.max(...score_[last]));
  for (let i = last; i >= 0; i--) { path[i] = states[i][j]; j = back[i][j]; }

  const marks: ChordMark[] = segments.map((seg, i) => {
    const forced = forcedChord(i);
    const ranked = seg.total > 0
      ? candidates.map(c => ({ c, s: fit(seg, c, key) })).sort((x, y) => y.s - x.s)
      : [];
    const chord = forced !== undefined ? forced : path[i];
    const top = ranked[0]?.s ?? 0, second = ranked.find(r => chordName(r.c) !== chordName(chord))?.s ?? top;
    const alternatives = ranked.map(r => r.c).filter(c => !chord || chordName(c) !== chordName(chord))
      .filter((c, k, arr) => arr.findIndex(x => chordName(x) === chordName(c)) === k).slice(0, 4);
    return {
      measure: seg.measure, beat: seg.beat, chord,
      name: chordName(chord, key), roman: romanNumeral(chord, key),
      alternatives,
      confidence: seg.total > 0 ? Math.max(0, Math.min(1, 0.5 + (top - second) * 2)) : 0,
      chosen: forced !== undefined,
    };
  }).filter(m => m.chord !== null || m.chosen);
  return { key, keyConfidence: found.confidence, detectedKey: found.key, marks };
}

/** Set (or clear with chord = undefined) the user's chord at a spot. */
export function overrideChord(settings: HarmonySettings | undefined, measure: number, beat: number, chord: Chord | null | undefined): HarmonySettings {
  const rest = (settings?.overrides ?? []).filter(o => !(o.m === measure && o.b === beat));
  if (chord === undefined) return { ...settings, overrides: rest };
  return { ...settings, overrides: [...rest, { m: measure, b: beat, r: chord ? chord.root : -1, q: chord ? chord.quality : "" }] };
}

/** All 24 keys, for the key picker. */
export const ALL_KEYS: Key[] = Array.from({ length: 24 }, (_, i) => ({ tonic: i % 12, mode: i < 12 ? "major" : "minor" }));

const QUALITIES = new Set<string>(Object.keys(INTERVALS));
const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** Keep only well-formed settings (stored data is never trusted blindly). */
export function sanitizeHarmony(raw: unknown): HarmonySettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const h = raw as Record<string, unknown>;
  const out: HarmonySettings = {};
  if (typeof h.show === "boolean") out.show = h.show;
  if (h.labels === "names" || h.labels === "roman") out.labels = h.labels;
  const k = h.key as Record<string, unknown> | null | undefined;
  if (k && isInt(k.tonic, 0, 11) && (k.mode === "major" || k.mode === "minor")) out.key = { tonic: k.tonic, mode: k.mode };
  if (Array.isArray(h.overrides)) {
    const list = h.overrides.filter((o): o is ChordOverride => !!o && typeof o === "object"
      && isInt(o.m, 0, 100000) && (o.b === 0 || o.b === 2 || o.b === 1.5)
      && (o.r === -1 ? o.q === "" : isInt(o.r, 0, 11) && QUALITIES.has(o.q)))
      .slice(0, 2000).map(o => ({ m: o.m, b: o.b, r: o.r, q: o.q }));
    if (list.length) out.overrides = list;
  }
  return out;
}
