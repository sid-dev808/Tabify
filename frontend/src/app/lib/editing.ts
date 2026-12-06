/* ─── SHIFT AND OVERWRITE EDITING ───
   Two ways an edit can treat the music after it, as in notation programs:

   · Shift: adding a note, or making one longer, pushes everything after it
     later by that much; making one shorter or removing it pulls everything
     after it earlier. Nothing is lost.
   · Overwrite: the new or longer note replaces whatever it now overlaps;
     nothing else moves.

   Positions are worked out on the beat grid (quarter beats from the first
   downbeat), and every note that moves is put exactly on its new grid spot, so
   a shifted passage lands where it should and can't drift into a neighbouring
   sixteenth through rounding. */

import { barBeats, meterOf, nearestNoteValue, totalBeats, GRID, type ScoreEvent, type Tempo } from "./rhythm";
import type { HarmonySettings } from "./harmony";

export type EditMode = "shift" | "overwrite";

/** A note's start on the grid, in quarter beats from the first downbeat. */
export function gridPos(e: { start: number }, tempo: Tempo) {
  return Math.max(0, Math.round(((e.start - tempo.offset) * tempo.bpm) / 60 / GRID) * GRID);
}

const beatSec = (tempo: Tempo) => 60 / tempo.bpm;
const EPS = 1e-6;
/** A written length sounds a touch shorter (matches makeNote / setNoteLength). */
const FILL = 0.96;

/** The written length of a note, in beats. */
function writtenBeats(e: ScoreEvent) { return totalBeats(e); }

/** Move a note by `beats`, placing it exactly on the grid. Keeps how long it sounds. */
function moveTo(e: ScoreEvent, pos: number, tempo: Tempo): ScoreEvent {
  const start = tempo.offset + pos * beatSec(tempo);
  return { ...e, start, end: start + (e.end - e.start) };
}

/** Something that also moves with the music: hairpins, anchored in seconds. */
export interface Anchored { start: number; end: number }

export interface EditResult<H extends Anchored = Anchored> {
  notes: ScoreEvent[];
  hairpins: H[];
  harmony?: HarmonySettings;
}

/** Push (or pull) everything from grid position `from` by `delta` beats. */
function rippleFrom<H extends Anchored>(notes: ScoreEvent[], hairpins: H[], harmony: HarmonySettings | undefined,
  from: number, delta: number, tempo: Tempo, skip: Set<number>): EditResult<H> {
  if (Math.abs(delta) < EPS) return { notes, hairpins, harmony };
  const fromSec = tempo.offset + from * beatSec(tempo) - 0.02;
  const dSec = delta * beatSec(tempo);
  const moved = notes.map(n => {
    if (skip.has(n.id)) return n;
    const p = gridPos(n, tempo);
    return p >= from - EPS ? moveTo(n, Math.max(0, p + delta), tempo) : n;
  });
  const pins = hairpins.map(h => ({
    ...h,
    start: h.start >= fromSec ? h.start + dSec : h.start,
    end: h.end >= fromSec ? Math.max(h.start >= fromSec ? h.start + dSec : h.start, h.end + dSec) : h.end,
  }));
  // chord choices follow their bars when whole bars move
  const bar = barBeats(meterOf(tempo));
  const bars = delta / bar;
  let next = harmony;
  if (harmony?.overrides?.length && Math.abs(bars - Math.round(bars)) < EPS) {
    const firstBar = Math.floor(from / bar + EPS);
    next = {
      ...harmony,
      overrides: harmony.overrides
        .map(o => (o.m >= firstBar ? { ...o, m: o.m + Math.round(bars) } : o))
        .filter(o => o.m >= 0),
    };
  }
  return { notes: moved, hairpins: pins, harmony: next };
}

/** Insert a note the user placed. In shift mode everything from its position on
    moves later by its length; in overwrite mode it replaces what it overlaps. */
