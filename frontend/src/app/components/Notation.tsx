import { useEffect, useMemo, useRef } from "react";
import {
  BASS_STAFF_GAP, CONTENT_X0, CONTENT_X1, FIRST_STAFF_Y, FIRST_TAB_Y, GRAND_SPACING, MEASURES_PER_SYSTEM, MEASURE_PAD, MEASURE_W,
  STAFF_SPACING, TAB_SPACING,
  assignFrets, barBeats, barLeft, barWidth, bassStaffYToMidi, beatToX, grandTop, hairpinSegments, isUnsure, legatoSource, measureX,
  meterOf, positionsFor, pulseBpm, splitGrandStaff, staffTop, staffYToMidi, tabTop,
  type Glyph, type LaidOutEvent, type Meter, type Score,
} from "../lib/score";
import { detectKey, keyName, suggestChords, type ChordMark } from "../lib/harmony";
import { ENGRAVING, GLYPHS } from "../lib/glyphs";
import {
  BarAccidentals, SP, beamGroups, clefFor, flagCount, headSides, keyFifths, layoutBeam, signatureLetters, signatureYs,
  spell, staffY, stemEnd, stemUp, tiePieces, writtenOctaveShift, type Clef,
} from "../lib/engrave";

/* ─── LIVE WAVEFORM ───
   Driven by a real AnalyserNode while recording; falls back to the idle
   animation when there is no live stream. */
export function WaveformCanvas({ active, analyser }: {
  active: boolean; analyser?: AnalyserNode | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const raf = useRef<number>(0);
  const bars = useRef<{ h: number; target: number }[]>([]);
  const freqData = useRef<Uint8Array | null>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;

    const layoutRaf = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const W = c.offsetWidth || 360;
      const H = c.offsetHeight || 64;
      c.width = W * dpr;
      c.height = H * dpr;
      const ctx = c.getContext("2d")!;
      ctx.scale(dpr, dpr);

      const n = 60;
      bars.current = Array.from({ length: n }, () => ({ h: 0.05, target: Math.random() }));
      freqData.current = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

      function frame() {
        ctx.clearRect(0, 0, W, H);
        const bw = 2.5;
        const gap = (W - n * bw) / (n + 1);

        if (active && analyser && freqData.current) {
          analyser.getByteFrequencyData(freqData.current);
          const bins = freqData.current;
          const step = Math.max(1, Math.floor(bins.length / n));
          bars.current.forEach((bar, i) => {
            const v = bins[Math.min(bins.length - 1, i * step)] / 255;
            bar.h += (Math.max(0.05, v) - bar.h) * 0.35;
          });
        } else {
          bars.current.forEach(bar => {
            if (active && Math.random() < 0.07) bar.target = 0.07 + Math.random() * 0.83;
            bar.h += ((active ? bar.target : 0.03) - bar.h) * (active ? 0.13 : 0.07);
          });
        }

        bars.current.forEach((bar, i) => {
          const bh = Math.max(4, bar.h * H);
          const x = gap + i * (bw + gap);
          ctx.fillStyle = active ? "#f0c040" : "#161420";
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(x, (H - bh) / 2, bw, bh, 1.5);
          else ctx.rect(x, (H - bh) / 2, bw, bh);
          ctx.fill();
        });
        raf.current = requestAnimationFrame(frame);
      }
      frame();
    });

    return () => { cancelAnimationFrame(layoutRaf); cancelAnimationFrame(raf.current); };
  }, [active, analyser]);

  return <canvas ref={ref} className="w-full h-16" />;
}

/* ─── SHARED ─── */
export interface ScoreProps {
  score: Score;
  /** How many events to show, for the reveal animation. Defaults to all. */
  revealed?: number;
  selected?: number | null;
  onNote?: (id: number) => void;
  editable?: boolean;
  title?: string;
  /** Event ids currently sounding during playback. */
  highlight?: number[];
  /** Fade notes the transcriber was unsure of (editor and review only, never exports). */
  showConfidence?: boolean;
  selectedHairpin?: number | null;
  onHairpin?: (id: number) => void;
  /** Editor "add note" mode: clicks anywhere on the page report where they landed. */
  addMode?: boolean;
  onAddAt?: (spot: { sys: number; x: number; yFromTop: number; midi: number }) => void;
  /** Tint one bar: the one being edited, so the eye stays on it. */
  focusMeasure?: number | null;
  /** The instrument: guitar is written an octave up with string numbers. */
  instrument?: string;
  /** Notes to tint, e.g. the ones under the selected crescendo. */
  rangeIds?: number[];
  /** Notes that can't be played as written (circled red in the editor). */
  issueIds?: number[];
  /** Editor: the chord symbol being edited ("measure:beat") and a click handler. */
  selectedChord?: string | null;
  onChord?: (measure: number, beat: number) => void;
}

/** Chord suggestions for a score, unless the user turned them off. */
function useChords(score: Score) {
  return useMemo(() => (score.harmony?.show === false || score.noteCount === 0 ? null : suggestChords(score)), [score]);
}

/** Chord symbols above each staff, the way lead sheets print them: one per bar,
    or two when the harmony changes mid-bar. */
function ChordSymbols({ marks, roman, topOf, lift, lastMeasure, editable, selected, onChord, xOf }: {
  marks: ChordMark[]; roman: boolean; topOf: (sys: number) => number; xOf: (measure: number, beat: number) => number;
  /** How far above the staff top to write the symbol in a given measure. */
  lift: (measure: number) => number; lastMeasure: number;
  editable?: boolean; selected?: string | null; onChord?: (measure: number, beat: number) => void;
}) {
  return (
    <>
      {marks.filter(m => m.measure <= lastMeasure).map(m => {
        const sys = Math.floor(m.measure / MEASURES_PER_SYSTEM);
        const x = xOf(m.measure, m.beat) - 5;
        const y = topOf(sys) - lift(m.measure);
        const id = `${m.measure}:${m.beat}`;
        const isSel = selected === id;
        const label = roman ? m.roman : m.name;
        return (
          <g key={id} onClick={() => editable && onChord?.(m.measure, m.beat)} data-chord={id}
            style={{ cursor: editable ? "pointer" : "default" }}>
            {editable && <rect x={x - 3} y={y - 12} width={Math.max(22, label.length * 7.4 + 6)} height="16" rx="3"
              fill={isSel ? ACCENT : "transparent"} opacity={isSel ? 0.25 : 1} />}
            <text x={x} y={y} fontFamily="Times New Roman, Georgia, serif" fontSize="12.5" fontWeight="bold"
              fill={isSel ? "#b8860b" : m.chosen ? "#1c1818" : "#2c3e78"}>{label}</text>
          </g>
        );
      })}
    </>
  );
}

const PROBLEM = "#e5484d";

const RANGE = "#f0c040";

