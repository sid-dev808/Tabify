/* ─── ENGRAVING ───
   The rules a copyist follows, as pure functions the renderers share:
   · pitch spelling from the key (B♭ not A♯ in F major) and accidentals that
     last to the end of the bar, with naturals to cancel them;
   · key signatures in the standard order and positions;
   · stem direction (notes above the middle line point down), stem length
     (3.5 spaces, reaching the middle line from far ledger lines);
   · beaming by the beat (never across the middle of a 4/4 bar, per beat in
     3/4 and 2/4, per dotted quarter in 6/8), with the slant limited to one space;
   · tied continuations when a note crosses a bar line.
   Sizes follow Bravura's SMuFL engraving defaults (see glyphs.ts). Distances are
   in staff spaces unless named in px; the score uses 12 px per space. */

import { NOTE_VALUES, type Glyph as NoteGlyph, type Meter } from "./rhythm";
import type { Key } from "./harmony";

export const SP = 12;                       // px per staff space

/* ─── KEY AND SPELLING ─── */

const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];  // C D E F G A B
const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
/** Sharps (+) or flats (−) in the signature of each major key, by tonic pitch class. */
const MAJOR_FIFTHS: Record<number, number> = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };

/** Number of sharps (+) or flats (−) for a key. */
export function keyFifths(key: Key | null | undefined): number {
  if (!key) return 0;
  const majorTonic = key.mode === "major" ? key.tonic : (key.tonic + 3) % 12;
  return MAJOR_FIFTHS[((majorTonic % 12) + 12) % 12] ?? 0;
}

/** Letters (0 = C … 6 = B) altered by a key signature, in the order they're written. */
export function signatureLetters(fifths: number): number[] {
  const sharps = [3, 0, 4, 1, 5, 2, 6];     // F C G D A E B
  const flats = [6, 2, 5, 1, 4, 0, 3];      // B E A D G C F
  return fifths >= 0 ? sharps.slice(0, fifths) : flats.slice(0, -fifths);
}

export interface Spelled { letter: number; alter: number; octave: number }

/* Chromatic notes are spelled the way they're used in the key: in major the
   raised 1st, lowered 3rd, raised 4th, raised 5th (lowered 6th in flat keys) and
   lowered 7th (C♯ E♭ F♯ G♯ B♭ in C); in minor the lowered 2nd and the raised
   3rd, 4th, 6th and 7th (the leading tone: G♯ in A minor). Values: semitones
   above the tonic → [scale degree, alteration from the key]. */
const CHROMATIC_MAJOR: Record<number, [number, number]> = { 1: [0, 1], 3: [2, -1], 6: [3, 1], 8: [4, 1], 10: [6, -1] };
const CHROMATIC_MAJOR_FLAT: Record<number, [number, number]> = { 1: [1, -1], 3: [2, -1], 6: [3, 1], 8: [5, -1], 10: [6, -1] };
const CHROMATIC_MINOR: Record<number, [number, number]> = { 1: [1, -1], 4: [2, 1], 6: [3, 1], 9: [5, 1], 11: [6, 1] };

/** Spell a MIDI pitch the way it belongs in the key: scale notes take the key's
    spelling; chromatic notes the usual spelling for their function in the key
    (or, without a key, sharps in sharp keys and C, flats in flat keys). */
export function spell(midi: number, fifths: number, key?: Key | null): Spelled {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const sig = new Map(signatureLetters(fifths).map(l => [l, fifths > 0 ? 1 : -1]));
  // a scale note: the letter whose (signature-altered) pitch class matches
  for (let l = 0; l < 7; l++) {
    const alter = sig.get(l) ?? 0;
    if ((NATURAL_PC[l] + alter + 12) % 12 === pc) return withOctave(m, l, alter);
  }
  if (key) {
    const tonic = spell(key.tonic + 60, fifths);
    const r = ((pc - key.tonic) % 12 + 12) % 12;
    const table = key.mode === "minor" ? CHROMATIC_MINOR : fifths < 0 ? CHROMATIC_MAJOR_FLAT : CHROMATIC_MAJOR;
    const hit = table[r];
    if (hit) {
      const letter = (tonic.letter + hit[0]) % 7;
      const alter = (sig.get(letter) ?? 0) + hit[1];
      if ((NATURAL_PC[letter] + alter + 24) % 12 === pc && Math.abs(alter) <= 1) return withOctave(m, letter, alter);
    }
  }
  // chromatic: a natural if there is one, else a sharp in sharp keys (and C),
  // a flat in flat keys — never a double accidental
  const prefer = fifths < 0 ? [0, -1, 1] : [0, 1, -1];
  for (const alter of prefer) {
    for (let l = 0; l < 7; l++) {
      if ((NATURAL_PC[l] + alter + 12) % 12 === pc) return withOctave(m, l, alter);
    }
  }
  return withOctave(m, 0, 0);
}