export function insertNote<H extends Anchored>(notes: ScoreEvent[], note: ScoreEvent, mode: EditMode, tempo: Tempo,
  hairpins: H[] = [], harmony?: HarmonySettings): EditResult<H> & { inserted: ScoreEvent } {
  const pos = gridPos(note, tempo);
  // a note longer than the rest of its bar is tied over the bar line
  const len = nearestNoteValue(note.beats).beats;
  const placed = { ...moveTo(note, pos, tempo), beats: len };
  placed.end = placed.start + len * beatSec(tempo) * FILL;

  if (mode === "shift") {
    const r = rippleFrom(notes, hairpins, harmony, pos, len, tempo, new Set());
    return { ...r, notes: [...r.notes, placed], inserted: placed };
  }
  // overwrite: drop notes starting under the new one, cut notes ringing into it
  const kept: ScoreEvent[] = [];
  for (const n of notes) {
    const p = gridPos(n, tempo);
    if (p >= pos - EPS && p < pos + len - EPS) continue;
    if (p < pos - EPS && p + writtenBeats(n) > pos + EPS) {
      const beats = pos - p;
      kept.push({ ...n, beats, end: n.start + beats * beatSec(tempo) * FILL });
      continue;
    }
    kept.push(n);
  }
  return { notes: [...kept, placed], hairpins, harmony, inserted: placed };
}

/** Add a note to an existing chord: nothing moves or is replaced. */
export function addToChord(notes: ScoreEvent[], note: ScoreEvent, tempo: Tempo): ScoreEvent[] {
  const pos = gridPos(note, tempo);
  return [...notes, moveTo(note, pos, tempo)];
}

/** Change a note's written length. Shift mode moves what follows by the
    difference (later if longer, earlier if shorter); overwrite mode lets a
    longer note replace what it now covers. Returns the length actually used
    (one longer than what's left of its bar is tied over the bar line). */
export function changeLength<H extends Anchored>(notes: ScoreEvent[], id: number, beats: number, mode: EditMode, tempo: Tempo,
  hairpins: H[] = [], harmony?: HarmonySettings): EditResult<H> & { beats: number } {
  const target = notes.find(n => n.id === id);
  if (!target) return { notes, hairpins, harmony, beats };
  const pos = gridPos(target, tempo);
  const next = nearestNoteValue(beats).beats;
  const old = writtenBeats(target);
  const delta = next - old;
  const resized = { ...moveTo(target, pos, tempo), beats: next };
  resized.end = resized.start + next * beatSec(tempo) * FILL;
  const others = notes.filter(n => n.id !== id);

  if (mode === "shift") {
    // everything that started at or after the old end moves by the difference
    const r = rippleFrom(others, hairpins, harmony, pos + old, delta, tempo, new Set());
    return { ...r, notes: [...r.notes, resized], beats: next };
  }
  if (delta <= 0) return { notes: [...others, resized], hairpins, harmony, beats: next };
  const kept = others.filter(n => {
    const p = gridPos(n, tempo);
    return !(p >= pos + old - EPS && p < pos + next - EPS);
  });
  return { notes: [...kept, resized], hairpins, harmony, beats: next };
}

/** Remove a note. In shift mode, if nothing else starts with it, the music after
    it closes the gap. */
export function removeNote<H extends Anchored>(notes: ScoreEvent[], id: number, mode: EditMode, tempo: Tempo,
  hairpins: H[] = [], harmony?: HarmonySettings): EditResult<H> {
  const target = notes.find(n => n.id === id);
  if (!target) return { notes, hairpins, harmony };
  const others = notes.filter(n => n.id !== id);
  if (mode === "overwrite") return { notes: others, hairpins, harmony };
  const pos = gridPos(target, tempo);
  const len = writtenBeats(target);
  // a note of a chord: the rest of the chord still sounds, so nothing closes up
  const sharing = others.some(n => Math.abs(gridPos(n, tempo) - pos) < EPS);
  if (sharing) return { notes: others, hairpins, harmony };
  return rippleFrom(others, hairpins, harmony, pos + len, -len, tempo, new Set());
}