/** A transparent layer over the page that turns a click into a page position. */
function AddLayer({ height, systems, firstTop, spacing, centre, onAddAt, toMidi = staffYToMidi }: {
  height: number; systems: number; firstTop: number; spacing: number; centre: number;
  onAddAt: (spot: { sys: number; x: number; yFromTop: number; midi: number }) => void;
  /** Pitch for a click's height from the system top (treble staff by default). */
  toMidi?: (yFromTop: number) => number;
}) {
  return (
    <rect x="0" y="0" width="688" height={height} fill="transparent" style={{ cursor: "crosshair" }}
      data-testid="add-layer"
      onClick={e => {
        const svg = (e.currentTarget as SVGRectElement).ownerSVGElement;
        const ctm = svg?.getScreenCTM();
        if (!svg || !ctm) return;
        const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
        // one system past the last is allowed, so notes can be added after the end
        const sys = Math.max(0, Math.min(systems, Math.round((pt.y - firstTop - centre) / spacing)));
        const yFromTop = pt.y - (firstTop + sys * spacing);
        onAddAt({ sys, x: Math.max(CONTENT_X0 + 2, Math.min(CONTENT_X1 - 2, pt.x)), yFromTop, midi: toMidi(yFromTop) });
      }} />
  );
}

const UNSURE_OPACITY = 0.42;

/** How wide a note's duration is on the page, for vibrato lines. */
function durationWidth(e: LaidOutEvent, score: Score) {
  return Math.max(14, beatToX(score, e.measure, e.beat + e.beats) - e.x - 4);
}



/** Crescendo / decrescendo wedges under each system. */
function Hairpins({ score, yOffset, maxOffset = yOffset, clampLow = false, topOf, selected, onHairpin, editable }: {
  score: Score; yOffset: number; maxOffset?: number; clampLow?: boolean; topOf: (sys: number) => number;
  selected?: number | null; onHairpin?: (id: number) => void; editable?: boolean;
}) {
  const H = 6;
  return (
    <>
      {score.hairpins.flatMap(h => hairpinSegments(h, score).map((seg, i) => {
        // Drop below any low notes (ledger lines) the wedge runs under.
        const under = score.events.filter(e => e.kind === "note" && e.sys === seg.sys
          && e.x >= seg.x0 - 8 && e.x <= seg.x1 + 8);
        const lowest = clampLow ? Math.max(0, ...under.map(e => e.y)) : 0;
        const y = topOf(seg.sys) + Math.min(maxOffset, Math.max(yOffset, lowest + 16));
        const open0 = (h.kind === "cresc" ? seg.from : 1 - seg.from) * H;
        const open1 = (h.kind === "cresc" ? seg.to : 1 - seg.to) * H;
        const col = h.id === selected ? ACCENT : "#555";
        return (
          <g key={`${h.id}-${i}`} onClick={() => editable && onHairpin?.(h.id)}
            style={{ cursor: editable ? "pointer" : "default" }}>
            <rect x={seg.x0 - 3} y={y - H - 4} width={seg.x1 - seg.x0 + 6} height={2 * H + 8} fill="transparent" />
            <line x1={seg.x0} y1={y - open0} x2={seg.x1} y2={y - open1} stroke={col} strokeWidth="1.2" />
            <line x1={seg.x0} y1={y + open0} x2={seg.x1} y2={y + open1} stroke={col} strokeWidth="1.2" />
          </g>
        );
      }))}
    </>
  );
}

const INK = "#1b1a19";
const SELECT = "#d39a0b";
const ACCENT = "#f0c040";
const PLAYING = "#3b82f6";

const DOTTED: Record<string, boolean> = { "w": false, "h.": true, "h": false, "q.": true, "q": false, "e.": true, "e": false, "s": false };

function ScoreHeader({ title, score, keyLabel }: { title: string; score: Score; keyLabel?: string }) {
  const conf = score.tempo.confidence;
  const meter = meterOf(score.tempo);
  const bpm = Math.round(pulseBpm(score.tempo.bpm, meter));
  return (
    <>
      <text x="344" y="24" textAnchor="middle" fontFamily="Fraunces, Georgia, serif" fontSize="14"
        fill="#1c1818" fontWeight="500" letterSpacing="0.01em">{title}</text>
      <text x="344" y="38" textAnchor="middle" fontFamily="Figtree, sans-serif" fontSize="8"
        fill="#aaa" letterSpacing="0.12em">
        {`${keyLabel ? `${keyLabel.toUpperCase()}  •  ` : ""}${score.noteCount} NOTES${conf < 0.45 && !score.tempo.fixed ? "  •  TEMPO APPROX." : ""}`}
      </text>
      {/* the metronome mark, top left above the first staff, as engraved: counts what the player counts */}
      <g aria-label={`Tempo ${bpm}`}>
        <G name={meter.den === 8 ? "metNote8thUp" : "metNoteQuarterUp"} x={18} y={58} scale={0.62} fill="#1c1818" />
        <text x={18 + glyphW(meter.den === 8 ? "metNote8thUp" : "metNoteQuarterUp", 0.62) + 3} y={58} fontFamily="Georgia, 'Times New Roman', serif" fontSize="10.5" fontWeight="bold" fill="#1c1818">
          {`= ${bpm}`}
        </text>
      </g>
    </>
  );
}

/* ─── ENGRAVED SHEET MUSIC ───
   Drawn with Bravura's own glyph outlines (noteheads, clefs, rests, flags,
   accidentals, time signatures) at SMuFL's engraving sizes: thin staff lines,
   0.12-space stems, 3.5-space stems, half-space beams. Notes are spelled for
   the key, carry accidentals for the rest of the bar, are beamed by the beat,
   and are tied across bar lines. Guitar is written an octave up on the treble
   clef with an 8 below, as in every guitar book. */

const PX = SP / 100;                         // glyph units → px
const STAFF_W = 0.11 * SP;                    // staff line
const STEM_W = ENGRAVING.stemThickness * SP;
const LEDGER_W = 0.14 * SP;
const LEDGER_EXT = 0.3 * SP;
const BEAM_H = ENGRAVING.beamThickness * SP;
const BEAM_GAP = (ENGRAVING.beamThickness + ENGRAVING.beamSpacing) * SP;
const THIN_BAR = 0.14 * SP;
const THICK_BAR = ENGRAVING.thickBarlineThickness * SP;
const STAFF_INK = "#3c3a38";

/** One Bravura glyph at (x, y) — y is the glyph's baseline. */
function G({ name, x, y, scale = 1, fill = INK, opacity }: { name: string; x: number; y: number; scale?: number; fill?: string; opacity?: number }) {
  const g = GLYPHS[name];
  if (!g) return null;
  return <path d={g.d} transform={`translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${(PX * scale).toFixed(4)})`} fill={fill} opacity={opacity} />;
}
const glyphW = (name: string, scale = 1) => (GLYPHS[name]?.w ?? 1) * SP * scale;

const HEAD: Record<string, string> = { "w": "noteheadWhole", "h.": "noteheadHalf", "h": "noteheadHalf" };
const headFor = (glyph: Glyph, harmonic: boolean) =>
  harmonic ? (glyph === "w" || glyph === "h" || glyph === "h." ? "noteheadDiamondHalf" : "noteheadDiamondBlack")
    : HEAD[glyph] ?? "noteheadBlack";
const REST: Record<string, string> = { "w": "restWhole", "h": "restHalf", "h.": "restHalf", "q": "restQuarter", "q.": "restQuarter", "e": "rest8th", "e.": "rest8th", "s": "rest16th" };