function withOctave(midi: number, letter: number, alter: number): Spelled {
  // B♯ belongs to the octave below its sounding C; C♭ to the one above its B
  const natural = midi - alter;
  return { letter, alter, octave: Math.floor(natural / 12) - 1 };
}

export const spelledName = (s: Spelled) =>
  `${LETTERS[s.letter]}${s.alter > 0 ? "♯".repeat(s.alter) : s.alter < 0 ? "♭".repeat(-s.alter) : ""}${s.octave}`;

export type Clef = "treble" | "bass";
const STEP_E4 = 4 * 7 + 2;                  // bottom line of the treble staff
const STEP_G2 = 2 * 7 + 4;                  // bottom line of the bass staff

/** y of a spelled note on a staff whose top line is y = 0 (6 px per step). */
export function staffY(s: Spelled, clef: Clef): number {
  const step = s.octave * 7 + s.letter;
  return 48 - 6 * (step - (clef === "treble" ? STEP_E4 : STEP_G2));
}

/** Where each accidental of the key signature sits (y from the top line). */
export function signatureYs(fifths: number, clef: Clef): { y: number; sharp: boolean }[] {
  // treble positions; on the bass clef every one sits two steps (one line) lower
  const sharpY = [0, 18, -6, 12, 30, 6, 24];   // F5 C5 G5 D5 A4 E5 B4
  const flatY = [24, 6, 30, 12, 36, 18, 42];   // B4 E5 A4 D5 G4 C5 F4
  const shift = clef === "bass" ? 12 : 0;
  const n = Math.abs(fifths);
  return (fifths >= 0 ? sharpY : flatY).slice(0, n).map(y => ({ y: y + shift, sharp: fifths >= 0 }));
}

/** Per-bar accidental bookkeeping: an accidental lasts to the bar line (on its
    line or space), the key signature applies everywhere. Returns the glyph to
    print before the note, if any. */
export class BarAccidentals {
  private state = new Map<string, number>();
  constructor(private fifths: number) {}
  private keyAlter(letter: number) {
    return signatureLetters(this.fifths).includes(letter) ? (this.fifths > 0 ? 1 : -1) : 0;
  }
  next(s: Spelled): "accidentalSharp" | "accidentalFlat" | "accidentalNatural" | null {
    const key = `${s.letter}:${s.octave}`;
    const current = this.state.has(key) ? this.state.get(key)! : this.keyAlter(s.letter);
    if (current === s.alter) return null;
    this.state.set(key, s.alter);
    return s.alter > 0 ? "accidentalSharp" : s.alter < 0 ? "accidentalFlat" : "accidentalNatural";
  }
}

/* ─── STEMS ─── */

/** Stems point away from the middle line (y = 24): down when the note farthest
    from it is above, up when below; a tie goes down. */
export function stemUp(ys: number[]): boolean {
  const above = 24 - Math.min(...ys), below = Math.max(...ys) - 24;
  return below > above;
}

/** Natural stem end: 3.5 spaces from the outer note, reaching at least the middle line. */
export function stemEnd(ys: number[], up: boolean, flags = 0): number {
  const length = 3.5 * SP + Math.max(0, flags - 1) * 0.75 * SP;
  return up ? Math.min(Math.min(...ys) - length, 24) : Math.max(Math.max(...ys) + length, 24);
}

/** In a chord, a note a second away from its neighbour goes on the other side of the stem. */
export function headSides(ys: number[], up: boolean): boolean[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => (up ? b.y - a.y : a.y - b.y));
  const flipped = new Array(ys.length).fill(false);
  let prev: { y: number; flip: boolean } | null = null;
  for (const { y, i } of order) {
    const flip: boolean = prev !== null && Math.abs(prev.y - y) === 6 && !prev.flip;
    flipped[i] = flip;
    prev = { y, flip };
  }
  return flipped;
}

/* ─── BEAMS ─── */

const BEAMABLE: NoteGlyph[] = ["e", "e.", "s"];
export const isBeamable = (g: NoteGlyph) => BEAMABLE.includes(g);
export const flagCount = (g: NoteGlyph) => (g === "s" ? 2 : g === "e" || g === "e." ? 1 : 0);

/** How far a beam may reach in a bar, in quarter beats: half a 4/4 bar for
    eighths (never across beats 2–3), one beat for anything with sixteenths,
    a beat in 2/4 and 3/4, a dotted quarter in 6/8. */
export function beamUnit(meter: Meter, hasSixteenths: boolean): number {
  if (meter.den === 8) return 1.5;
  if (hasSixteenths) return 1;
  return meter.num === 4 ? 2 : 1;
}

export interface Beamable { beat: number; beats: number; glyph: NoteGlyph; kind: "note" | "rest"; measure: number }

