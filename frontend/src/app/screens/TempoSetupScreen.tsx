import { useEffect, useRef, useState, type ReactNode } from "react";
import { Headphones, Play, Square } from "lucide-react";

import { Btn, NavBar, Screen } from "../components/Shell";
import {
  BeatClock, TEMPO_MARKS, saveSetup, tapTempo, tempoName,
  type BeatState, type MetronomeMode, type TempoSetup,
} from "../lib/metronome";
import { METERS, meterLabel, quarterBpm, type Meter } from "../lib/rhythm";

/* ─── SCREEN: TEMPO & TIME SIGNATURE ───
   Before recording: the tempo and time signature (or "detect"), a count-in and
   a metronome. Telling Tabify the tempo makes the rhythm far more reliable than
   detecting it afterwards. */
export default function TempoSetupScreen({ setup, onChange, onBack, onContinue }: {
  setup: TempoSetup; onChange: (next: TempoSetup) => void; onBack: () => void; onContinue: () => void;
}) {
  const [taps, setTaps] = useState<number[]>([]);
  const meter = setup.meter ?? { num: 4, den: 4 };
  const unit = meter.den === 8 ? "♪" : "♩";
  const noTempo = setup.bpm === null;
  const set = (patch: Partial<TempoSetup>) => {
    const next = { ...setup, ...patch };
    onChange(next);
    saveSetup(next);
  };

  function tap() {
    const now = performance.now() / 1000;
    const recent = [...taps.filter(t => now - t < 3), now];
    setTaps(recent);
    const bpm = tapTempo(recent);
    if (bpm) set({ bpm });
  }

  const marks = setup.bpm !== null && !TEMPO_MARKS.includes(setup.bpm) ? [...TEMPO_MARKS, setup.bpm].sort((a, b) => a - b) : TEMPO_MARKS;
  const anySound = !noTempo && ((setup.countIn > 0 && setup.countInSound) || setup.metronome === "sound");

  return (
    <Screen>
      <NavBar onBack={onBack} title="Tempo" />
      <div className="flex-1 flex flex-col items-center px-6 py-10">
        <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-2xl text-[#f0ece4] mb-2 text-center">
          Tempo &amp; time signature
        </h2>
        <p className="text-[#9490a0] text-sm mb-8 text-center max-w-md">
          If you know them, set them here — the rhythm comes out much more accurately. Not sure? Leave them on
          detect and Tabify will work them out.
        </p>

        <div className="w-full max-w-md flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Tempo">
              <div className="flex gap-2">
                <select aria-label="Tempo" value={setup.bpm ?? ""}
                  onChange={e => set({ bpm: e.target.value ? Number(e.target.value) : null })}
                  className={select}>
                  <option value="">Detect automatically</option>
                  {marks.map(t => <option key={t} value={t}>{unit} = {t} · {tempoName(t)}</option>)}
                </select>
                <button type="button" onClick={tap} title="Tap the beat a few times to set the tempo"
                  className="px-3 rounded-xl bg-white/5 border border-white/10 text-xs text-[#9490a0] hover:text-[#f0ece4] hover:border-white/20 transition-colors">
                  Tap
                </button>
              </div>
            </Labeled>
            <Labeled label="Time signature">
              <select aria-label="Time signature" value={setup.meter ? meterLabel(setup.meter) : ""}
                onChange={e => set({ meter: METERS.find(m => meterLabel(m) === e.target.value) ?? null })}
                className={select}>
                <option value="">Detect automatically</option>
                {METERS.map(m => <option key={meterLabel(m)} value={meterLabel(m)}>{meterLabel(m)}{m.den === 8 ? " (count 6)" : ""}</option>)}
              </select>
            </Labeled>
          </div>
          {taps.length > 0 && taps.length < 3 && <p className="text-[11px] text-[#5e5a70] -mt-3">Keep tapping…</p>}

          <Section title="Count-in" hint="Clicks off a bar or two before you play, so you start in time."
            disabled={noTempo}>
            <Segmented value={String(setup.countIn)} disabled={noTempo} label="Count-in"
              options={[["0", "Off"], ["1", "1 bar"], ["2", "2 bars"]]}
              onChange={v => set({ countIn: Number(v) as 0 | 1 | 2 })} />
            <Check checked={setup.countInSound} disabled={noTempo || setup.countIn === 0}
              onChange={v => set({ countInSound: v })}>Play the count-in as clicks (otherwise on screen only)</Check>
          </Section>

          <Section title="Metronome while you play" hint="Keeps the beat in front of you the whole take." disabled={noTempo}>
            <Segmented value={setup.metronome} disabled={noTempo} label="Metronome"
              options={[["off", "Off"], ["visual", "On screen"], ["sound", "On screen + click"]]}
              onChange={v => set({ metronome: v as MetronomeMode })} />
          </Section>

          {noTempo && (
            <p className="text-[12px] text-[#5e5a70] -mt-2">Choose a tempo to use the count-in and metronome.</p>
          )}
          {anySound && (
            <p className="flex items-start gap-2 text-[12px] text-[#e8d9a8] bg-[#f0c040]/8 border border-[#f0c040]/22 rounded-xl px-3 py-2.5">
              <Headphones size={14} className="shrink-0 mt-0.5" />
              <span>Wear headphones if you can, so the mic doesn't pick up the clicks. If it does, Tabify removes
                them from the notes — but headphones are the safest.</span>
            </p>
          )}

          {!noTempo && <Preview bpm={quarterBpm(setup.bpm!, meter)} meter={meter} sound={setup.metronome === "sound" || setup.countInSound} />}

          <Btn variant="primary" onClick={onContinue} className="justify-center mt-2">Continue to recording</Btn>
        </div>
      </div>
    </Screen>
  );
}

const select = "flex-1 min-w-0 w-full bg-[#0e0e12] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-[#f0ece4] outline-none focus:border-[#f0c040]/45";

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[#5e5a70] text-[10px] uppercase tracking-widest mb-2 block">{label}</span>
      {children}
    </label>
  );
}