/** Where the clef, key signature and time signature end, before bar 1. */
function StaffHead({ top, clefGlyph, clef, fifths, meter, first }: {
  top: number; clefGlyph: string; clef: Clef; fifths: number; meter: Meter; first: boolean;
}) {
  const clefY = clef === "treble" ? top + 36 : top + 12;
  let x = 14 + 0.4 * SP;
  const items: React.ReactNode[] = [<G key="clef" name={clefGlyph} x={x} y={clefY} />];
  x += glyphW(clefGlyph) + 0.5 * SP;
  signatureYs(fifths, clef).forEach((s, i) => {
    const name = s.sharp ? "accidentalSharp" : "accidentalFlat";
    items.push(<G key={`k${i}`} name={name} x={x} y={top + s.y} />);
    x += glyphW(name) * 0.9;
  });
  if (first) {
    x += 0.5 * SP;
    const digits = (n: number) => String(n).split("");
    const width = (n: number) => digits(n).reduce((w, d) => w + glyphW(`timeSig${d}`), 0);
    const w = Math.max(width(meter.num), width(meter.den));
    const row = (n: number, y: number) => {
      let dx = x + (w - width(n)) / 2;
      return digits(n).map((d, i) => { const el = <G key={`${y}-${i}`} name={`timeSig${d}`} x={dx} y={top + y} />; dx += glyphW(`timeSig${d}`); return el; });
    };
    items.push(...row(meter.num, 12), ...row(meter.den, 36));
  }
  return <>{items}</>;
}

/** Five lines, bar lines and the start-of-line signs for one staff of a system. */
function EngravedStaff({ si, systems, measures, top, clefGlyph, clef, fifths, meter, numbers = true, barTo, score }: {
  si: number; systems: number; measures: number; top: number; clefGlyph: string; clef: Clef;
  fifths: number; meter: Meter; numbers?: boolean; barTo?: number; score: Score;
}) {
  const isLast = si === systems - 1;
  const first = si * MEASURES_PER_SYSTEM;
  const barEnd = (i: number) => barLeft(score, first + i) + barWidth(score, first + i);
  const right = barEnd(measures - 1);
  const bottom = barTo ?? top + 48;
  return (
    <g>
      {[0, 12, 24, 36, 48].map(ly => (
        <line key={ly} x1={14} y1={top + ly} x2={right} y2={top + ly} stroke={STAFF_INK} strokeWidth={STAFF_W} />
      ))}
      <line x1={14} y1={top} x2={14} y2={bottom} stroke={STAFF_INK} strokeWidth={THIN_BAR} />
      {Array.from({ length: measures }, (_, i) => {
        const x = barEnd(i);
        const final = isLast && i === measures - 1;
        return final ? (
          <g key={i}>
            <line x1={x - THICK_BAR / 2} y1={top} x2={x - THICK_BAR / 2} y2={bottom} stroke={STAFF_INK} strokeWidth={THICK_BAR} />
            <line x1={x - THICK_BAR - 0.4 * SP} y1={top} x2={x - THICK_BAR - 0.4 * SP} y2={bottom} stroke={STAFF_INK} strokeWidth={THIN_BAR} />
          </g>
        ) : <line key={i} x1={x} y1={top} x2={x} y2={bottom} stroke={STAFF_INK} strokeWidth={THIN_BAR} />;
      })}
      <StaffHead top={top} clefGlyph={clefGlyph} clef={clef} fifths={fifths} meter={meter} first={si === 0} />
      {numbers && si > 0 && (
        <text x={16} y={top - 8} fontSize="8" fill="#888" fontFamily="Georgia, 'Times New Roman', serif" fontStyle="italic">
          {si * MEASURES_PER_SYSTEM + 1}
        </text>
      )}
    </g>
  );
}

/** A tie or slur: a curved lens, thin at the ends and thicker in the middle. */
function Curve({ x0, y0, x1, y1, below, col, height }: { x0: number; y0: number; x1: number; y1: number; below: boolean; col: string; height?: number }) {
  const dir = below ? 1 : -1;
  const h = height ?? Math.min(1.2 * SP, 0.35 * SP + Math.abs(x1 - x0) * 0.08);
  const mid = (ENGRAVING.tieMidpointThickness) * SP;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2 + dir * h * 1.33;
  const d = `M ${x0} ${y0} Q ${cx} ${cy} ${x1} ${y1} Q ${cx} ${cy - dir * mid * 1.33} ${x0} ${y0} Z`;
  return <path d={d} fill={col} stroke={col} strokeWidth={ENGRAVING.tieEndpointThickness * SP * 0.6} />;
}

interface StaffSpec {
  key: string;
  events: LaidOutEvent[];
  top: (sys: number) => number;
  clef: Clef;
  clefGlyph: string;
  /** Semitones between sounding and written pitch (12 for guitar). */
  shift: number;
}

/** Everything drawn for one note cluster (a chord or single note). */
interface DrawnChord {
  notes: { e: LaidOutEvent; y: number; acc: string | null; flip: boolean }[];
  x: number; sys: number; measure: number; beat: number; glyph: Glyph;
  up: boolean; stemX: number; stemFrom: number; stemTo: number; headW: number; beamed: boolean;
}

/* ─── SHEET MUSIC ───
   One staff, or (grand) a treble and a bass staff per system for piano. */
