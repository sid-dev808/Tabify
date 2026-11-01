/* ─── PLAYABILITY ───
   Can one guitarist actually play this? The transcriber hears notes one by one;
   it doesn't know a string can only sound one pitch, that a hand spans about four
   frets, or that a hammer-on happens on a single string. This module checks the
   fingered score against those limits, explains anything impossible, and offers a
   one-click fix. `makePlayable` applies the safe fixes automatically to a fresh
   guitar transcription; the editor shows whatever is left. */

import {
  STANDARD_TUNING, assignFrets, legatoSource, midiToPitchLabel, rebuildFromTimes, transposeEvent,
  type FretSpot, type LaidOutEvent, type Score,
} from "./score";

export type IssueKind =
  | "slur_strings" | "slur_reach" | "same_string" | "stretch" | "fingers" | "fast_jump" | "out_of_range";

export type Fix =
  | { kind: "drop_slur"; id: number; label: string }
  | { kind: "set_string"; id: number; string: number; label: string }
  | { kind: "trim"; id: number; end: number; label: string }
  | { kind: "remove"; id: number; label: string }
  | { kind: "octave"; id: number; semitones: 12 | -12; label: string };

export interface Issue {
  kind: IssueKind;
  /** Notes involved; the first is the one to select. */
  ids: number[];
  message: string;
  fix?: Fix;
}

/** Physical limits of a hand on a guitar neck. */
export const LIMITS = {
  stretch: 5,        // frets between lowest and highest fretted note of a chord
  fingers: 4,        // fretting fingers (a barre counts as one)
  slurReach: 5,      // frets a hammer-on / pull-off can span on one string
  jumpFrets: 7,      // a shift this big...
  jumpSeconds: 0.15, // ...in less than this is not humanly possible cleanly
  overlap: 0.06,     // seconds one string may seem to hold two notes (release slop)
};

const LOWEST = STANDARD_TUNING[5].midi;          // E2
const HIGHEST = STANDARD_TUNING[0].midi + 24;    // E6: 24th fret on the top string (22 on many guitars)
const name = (si: number) => STANDARD_TUNING[si].name;
const label = (e: LaidOutEvent) => midiToPitchLabel(e.midi);

/** The note with the lowest confidence in a group — the likeliest mistake. */
function leastCertain(spots: FretSpot[]) {
  return spots.reduce((a, b) => (b.event.confidence < a.event.confidence ? b : a));
}