function Section({ title, hint, disabled, children }: { title: string; hint: string; disabled?: boolean; children: ReactNode }) {
  return (
    <div className={`rounded-2xl bg-[#0e0e14] border border-white/6 p-4 flex flex-col gap-3 ${disabled ? "opacity-45" : ""}`}>
      <div>
        <p className="text-[#f0ece4] text-sm font-medium">{title}</p>
        <p className="text-[#5e5a70] text-xs">{hint}</p>
      </div>
      {children}
    </div>
  );
}

export function Segmented({ value, options, onChange, disabled, label }: {
  value: string; options: [string, string][]; onChange: (v: string) => void; disabled?: boolean; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1 rounded-xl bg-black/40 p-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} disabled={disabled}
          onClick={() => onChange(v)}
          className={`rounded-lg px-2 py-1.5 text-xs transition-colors disabled:cursor-not-allowed ${
            value === v ? "bg-[#f0c040] text-black font-medium" : "text-[#9490a0] hover:text-[#f0ece4]"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Check({ checked, onChange, disabled, children }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className={`flex items-start gap-2.5 text-xs ${disabled ? "text-[#3c3850]" : "text-[#9490a0]"}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)}
        className="mt-0.5 accent-[#f0c040]" />
      <span>{children}</span>
    </label>
  );
}

/** Play the chosen tempo for a moment, with the beat display, before recording. */
function Preview({ bpm, meter, sound }: { bpm: number; meter: Meter; sound: boolean }) {
  const [on, setOn] = useState(false);
  const beat = useBeatClock(on ? { bpm, meter, sound } : null);
  return (
    <div className="flex items-center justify-between gap-3">
      <BeatDisplay meter={meter} state={beat} />
      <Btn variant="secondary" onClick={() => setOn(v => !v)} icon={on ? <Square size={12} /> : <Play size={12} />}>
        {on ? "Stop" : "Try the tempo"}
      </Btn>
    </div>
  );
}

/** A practice clock on its own AudioContext (the setup screen and the record
    screen before recording). Returns the live beat, or null when stopped. */
export function useBeatClock(opts: { bpm: number; meter: Meter; sound: boolean } | null): BeatState | null {
  const [state, setState] = useState<BeatState | null>(null);
  const key = opts ? `${opts.bpm}|${opts.meter.num}/${opts.meter.den}` : "";
  const clockRef = useRef<BeatClock | null>(null);
  useEffect(() => {
    if (!opts) { setState(null); return; }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const clock = new BeatClock(ctx, { bpm: opts.bpm, meter: opts.meter, countInBars: 0, countInSound: false, metronome: opts.sound ? "sound" : "visual" });
    clockRef.current = clock;
    clock.start();
    let raf = 0;
    let last = "";
    const tick = () => {
      const st = clock.state();
      const key = `${st.pulse}|${st.countInLeft}|${st.playing}`;
      if (key !== last) { last = key; setState(st); }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); clock.stop(); clockRef.current = null; void ctx.close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, opts === null]);
  useEffect(() => { if (clockRef.current && opts) clockRef.current.metronomeSound = opts.sound; }, [opts?.sound]);
  return state;
}

/** "1 2 3 4" with the current beat bold, and the time signature beside it. */
export function BeatDisplay({ meter, state, big = false }: { meter: Meter; state: BeatState | null; big?: boolean }) {
  const counts = Array.from({ length: meter.num }, (_, i) => i);
  const active = state && state.pulse >= 0 ? state.pulse : -1;
  return (
    <div className="flex items-stretch gap-2" data-testid="beat-display">
      <div className={`flex items-center gap-1 rounded-xl border border-white/10 bg-[#0e0e14] ${big ? "px-4 py-2.5" : "px-3 py-2"}`}
        aria-label={active >= 0 ? `Beat ${active + 1}` : "Beats"} role="status">
        {counts.map(i => (
          <span key={i} data-beat={i + 1} data-active={i === active ? "true" : undefined}
            className={`tabular-nums text-center transition-all duration-75 ${big ? "w-7 text-xl" : "w-5 text-sm"} ${
              i === active
                ? `font-bold ${i === 0 || (meter.num === 6 && i === 3) ? "text-[#f0c040]" : "text-[#f0ece4]"} scale-125`
                : "font-normal text-[#5e5a70]"}`}
            style={{ fontFamily: "JetBrains Mono, monospace" }}>
            {i + 1}
          </span>
        ))}
      </div>
      <div className={`flex items-center rounded-xl border border-white/10 bg-[#0e0e14] font-bold text-[#f0ece4] ${big ? "px-4 text-xl" : "px-3 text-sm"}`}
        style={{ fontFamily: "Fraunces, serif" }} aria-label={`Time signature ${meterLabel(meter)}`}>
        {meterLabel(meter)}
      </div>
    </div>
  );
}