export function SheetSVG({
  score, revealed, selected = null, onNote, editable, title = "Transcribed Score", highlight,
  showConfidence, selectedHairpin = null, onHairpin, addMode, onAddAt, rangeIds, issueIds,
  selectedChord = null, onChord, grand = false, focusMeasure = null, instrument,
}: ScoreProps & { grand?: boolean }) {
  const inRange = useMemo(() => new Set(rangeIds ?? []), [rangeIds]);
  const chords = useChords(score);
  const meter = meterOf(score.tempo);
  const bar = barBeats(meter);
  const shown = revealed ?? score.events.length;
  const visibleIds = useMemo(() => new Set(score.events.slice(0, shown).map(e => e.id)), [score.events, shown]);
  const lastShown = Math.max(-1, ...score.events.slice(0, shown).map(e => e.measure));
  const topOf = grand ? grandTop : staffTop;
  const problems = useMemo(() => new Set(issueIds ?? []), [issueIds]);
  const playing = useMemo(() => new Set(highlight ?? []), [highlight]);
  const usable = MEASURE_W - MEASURE_PAD * 2;

  // the key, for spelling and the key signature (the chord engine already finds it)
  const key = useMemo(() => {
    if (score.harmony?.key) return score.harmony.key;
    if (chords) return chords.key;
    return score.noteCount ? detectKey(score.events).key : null;
  }, [score, chords]);
  const fifths = keyFifths(key);

  // guitar: where each note is played, for string numbers
  const isGuitar = instrument === "guitar";
  const fingering = useMemo(() => (isGuitar ? new Map(assignFrets(score.events).map(f => [f.event.id, f])) : null), [isGuitar, score.events]);

  const staves: StaffSpec[] = useMemo(() => {
    if (!grand) {
      const c = clefFor(instrument);
      return [{ key: "t", events: score.events, top: staffTop, clef: c.clef, clefGlyph: c.glyph, shift: writtenOctaveShift(instrument) }];
    }
    const split = splitGrandStaff(score);
    return [
      { key: "t", events: split.treble, top: grandTop, clef: "treble", clefGlyph: "gClef", shift: 0 },
      { key: "b", events: split.bass, top: (s: number) => grandTop(s) + BASS_STAFF_GAP, clef: "bass", clefGlyph: "fClef", shift: 0 },
    ];
  }, [grand, score, instrument]);

  /* Lay out every staff: spelling, accidentals, stems, beams. */
  const laid = useMemo(() => staves.map(staff => {
    const events = staff.events.filter(e => (e.kind === "rest" ? e.measure <= lastShown : visibleIds.has(e.id)));
    const byMeasure = new Map<number, LaidOutEvent[]>();
    for (const e of events) (byMeasure.get(e.measure) ?? byMeasure.set(e.measure, []).get(e.measure)!).push(e);
    const chordsOut: DrawnChord[] = [];
    const beams: { chords: DrawnChord[]; line: { x0: number; y0: number; x1: number; y1: number }; up: boolean }[] = [];
    for (const [measure, list] of [...byMeasure.entries()].sort((a, b) => a[0] - b[0])) {
      const acc = new BarAccidentals(fifths);
      const clusters = new Map<number, LaidOutEvent[]>();
      for (const e of list.filter(x => x.kind === "note")) (clusters.get(e.beat) ?? clusters.set(e.beat, []).get(e.beat)!).push(e);
      const cl: DrawnChord[] = [...clusters.entries()].sort((a, b) => a[0] - b[0]).map(([beat, group]) => {
        const notes = group
          .map(e => { const sp = spell(e.midi + staff.shift, fifths, key); return { e, sp, y: staffY(sp, staff.clef) }; })
          .sort((a, b) => a.y - b.y)
          .map(n => ({ e: n.e, y: n.y, acc: acc.next(n.sp), flip: false }));
        const glyph = group[0].glyph;
        const ys = notes.map(n => n.y);
        const up = stemUp(ys);
        const flips = headSides(ys, up);
        notes.forEach((n, i) => { n.flip = flips[i]; });
        const harmonic = group.some(e => e.techniques?.includes("harmonic"));
        const headW = glyphW(headFor(glyph, harmonic));
        const x = group[0].x;
        const left = x - headW / 2;
        const stemX = up ? left + headW - STEM_W / 2 : left + STEM_W / 2;
        const stemFrom = up ? Math.max(...ys) - 0.168 * SP : Math.min(...ys) + 0.168 * SP;
        return { notes, x, sys: group[0].sys, measure, beat, glyph, up, stemX, stemFrom, stemTo: stemEnd(ys, up, flagCount(glyph)), headW, beamed: false };
      });
      // beams within the bar
      const items = [...cl.map(c => ({ beat: c.beat, beats: 0, glyph: c.glyph, kind: "note" as const, measure })),
        ...list.filter(e => e.kind === "rest").map(e => ({ beat: e.beat, beats: e.beats, glyph: e.glyph, kind: "rest" as const, measure }))];
      for (const group of beamGroups(items, meter)) {
        const members = group.filter(i => i < cl.length).map(i => cl[i]);
        if (members.length < 2 || new Set(members.map(m => m.sys)).size > 1) continue;
        const up = stemUp(members.flatMap(m => m.notes.map(n => n.y)));
        members.forEach(m => {
          m.up = up;
          const left = m.x - m.headW / 2;
          m.stemX = up ? left + m.headW - STEM_W / 2 : left + STEM_W / 2;
          m.stemFrom = up ? Math.max(...m.notes.map(n => n.y)) - 0.168 * SP : Math.min(...m.notes.map(n => n.y)) + 0.168 * SP;
          const flips = headSides(m.notes.map(n => n.y), up);
          m.notes.forEach((n, i) => { n.flip = flips[i]; });
        });
        const beam = layoutBeam(members.map(m => ({ x: m.stemX, ys: m.notes.map(n => n.y), flags: flagCount(m.glyph) })));
        members.forEach(m => { m.beamed = true; m.stemTo = beam.yAt(m.stemX); });
        beams.push({ chords: members, line: beam.line, up });
      }
      chordsOut.push(...cl);
    }
    const rests = events.filter(e => e.kind === "rest");
    return { staff, chords: chordsOut, beams, rests };
  }), [staves, fifths, key, meter, lastShown, visibleIds]);

  // chord symbols sit above the top staff, clear of its highest notes and marks
  const sheetLift = useMemo(() => {
    const high = new Map<number, number>();
    for (const c of laid[0]?.chords ?? []) {
      const top = Math.min(...c.notes.map(n => n.y), c.up ? c.stemTo : 0);
      high.set(c.measure, Math.min(high.get(c.measure) ?? 0, top));
    }
    return (m: number) => Math.max(20, 18 - (high.get(m) ?? 0));
  }, [laid]);
  const height = grand ? grandTop(score.systems - 1) + BASS_STAFF_GAP + 110 : staffTop(score.systems - 1) + 116;

  const drawChord = (c: DrawnChord, top: number, staffKey: string) => {
    const isSel = c.notes.some(n => n.e.id === selected);
    const isPlaying = c.notes.some(n => playing.has(n.e.id));
    const col = isSel ? SELECT : isPlaying ? PLAYING : INK;
    const faded = showConfidence && c.notes.every(n => isUnsure(n.e));
    const harmonic = c.notes.some(n => n.e.techniques?.includes("harmonic"));
    const head = headFor(c.glyph, harmonic);
    const left = c.x - c.headW / 2;
    const flags = flagCount(c.glyph);
    const hasStem = c.glyph !== "w";
    const tremolo = c.notes.some(n => n.e.techniques?.includes("tremolo"));
    const vibrato = c.notes.find(n => n.e.techniques?.includes("vibrato"));
    const highest = Math.min(...c.notes.map(n => n.y), hasStem && c.up ? c.stemTo : 99);
    let markY = Math.min(-0.8 * SP, highest - 0.9 * SP);           // marks stack upward from here
    const marks: React.ReactNode[] = [];
    if (harmonic) {
      const fret = c.notes.find(n => n.e.harmonicFret)?.e.harmonicFret;
      marks.push(<text key="harm" x={c.x} y={top + markY} textAnchor="middle" fontSize="8.5" fontStyle="italic"
        fontFamily="Georgia, 'Times New Roman', serif" fill={col}>{fret ? `harm. ${fret}` : "harm."}</text>);
      markY -= 1.0 * SP;
    }
    if (vibrato) {
      const width = durationWidth(vibrato.e, score);
      const step = GLYPHS.guitarVibratoStroke.w * SP;
      const n = Math.max(2, Math.floor(width / step));
      for (let i = 0; i < n; i++) marks.push(<G key={`v${i}`} name="guitarVibratoStroke" x={c.x - 4 + i * step} y={top + markY} fill={col} />);
      markY -= 0.9 * SP;
    }
    // classical-guitar string numbers, where the string isn't the obvious one:
    // above a single note, to the left of each note in a chord
    if (fingering) {
      const strings = c.notes.map(n => ({ n, f: fingering.get(n.e.id) })).filter(({ f }) => {
        if (!f || f.harmonic) return false;
        if (typeof f.event.string === "number") return true;
        // only a clearly unusual position (high up the neck when it could be played low)
        const options = positionsFor(f.event.midi);
        return options.length > 1 && f.fret >= 7 && options[0].fret <= 4;
      });
      if (c.notes.length === 1 && strings.length === 1) {
        marks.push(<G key="s0" name={`guitarString${strings[0].f!.string + 1}`} x={c.x - 0.6 * SP} y={top + markY + 0.3 * SP} scale={0.55} fill={col} />);
        markY -= 1.3 * SP;
      } else {
        strings.forEach(({ n, f }, i) => {
          const accW = n.acc ? glyphW(n.acc) + 0.2 * SP : 0;
          marks.push(<G key={`s${i}`} name={`guitarString${f!.string + 1}`} x={c.x - c.headW / 2 - accW - 1.6 * SP} y={top + n.y + 0.6 * SP} scale={0.5} fill={col} />);
        });
      }
    }
    return (
      <g key={`${staffKey}:${c.measure}:${c.beat}`} onClick={() => editable && onNote?.(c.notes[0].e.id)}
        opacity={faded ? UNSURE_OPACITY : 1} style={{ cursor: editable ? "pointer" : "default" }}
        data-chord-x={c.x}>
        {/* a generous click target */}
        {editable && (() => {
          // the heads and the stem are all clickable
          const ys = [...c.notes.map(n => n.y), hasStem ? c.stemTo : c.notes[0].y];
          const y0 = Math.min(...ys) - 8, y1 = Math.max(...ys) + 8;
          return <rect x={left - 6} y={top + y0} width={c.headW + 12} height={y1 - y0} fill="transparent" />;
        })()}
        {marks}
        {c.notes.map(n => {
          const cy = top + n.y;
          const hl = n.flip ? (c.up ? left + c.headW - STEM_W : left - c.headW + STEM_W) : left;
          const ledgers: number[] = [];
          for (let ly = -12; ly >= n.y - 3; ly -= 12) ledgers.push(ly);
          for (let ly = 60; ly <= n.y + 3; ly += 12) ledgers.push(ly);
          const unsure = showConfidence && !faded && isUnsure(n.e);
          const ncol = n.e.id === selected ? SELECT : playing.has(n.e.id) ? PLAYING : col;
          const accX = left - 0.25 * SP - glyphW(n.acc ?? "accidentalSharp");
          return (
            <g key={n.e.id} opacity={unsure ? UNSURE_OPACITY : 1}>
              {(n.e.id === selected || playing.has(n.e.id)) && <circle cx={hl + c.headW / 2} cy={cy} r={0.95 * SP} fill={ncol} opacity="0.2" />}
              {inRange.has(n.e.id) && <rect x={hl - 3} y={cy - 8} width={c.headW + 6} height="16" rx="4" fill={RANGE} opacity="0.28" />}
              {problems.has(n.e.id) && <circle cx={hl + c.headW / 2} cy={cy} r={0.85 * SP} fill="none" stroke={PROBLEM} strokeWidth="1.3" strokeDasharray="3 2" />}
              {ledgers.map(ly => (
                <line key={ly} x1={Math.min(hl, left) - LEDGER_EXT} x2={Math.max(hl, left) + c.headW + LEDGER_EXT} y1={top + ly} y2={top + ly}
                  stroke={STAFF_INK} strokeWidth={LEDGER_W} />
              ))}
              {n.acc && <G name={n.acc} x={accX} y={cy} fill={ncol} />}
              <G name={head} x={hl} y={cy} fill={ncol} />
              {DOTTED[c.glyph] && <G name="augmentationDot" x={left + c.headW + 0.35 * SP + (c.notes.some(m => m.flip) && c.up ? c.headW : 0)} y={n.y % 12 === 0 ? cy - 6 : cy} fill={ncol} />}
            </g>
          );
        })}
        {hasStem && <line x1={c.stemX} y1={top + c.stemFrom} x2={c.stemX} y2={top + c.stemTo} stroke={col} strokeWidth={STEM_W} />}
        {hasStem && !c.beamed && flags > 0 && (
          <G name={`flag${flags === 2 ? "16th" : "8th"}${c.up ? "Up" : "Down"}`} x={c.stemX - STEM_W / 2} y={top + c.stemTo + (c.up ? -0.04 : 0.13) * SP} fill={col} />
        )}
        {tremolo && (
          <G name="tremolo3" x={hasStem ? c.stemX : c.x} y={top + (hasStem ? (c.stemFrom + c.stemTo) / 2 : Math.min(...c.notes.map(n => n.y)) - 2 * SP)} fill={col} />
        )}
      </g>
    );
  };

  return (
    <svg viewBox={`0 0 688 ${height}`} className="w-full" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="688" height={height} fill="#ffffff" />
      <ScoreHeader title={title} score={score} keyLabel={key ? keyName(key) : undefined} />

      {focusMeasure !== null && focusMeasure >= 0 && focusMeasure < score.measures && (
        <FocusBar measure={focusMeasure} top={topOf(Math.floor(focusMeasure / MEASURES_PER_SYSTEM)) - 14}
          height={(grand ? BASS_STAFF_GAP : 0) + 76} score={score} />
      )}

      {chords && (
        <ChordSymbols marks={chords.marks} roman={score.harmony?.labels === "roman"} topOf={topOf} xOf={(m, b) => beatToX(score, m, b)}
          lift={sheetLift} lastMeasure={lastShown}
          editable={editable} selected={selectedChord} onChord={onChord} />
      )}

      {Array.from({ length: score.systems }, (_, si) => {
        const measures = Math.min(MEASURES_PER_SYSTEM, score.measures - si * MEASURES_PER_SYSTEM);
        if (!grand) {
          const s = staves[0];
          return <EngravedStaff key={si} si={si} systems={score.systems} top={staffTop(si)} measures={measures}
            clefGlyph={s.clefGlyph} clef={s.clef} fifths={fifths} meter={meter} score={score} />;
        }
        const t = grandTop(si), h = BASS_STAFF_GAP + 48;
        return (
          <g key={si}>
            <EngravedStaff si={si} systems={score.systems} top={t} measures={measures} clefGlyph="gClef" clef="treble"
              fifths={fifths} meter={meter} barTo={t + h} score={score} />
            <EngravedStaff si={si} systems={score.systems} top={t + BASS_STAFF_GAP} measures={measures} clefGlyph="fClef" clef="bass"
              fifths={fifths} meter={meter} numbers={false} score={score} />
            {/* brace joining the two staves */}
            <G name="brace" x={4} y={t + h} scale={h / (4 * SP)} fill={STAFF_INK} />
          </g>
        );
      })}

      {laid.map(({ staff, chords: cl, beams, rests }) => (
        <g key={staff.key}>
          {rests.map(e => {
            const name = REST[e.glyph] ?? "restQuarter";
            const top = staff.top(e.sys);
            const baseline = name === "restWhole" ? 12 : 24;
            return (
              <g key={e.id}>
                <G name={name} x={e.x - glyphW(name) / 2} y={top + baseline} fill="#2a2a2a" />
                {DOTTED[e.glyph] && <G name="augmentationDot" x={e.x + glyphW(name) / 2 + 0.3 * SP} y={top + 18} fill="#2a2a2a" />}
              </g>
            );
          })}

          {/* beams */}
          {beams.map((b, bi) => {
            const top = staff.top(b.chords[0].sys);
            const col = b.chords.some(c => c.notes.some(n => n.e.id === selected)) ? SELECT : INK;
            const dir = b.up ? 1 : -1;                         // secondary beams sit toward the notes
            const yAt = (x: number) => b.line.y0 + (b.line.y1 - b.line.y0) * (x - b.line.x0) / Math.max(1, b.line.x1 - b.line.x0);
            const poly = (x0: number, x1: number, off: number) => {
              const a = top + yAt(x0) + off, c = top + yAt(x1) + off;
              const h = dir * BEAM_H;
              return `${x0 - STEM_W / 2},${a} ${x1 + STEM_W / 2},${c} ${x1 + STEM_W / 2},${c + h} ${x0 - STEM_W / 2},${a + h}`;
            };
            const secondary: React.ReactNode[] = [];
            b.chords.forEach((c, i) => {
              if (c.glyph !== "s") return;
              const next = b.chords[i + 1], prev = b.chords[i - 1];
              if (next?.glyph === "s") secondary.push(<polygon key={`s${i}`} points={poly(c.stemX, next.stemX, dir * BEAM_GAP)} fill={col} />);
              else if (prev?.glyph !== "s") {
                // a lone sixteenth gets a short hook toward its neighbour
                const toward = next ? 1 : -1;
                const x1 = c.stemX + toward * 0.9 * SP;
                secondary.push(<polygon key={`h${i}`} points={poly(Math.min(c.stemX, x1), Math.max(c.stemX, x1), dir * BEAM_GAP)} fill={col} />);
              }
            });
            return (
              <g key={`b${bi}`}>
                <polygon points={poly(b.line.x0, b.line.x1, 0)} fill={col} />
                {secondary}
              </g>
            );
          })}

          {cl.map(c => drawChord(c, staff.top(c.sys), staff.key))}

          {/* ties into the next bar(s) */}
          {cl.flatMap(c => c.notes.filter(n => n.e.tie).map(n => {
            const top = staff.top(c.sys);
            const pieces = tiePieces(n.e.tie!, bar);
            const out: React.ReactNode[] = [];
            let fromX = c.x + c.headW / 2 + 1, fromSys = c.sys;
            const below = c.up;
            const yOff = below ? 0.5 * SP : -0.5 * SP;
            pieces.forEach((p, i) => {
              const m = c.measure + p.barOffset;
              if (m >= score.measures) return;
              const sys = Math.floor(m / MEASURES_PER_SYSTEM);
              const ptop = staff.top(sys);
              const x = beatToX(score, m, p.beat);
              const head = HEAD[p.glyph] ?? "noteheadBlack";
              const hw = glyphW(head);
              const cy = ptop + n.y;
              const pieceUp = c.up;
              const sx = pieceUp ? x - hw / 2 + hw - STEM_W / 2 : x - hw / 2 + STEM_W / 2;
              const sTo = stemEnd([n.y], pieceUp, flagCount(p.glyph));
              const ncol = n.e.id === selected ? SELECT : INK;
              // the tie curve, broken at the end of a line if it crosses one
              if (sys === fromSys) out.push(<Curve key={`t${i}`} x0={fromX} y0={top + n.y + yOff} x1={x - hw / 2 - 1} y1={ptop + n.y + yOff} below={below} col={ncol} />);
              else {
                out.push(<Curve key={`ta${i}`} x0={fromX} y0={staff.top(fromSys) + n.y + yOff} x1={CONTENT_X1 + 4} y1={staff.top(fromSys) + n.y + yOff} below={below} col={ncol} />);
                out.push(<Curve key={`tb${i}`} x0={CONTENT_X0 - 6} y0={cy + yOff} x1={x - hw / 2 - 1} y1={cy + yOff} below={below} col={ncol} />);
              }
              const ledgers: number[] = [];
              for (let ly = -12; ly >= n.y - 3; ly -= 12) ledgers.push(ly);
              for (let ly = 60; ly <= n.y + 3; ly += 12) ledgers.push(ly);
              out.push(
                <g key={`p${i}`} onClick={() => editable && onNote?.(n.e.id)} style={{ cursor: editable ? "pointer" : "default" }}>
                  {ledgers.map(ly => <line key={ly} x1={x - hw / 2 - LEDGER_EXT} x2={x + hw / 2 + LEDGER_EXT} y1={ptop + ly} y2={ptop + ly} stroke={STAFF_INK} strokeWidth={LEDGER_W} />)}
                  <G name={head} x={x - hw / 2} y={cy} fill={ncol} />
                  {p.glyph !== "w" && <line x1={sx} y1={cy + (pieceUp ? -2 : 2)} x2={sx} y2={ptop + sTo} stroke={ncol} strokeWidth={STEM_W} />}
                  {flagCount(p.glyph) > 0 && <G name={`flag${flagCount(p.glyph) === 2 ? "16th" : "8th"}${pieceUp ? "Up" : "Down"}`} x={sx - STEM_W / 2} y={ptop + sTo} fill={ncol} />}
                  {DOTTED[p.glyph] && <G name="augmentationDot" x={x + hw / 2 + 0.35 * SP} y={n.y % 12 === 0 ? cy - 6 : cy} fill={ncol} />}
                </g>
              );
              fromX = x + hw / 2 + 1; fromSys = sys;
            });
            return <g key={`tie${n.e.id}`}>{out}</g>;
          }))}

          {/* hammer-on / pull-off slurs, above the notes with H / P (guitar-book style) */}
          {cl.flatMap(c => c.notes.filter(n => n.e.techniques?.some(t => t === "hammer_on" || t === "pull_off")).map(n => {
            const top = staff.top(c.sys);
            const label = n.e.techniques.includes("hammer_on") ? "H" : "P";
            const src = legatoSource(staff.events.filter(e => visibleIds.has(e.id)), n.e);
            const srcChord = src ? cl.find(x => x.notes.some(m => m.e.id === src.id)) : undefined;
            const srcNote = srcChord?.notes.find(m => m.e.id === src!.id);
            const below = !c.up;
            const off = below ? 0.8 * SP : -0.8 * SP;
            const x1 = c.x, y1 = top + n.y + off;
            const [x0, y0] = srcChord && srcNote && srcChord.sys === c.sys && srcChord.x < c.x
              ? [srcChord.x, top + srcNote.y + off] : [c.x - 2 * SP, y1];
            const col = n.e.id === selected ? SELECT : INK;
            const peak = below ? Math.max(y0, y1) + 0.9 * SP : Math.min(y0, y1) - 0.9 * SP;
            return (
              <g key={`sl${n.e.id}`}>
                <Curve x0={x0} y0={y0} x1={x1} y1={y1} below={below} col={col} />
                <text x={(x0 + x1) / 2} y={below ? peak + 9 : peak - 3} textAnchor="middle" fontSize="7.5"
                  fontFamily="Figtree, sans-serif" fontWeight="700" fill={col}>{label}</text>
              </g>
            );
          }))}
        </g>
      ))}

      <Hairpins score={score} yOffset={grand ? 70 : 70} maxOffset={grand ? 76 : 106} clampLow={!grand} topOf={topOf}
        selected={selectedHairpin} onHairpin={onHairpin} editable={editable} />
      {addMode && onAddAt && (() => {
        // a click's height → the written note there, then back to sounding pitch, in the key
        const s0 = staves[0];
        const withKey = (natural: number) => {
          const sp = spell(natural, 0);
          const sig = signatureLetters(fifths).includes(sp.letter) ? (fifths > 0 ? 1 : -1) : 0;
          return natural + sig;
        };
        const toMidi = grand
          ? (y: number) => withKey(y > 48 + (BASS_STAFF_GAP - 48) / 2 ? bassStaffYToMidi(y - BASS_STAFF_GAP) : staffYToMidi(y))
          : (y: number) => withKey(s0.clef === "bass" ? bassStaffYToMidi(y) : staffYToMidi(y)) - s0.shift;
        return (
          <AddLayer height={height} systems={score.systems} firstTop={FIRST_STAFF_Y}
            spacing={grand ? GRAND_SPACING : STAFF_SPACING} centre={grand ? (BASS_STAFF_GAP + 48) / 2 : 24}
            onAddAt={onAddAt} toMidi={toMidi} />
        );
      })()}
    </svg>
  );
}