/** Split one bar's chords and rests into beam groups (indices into `items`, in
    time order). Rests and notes of a quarter or longer break a group. */
export function beamGroups<T extends Beamable>(items: T[], meter: Meter): number[][] {
  const order = items.map((e, i) => ({ e, i })).sort((a, b) => a.e.beat - b.e.beat);
  const groups: number[][] = [];
  let cur: number[] = [];
  let unitStart = -1;
  const flush = () => { if (cur.length >= 2) groups.push(cur); cur = []; };
  // the unit depends on whether that unit has sixteenths, so look per bar
  const hasSixteenth = (from: number, len: number) =>
    order.some(({ e }) => e.kind === "note" && e.glyph === "s" && e.beat >= from - 1e-6 && e.beat < from + len - 1e-6);
  for (const { e, i } of order) {
    if (e.kind !== "note" || !isBeamable(e.glyph)) { flush(); unitStart = -1; continue; }
    const wide = beamUnit(meter, false);
    let unit = wide;
    const start = Math.floor(e.beat / wide + 1e-6) * wide;
    if (hasSixteenth(start, wide)) unit = beamUnit(meter, true);
    const thisUnit = Math.floor(e.beat / unit + 1e-6) * unit;
    if (unitStart >= 0 && Math.abs(thisUnit - unitStart) > 1e-6) flush();
    unitStart = thisUnit;
    cur.push(i);
  }
  flush();
  return groups;
}

export interface BeamNote { x: number; ys: number[]; flags: number }
export interface BeamLine { x0: number; y0: number; x1: number; y1: number }

/** Stem direction and the primary beam line for a group of chords (stem x's given). */
export function layoutBeam(notes: BeamNote[]): { up: boolean; line: BeamLine; yAt: (x: number) => number } {
  const all = notes.flatMap(n => n.ys);
  const up = stemUp(all);
  const maxFlags = Math.max(...notes.map(n => n.flags));
  const first = notes[0], last = notes[notes.length - 1];
  const e0 = stemEnd(first.ys, up, maxFlags), e1 = stemEnd(last.ys, up, maxFlags);
  // slant follows the outer notes, at most one space; level if the inner notes go the other way
  let slant = Math.max(-SP, Math.min(SP, e1 - e0));
  const outer0 = up ? Math.min(...first.ys) : Math.max(...first.ys);
  const outer1 = up ? Math.min(...last.ys) : Math.max(...last.ys);
  if (outer0 === outer1) slant = 0;
  const dx = Math.max(1, last.x - first.x);
  let y0 = e0;
  const yAt = (x: number) => y0 + (slant * (x - first.x)) / dx;
  // every stem at least 2.5 spaces (plus room for the secondary beams)
  const minStem = 2.5 * SP + Math.max(0, maxFlags - 1) * 0.75 * SP;
  for (const n of notes) {
    const head = up ? Math.min(...n.ys) : Math.max(...n.ys);
    const at = yAt(n.x);
    const need = up ? head - minStem - at : at - (head + minStem);
    if (need < 0) y0 += up ? need : -need;
  }
  return { up, line: { x0: first.x, y0, x1: last.x, y1: y0 + slant }, yAt };
}

/* ─── TIES ─── */

/** Note values for a tied continuation that starts on a bar line and lasts
    `beats`, split at bar lines (bars of `bar` beats). Each piece: bar offset,
    beat in bar, length and glyph. */
export function tiePieces(beats: number, bar: number): { barOffset: number; beat: number; beats: number; glyph: NoteGlyph }[] {
  const out: { barOffset: number; beat: number; beats: number; glyph: NoteGlyph }[] = [];
  let left = beats, barOffset = 1, beat = 0;
  while (left > 1e-6 && out.length < 16) {
    const room = bar - beat;
    const value = NOTE_VALUES.find(v => v.beats <= Math.min(left, room) + 1e-6) ?? NOTE_VALUES[NOTE_VALUES.length - 1];
    out.push({ barOffset, beat, beats: value.beats, glyph: value.glyph });
    left -= value.beats;
    beat += value.beats;
    if (beat >= bar - 1e-6) { barOffset++; beat = 0; }
  }
  return out;
}

/* ─── GUITAR ─── */

/** Guitar and bass are written an octave above how they sound (treble/bass clef
    with a small 8 below), which keeps them on the staff instead of on ledger lines. */
export function writtenOctaveShift(instrument: string | undefined): number {
  return instrument === "guitar" || instrument === "bass" ? 12 : 0;
}
export function clefFor(instrument: string | undefined): { clef: Clef; glyph: string } {
  if (instrument === "bass") return { clef: "bass", glyph: "fClef8vb" };
  if (instrument === "guitar") return { clef: "treble", glyph: "gClef8vb" };
  return { clef: "treble", glyph: "gClef" };
}