export function findIssues(events: LaidOutEvent[], fingering: FretSpot[] = assignFrets(events)): Issue[] {
  const issues: Issue[] = [];
  const byId = new Map(fingering.map(f => [f.event.id, f]));
  const notes = events.filter(e => e.kind === "note");

  // out of the guitar's range
  for (const f of fingering) {
    const m = Math.round(f.event.midi);
    if (f.harmonic) continue;                     // harmonics sound above the frets by design
    if (m < LOWEST || m > HIGHEST) {
      const up = m < LOWEST;
      issues.push({
        kind: "out_of_range", ids: [f.event.id],
        message: `${label(f.event)} is ${up ? "below the low E string" : "above the top fret"} — it was probably heard an octave ${up ? "low" : "high"}.`,
        fix: { kind: "octave", id: f.event.id, semitones: up ? 12 : -12, label: `Move it ${up ? "up" : "down"} an octave` },
      });
    }
  }

  // hammer-ons and pull-offs: one string, within reach
  for (const f of fingering) {
    const e = f.event;
    const slur = e.techniques?.find(t => t === "hammer_on" || t === "pull_off");
    if (!slur) continue;
    const src = legatoSource(notes, e);
    const s = src ? byId.get(src.id) : undefined;
    if (!src || !s || s.harmonic || f.harmonic) continue;
    const what = slur === "hammer_on" ? "hammer-on" : "pull-off";
    if (s.string !== f.string) {
      const fret = Math.round(e.midi) - STANDARD_TUNING[s.string].midi;
      const canMove = fret >= 0 && fret <= 22 && Math.abs(fret - s.fret) <= LIMITS.slurReach;
      issues.push({
        kind: "slur_strings", ids: [e.id, src.id],
        message: `A ${what} stays on one string, but ${label(src)} is on the ${name(s.string)} string and ${label(e)} on the ${name(f.string)} string.`,
        fix: canMove
          ? { kind: "set_string", id: e.id, string: s.string, label: `Play ${label(e)} on the ${name(s.string)} string` }
          : { kind: "drop_slur", id: e.id, label: `It was picked — remove the ${what}` },
      });
    } else if (Math.abs(s.fret - f.fret) > LIMITS.slurReach && s.fret > 0 && f.fret > 0) {
      issues.push({
        kind: "slur_reach", ids: [e.id, src.id],
        message: `Frets ${s.fret} and ${f.fret} are too far apart for one hand to ${slur === "hammer_on" ? "hammer between" : "pull off between"}.`,
        fix: { kind: "drop_slur", id: e.id, label: `It was picked — remove the ${what}` },
      });
    }
  }

  // one string, one note at a time
  const byString = new Map<number, FretSpot[]>();
  for (const f of fingering) (byString.get(f.string) ?? byString.set(f.string, []).get(f.string)!).push(f);
  for (const list of byString.values()) {
    list.sort((a, b) => a.event.start - b.event.start);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1].event, b = list[i].event;
      if (b.start - a.start > 0.03 && a.end - b.start > LIMITS.overlap) {
        issues.push({
          kind: "same_string", ids: [a.id, b.id],
          message: `${label(a)} and ${label(b)} are both on the ${name(list[i].string)} string, so ${label(a)} has to stop when ${label(b)} starts.`,
          fix: { kind: "trim", id: a.id, end: b.start, label: `Shorten ${label(a)}` },
        });
      }
    }
  }

  // chords: stretch and fingers
  const slices = new Map<string, FretSpot[]>();
  for (const f of fingering) {
    const k = `${f.event.measure}:${f.event.beat}`;
    (slices.get(k) ?? slices.set(k, []).get(k)!).push(f);
  }
  for (const sl of slices.values()) {
    if (sl.length < 2) continue;
    const fretted = sl.filter(f => f.fret > 0 && !f.harmonic);
    if (!fretted.length) continue;
    const frets = fretted.map(f => f.fret);
    const span = Math.max(...frets) - Math.min(...frets);
    const lowest = Math.min(...frets);
    // a barre covers every note at the lowest fret with one finger
    const fingers = fretted.filter(f => f.fret > lowest).length + 1;
    const worst = leastCertain(sl);
    const fix: Fix = { kind: "remove", id: worst.event.id, label: `Remove the least certain note (${label(worst.event)})` };
    if (span > LIMITS.stretch) {
      issues.push({ kind: "stretch", ids: sl.map(f => f.event.id), message: `This chord needs a ${span}-fret stretch; a hand reaches about ${LIMITS.stretch}.`, fix });
    } else if (fingers > LIMITS.fingers) {
      issues.push({ kind: "fingers", ids: sl.map(f => f.event.id), message: `This chord needs ${fingers} fretting fingers; there are only ${LIMITS.fingers}.`, fix });
    }
  }

  // position jumps too fast to make
  const singles = [...slices.values()].filter(sl => sl.length === 1).map(sl => sl[0]).sort((a, b) => a.event.start - b.event.start);
  for (let i = 1; i < singles.length; i++) {
    const a = singles[i - 1], b = singles[i];
    const dt = b.event.start - a.event.start;
    if (a.fret > 0 && b.fret > 0 && dt > 0.03 && dt < LIMITS.jumpSeconds && Math.abs(a.fret - b.fret) > LIMITS.jumpFrets) {
      issues.push({
        kind: "fast_jump", ids: [b.event.id, a.event.id],
        message: `A jump from fret ${a.fret} to fret ${b.fret} in ${dt.toFixed(2)} s is too fast. Pick another place to play one of these notes.`,
      });
    }
  }
  return issues;
}

/** Apply one fix to the events. */
export function applyFix(events: LaidOutEvent[], fix: Fix): LaidOutEvent[] {
  switch (fix.kind) {
    case "remove":
      return events.filter(e => e.id !== fix.id);
    case "drop_slur":
      return events.map(e => {
        if (e.id !== fix.id) return e;
        const next = { ...e, techniques: e.techniques.filter(t => t !== "hammer_on" && t !== "pull_off"), confidence: 1 };
        delete next.legatoFrom;
        return next;
      });
    case "set_string":
      return events.map(e => (e.id === fix.id ? { ...e, string: fix.string, confidence: 1 } : e));
    case "trim":
      return events.map(e => (e.id === fix.id ? { ...e, end: Math.max(e.start + 0.03, fix.end) } : e));
    case "octave":
      return events.map(e => (e.id === fix.id ? transposeEvent(e, fix.semitones) : e));
  }
}

/** After a fresh guitar transcription: make what was heard playable. Notes that
    overlap on one string are shortened, impossible slurs are dropped (or moved to
    one string), and the least certain note of an impossible chord is marked unsure
    rather than deleted — the player decides. Repeats until nothing changes. */
export function makePlayable(score: Score): Score {
  let current = score;
  for (let round = 0; round < 3; round++) {
    const fingering = assignFrets(current.events);
    const issues = findIssues(current.events, fingering);
    let events = current.events;
    let changed = false;
    for (const issue of issues) {
      if (!issue.fix) continue;
      if (issue.kind === "same_string" || issue.kind === "slur_strings" || issue.kind === "slur_reach") {
        events = applyFix(events, issue.fix); changed = true;
      } else if ((issue.kind === "stretch" || issue.kind === "fingers") && issue.fix.kind === "remove") {
        const id = issue.fix.id;
        if (events.some(e => e.id === id && e.confidence > 0.5)) {
          events = events.map(e => (e.id === id ? { ...e, confidence: 0.5 } : e));
          changed = true;
        }
      }
    }
    if (!changed) break;
    current = rebuildFromTimes(events, current.tempo, current.hairpins);
  }
  return current;
}