/** Piano grand staff: SheetSVG with a bass staff. */
export function GrandStaffSVG(props: ScoreProps) {
  return <SheetSVG title="Piano Score" {...props} grand />;
}

/** A soft tint behind the bar being edited. */
function FocusBar({ measure, top, height, score }: { measure: number; top: number; height: number; score: Score }) {
  return <rect x={barLeft(score, measure) + 1} y={top} width={barWidth(score, measure) - 2} height={height}
    rx="4" fill="#f0c040" opacity="0.09" data-testid="focus-bar" />;
}

/* ─── GUITAR TAB ───
   Six thin lines with the TAB clef, fret numbers on the strings, and the
   rhythm under the staff (stems, beams and flags) as in modern guitar books.
   Techniques: h / p slurs, harmonics in angle brackets with "Harm.", vibrato
   as a wiggle line, tremolo slashes on the rhythm stem. */
export function TabSVG({
  score, revealed, selected = null, onNote, editable, title = "Guitar Tablature", highlight,
  showConfidence, selectedHairpin = null, onHairpin, addMode, onAddAt, rangeIds, issueIds,
  selectedChord = null, onChord, focusMeasure = null,
}: ScoreProps) {
  const shown = revealed ?? score.events.length;
  const height = tabTop(score.systems - 1) + 92;
  const chords = useChords(score);
  const meter = meterOf(score.tempo);
  const bar = barBeats(meter);
  const problems = useMemo(() => new Set(issueIds ?? []), [issueIds]);
  const playing = useMemo(() => new Set(highlight ?? []), [highlight]);
  const inRange = useMemo(() => new Set(rangeIds ?? []), [rangeIds]);
  // Finger the whole piece once; the reveal animation only chooses how much to show.
  const fingering = useMemo(() => assignFrets(score.events), [score.events]);
  const assigned = useMemo(() => {
    const visible = new Set(score.events.slice(0, shown).map(e => e.id));
    return fingering.filter(a => visible.has(a.event.id));
  }, [fingering, score.events, shown]);
  const LINE = 10;                                         // tab line spacing (px)
  const RHYTHM_TOP = 5 * LINE + 7;                         // where rhythm stems start, below the lowest string
  const RHYTHM_LEN = 2.6 * SP;

  // rhythm: one stem per chord, beamed by the beat
  const rhythm = useMemo(() => {
    const visibleNotes = score.events.slice(0, shown).filter(e => e.kind === "note");
    const byMeasure = new Map<number, LaidOutEvent[]>();
    for (const e of visibleNotes) (byMeasure.get(e.measure) ?? byMeasure.set(e.measure, []).get(e.measure)!).push(e);
    const stems: { x: number; sys: number; glyph: Glyph; beamed: boolean; id: number }[] = [];
    const beams: { xs: number[]; sys: number; sixteenths: boolean[] }[] = [];
    for (const [m, list] of byMeasure) {
      const seen = new Map<number, LaidOutEvent>();
      for (const e of list) if (!seen.has(e.beat)) seen.set(e.beat, e);
      const cl = [...seen.values()].sort((a, b) => a.beat - b.beat);
      const rests = score.events.filter(e => e.kind === "rest" && e.measure === m);
      const items = [...cl.map(e => ({ beat: e.beat, beats: e.beats, glyph: e.glyph, kind: "note" as const, measure: m })),
        ...rests.map(e => ({ beat: e.beat, beats: e.beats, glyph: e.glyph, kind: "rest" as const, measure: m }))];
      const groupOf = new Map<number, number>();
      beamGroups(items, meter).forEach((g, gi) => g.filter(i => i < cl.length).forEach(i => groupOf.set(i, gi)));
      const groups = new Map<number, number[]>();
      cl.forEach((e, i) => {
        stems.push({ x: e.x, sys: e.sys, glyph: e.glyph, beamed: groupOf.has(i), id: e.id });
        if (groupOf.has(i)) (groups.get(groupOf.get(i)!) ?? groups.set(groupOf.get(i)!, []).get(groupOf.get(i)!)!).push(i);
      });
      for (const idx of groups.values()) if (idx.length > 1) beams.push({ xs: idx.map(i => cl[i].x), sys: cl[idx[0]].sys, sixteenths: idx.map(i => cl[i].glyph === "s") });
    }
    return { stems, beams };
  }, [score.events, shown, meter]);

  return (
    <svg viewBox={`0 0 688 ${height}`} className="w-full" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="688" height={height} fill="#ffffff" />
      <ScoreHeader title={title} score={score} keyLabel={chords ? keyName(chords.key) : undefined} />

      {chords && (
        <ChordSymbols marks={chords.marks} roman={score.harmony?.labels === "roman"} topOf={tabTop}
          lift={() => 22} xOf={(m, b) => beatToX(score, m, b)} lastMeasure={Math.max(-1, ...score.events.slice(0, shown).map(e => e.measure))}
          editable={editable} selected={selectedChord} onChord={onChord} />
      )}
      <text x="344" y="50" textAnchor="middle" fontFamily="Figtree, sans-serif" fontSize="7.5"
        fill="#bbb" letterSpacing="0.1em">STANDARD TUNING · E A D G B E</text>
      {focusMeasure !== null && focusMeasure >= 0 && focusMeasure < score.measures && (
        <FocusBar measure={focusMeasure} top={tabTop(Math.floor(focusMeasure / MEASURES_PER_SYSTEM)) - 10} height={92} score={score} />
      )}

      {Array.from({ length: score.systems }, (_, si) => {
        const top = tabTop(si);
        const measures = Math.min(MEASURES_PER_SYSTEM, score.measures - si * MEASURES_PER_SYSTEM);
        const barEnd = (i: number) => barLeft(score, si * MEASURES_PER_SYSTEM + i) + barWidth(score, si * MEASURES_PER_SYSTEM + i);
        const right = barEnd(measures - 1);
        const isLast = si === score.systems - 1;
        return (
          <g key={si}>
            {[0, 1, 2, 3, 4, 5].map(i => (
              <line key={i} x1={14} y1={top + i * LINE} x2={right} y2={top + i * LINE} stroke="#5a5856" strokeWidth={0.9} />
            ))}
            <line x1={14} y1={top} x2={14} y2={top + 5 * LINE} stroke={STAFF_INK} strokeWidth={THIN_BAR} />
            {Array.from({ length: measures }, (_, i) => {
              const x = barEnd(i);
              const final = isLast && i === measures - 1;
              return final ? (
                <g key={i}>
                  <line x1={x - THICK_BAR / 2} y1={top} x2={x - THICK_BAR / 2} y2={top + 5 * LINE} stroke={STAFF_INK} strokeWidth={THICK_BAR} />
                  <line x1={x - THICK_BAR - 0.4 * SP} y1={top} x2={x - THICK_BAR - 0.4 * SP} y2={top + 5 * LINE} stroke={STAFF_INK} strokeWidth={THIN_BAR} />
                </g>
              ) : <line key={i} x1={x} y1={top} x2={x} y2={top + 5 * LINE} stroke={STAFF_INK} strokeWidth={THIN_BAR} />;
            })}
            <G name="6stringTabClef" x={20} y={top + 2.5 * LINE} scale={0.83} fill={STAFF_INK} />
            {si === 0 && (
              <>
                <G name={`timeSig${meter.num}`} x={48} y={top + 1.25 * LINE} scale={0.95} fill={STAFF_INK} />
                <G name={`timeSig${meter.den}`} x={48} y={top + 3.75 * LINE} scale={0.95} fill={STAFF_INK} />
              </>
            )}
            {si > 0 && <text x={16} y={top - 8} fontSize="8" fill="#888" fontFamily="Georgia, serif" fontStyle="italic">{si * MEASURES_PER_SYSTEM + 1}</text>}
          </g>
        );
      })}

      {/* rhythm stems, beams and flags under the staff */}
      {rhythm.stems.map(s => {
        const top = tabTop(s.sys) + RHYTHM_TOP;
        const col = s.id === selected ? SELECT : "#444";
        if (s.glyph === "w") return null;
        const halfish = s.glyph === "h" || s.glyph === "h.";
        const flags = flagCount(s.glyph);
        return (
          <g key={`r${s.id}`}>
            <line x1={s.x} y1={top + (halfish ? 0.9 * SP : 0)} x2={s.x} y2={top + RHYTHM_LEN} stroke={col} strokeWidth={STEM_W} />
            {!s.beamed && flags > 0 && <G name={`flag${flags === 2 ? "16th" : "8th"}Down`} x={s.x - STEM_W / 2} y={top + RHYTHM_LEN} scale={0.75} fill={col} />}
            {DOTTED[s.glyph] && <G name="augmentationDot" x={s.x + 0.4 * SP} y={top + RHYTHM_LEN - 2} scale={0.8} fill={col} />}
          </g>
        );
      })}
      {rhythm.beams.map((b, i) => {
        const y = tabTop(b.sys) + RHYTHM_TOP + RHYTHM_LEN;
        return (
          <g key={`rb${i}`}>
            <rect x={b.xs[0] - STEM_W / 2} y={y - BEAM_H * 0.8} width={b.xs[b.xs.length - 1] - b.xs[0] + STEM_W} height={BEAM_H * 0.8} fill="#444" />
            {b.sixteenths.map((s, k) => s && b.sixteenths[k + 1]
              ? <rect key={k} x={b.xs[k] - STEM_W / 2} y={y - BEAM_H * 0.8 - BEAM_GAP * 0.8} width={b.xs[k + 1] - b.xs[k] + STEM_W} height={BEAM_H * 0.8} fill="#444" />
              : null)}
          </g>
        );
      })}

      {assigned.map(({ event, string, fret, harmonic }) => {
        const top = tabTop(event.sys);
        const cy = top + string * LINE;
        const isSel = event.id === selected;
        const isPlaying = playing.has(event.id);
        const col = isSel ? SELECT : isPlaying ? PLAYING : INK;
        const label = harmonic ? `<${fret}>` : String(fret);
        const w = 4 + label.length * 5.6;
        const legato = event.techniques?.find(t => t === "hammer_on" || t === "pull_off");
        const source = legato ? legatoSource(score.events.slice(0, shown), event) : null;
        const sourceSpot = source ? assigned.find(a => a.event.id === source.id) : undefined;

        return (
          <g key={event.id}
            onClick={() => editable && onNote?.(event.id)}
            opacity={showConfidence && isUnsure(event) ? UNSURE_OPACITY : 1}
            style={{ cursor: editable ? "pointer" : "default" }}>
            {(isSel || isPlaying) && <circle cx={event.x} cy={cy} r="9" fill={col} opacity="0.22" />}
            {inRange.has(event.id) && <rect x={event.x - w / 2 - 3} y={cy - 8} width={w + 6} height="16" rx="4" fill={RANGE} opacity="0.3" />}
            {problems.has(event.id) && <rect x={event.x - w / 2 - 3} y={cy - 8} width={w + 6} height="16" rx="4" fill="none" stroke={PROBLEM} strokeWidth="1.3" strokeDasharray="3 2" />}
            {legato && (() => {
              const letter = legato === "hammer_on" ? "H" : "P";
              const [x0, y0] = sourceSpot && source && source.sys === event.sys && source.x < event.x
                ? [source.x + 2, top + sourceSpot.string * LINE - 6] : [event.x - 18, cy - 6];
              const peak = Math.min(y0, cy - 6) - 7;
              return (
                <g>
                  <Curve x0={x0} y0={y0} x1={event.x - 2} y1={cy - 6} below={false} col={col} height={5} />
                  <text x={(x0 + event.x) / 2} y={peak - 1} textAnchor="middle" fontSize="7" fontFamily="Figtree, sans-serif" fontWeight="700" fill={col}>{letter}</text>
                </g>
              );
            })()}
            {event.techniques?.includes("vibrato") && (() => {
              const width = durationWidth(event, score);
              const n = Math.max(2, Math.floor(width / (GLYPHS.guitarVibratoStroke.w * SP)));
              return Array.from({ length: n }, (_, i) => (
                <G key={i} name="guitarVibratoStroke" x={event.x - 4 + i * GLYPHS.guitarVibratoStroke.w * SP} y={top - 8} fill={col} />
              ));
            })()}
            {harmonic && <text x={event.x} y={top - (event.techniques?.includes("vibrato") ? 16 : 7)} textAnchor="middle" fontSize="7"
              fontStyle="italic" fontFamily="Georgia, serif" fill={col}>Harm.</text>}
            {event.techniques?.includes("tremolo") && (
              <G name="tremolo3" x={event.x} y={top + RHYTHM_TOP + RHYTHM_LEN * 0.55} scale={0.7} fill={col} />
            )}
            <rect x={event.x - w / 2} y={cy - 5.5} width={w} height="11" fill="white" />
            <text x={event.x} y={cy + 3.4} textAnchor="middle" fontSize="9.5"
              fontFamily="'Helvetica Neue', Arial, sans-serif" fontWeight="500" fill={col}>{label}</text>
          </g>
        );
      })}

      <Hairpins score={score} yOffset={RHYTHM_TOP + RHYTHM_LEN + 9} topOf={tabTop} selected={selectedHairpin}
        onHairpin={onHairpin} editable={editable} />
      {addMode && onAddAt && (
        <AddLayer height={height} systems={score.systems} firstTop={FIRST_TAB_Y} spacing={TAB_SPACING}
          centre={25} onAddAt={onAddAt} />
      )}
    </svg>
  );
}

/** Pick the renderer for a notation view. */
export function rendererFor(view: string) {
  return view === "tab" ? TabSVG : view === "grand" ? GrandStaffSVG : SheetSVG;
}

export { CONTENT_X0, CONTENT_X1, MEASURE_W };
