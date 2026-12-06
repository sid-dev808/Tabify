import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import type { User } from "firebase/auth";
import {
  Mic, RotateCcw, Check, Download, Edit3, Search, ChevronRight, ChevronDown, Trash2,
  CheckCircle, Music2, AlertTriangle, Save, Play, Square, Upload, Pencil, Volume2, VolumeX,
} from "lucide-react";

import {
  transcribeRecording, downloadTranscription, deleteJob, checkBackend,
  triggerDownload, BACKEND_URL,
} from "../api";
import { isFirebaseConfigured, missingFirebaseKeys } from "../firebase";
import { watchAuthState } from "../auth";
import {
  ensureUserProfile, getUserProfile, setNotationPreference, type NotationPreference,
} from "../users";
import {
  deleteTranscription, renameTranscription, saveTranscription, subscribeToTranscriptions, updateTranscription,
  type TranscriptionRecord,
} from "../transcriptions";
import TempoSetupScreen, { BeatDisplay, useBeatClock } from "./screens/TempoSetupScreen";
import {
  BeatClock, loadSetup, removeClicks, type BeatState, type TempoSetup,
} from "./lib/metronome";
import { changeLength, insertNote, removeNote, addToChord, gridPos, type EditMode } from "./lib/editing";
import { encodeWav } from "./lib/recorder";

import AuthScreen from "./screens/AuthScreen";
import ProfileScreen from "./screens/ProfileScreen";
import { Btn, Document, Field, HomeContext, NavBar, Notice, Screen, Spinner } from "./components/Shell";
import { WaveformCanvas, rendererFor } from "./components/Notation";
import { notesToMidiBlob } from "./lib/midi";
import InfoPageScreen, { SiteFooter } from "./screens/InfoPages";
import { pageFromHash, type InfoPage } from "./site";
import {
  ALL_KEYS, chordName, chordsInKey, keyName, overrideChord, romanNumeral, suggestChords,
  type Chord, type HarmonySettings,
} from "./lib/harmony";
import { applyFix, findIssues, makePlayable, type Issue } from "./lib/playability";
import {
  PcmRecorder, adviceFor, filtersOff, listMics, musicConstraints, saveMic, savedMic,
  type Level, type LevelAdvice, type MicInfo,
} from "./lib/recorder";
import { ScorePlayer, type PlayableNote } from "./lib/playback";
import { downloadBlob, svgBlob, svgToPdfBlob, svgToPngBlob } from "./lib/exporters";
import {
  CARD_PALETTE, EMPTY_SCORE, FORMATS, INSTRUMENTS, STATUS_MSGS, TECHNIQUES, TECHNIQUE_INFO,
  STANDARD_TUNING, assignFrets, beatsToSeconds, buildScore, buildScoreFromStoredNotes, fmtDate,
  fmtTime, formatById, fromApiHairpins, hairpinNotes, instrumentById, isUnsure, makeNote, midiNotesOf,
  naturalHarmonicFor, nudgeHairpin, playableNotes, positionsFor, rebuildAfterEdit, rebuildFromTimes,
  shiftNote, staffTop, staffYToMidi, tabTop, timeToPosition, toStoredHairpins,
  toStoredNotes, toggleTechnique, transposeEvent, xToTime,
  DEFAULT_METER, METERS, barBeats, formatsFor, grandTop, hasTab, meterLabel, meterOf, plainNotes, pulseBpm, quarterBpm,
  isReady, midiToPitchLabel, rebuildFromNotes, viewFor, viewsFor,
  type ApiHairpin, type ApiNote, type RecordingQuality, type Format, type GridOptions, type Hairpin, type LaidOutEvent,
  type NotationView, type Score, type Technique,
} from "./lib/score";

type Step =
  | "dashboard" | "instrument" | "setup" | "record" | "confirm" | "format"
  | "generate" | "review" | "edit" | "download" | "profile" | "project" | "projectEdit";

/* ─── SETUP GATE ─── */
function SetupScreen() {
  return (
    <Screen>
      <NavBar title="Setup" />
      <div className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="max-w-lg w-full rounded-2xl bg-[#0e0e14] border border-white/6 p-7">
          <div className="flex items-center gap-2.5 mb-4 text-[#f0c040]">
            <AlertTriangle size={18} />
            <h1 style={{ fontFamily: "Fraunces,serif" }} className="text-xl text-[#f0ece4]">
              Firebase isn't configured yet
            </h1>
          </div>
          <p className="text-[#9490a0] text-sm leading-relaxed mb-4">
            Create <code className="text-[#f0c040]">frontend/.env.local</code> (copy{" "}
            <code className="text-[#f0c040]">.env.example</code>) and paste the config from
            Firebase console → Project settings → Your apps, then restart{" "}
            <code className="text-[#f0c040]">npm run dev</code>.
          </p>
          <p className="text-[#5e5a70] text-[11px] uppercase tracking-widest mb-2">Missing keys</p>
          <ul className="flex flex-col gap-1.5 mb-5">
            {missingFirebaseKeys.map(key => (
              <li key={key} className="font-mono text-[12px] text-[#e8917c] bg-[#e8603c]/8 rounded-lg px-3 py-1.5">
                {key}
              </li>
            ))}
          </ul>
          <p className="text-[#5e5a70] text-xs leading-relaxed">
            Full walkthrough in <code className="text-[#9490a0]">SETUP.md</code> at the repo root.
          </p>
        </div>
      </div>
    </Screen>
  );
}

function Splash({ label = "Loading…" }: { label?: string }) {
  return (
    <Screen>
      <div className="flex-1 flex flex-col items-center justify-center gap-4">
        <div className="w-11 h-11 rounded-xl bg-[#3b82f6] flex items-center justify-center shadow-[0_0_18px_rgba(59,130,246,0.5)]">
          <Music2 size={20} className="text-white" />
        </div>
        <div className="flex items-center gap-2 text-[#5e5a70] text-sm"><Spinner />{label}</div>
      </div>
    </Screen>
  );
}

/* ─── SHARED: PLAYBACK ───
   Hearing the transcription is the fastest way to judge whether it is right,
   so the same control appears on review, edit and saved projects. */
function PlaybackBar({ score, onHighlight, instrument, compact = false }: {
  score: Score; onHighlight: (ids: number[]) => void; instrument?: string; compact?: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const playerRef = useRef<ScorePlayer | null>(null);

  const notes: PlayableNote[] = useMemo(() => playableNotes(score), [score]);

  useEffect(() => () => { playerRef.current?.dispose(); }, []);

  // Never keep playing into a screen the user has left, or a re-transcribed score.
  useEffect(() => {
    playerRef.current?.stop();
    setPlaying(false);
    onHighlight([]);
  }, [score, onHighlight]);

  async function toggle() {
    const player = playerRef.current ?? (playerRef.current = new ScorePlayer());
    if (playing) {
      player.stop();
      setPlaying(false);
      onHighlight([]);
      return;
    }
    setPlaying(true);
    await player.play(
      notes,
      ids => onHighlight(ids),
      () => { setPlaying(false); onHighlight([]); },
      instrument,
    );
  }

  if (notes.length === 0) return null;

  return (
    <button
      onClick={toggle}
      className={`inline-flex items-center gap-2 rounded-full transition-colors ${
        compact ? "px-3.5 py-1.5 text-xs" : "px-5 py-2.5 text-sm"
      } ${playing
        ? "bg-[#3b82f6]/18 text-[#7fb0ff] border border-[#3b82f6]/35"
        : "bg-white/7 hover:bg-white/11 text-[#f0ece4] border border-white/10"}`}
    >
      {playing ? <Square size={compact ? 11 : 13} /> : <Play size={compact ? 11 : 13} />}
      {playing ? "Stop" : "Hear it"}
    </button>
  );
}

/* ─── SHARED: EXPORT ─── */
function ExportButtons({ wrapRef, score, view, name, onError }: {
  wrapRef: React.RefObject<HTMLDivElement | null>;
  score: Score; view: NotationView; name: string;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  // Page breaks are only allowed in the gaps between staff systems, so a PDF
  // never slices a stave in half.
  const breaks = useMemo(
    () => Array.from({ length: Math.max(0, score.systems - 1) },
      (_, i) => (view === "tab" ? tabTop(i + 1) - 36 : view === "grand" ? grandTop(i + 1) - 44 : staffTop(i + 1) - 44)),   // above the chord symbols
    [score.systems, view]
  );

  async function run(kind: "pdf" | "png" | "svg") {
    const svg = wrapRef.current?.querySelector("svg");
    if (!svg) { onError("Nothing to export yet."); return; }
    onError(null);
    setBusy(kind);
    try {
      if (kind === "svg") {
        downloadBlob(svgBlob(svg as SVGSVGElement), `${name}.svg`);
      } else if (kind === "png") {
        downloadBlob(await svgToPngBlob(svg as SVGSVGElement, 2), `${name}.png`);
      } else {
        downloadBlob(await svgToPdfBlob(svg as SVGSVGElement, breaks, 2), `${name}.pdf`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <Btn variant="primary" onClick={() => run("pdf")} disabled={busy !== null}
        icon={busy === "pdf" ? <Spinner /> : <Download size={14} />}>
        PDF
      </Btn>
      {(["png", "svg"] as const).map(kind => (
        <button key={kind} onClick={() => run(kind)} disabled={busy !== null}
          className="px-3 py-2 rounded-full text-xs text-[#9490a0] hover:text-[#f0ece4] hover:bg-white/5 transition-colors disabled:opacity-40 uppercase tracking-wider">
          {busy === kind ? "…" : kind}
        </button>
      ))}
    </div>
  );
}

/* ─── SCREEN: DASHBOARD ─── */
function DashboardScreen({
  user, projects, loading, error, search, setSearch, onStart, onOpenProject, onProfile, backendOnline,
  askNotation, onNotation,
}: {
  user: User; projects: TranscriptionRecord[]; loading: boolean; error: string | null;
  search: string; setSearch: (s: string) => void;
  onStart: () => void; onOpenProject: (p: TranscriptionRecord) => void; onProfile: () => void;
  backendOnline: boolean | null;
  /** Accounts made before the question existed are asked once, here. */
  askNotation: boolean; onNotation: (n: NotationPreference) => void;
}) {
  const filtered = projects.filter(p =>
    [p.name, p.instrumentName, p.formatName].some(v => (v ?? "").toLowerCase().includes(search.toLowerCase()))
  );
  const firstName = (user.displayName || user.email || "").split(/[@ ]/)[0];

  return (
    <Screen>
      <NavBar
        right={
          <button onClick={onProfile} title="Profile"
            className="w-8 h-8 rounded-full bg-[#f0c040]/15 border border-[#f0c040]/25 text-[#f0c040] text-sm font-medium hover:bg-[#f0c040]/25 transition-colors"
            style={{ fontFamily: "Fraunces,serif" }}>
            {(user.displayName || user.email || "?").trim().charAt(0).toUpperCase()}
          </button>
        }
      />

      <div className="flex-1 flex flex-col items-center justify-center px-6 pt-14 pb-10 text-center">
        <div className="relative w-80 mb-10 pointer-events-none select-none">
          {[0, 1, 2, 3, 4].map(i => (
            <div key={i} className="h-px mb-3 last:mb-0" style={{ background: "rgba(240,192,64,0.28)" }} />
          ))}
          <motion.span animate={{ y: [-6, 6, -6] }} transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
            className="absolute -top-3 left-[14%] text-4xl drop-shadow-[0_0_8px_rgba(240,192,64,0.9)]"
            style={{ fontFamily: "serif", color: "#f0c040" }}>♩</motion.span>
          <motion.span animate={{ y: [5, -5, 5] }} transition={{ duration: 2.8, repeat: Infinity, ease: "easeInOut", delay: 0.4 }}
            className="absolute top-0 left-[52%] text-3xl drop-shadow-[0_0_8px_rgba(48,216,160,0.9)]"
            style={{ fontFamily: "serif", color: "#30d8a0" }}>♪</motion.span>
          <motion.span animate={{ y: [-4, 6, -4] }} transition={{ duration: 3.6, repeat: Infinity, ease: "easeInOut", delay: 0.9 }}
            className="absolute -top-2 right-[10%] text-3xl drop-shadow-[0_0_8px_rgba(59,130,246,0.9)]"
            style={{ fontFamily: "serif", color: "#60a5fa" }}>♫</motion.span>
          <motion.span animate={{ y: [3, -5, 3] }} transition={{ duration: 4, repeat: Infinity, ease: "easeInOut", delay: 1.6 }}
            className="absolute top-1 left-[32%] text-2xl drop-shadow-[0_0_6px_rgba(167,139,250,0.85)]"
            style={{ fontFamily: "serif", color: "#a78bfa" }}>♬</motion.span>
        </div>

        <h1 style={{ fontFamily: "Fraunces,serif" }}
          className="text-6xl md:text-7xl font-light text-[#f0ece4] tracking-tight mb-4">Tabify</h1>
        <p className="text-[#9490a0] text-[15px] max-w-xs leading-relaxed mb-3">
          {firstName ? `Welcome back, ${firstName}. ` : ""}Record or upload your music. Get sheet
          music, TAB, MIDI, and more.
        </p>

        {askNotation && (
          <div className="max-w-sm w-full rounded-2xl border border-[#f0c040]/25 bg-[#f0c040]/6 p-4 mb-5 text-left" data-testid="notation-ask">
            <p className="text-[#f0ece4] text-sm mb-1">How do you read music?</p>
            <p className="text-[#9490a0] text-xs mb-3">MIDI and WAV takes open for editing in this. You can change it on your profile.</p>
            <div className="grid grid-cols-2 gap-2">
              <Btn variant="secondary" onClick={() => onNotation("sheet")} className="justify-center !px-3">Standard notation</Btn>
              <Btn variant="secondary" onClick={() => onNotation("tab")} className="justify-center !px-3">Guitar TAB</Btn>
            </div>
          </div>
        )}

        {backendOnline === false && (
          <p className="text-[#e8917c] text-xs max-w-sm leading-relaxed mb-5">
            Can't reach the transcription server at <span className="font-mono">{BACKEND_URL}</span>.
            Run <span className="font-mono">./start_script.sh</span> from the repo root.
          </p>
        )}

        <motion.button whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }} onClick={onStart}
          className="mt-7 px-10 py-4 bg-[#f0c040] hover:bg-[#f8cc50] text-black rounded-full text-[15px] font-semibold tracking-wide transition-colors duration-200 shadow-[0_8px_32px_rgba(240,192,64,0.4)]">
          Start Recording
        </motion.button>
      </div>

      <div className="pb-10 px-6">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center justify-between mb-5">
            <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-[17px] text-[#f0ece4] font-medium">
              Your Transcriptions
            </h2>
            {projects.length > 0 && (
              <div className="relative">
                <Search size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9490a0]" />
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…"
                  className="bg-white/5 border border-white/8 rounded-full pl-8 pr-4 py-1.5 text-sm text-[#f0ece4] placeholder:text-[#5e5a70] outline-none focus:border-[#f0c040]/50 transition-colors w-44" />
              </div>
            )}
          </div>

          {error ? <Notice kind="error">{error}</Notice>
          : loading ? (
            <div className="flex items-center gap-2 text-[#5e5a70] text-sm py-6"><Spinner />Loading your transcriptions…</div>
          ) : projects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 py-10 px-6 text-center">
              <p className="text-[#9490a0] text-sm mb-1">Nothing saved yet.</p>
              <p className="text-[#5e5a70] text-xs">
                Transcriptions you save will appear here, on any device you sign in from.
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="text-[#5e5a70] text-sm py-6">No transcriptions match your search.</p>
          ) : (
            <div className="flex gap-4 overflow-x-auto pb-2" style={{ scrollbarWidth: "none" }}>
              {filtered.map(p => (
                <motion.button key={p.id} whileHover={{ y: -3 }} transition={{ duration: 0.2 }}
                  onClick={() => onOpenProject(p)}
                  className="flex-none w-52 rounded-2xl overflow-hidden border border-white/6 bg-[#0e0e14] hover:border-white/12 transition-colors text-left">
                  <div className="h-24 flex items-center justify-center"
                    style={{ background: `linear-gradient(135deg, ${p.color}44, ${p.color}18)` }}>
                    <span className="text-4xl select-none">{instrumentById(p.instrument)?.emoji ?? "🎵"}</span>
                  </div>
                  <div className="p-3.5">
                    <p className="text-[#f0ece4] text-[13px] font-medium mb-0.5 truncate">{p.name}</p>
                    <p className="text-[#9490a0] text-[11px] mb-2.5">
                      {p.noteCount} notes · ♩={Math.round(p.bpm)}
                    </p>
                    <div className="flex justify-between text-[10px] text-[#5e5a70]">
                      <span>{p.instrumentName}</span><span>{fmtDate(p.createdAtMs)}</span>
                    </div>
                  </div>
                </motion.button>
              ))}
            </div>
          )}
        </div>
      </div>
      <SiteFooter />
    </Screen>
  );
}

/* ─── SCREEN: INSTRUMENT SELECT ─── */
function InstrumentScreen({ onBack, onSelect }: { onBack: () => void; onSelect: (id: string) => void }) {
  // only guitar has been accuracy-tested; the others can be looked at and tried, with a warning
  const [warn, setWarn] = useState<string | null>(null);
  const warned = warn ? instrumentById(warn) : null;
  return (
    <Screen>
      <NavBar onBack={onBack} title="Select Instrument" />
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-12">
        <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-2xl text-[#f0ece4] mb-2 text-center">
          What are you playing?
        </h2>
        <p className="text-[#9490a0] text-sm mb-10 text-center">Helps us generate more accurate notation.</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full max-w-2xl">
          {INSTRUMENTS.map(inst => (
            <motion.button key={inst.id} whileHover={{ scale: 1.03, y: -2 }} whileTap={{ scale: 0.97 }}
              onClick={() => (isReady(inst.id) ? onSelect(inst.id) : setWarn(inst.id))}
              className={`relative flex flex-col items-center gap-2.5 p-5 rounded-2xl bg-[#0e0e14] border transition-all duration-200 group ${
                warn === inst.id ? "border-[#e8b84a]/60" : "border-white/6 hover:border-[#f0c040]/35 hover:bg-[#191921]"}`}>
              <span className={`absolute top-2 right-2 text-[9px] px-1.5 py-0.5 rounded-full ${isReady(inst.id)
                ? "bg-[#30d8a0]/12 text-[#30d8a0]" : "bg-white/6 text-[#9490a0]"}`}>
                {isReady(inst.id) ? "Ready" : "Not ready yet"}
              </span>
              <span className={`text-3xl group-hover:scale-110 transition-transform duration-200 select-none ${isReady(inst.id) ? "" : "opacity-60"}`}>{inst.emoji}</span>
              <span className="text-[#f0ece4] text-[13px] font-medium">{inst.name}</span>
              <span className="text-[#5e5a70] text-[10px]">{inst.desc}</span>
            </motion.button>
          ))}
        </div>
        {warned && (
          <div role="alertdialog" aria-label="Instrument not ready" data-testid="instrument-warning"
            className="mt-6 w-full max-w-md rounded-2xl border border-[#e8b84a]/35 bg-[#e8b84a]/8 p-4 text-left">
            <p className="text-[#f0ece4] text-sm font-medium mb-1">{warned.name} isn't ready yet</p>
            <p className="text-[#e8d9a8] text-xs leading-relaxed mb-3">
              Only guitar has been tested for accuracy so far. You can still try {warned.name.toLowerCase()}, but
              expect wrong or missing notes until it's been tested.
            </p>
            <div className="flex flex-wrap gap-2">
              <Btn variant="primary" onClick={() => onSelect("guitar")}>Use guitar</Btn>
              <Btn variant="secondary" onClick={() => onSelect(warned.id)}>Try {warned.name.toLowerCase()} anyway</Btn>
              <Btn variant="ghost" onClick={() => setWarn(null)}>Cancel</Btn>
            </div>
          </div>
        )}
      </div>
    </Screen>
  );
}

/* ─── SCREEN: RECORD OR UPLOAD ─── */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;   // matches the backend's cap

const MAX_RECORD_SECONDS = 5 * 60;                // the server's limit

const ADVICE: Record<Exclude<LevelAdvice, null>, { text: string; tone: string }> = {
  quiet:    { text: "Too quiet — move the mic closer, or turn the input up", tone: "text-[#e8b84a]" },
  good:     { text: "Good level", tone: "text-[#30d8a0]" },
  loud:     { text: "Very loud — fine, but back off a little if it distorts", tone: "text-[#e8b84a]" },
  clipping: { text: "Clipping — move the mic back or turn the input down", tone: "text-[#e07a62]" },
};

/** What the app knows about a take's timing from the count-in and metronome,
    on the recording's own clock (seconds from its first sample). */
export interface TakeTiming {
  /** Beat 1 of the music: the end of the count-in, or the metronome's first bar. */
  downbeat?: number;
  /** The server skips everything before this (the count-in clicks). */
  skipUntil: number;
  /** Every audible click, so stray ones the mic heard can be removed. */
  clicks: number[];
}

function InstrumentPicker({ instrument, onChange, disabled }: { instrument: string; onChange: (id: string) => void; disabled?: boolean }) {
  const inst = instrumentById(instrument);
  return (
    <div className="flex flex-col items-center gap-1">
    <label className="flex items-center gap-2.5 pl-4 pr-2 py-1.5 bg-white/5 rounded-full border border-white/8" title="Change instrument — your take is kept">
      <span className="text-xl select-none">{inst?.emoji}</span>
      <select aria-label="Instrument" value={instrument} disabled={disabled} onChange={e => onChange(e.target.value)}
        className="bg-transparent text-[#f0ece4] text-sm outline-none cursor-pointer pr-1">
        {INSTRUMENTS.map(i => <option key={i.id} value={i.id} className="bg-[#0e0e12]">{i.name}{isReady(i.id) ? "" : " (not ready yet)"}</option>)}
      </select>
    </label>
    {!isReady(instrument) && (
      <span className="text-[11px] text-[#e8b84a]" data-testid="not-ready">{inst?.name} isn't accuracy-tested yet — expect some wrong notes.</span>
    )}
    </div>
  );
}

function RecordScreen({ onBack, instrument, onInstrument, setup, onEditTempo, onFinish }: {
  onBack: () => void; instrument: string; onInstrument: (id: string) => void;
  setup: TempoSetup; onEditTempo: () => void;
  onFinish: (seconds: number, blob: Blob, filename: string, timing: TakeTiming | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [time, setTime] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [reading, setReading] = useState(false);
  const [mics, setMics] = useState<MicInfo[]>([]);
  const [micId, setMicId] = useState<string | undefined>(() => savedMic());
  const [level, setLevel] = useState(0);
  const [advice, setAdvice] = useState<LevelAdvice>(null);
  const [clean, setClean] = useState<boolean | null>(null);

  /* tempo, count-in and metronome — the buttons here override the setup screen */
  const tempoKnown = setup.bpm !== null;
  const meter = setup.meter ?? DEFAULT_METER;
  const qbpm = tempoKnown ? quarterBpm(setup.bpm!, meter) : 0;
  const [countInOn, setCountInOn] = useState(tempoKnown && setup.countIn > 0);
  const [metroOn, setMetroOn] = useState(tempoKnown && setup.metronome !== "off");
  const [metroSound, setMetroSound] = useState(setup.metronome === "sound");
  const [beat, setBeat] = useState<BeatState | null>(null);
  const clockRef = useRef<BeatClock | null>(null);
  const preview = useBeatClock(!recording && metroOn && tempoKnown ? { bpm: qbpm, meter, sound: metroSound } : null);
  const shownBeat = recording ? beat : preview;
  const countingIn = recording && beat !== null && !beat.playing;

  const recorderRef = useRef<PcmRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recent = useRef<{ t: number; peak: number; clipped: boolean }[]>([]);

  useEffect(() => { void listMics().then(setMics); }, []);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => setTime(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  // the beat display follows the audio clock, frame by frame
  useEffect(() => {
    if (!recording) return;
    let raf = 0;
    let last = "";
    const tick = () => {
      const clock = clockRef.current;
      const next = clock && (clock.metronomeOn || !clock.state().playing) ? clock.state() : null;
      // re-render only when the beat changes, not every frame
      const key = next ? `${next.pulse}|${next.countInLeft}|${next.playing}` : "";
      if (key !== last) { last = key; setBeat(next); }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [recording]);

  // the server takes five minutes at most, so stop there rather than fail later
  useEffect(() => {
    if (recording && time >= MAX_RECORD_SECONDS) void stopRecording();
  });

  useEffect(() => () => {
    clockRef.current?.stop();
    streamRef.current?.getTracks().forEach(t => t.stop());
    recorderRef.current?.close();
  }, []);

  function onLevel(l: Level) {
    const now = performance.now();
    recent.current = [...recent.current.filter(r => now - r.t < 2000), { t: now, peak: l.peak, clipped: l.clipped }];
    setLevel(l.peak);
    const peak = Math.max(...recent.current.map(r => r.peak));
    setAdvice(adviceFor(peak, recent.current.some(r => r.clipped && now - r.t < 1200)));
  }

  function startClock(recorder: PcmRecorder, countInBars: number) {
    const ctx = recorder.context;
    if (!ctx || !tempoKnown) return;
    const clock = new BeatClock(ctx, {
      bpm: qbpm, meter, countInBars, countInSound: setup.countInSound,
      metronome: metroOn ? (metroSound ? "sound" : "visual") : "off",
    });
    clock.start();
    clockRef.current = clock;
  }

  async function startRecording() {
    setError(null);
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(musicConstraints(micId));
      } catch (err) {
        // a saved mic that has since been unplugged: fall back to the default one
        if ((err as { name?: string })?.name !== "OverconstrainedError" || !micId) throw err;
        stream = await navigator.mediaDevices.getUserMedia(musicConstraints());
      }
      streamRef.current = stream;
      setClean(filtersOff(stream).all);
      void listMics().then(setMics);               // labels appear once permission is granted

      const recorder = new PcmRecorder();
      await recorder.start(stream, onLevel);
      recorderRef.current = recorder;
      setAnalyser(recorder.analyser);
      recent.current = [];
      setTime(0);
      clockRef.current = null;
      if (tempoKnown && (countInOn || metroOn)) startClock(recorder, countInOn ? Math.max(1, setup.countIn) : 0);
      setRecording(true);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      setError(
        name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it in your browser's site settings and try again."
          : name === "NotFoundError"
          ? "No microphone found. Plug one in, or upload an audio file instead."
          : "Couldn't start recording. Check your microphone, or upload an audio file instead."
      );
    }
  }

  /** Metronome start/stop works before and during the take. */
  function toggleMetronome() {
    const next = !metroOn;
    setMetroOn(next);
    const clock = clockRef.current;
    if (!recording) return;
    if (clock) clock.metronomeOn = next;
    else if (next && recorderRef.current) startClock(recorderRef.current, 0);
  }

  function toggleMetroSound() {
    const next = !metroSound;
    setMetroSound(next);
    if (clockRef.current) clockRef.current.metronomeSound = next;
  }

  async function stopRecording() {
    const recorder = recorderRef.current;
    if (!recorder || !recording) return;
    const finalTime = time;
    const clock = clockRef.current;
    clock?.stop();
    clockRef.current = null;
    setRecording(false);
    setBeat(null);
    recorderRef.current = null;
    const timing: TakeTiming | null = clock ? {
      downbeat: Math.max(0, recorder.toTakeTime(clock.downbeat)),
      // a pickup played just before beat 1 is kept: skip to a quarter-beat early
      skipUntil: clock.countInPulses > 0 ? Math.max(0, recorder.toTakeTime(clock.downbeat) - clock.pulseSec * 0.25) : 0,
      clicks: clock.clicks.map(c => recorder.toTakeTime(c.time)),
    } : null;
    const { blob, ext, seconds } = await recorder.stop();
    streamRef.current?.getTracks().forEach(t => t.stop());
    setAnalyser(null);
    setLevel(0);
    if (blob.size <= 44) { setError("That take came out empty. Try recording again."); return; }
    onFinish(seconds > 0 ? Math.round(seconds) : finalTime, blob, `recording.${ext}`, timing);
  }

  /* Uploading matters as much as recording: it's how you test the same passage
     twice, and how someone without an instrument to hand can try the app. */
  async function handleFile(file: File | undefined) {
    if (!file) return;
    setError(null);

    if (!/^audio\//.test(file.type) && !/\.(wav|mp3|m4a|aac|ogg|flac|webm|aiff?)$/i.test(file.name)) {
      setError("That doesn't look like an audio file. Try a .wav, .mp3, .m4a, .ogg or .flac.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`That file is ${(file.size / 1024 / 1024).toFixed(0)} MB — the limit is 32 MB. Try a shorter clip.`);
      return;
    }

    setReading(true);
    try {
      const seconds = await new Promise<number>(resolve => {
        const url = URL.createObjectURL(file);
        const audio = new Audio();
        const done = (value: number) => { URL.revokeObjectURL(url); resolve(value); };
        audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : 0);
        audio.onerror = () => done(0);
        audio.src = url;
      });
      onFinish(Math.round(seconds), file, file.name, null);
    } finally {
      setReading(false);
    }
  }

  const meterPct = Math.min(100, Math.round((Math.max(0, 20 * Math.log10(level + 1e-6) + 60) / 60) * 100));
  const unit = meter.den === 8 ? "♪" : "♩";

  return (
    <Screen>
      <NavBar onBack={onBack} title="Record" />
      <div className="flex-1 flex flex-col items-center justify-center px-6 gap-5 py-8">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <InstrumentPicker instrument={instrument} onChange={onInstrument} />
          <button onClick={onEditTempo} disabled={recording} title="Change tempo and time signature"
            className="px-4 py-2 bg-white/5 rounded-full border border-white/8 text-sm text-[#f0ece4] hover:border-white/20 disabled:opacity-60 transition-colors">
            {tempoKnown ? `${unit} = ${setup.bpm}` : "Tempo: detect"} · {setup.meter ? meterLabel(setup.meter) : "time sig: detect"}
          </button>
        </div>

        {mics.length > 1 && !recording && (
          <label className="flex items-center gap-2 text-xs text-[#9490a0]">
            Microphone
            <select value={micId ?? ""} aria-label="Microphone"
              onChange={e => { setMicId(e.target.value || undefined); saveMic(e.target.value); }}
              className="bg-[#0e0e12] border border-white/10 rounded-lg px-2 py-1.5 text-[#f0ece4] max-w-[16rem]">
              <option value="">System default</option>
              {mics.map(m => <option key={m.deviceId} value={m.deviceId}>{m.label}</option>)}
            </select>
          </label>
        )}

        {!tempoKnown && setup.meter && <BeatDisplay meter={meter} state={null} big />}
        {tempoKnown && (
          <div className="flex flex-col items-center gap-3">
            {/* fixed height: the countdown appearing must not move the buttons below */}
            <div className="h-[86px] flex items-center justify-center">
            {countingIn ? (
              <div className="flex flex-col items-center" aria-live="assertive">
                <span className="text-[11px] uppercase tracking-[0.2em] text-[#9490a0]">Get ready</span>
                <span data-testid="countdown" className="text-6xl font-bold text-[#f0c040] tabular-nums leading-none mt-1"
                  style={{ fontFamily: "JetBrains Mono, monospace" }}>{beat!.countInLeft}</span>
              </div>
            ) : recording && clockRef.current && clockRef.current.countInPulses > 0 && time < 2 + clockRef.current.countInPulses * clockRef.current.pulseSec ? (
              <span className="text-2xl font-bold text-[#30d8a0]" data-testid="play-now">Play!</span>
            ) : null}
            </div>
            <BeatDisplay meter={meter} state={shownBeat} big />
            <div className="flex flex-wrap justify-center gap-2">
              {countingIn ? (
                <Btn variant="secondary" onClick={() => clockRef.current?.skipCountIn()}>Skip count-in</Btn>
              ) : !recording && (
                <Btn variant={countInOn ? "primary" : "secondary"} onClick={() => setCountInOn(v => !v)}
                  className="!py-2 !px-4 !text-xs">
                  Count-in: {countInOn ? `on (${Math.max(1, setup.countIn)} bar${Math.max(1, setup.countIn) > 1 ? "s" : ""})` : "off"}
                </Btn>
              )}
              <Btn variant={metroOn ? "primary" : "secondary"} onClick={toggleMetronome} className="!py-2 !px-4 !text-xs"
                icon={metroOn ? <Square size={11} /> : <Play size={11} />}>
                {metroOn ? "Stop metronome" : "Start metronome"}
              </Btn>
              {metroOn && (
                <Btn variant="ghost" onClick={toggleMetroSound} className="!py-2 !px-3 !text-xs">
                  {metroSound ? "Click: on" : "Click: off (screen only)"}
                </Btn>
              )}
            </div>
          </div>
        )}

        <div className="w-full max-w-sm h-16">
          {time > 0 || recording ? <WaveformCanvas active={recording} analyser={analyser} /> : (
            <div className="h-full flex items-center justify-center">
              <p className="text-[#3c3850] text-sm">Press record to begin</p>
            </div>
          )}
        </div>

        {recording && (
          <div className="w-full max-w-sm flex flex-col gap-1.5" aria-live="polite">
            <div className="h-1.5 rounded-full bg-white/6 overflow-hidden">
              <div className={`h-full rounded-full transition-[width] duration-75 ${advice === "clipping" ? "bg-[#e8603c]" : advice === "quiet" ? "bg-[#e8b84a]" : "bg-[#30d8a0]"}`}
                style={{ width: `${meterPct}%` }} />
            </div>
            <p className={`text-xs text-center ${advice ? ADVICE[advice].tone : "text-[#3c3850]"}`} data-testid="level-advice">
              {advice ? ADVICE[advice].text : "Start playing…"}
            </p>
          </div>
        )}

        <span className="text-4xl text-[#f0ece4] tracking-[0.18em] tabular-nums"
          style={{ fontFamily: "JetBrains Mono, monospace" }}>{fmtTime(time)}</span>

        <motion.button whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }}
          onClick={() => (recording ? void stopRecording() : void startRecording())}
          className={`flex items-center gap-3 px-9 py-4 rounded-full text-[15px] font-semibold transition-all duration-300 ${recording
            ? "bg-white/7 border border-white/10 text-[#f0ece4]"
            : "bg-[#e8603c] hover:bg-[#f07050] text-white shadow-[0_8px_28px_rgba(232,96,60,0.45)]"}`}>
          {recording
            ? <><span className="w-3 h-3 rounded-full bg-[#e8603c] animate-pulse" />Finish Recording</>
            : <><Mic size={17} />Record</>}
        </motion.button>

        {recording && clean !== null && (
          <p className="text-[11px] text-[#5e5a70] -mt-2 text-center max-w-xs">
            {clean
              ? "Music mode: the browser's voice filters are off, recording losslessly."
              : "This browser kept some voice filters on — an external mic or another browser may capture more detail."}
          </p>
        )}

        {!recording && (
          <>
            <p className="text-[#5e5a70] text-xs text-center max-w-xs -mt-1">
              Best results: a quiet room, the mic a hand's width from the instrument, and a level that stays green.
              {(countInOn && setup.countInSound) || (metroOn && metroSound) ? " Use headphones for the clicks if you can." : ""}
            </p>
            <div className="flex items-center gap-3 w-full max-w-xs">
              <div className="flex-1 h-px bg-white/8" />
              <span className="text-[#3c3850] text-[11px] uppercase tracking-widest">or</span>
              <div className="flex-1 h-px bg-white/8" />
            </div>
            <button onClick={() => fileInputRef.current?.click()} disabled={reading}
              className="flex items-center gap-2.5 px-6 py-3 rounded-full bg-white/5 hover:bg-white/9 border border-white/10 text-[#f0ece4] text-sm transition-colors disabled:opacity-50">
              {reading ? <><Spinner />Reading file…</> : <><Upload size={15} />Upload an audio file</>}
            </button>
            <input ref={fileInputRef} type="file" accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac"
              className="hidden" onChange={e => { void handleFile(e.target.files?.[0]); e.target.value = ""; }} />
            <p className="text-[#3c3850] text-xs -mt-3">wav, mp3, m4a, ogg or flac · up to 32 MB</p>
          </>
        )}

        {error && <div className="max-w-sm w-full"><Notice kind="error">{error}</Notice></div>}
      </div>
    </Screen>
  );
}

/* ─── SCREEN: CONFIRM TAKE ─── */
function ConfirmScreen({ onBack, onRetry, onContinue, duration, audioBlob, filename, instrument, onInstrument }: {
  onBack: () => void; onRetry: () => void; onContinue: () => void;
  duration: number; audioBlob: Blob | null; filename: string;
  instrument: string; onInstrument: (id: string) => void;
}) {
  const audioUrl = useMemo(() => (audioBlob ? URL.createObjectURL(audioBlob) : null), [audioBlob]);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  const uploaded = !filename.startsWith("recording.");

  return (
    <Screen>
      <NavBar onBack={onBack} title="Review Take" />
      <div className="flex-1 flex flex-col items-center justify-center px-6 gap-10">
        <div className="w-full max-w-sm flex flex-col items-center gap-4">
          <InstrumentPicker instrument={instrument} onChange={onInstrument} />
          <div className="bg-[#0e0e14] rounded-2xl p-6 border border-white/6 w-full">
            <div className="flex justify-between items-center mb-4 gap-3">
              <span className="text-[#9490a0] text-xs uppercase tracking-widest truncate">
                {uploaded ? filename : "Recording"}
              </span>
              <span className="text-[#f0c040] text-sm shrink-0" style={{ fontFamily: "JetBrains Mono, monospace" }}>
                {fmtTime(duration)}
              </span>
            </div>
            <WaveformCanvas active={false} />
            {audioUrl && <audio controls src={audioUrl} className="w-full mt-4 h-9" />}
          </div>
        </div>

        <div className="text-center">
          <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-2xl text-[#f0ece4] mb-2">
            Is this your final take?
          </h2>
          <p className="text-[#9490a0] text-sm">Listen back, {uploaded ? "pick another file" : "record again"} to replace, or confirm to continue.</p>
        </div>

        <div className="flex items-center gap-4">
          <Btn variant="secondary" onClick={onRetry} icon={<RotateCcw size={14} />}>
            {uploaded ? "Choose Another" : "Record Again"}
          </Btn>
          <Btn variant="primary" onClick={onContinue} icon={<Check size={14} />}>Confirm Take</Btn>
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: FORMAT SELECT ─── */
function FormatScreen({ onBack, onSelect, instrument }: { onBack: () => void; onSelect: (f: Format) => void; instrument: string }) {
  const offered = formatsFor(instrument);
  return (
    <Screen>
      <NavBar onBack={onBack} title="Output Format" />
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-12">
        <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-2xl text-[#f0ece4] mb-2 text-center">
          Choose output format
        </h2>
        <p className="text-[#9490a0] text-sm mb-10 text-center">
          You can switch view and re-export later. MIDI and WAV are edited in the notation you chose at sign-up.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 w-full max-w-xl">
          {FORMATS.filter(f => offered.includes(f.id)).map(f => (
            <motion.button key={f.id} whileHover={{ scale: 1.02, y: -1 }} whileTap={{ scale: 0.98 }}
              onClick={() => onSelect(f.id)}
              className="flex items-start gap-4 p-5 rounded-2xl bg-[#0e0e14] border border-white/6 hover:border-white/14 text-left transition-all duration-200 group">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl flex-none"
                style={{ background: `${f.color}1e` }}>
                <span style={{ color: f.color, fontFamily: "serif" }}>{f.symbol}</span>
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[#f0ece4] font-medium text-sm">{f.name}</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full border"
                    style={{ color: f.color, borderColor: `${f.color}55` }}>{f.ext}</span>
                </div>
                <p className="text-[#5e5a70] text-xs leading-relaxed">{f.desc}</p>
              </div>
              <ChevronRight size={13} className="text-[#3c3850] group-hover:text-[#9490a0] self-center transition-colors flex-none" />
            </motion.button>
          ))}
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: GENERATE ───
   The take is transcribed once. Picking a different output format afterwards
   reuses that result instead of uploading and transcribing again — doing it
   again on a small server is what used to leave the bar sitting at 90%. */

/** A finished transcription, kept so a format change doesn't redo it. */
interface Transcribed {
  jobId: string;
  notes: ApiNote[];
  dynamics: ApiHairpin[];
  recording: RecordingQuality | null;
  /** Tempo from the audio beat tracker (only when the tempo is detected). */
  hint?: number;
}

/** How long to wait for the server before giving up with a clear message. */
const TRANSCRIBE_TIMEOUT_MS = 6 * 60 * 1000;

function gridOptionsFor(setup: TempoSetup, timing: TakeTiming | null, hint?: number): GridOptions {
  const meter = setup.meter ?? undefined;
  if (setup.bpm !== null) return { bpm: quarterBpm(setup.bpm, setup.meter ?? DEFAULT_METER), meter, downbeat: timing?.downbeat };
  return { meter, hint };
}

/** Notes → score: stray metronome clicks out, the beat grid from the player's
    choices (or detected), and for guitar what one pair of hands can't play fixed. */
function scoreFrom(t: Transcribed, setup: TempoSetup, timing: TakeTiming | null, instrument: string): Score {
  const notes = removeClicks(t.notes, timing?.clicks ?? []);
  const heard = buildScore(notes, fromApiHairpins(t.dynamics), undefined, gridOptionsFor(setup, timing, t.hint));
  // guitar: fix what one pair of hands can't play (same-string overlaps,
  // impossible slurs) and flag impossible chords — see lib/playability.ts
  const playable = instrument === "guitar" ? makePlayable(heard) : heard;
  return t.recording ? { ...playable, recording: t.recording } : playable;
}

/** A second opinion on the tempo from the audio itself (web-audio-beat-detector,
    MIT), used only as a hint when the player didn't set one. */
async function beatTrackerTempo(blob: Blob): Promise<number | undefined> {
  try {
    const Offline = window.OfflineAudioContext;
    if (!Offline) return undefined;
    const data = await blob.arrayBuffer();
    const buffer = await new Offline(1, 1, 44100).decodeAudioData(data);
    if (buffer.duration < 4) return undefined;
    const { guess } = await import("web-audio-beat-detector");
    const result = await Promise.race([
      guess(buffer, { minTempo: 60, maxTempo: 180 }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 15000)),
    ]);
    return result && Number.isFinite(result.bpm) ? result.bpm : undefined;
  } catch {
    return undefined;
  }
}

function GenerateScreen({ view, audioBlob, filename, instrument, setup, timing, cached, onTranscribed, onBack, onDone }: {
  view: NotationView; audioBlob: Blob | null; filename: string; instrument: string;
  setup: TempoSetup; timing: TakeTiming | null;
  cached: Transcribed | null; onTranscribed: (t: Transcribed) => void;
  onBack: () => void; onDone: (jobId: string, score: Score) => void;
}) {
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [revealed, setRevealed] = useState(0);
  const [score, setScore] = useState<Score>(EMPTY_SCORE);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const docRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const Renderer = rendererFor(view);
  const working = progress < 100 && !error;

  useEffect(() => {
    if (!audioBlob) { setError("No recording found — please record again."); return; }
    let cancelled = false;
    let noteInt: ReturnType<typeof setInterval> | undefined;
    let doneTimer: ReturnType<typeof setTimeout> | undefined;
    setError(null);
    setProgress(0);
    setElapsed(0);
    setRevealed(0);

    const started = Date.now();
    const clock = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500);
    const prog = setInterval(() => setProgress(p => (p < 90 ? p + (90 - p) * 0.05 : p)), 80);
    const stopTimers = () => { clearInterval(prog); clearInterval(clock); };

    const reveal = (t: Transcribed) => {
      if (cancelled) return;
      stopTimers();
      setProgress(100);
      const built = scoreFrom(t, setup, timing, instrument);
      setScore(built);
      if (built.noteCount === 0) {
        setError("No notes were detected in that recording. Try playing louder, or closer to the mic.");
        return;
      }
      let count = 0;
      const total = built.events.length;
      // a cached take only needs a quick redraw, not the full reveal
      const revealMs = cached ? 5 : Math.max(20, Math.min(140, 3000 / total));
      noteInt = setInterval(() => {
        count += cached ? Math.ceil(total / 30) : 1;
        setRevealed(Math.min(count, total));
        docRef.current?.scrollTo({ top: docRef.current.scrollHeight, behavior: "smooth" });
        if (count >= total) {
          if (noteInt) clearInterval(noteInt);
          doneTimer = setTimeout(() => onDone(t.jobId, built), cached ? 150 : 400);
        }
      }, revealMs);
    };

    if (cached) {
      reveal(cached);
    } else {
      const controller = new AbortController();
      abortRef.current = controller;
      const timeout = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);
      const hint = setup.bpm === null ? beatTrackerTempo(audioBlob) : Promise.resolve(undefined);
      transcribeRecording(audioBlob, instrument, filename, {
        skipUntil: timing?.skipUntil ?? 0, signal: controller.signal,
        bpm: setup.bpm !== null ? quarterBpm(setup.bpm, setup.meter ?? DEFAULT_METER) : 0,
      })
        .then(async ({ job_id, notes: apiNotes, dynamics, recording }: {
          job_id: string; notes: ApiNote[]; duration: number; dynamics?: ApiHairpin[]; recording?: RecordingQuality | null;
        }) => {
          clearTimeout(timeout);
          // the beat tracker usually finishes first; never wait long for it
          const bpmHint = await Promise.race([hint, new Promise<undefined>(r => setTimeout(() => r(undefined), 3000))]);
          const t: Transcribed = { jobId: job_id, notes: apiNotes, dynamics: dynamics ?? [], recording: recording ?? null, hint: bpmHint };
          if (cancelled) return;
          onTranscribed(t);
          reveal(t);
        })
        .catch((err: Error) => {
          clearTimeout(timeout);
          if (cancelled) return;
          stopTimers();
          setError(err.name === "AbortError"
            ? "The server took too long to answer. It may have been asleep or busy — try again, and if a long take keeps timing out, try a shorter one."
            : err.message || "Transcription failed. Please try again.");
        });
    }

    return () => {
      cancelled = true;
      stopTimers();
      abortRef.current?.abort();
      abortRef.current = null;
      if (noteInt) clearInterval(noteInt);
      if (doneTimer) clearTimeout(doneTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioBlob, filename, instrument, attempt]);

  if (error) {
    return (
      <Screen>
        <NavBar title="Generating" />
        <div className="flex-1 flex flex-col items-center justify-center px-6 gap-5 text-center">
          <div className="max-w-sm w-full"><Notice kind="error">{error}</Notice></div>
          <div className="flex gap-3">
            <Btn variant="primary" onClick={() => setAttempt(a => a + 1)} icon={<RotateCcw size={14} />}>Try again</Btn>
            <Btn variant="secondary" onClick={onBack}>Back to Formats</Btn>
          </div>
        </div>
      </Screen>
    );
  }

  const statusIdx = Math.min(STATUS_MSGS.length - 1, Math.floor((progress / 100) * STATUS_MSGS.length));
  const slow = working && elapsed >= 20;

  return (
    <Screen>
      <NavBar title="Generating" />
      <div className="flex-1 flex flex-col px-6 py-6 max-w-3xl mx-auto w-full min-h-0">
        <div className="mb-5 shrink-0">
          <div className="flex justify-between mb-2 gap-3">
            <span className="text-[#9490a0] text-sm">
              {slow ? `Still working… ${elapsed}s` : STATUS_MSGS[statusIdx]}
            </span>
            <span style={{ fontFamily: "JetBrains Mono, monospace" }} className="text-[#f0c040] text-xs">
              {Math.round(progress)}%
            </span>
          </div>
          <div className="h-0.5 bg-white/6 rounded-full overflow-hidden">
            <div className="h-full bg-[#f0c040] rounded-full transition-all duration-75" style={{ width: `${progress}%` }} />
          </div>
          {slow && (
            <div className="flex items-center justify-between gap-3 mt-2">
              <p className="text-[11px] text-[#5e5a70]">
                Long takes can take a minute or two, and the free server needs ~30s to wake up if nobody has used it for a while.
              </p>
              <button onClick={onBack} className="text-[11px] text-[#9490a0] hover:text-[#f0ece4] shrink-0">Cancel</button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 mb-4 shrink-0">
          <span className="text-xs text-[#5e5a70]">Showing:</span>
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-white/6 text-[#f0ece4]">
            {view === "tab" ? "Guitar TAB" : view === "grand" ? "Piano score" : "Standard notation"}
          </span>
        </div>

        <div ref={docRef}
          className="flex-1 overflow-y-auto rounded-2xl bg-white shadow-[0_24px_72px_rgba(0,0,0,0.6)] p-8 min-h-0"
          style={{ scrollbarWidth: "none" }}>
          <Renderer score={score} revealed={revealed} instrument={instrument} />
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: REVIEW ─── */
/** Sheet / TAB / Piano switch, for the views an instrument has. */
function ViewSwitch({ view, onView, instrument }: { view: NotationView; onView: (v: NotationView) => void; instrument: string }) {
  const views = viewsFor(instrument);
  if (views.length < 2) return null;
  return (
    <div className="flex rounded-full bg-white/5 border border-white/8 p-0.5 shrink-0" role="radiogroup" aria-label="Notation">
      {views.map(v => (
        <button key={v} role="radio" aria-checked={view === v} onClick={() => onView(v)}
          className={`px-3 py-1.5 rounded-full text-xs transition-colors ${
            view === v ? "bg-[#f0c040] text-black font-medium" : "text-[#9490a0] hover:text-[#f0ece4]"}`}>
          {v === "sheet" ? "Sheet" : v === "tab" ? "TAB" : "Piano"}
        </button>
      ))}
    </div>
  );
}

function ReviewScreen({ score, view, onView, instrument, onBack, onEdit, onAccept }: {
  score: Score; view: NotationView; onView: (v: NotationView) => void; instrument: string;
  onBack: () => void; onEdit: () => void; onAccept: () => void;
}) {
  const [highlight, setHighlight] = useState<number[]>([]);
  const Renderer = rendererFor(view);
  const onHighlight = useCallback((ids: number[]) => setHighlight(ids), []);
  const found = useMemo(() => {
    const notes = score.events.filter(e => e.kind === "note");
    const parts = TECHNIQUES.map(t => {
      const n = notes.filter(e => e.techniques.includes(t)).length;
      return n ? `${n} ${TECHNIQUE_INFO[t].label.toLowerCase()}${n === 1 ? "" : "s"}` : "";
    }).filter(Boolean);
    const unsure = notes.filter(isUnsure).length;
    const dyn = score.hairpins.filter(h => h.detected).length;
    if (dyn) parts.push(`${dyn} crescendo/decrescendo marking${dyn === 1 ? "" : "s"}`);
    return { parts, unsure };
  }, [score.events]);
  const keyInfo = useMemo(() => (score.noteCount && score.harmony?.show !== false ? suggestChords(score) : null), [score]);

  return (
    <Screen>
      <NavBar onBack={onBack} title="Review" right={<ViewSwitch view={view} onView={onView} instrument={instrument} />} />
      <div className="flex-1 flex flex-col px-6 py-6 max-w-3xl mx-auto w-full min-h-0">
        <Document>
          <Renderer score={score} highlight={highlight} showConfidence instrument={instrument} />
        </Document>
        <p className="text-center text-[#5e5a70] text-xs mt-3">
          {score.noteCount} notes · {score.measures} bars · {meterLabel(meterOf(score.tempo))} · {meterOf(score.tempo).den === 8 ? "♪" : "♩"}={Math.round(pulseBpm(score.tempo.bpm, meterOf(score.tempo)))}
          {score.tempo.fixed ? " (your tempo)" : score.tempo.confidence < 0.45 ? " (tempo is a guess — set it before recording for exact rhythm)" : ""}
          {keyInfo && <> · {keyName(keyInfo.key)}{keyInfo.keyConfidence < 0.5 && !score.harmony?.key && " (best guess)"} · chord suggestions above the staff — change them in Edit</>}
        </p>
        {score.recording?.advice && (
          <div className="max-w-md mx-auto w-full mt-3">
            <Notice kind="info">
              {score.recording.advice === "clipping"
                ? "Parts of this take were too loud and distorted. Next time, move the mic back a little or turn the input down — distorted notes are harder to read."
                : score.recording.advice === "quiet"
                  ? "This take was quiet. Next time, move the mic closer or turn the input up — quiet notes are the first ones missed."
                  : `The room was noisy compared with the playing (about ${Math.round(score.recording.snr_db)} dB above the noise). A quieter spot, or a mic closer to the instrument, will pick up more detail.`}
            </Notice>
          </div>
        )}
        {(found.parts.length > 0 || found.unsure > 0) && (
          <p className="text-center text-[#5e5a70] text-xs mt-1">
            {found.parts.length > 0 && <>Detected {found.parts.join(", ")}. </>}
            {found.unsure > 0 && <>{found.unsure} faded {found.unsure === 1 ? "note is" : "notes are"} unsure — check {found.unsure === 1 ? "it" : "them"} in Edit.</>}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3 mt-4 shrink-0">
          <PlaybackBar score={score} onHighlight={onHighlight} instrument={instrument} />
          <Btn variant="secondary" onClick={onEdit} icon={<Edit3 size={14} />}>Edit Music</Btn>
          <Btn variant="primary" onClick={onAccept} icon={<CheckCircle size={14} />}>Accept Music</Btn>
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: EDIT ─── */
type PendingHairpin = { kind: Hairpin["kind"]; fromId: number };

const LENGTHS: { beats: number; label: string; name: string }[] = [
  { beats: 0.25, label: "𝅘𝅥𝅯", name: "Sixteenth" },
  { beats: 0.5, label: "♪", name: "Eighth" },
  { beats: 1, label: "♩", name: "Quarter" },
  { beats: 1.5, label: "♩.", name: "Dotted quarter" },
  { beats: 2, label: "𝅗𝅥", name: "Half" },
  { beats: 3, label: "𝅗𝅥.", name: "Dotted half" },
  { beats: 4, label: "𝅝", name: "Whole" },
];

/* Small editor preferences that should stick between takes. */
function useStored<T>(key: string, initial: T, valid: (v: unknown) => v is T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try { const raw = JSON.parse(localStorage.getItem(key) ?? "null"); return valid(raw) ? raw : initial; }
    catch { return initial; }
  });
  const set = (v: T) => { setValue(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* fine */ } };
  return [value, set];
}
const isMode = (v: unknown): v is EditMode => v === "shift" || v === "overwrite";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");

/** A panel section that opens and closes, so only what's needed is on screen. */
function Fold({ id, title, open, onToggle, children, note }: {
  id: string; title: string; open: boolean; onToggle: (id: string) => void; children: React.ReactNode; note?: string;
}) {
  return (
    <section className={`rounded-xl border transition-colors ${open ? "border-white/10 bg-white/[0.025]" : "border-white/5"}`}>
      <button onClick={() => onToggle(id)} aria-expanded={open} data-fold={id}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left">
        <span className="text-[#b8b4c4] text-[11px] uppercase tracking-widest">{title}</span>
        <span className="flex items-center gap-2">
          {note && <span className="text-[10px] text-[#5e5a70] normal-case tracking-normal">{note}</span>}
          <ChevronDown size={13} className={`text-[#5e5a70] transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </section>
  );
}

/** Shift ⟷ Overwrite: a two-way switch, like a light/dark toggle. */
function ModeSwitch({ mode, onMode }: { mode: EditMode; onMode: (m: EditMode) => void }) {
  const shift = mode === "shift";
  return (
    <div className="rounded-xl border border-white/8 bg-[#0e0e12] p-3">
      <div className="flex items-center justify-between gap-3">
        <span className={`text-xs ${shift ? "text-[#f0ece4] font-medium" : "text-[#5e5a70]"}`}>Shift</span>
        <button role="switch" aria-checked={!shift} aria-label="Overwrite mode" data-testid="mode-switch"
          onClick={() => onMode(shift ? "overwrite" : "shift")}
          className={`relative w-12 h-6 rounded-full transition-colors ${shift ? "bg-[#3b82f6]/60" : "bg-[#e8603c]/70"}`}>
          <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${shift ? "left-0.5" : "left-[26px]"}`} />
        </button>
        <span className={`text-xs ${!shift ? "text-[#f0ece4] font-medium" : "text-[#5e5a70]"}`}>Overwrite</span>
      </div>
      <p className="text-[10.5px] text-[#5e5a70] mt-2 leading-snug">
        {shift
          ? "Adding or lengthening a note pushes everything after it later; shortening or removing pulls it back."
          : "New and longer notes replace whatever they overlap. Nothing else moves."}
      </p>
    </div>
  );
}

function EditScreen({ score, setScore: commitScore, view, onView, instrument, onBack, onContinue, onDelete,
  continueLabel = "Continue to Download", deleteLabel = "Discard Take", busy = false }: {
  score: Score; setScore: (next: Score) => void; view: NotationView; onView?: (v: NotationView) => void; instrument: string;
  onBack: () => void; onContinue: () => void; onDelete: () => void;
  continueLabel?: string; deleteLabel?: string; busy?: boolean;
}) {
  // every rebuild starts a fresh Score; carry the chord settings across
  const setScore = (next: Score) =>
    commitScore(next.harmony || !score.harmony ? next : { ...next, harmony: score.harmony });
  const setHarmony = (harmony: HarmonySettings) => commitScore({ ...score, harmony });
  const [selectedChord, setSelectedChord] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [selectedHairpin, setSelectedHairpin] = useState<number | null>(null);
  const [pending, setPending] = useState<PendingHairpin | null>(null);
  const [adding, setAdding] = useState(false);
  const [addBeats, setAddBeats] = useState(1);
  const [stack, setStack] = useState(false);
  const [highlight, setHighlight] = useState<number[]>([]);
  const [mode, setMode] = useStored<EditMode>("tabify.editMode", "shift", isMode);
  const [hearEdits, setHearEdits] = useStored<boolean>("tabify.hearEdits", true, isBool);
  const [openList, setOpenList] = useStored<string[]>("tabify.editFolds", ["pitch", "length"], isStrings);
  const open = new Set(openList);
  const toggleFold = (id: string) => setOpenList(open.has(id) ? openList.filter(x => x !== id) : [...openList, id]);
  const [note, setNote] = useState<string | null>(null);

  const sel = selected !== null ? score.events.find(e => e.id === selected && e.kind === "note") ?? null : null;
  const hairpin = selectedHairpin !== null ? score.hairpins.find(h => h.id === selectedHairpin) ?? null : null;
  const unsure = useMemo(
    () => score.events.filter(e => isUnsure(e)).sort((a, b) => a.start - b.start),
    [score.events]
  );
  const isTab = view === "tab";
  const fingering = useMemo(() => assignFrets(score.events), [score.events]);
  const spot = sel ? fingering.find(f => f.event.id === sel.id) ?? null : null;
  const openSpots = useMemo(
    () => fingering.filter(f => f.openOption !== null).sort((a, b) => a.event.start - b.event.start),
    [fingering]
  );
  // things one guitarist couldn't play as written (only meaningful for fretted strings)
  const checkPlayable = isTab || hasTab(instrument);
  const issues: Issue[] = useMemo(
    () => (checkPlayable ? findIssues(score.events, fingering) : []),
    [checkPlayable, score.events, fingering]
  );
  const issueIds = useMemo(() => [...new Set(issues.flatMap(i => i.ids))], [issues]);
  const selIssues = sel ? issues.filter(i => i.ids.includes(sel.id)) : [];
  const Renderer = rendererFor(view);
  const onHighlight = useCallback((ids: number[]) => setHighlight(ids), []);
  const meter = meterOf(score.tempo);

  /* ─── hearing edits ─── */
  const player = useRef<ScorePlayer | null>(null);
  useEffect(() => () => player.current?.dispose(), []);
  const hear = (e: { midi: number; start: number; end: number; techniques?: Technique[] } | null | undefined) => {
    if (!hearEdits || !e) return;
    (player.current ??= new ScorePlayer()).audition({ midi: e.midi, start: 0, end: Math.max(0.2, e.end - e.start), techniques: e.techniques ?? [], level: 0.8 }, instrument);
  };

  /* Every edit re-derives the whole score, so rests and bar lines stay
     consistent with the notes instead of drifting out of sync. */
  function apply(mutate: (events: LaidOutEvent[]) => LaidOutEvent[], hairpins: Hairpin[] = score.hairpins) {
    setScore(rebuildAfterEdit(mutate(score.events), score.tempo, hairpins));
  }
  /* Edits that change when a note sounds re-derive its beat from seconds. */
  function applyTimes(mutate: (events: LaidOutEvent[]) => LaidOutEvent[]) {
    setScore(rebuildFromTimes(mutate(score.events), score.tempo, score.hairpins));
  }
  /* Shift / overwrite edits: notes, hairpins and chord picks can all move. */
  function commitEdit(r: { notes: ReturnType<typeof plainNotes>; hairpins: Hairpin[]; harmony?: HarmonySettings }) {
    const next = rebuildFromNotes(r.notes, score.tempo, r.hairpins);
    commitScore({ ...next, harmony: r.harmony ?? score.harmony });
  }
  const setHairpins = (hairpins: Hairpin[]) => apply(events => events, hairpins);
  const editSelected = (f: (e: LaidOutEvent) => LaidOutEvent) => {
    if (selected === null) return;
    const target = score.events.find(e => e.id === selected);
    apply(events => events.map(e => (e.id === selected ? f(e) : e)));
    if (target) hear(f(target));
  };

  const shiftPitch = (semitones: number) => editSelected(e => transposeEvent(e, semitones));
  const toggle = (technique: Technique) => editSelected(e => toggleTechnique(e, technique));
  const markSure = () => { if (selected !== null) apply(events => events.map(e => (e.id === selected ? { ...e, confidence: 1 } : e))); };
  const chooseString = (si: number | null) => editSelected(e => {
    const next = { ...e, confidence: 1 };
    if (si === null) delete next.string; else next.string = si;
    return next;
  });
  const setLength = (beats: number) => {
    if (!sel) return;
    const r = changeLength(plainNotes(score), sel.id, beats, mode, score.tempo, score.hairpins, score.harmony);
    commitEdit(r);
    setNote(r.beats < beats - 1e-6 ? "That length would cross the bar line, so the note fills the rest of its bar." : null);
    hear({ ...sel, end: sel.start + beatsToSeconds(r.beats, score.tempo) });
  };
  const nudgeTime = (dir: -1 | 1) => {
    if (selected === null) return;
    applyTimes(events => events.map(e => (e.id === selected ? shiftNote(e, dir, score.tempo) : e)));
    hear(sel);
  };

  const removeSelected = () => {
    if (selected === null) return;
    commitEdit(removeNote(plainNotes(score), selected, mode, score.tempo, score.hairpins, score.harmony));
    setSelected(null);
  };

  const removeUnsure = () => {
    const drop = new Set(unsure.map(e => e.id));
    apply(events => events.filter(e => !drop.has(e.id)));
    if (selected !== null && drop.has(selected)) setSelected(null);
  };

  const nextOf = (list: LaidOutEvent[]) => {
    if (list.length === 0) return;
    const after = sel ? list.find(e => e.start > sel.start) : undefined;
    setSelectedHairpin(null);
    setAdding(false);
    setSelected((after ?? list[0]).id);
  };
  const nextUnsure = () => nextOf(unsure);
  const nextIssue = () => nextOf(score.events
    .filter(e => issues.some(i => i.ids[0] === e.id)).sort((a, b) => a.start - b.start));
  const fixIssue = (issue: Issue) => {
    if (!issue.fix) return;
    const f = issue.fix;
    const mutate = (events: LaidOutEvent[]) => applyFix(events, f);
    if (f.kind === "trim") applyTimes(mutate); else apply(mutate);
    if (f.kind === "remove" && f.id === selected) setSelected(null);
  };
  const nextOpen = () => nextOf(openSpots.map(f => f.event));
  const allOpen = () => {
    const pick = new Map(openSpots.map(f => [f.event.id, f.openOption!]));
    apply(events => events.map(e => (pick.has(e.id) ? { ...e, string: pick.get(e.id)! } : e)));
  };

  /* ─── adding notes ─── */
  function place(note: ReturnType<typeof makeNote>) {
    const notes = plainNotes(score);
    const pos = gridPos(note, score.tempo);
    // "stack" adds a chord note: nothing moves or is replaced
    const onExisting = notes.some(n => Math.abs(gridPos(n, score.tempo) - pos) < 1e-6);
    if (stack && onExisting) {
      setScore(rebuildFromNotes(addToChord(notes, note, score.tempo), score.tempo, score.hairpins));
    } else {
      commitEdit(insertNote(notes, note, mode, score.tempo, score.hairpins, score.harmony));
    }
    setSelectedHairpin(null);
    setSelected(note.id);
    hear(note);
  }

  function addAt({ sys, x, yFromTop, midi }: { sys: number; x: number; yFromTop: number; midi?: number }) {
    const start = xToTime(sys, x, score.tempo, 0.25, score.spacing, score.bars);
    if (isTab) {
      // the string clicked, at the fret the hand is already near
      const si = Math.max(0, Math.min(5, Math.round(yFromTop / 10)));
      const before = fingering.filter(f => f.event.start <= start && f.fret > 0).pop();
      const fret = before ? before.fret : 0;
      place(makeNote(start, STANDARD_TUNING[si].midi + fret, addBeats, score.tempo, si));
    } else {
      place(makeNote(start, midi ?? staffYToMidi(yFromTop), addBeats, score.tempo));
    }
  }

  const addAfter = () => {
    if (!sel) return;
    place(makeNote(sel.start + beatsToSeconds(sel.beats, score.tempo), sel.midi, sel.beats, score.tempo,
      spot && !spot.harmonic ? spot.string : undefined));
  };

  /* ─── tempo & time signature, after the fact ─── */
  const regrid = (tempo: typeof score.tempo) => setScore({ ...rebuildFromNotes(plainNotes(score), tempo, score.hairpins), harmony: score.harmony });

  /* ─── crescendo / decrescendo ───
     Pick the first note, press the button, then tap the last note. The hairpin
     covers exactly those notes and everything between; its ends can then be
     moved one note at a time. */
  const startHairpin = (kind: Hairpin["kind"]) => {
    if (selected === null) return;
    setAdding(false);
    setPending({ kind, fromId: selected });
  };

  function finishHairpin(toId: number) {
    if (!pending) return;
    const a = score.events.find(e => e.id === pending.fromId);
    const b = score.events.find(e => e.id === toId);
    setPending(null);
    if (!a || !b) return;
    const id = Math.max(0, ...score.hairpins.map(h => h.id)) + 1;
    setHairpins([...score.hairpins, {
      id, kind: pending.kind, start: Math.min(a.start, b.start), end: Math.max(a.start, b.start),
    }]);
    setSelected(null);
    setSelectedHairpin(id);
  }

  const removeHairpin = (id: number) => {
    setHairpins(score.hairpins.filter(h => h.id !== id));
    if (selectedHairpin === id) setSelectedHairpin(null);
  };
  const flipHairpin = (id: number) => setHairpins(score.hairpins.map(h =>
    h.id === id ? { ...h, kind: h.kind === "cresc" ? "decresc" : "cresc", detected: false } : h));
  const moveHairpinEnd = (id: number, which: "start" | "end", dir: -1 | 1) => setHairpins(score.hairpins.map(h =>
    h.id === id ? nudgeHairpin(h, score.events, which, dir) : h));

  const covered = useMemo(
    () => (hairpin ? hairpinNotes(hairpin, score.events) : []),
    [hairpin, score.events]
  );
  const rangeIds = hairpin ? covered.map(e => e.id) : pending ? [pending.fromId] : [];

  function onNote(id: number) {
    if (pending) { finishHairpin(id); return; }
    setSelectedHairpin(null);
    setSelectedChord(null);
    setNote(null);
    setSelected(id === selected ? null : id);
  }

  function onHairpin(id: number) {
    setPending(null);
    setAdding(false);
    setSelected(null);
    setSelectedChord(null);
    setSelectedHairpin(id === selectedHairpin ? null : id);
  }

  /* ─── chords ─── */
  const harmony = useMemo(() => suggestChords(score), [score]);
  const chordsOn = score.harmony?.show !== false;
  const chordMark = selectedChord ? harmony.marks.find(m => `${m.measure}:${m.beat}` === selectedChord) ?? null : null;
  function onChord(measure: number, beat: number) {
    const id = `${measure}:${beat}`;
    setPending(null); setAdding(false); setSelected(null); setSelectedHairpin(null);
    setSelectedChord(id === selectedChord ? null : id);
  }
  const pickChord = (chord: Chord | null | undefined) => {
    if (!chordMark) return;
    setHarmony(overrideChord(score.harmony, chordMark.measure, chordMark.beat, chord));
  };
  const label = (c: Chord | null) => (score.harmony?.labels === "roman" ? romanNumeral(c, harmony.key) : chordName(c, harmony.key));

  // the bar being worked on is tinted, so the eye stays on it
  const focusMeasure = sel?.measure ?? chordMark?.measure ?? covered[0]?.measure ?? null;

  // Arrow keys are how anyone actually edits a score; letters toggle techniques.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") { setPending(null); setAdding(false); setSelected(null); setSelectedHairpin(null); setSelectedChord(null); return; }
      if (selectedHairpin !== null && (e.key === "Backspace" || e.key === "Delete")) {
        e.preventDefault(); removeHairpin(selectedHairpin); return;
      }
      if (e.key.toLowerCase() === "a" && !e.shiftKey) { e.preventDefault(); setPending(null); setAdding(v => !v); return; }
      if (e.key.toLowerCase() === "m" && !e.shiftKey) { e.preventDefault(); setMode(mode === "shift" ? "overwrite" : "shift"); return; }
      if (selected === null) return;
      if (e.key === "ArrowUp")         { e.preventDefault(); shiftPitch(e.shiftKey ? 12 : 1); }
      else if (e.key === "ArrowDown")  { e.preventDefault(); shiftPitch(e.shiftKey ? -12 : -1); }
      else if (e.key === "ArrowLeft")  { e.preventDefault(); nudgeTime(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); nudgeTime(1); }
      else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); removeSelected(); }
      else if (e.key === "<") { startHairpin("cresc"); }
      else if (e.key === ">") { startHairpin("decresc"); }
      else if (/^[1-7]$/.test(e.key)) { e.preventDefault(); setLength(LENGTHS[Number(e.key) - 1].beats); }
      else {
        const technique = TECHNIQUES.find(t => TECHNIQUE_INFO[t].key === e.key.toUpperCase());
        if (technique) { e.preventDefault(); toggle(technique); }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const barOf = (t: number) => timeToPosition(t, score.tempo).measure + 1;
  const describeSpan = (h: Hairpin) => {
    const a = barOf(h.start), b = barOf(h.end);
    return a === b ? `bar ${a}` : `bars ${a}–${b}`;
  };
  const noteLabel = (e: LaidOutEvent | undefined) => (e ? `${e.pitch} · bar ${e.measure + 1}` : "—");

  const hint = pending
    ? `Now tap the last note of the ${pending.kind === "cresc" ? "crescendo" : "decrescendo"} · esc to cancel`
    : adding
      ? (isTab ? "Click a string where the note goes · ↑ ↓ change its fret · esc to stop adding"
               : "Click the staff where the note goes — height sets the pitch · ↑ ↓ fine-tune · esc to stop adding")
      : sel
        ? "↑ ↓ pitch · ← → move · 1–7 length · N H P V T techniques · delete removes · M switches shift/overwrite"
        : "Tap a note to edit it · A to add notes · M switches shift/overwrite · faded notes are unsure";

  const chip = (on: boolean) => `rounded-lg px-2.5 py-1.5 text-xs border transition-colors ${on
    ? "bg-[#f0c040]/15 border-[#f0c040]/45 text-[#f0c040]"
    : "bg-white/4 border-white/8 text-[#b8b4c4] hover:bg-white/8"}`;
  const section = "text-[#5e5a70] text-[10px] uppercase tracking-widest mb-2";
  const bar = barBeats(meter);
  const room = sel ? bar - sel.beat : bar;
  const lengthName = (b: number) => LENGTHS.find(l => Math.abs(l.beats - b) < 1e-6)?.name.toLowerCase() ?? `${b} beats`;

  return (
    <Screen>
      <NavBar onBack={onBack} title="Edit Music" right={onView ? <ViewSwitch view={view} onView={onView} instrument={instrument} /> : undefined} />
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6 min-h-0" style={{ scrollbarWidth: "none" }}>
          {!adding && (unsure.length > 0 || issues.length > 0 || (isTab && openSpots.length > 0)) && (
            <div className="max-w-3xl mx-auto mb-3 flex flex-wrap items-center gap-2 text-[11px]">
              {unsure.length > 0 && (
                <span className="flex items-center gap-2 rounded-full border border-[#f0c040]/20 bg-[#f0c040]/6 pl-3 pr-1.5 py-1">
                  <span className="text-[#e8d9a8]">{unsure.length} unsure</span>
                  <button onClick={nextUnsure} className="text-[#f0c040] hover:text-[#f8cc50] px-1.5">Check next</button>
                  <button onClick={removeUnsure} className="text-[#e07a62] hover:text-[#f08a70] px-1.5">Remove all</button>
                </span>
              )}
              {issues.length > 0 && (
                <span className="flex items-center gap-2 rounded-full border border-[#e5484d]/30 bg-[#e5484d]/8 pl-3 pr-1.5 py-1">
                  <span className="text-[#f2b8b5]">{issues.length} can't be played as written</span>
                  <button onClick={nextIssue} className="text-[#ff7b7f] hover:text-[#ff9a9d] px-1.5">Check next</button>
                </span>
              )}
              {isTab && openSpots.length > 0 && (
                <span className="flex items-center gap-2 rounded-full border border-[#30d8a0]/20 bg-[#30d8a0]/6 pl-3 pr-1.5 py-1">
                  <span className="text-[#b8ecd8]">{openSpots.length} could use an open string</span>
                  <button onClick={nextOpen} className="text-[#30d8a0] hover:text-[#50f0b8] px-1.5">Check next</button>
                  <button onClick={allOpen} className="text-[#9490a0] hover:text-[#f0ece4] px-1.5">Use for all</button>
                </span>
              )}
            </div>
          )}
          {adding && (
            <div className="max-w-3xl mx-auto mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[#3b82f6]/30 bg-[#3b82f6]/8 px-4 py-2.5 text-xs">
              <span className="text-[#bcd4ff]">Adding</span>
              <span className="flex gap-1 flex-wrap">
                {LENGTHS.map(l => (
                  <button key={l.beats} onClick={() => setAddBeats(l.beats)} title={l.name}
                    className={`px-2 py-0.5 rounded-md ${addBeats === l.beats ? "bg-[#3b82f6]/40 text-white" : "text-[#9db8ef] hover:bg-white/8"}`}>
                    {l.name.toLowerCase()}
                  </button>
                ))}
              </span>
              <label className="flex items-center gap-1.5 text-[#9db8ef]">
                <input type="checkbox" checked={stack} onChange={e => setStack(e.target.checked)} className="accent-[#3b82f6]" />
                stack on notes already there (chords)
              </label>
              <span className="text-[#9db8ef]/70">{mode === "shift" ? "· music after it moves later" : "· replaces what it covers"}</span>
              <button onClick={() => setAdding(false)} className="ml-auto text-[#9db8ef] hover:text-white">Done adding</button>
            </div>
          )}
          <div className={`rounded-2xl bg-white shadow-[0_24px_72px_rgba(0,0,0,0.6)] p-8 max-w-3xl mx-auto ${pending ? "ring-2 ring-[#f0c040]/60" : adding ? "ring-2 ring-[#3b82f6]/60" : ""}`}>
            <Renderer score={score} selected={selected} highlight={highlight} showConfidence instrument={instrument}
              onNote={onNote} editable selectedHairpin={selectedHairpin} onHairpin={onHairpin}
              selectedChord={selectedChord} onChord={onChord} focusMeasure={focusMeasure}
              addMode={adding} onAddAt={addAt} rangeIds={rangeIds} issueIds={issueIds} />
          </div>
          <p className="text-center text-[#3c3850] text-xs mt-4">{hint}</p>
        </div>

        <div className="md:w-80 border-t md:border-t-0 md:border-l border-white/5 bg-[#060608] p-4 flex flex-col gap-3 shrink-0 overflow-y-auto">
          <ModeSwitch mode={mode} onMode={setMode} />

          {pending ? (
            <div className="flex flex-col gap-3 text-center">
              <p className="text-[#f0c040] text-sm font-medium">
                {pending.kind === "cresc" ? "Crescendo" : "Decrescendo"}
              </p>
              <p className="text-[#9490a0] text-[13px] leading-relaxed">
                Starts on {noteLabel(score.events.find(e => e.id === pending.fromId))}. Now tap the note where it
                ends — tap the same note to cover just that one.
              </p>
              <Btn variant="ghost" onClick={() => setPending(null)} className="self-center">Cancel</Btn>
            </div>
          ) : chordMark ? (
            <div className="flex flex-col gap-3">
              <div className="bg-[#0e0e12] rounded-xl p-3 border border-white/6 text-center">
                <p style={{ fontFamily: "Fraunces,serif" }} className="text-[#f0c040] text-3xl font-light">{label(chordMark.chord)}</p>
                <p className="text-[#5e5a70] text-[10px] mt-1">
                  bar {chordMark.measure + 1}{chordMark.beat ? `, beat ${chordMark.beat + 1}` : ""} · {keyName(harmony.key)}
                  {chordMark.chosen ? " · your pick" : " · suggested"}
                </p>
              </div>
              {chordMark.alternatives.length > 0 && (
                <div>
                  <p className={section}>Also fits these notes</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {chordMark.alternatives.map(c => (
                      <button key={chordName(c)} onClick={() => pickChord(c)} className={chip(false)}>
                        {label(c)} <span className="opacity-50 text-[10px]">{score.harmony?.labels === "roman" ? chordName(c, harmony.key) : romanNumeral(c, harmony.key)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <Fold id="allchords" title={`Every chord in ${keyName(harmony.key)}`} open={open.has("allchords")} onToggle={toggleFold}>
                <div className="grid grid-cols-3 gap-1">
                  {chordsInKey(harmony.key).map(c => {
                    const on = chordMark.chord !== null && chordName(c) === chordName(chordMark.chord);
                    return (
                      <button key={chordName(c)} onClick={() => pickChord(c)} title={romanNumeral(c, harmony.key)}
                        className={`${chip(on)} px-1.5 py-1`}>{label(c)}</button>
                    );
                  })}
                </div>
              </Fold>
              <div className="flex justify-between text-xs">
                <button onClick={() => pickChord(null)} className="text-xs text-[#9490a0] hover:text-[#f0ece4]">No chord here</button>
                {chordMark.chosen && (
                  <button onClick={() => pickChord(undefined)} className="text-xs text-[#9db8ef] hover:text-white">Back to the suggestion</button>
                )}
              </div>
            </div>
          ) : sel ? (
            <>
              <div className="bg-[#0e0e12] rounded-xl p-3 border border-white/6 text-center relative">
                <button onClick={() => hear(sel)} title="Hear this note" aria-label="Hear this note"
                  className="absolute right-2 top-2 text-[#5e5a70] hover:text-[#f0ece4]"><Volume2 size={14} /></button>
                <p style={{ fontFamily: "Fraunces,serif" }} className="text-[#f0c040] text-3xl font-light">{sel.pitch || midiToPitchLabel(sel.midi)}</p>
                <p className="text-[#5e5a70] text-[10px] mt-1">
                  bar {sel.measure + 1} · beat {(sel.beat + 1).toFixed(sel.beat % 1 ? 2 : 0)} · {lengthName(sel.beats)}
                  {spot && isTab && ` · ${STANDARD_TUNING[spot.string].name} string, ${spot.harmonic ? `harmonic at ${spot.fret}` : spot.fret === 0 ? "open" : `fret ${spot.fret}`}`}
                </p>
                {isUnsure(sel) ? (
                  <div className="mt-2 flex items-center justify-center gap-2 text-[11px]">
                    <span className="text-[#e8b84a]">Unsure ({Math.round(sel.confidence * 100)}%)</span>
                    <button onClick={markSure} className="text-[#9490a0] hover:text-[#f0ece4] underline underline-offset-2">
                      It's right
                    </button>
                  </div>
                ) : null}
              </div>

              {selIssues.map((issue, k) => (
                <div key={k} className="rounded-xl border border-[#e5484d]/30 bg-[#e5484d]/8 p-3 text-xs flex flex-col gap-2">
                  <span className="text-[#f2b8b5]"><b className="text-[#ff7b7f]">Can't be played as written.</b> {issue.message}</span>
                  {issue.fix && (
                    <button onClick={() => fixIssue(issue)} className="text-[#ff7b7f] hover:text-[#ff9a9d] self-start">
                      {issue.fix.label}
                    </button>
                  )}
                </div>
              ))}

              {isTab && spot && spot.openOption !== null && (
                <div className="rounded-xl border border-[#30d8a0]/25 bg-[#30d8a0]/6 p-3 text-xs flex flex-col gap-2">
                  <span className="text-[#b8ecd8]">
                    This note can also be played on the open {STANDARD_TUNING[spot.openOption].name} string.
                  </span>
                  <span className="flex gap-3">
                    <button onClick={() => chooseString(spot.openOption)} className="text-[#30d8a0] hover:text-[#50f0b8]">Use open string</button>
                    <button onClick={() => chooseString(spot.string)} className="text-[#9490a0] hover:text-[#f0ece4]">Keep fret {spot.fret}</button>
                  </span>
                </div>
              )}

              <Fold id="pitch" title="Pitch" open={open.has("pitch")} onToggle={toggleFold} note="↑ ↓">
                <div className="flex items-center gap-2 mb-2">
                  <button onClick={() => shiftPitch(-1)} aria-label="Down a semitone"
                    className="w-8 h-8 rounded-full bg-white/6 hover:bg-white/10 text-[#f0ece4] transition-colors flex items-center justify-center text-base leading-none">−</button>
                  <span className="flex-1 text-center text-[#f0ece4] text-sm font-medium">semitone</span>
                  <button onClick={() => shiftPitch(1)} aria-label="Up a semitone"
                    className="w-8 h-8 rounded-full bg-white/6 hover:bg-white/10 text-[#f0ece4] transition-colors flex items-center justify-center text-base leading-none">+</button>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => shiftPitch(-12)}
                    className="flex-1 text-xs py-1.5 rounded-lg text-[#9490a0] hover:bg-white/5 hover:text-[#f0ece4] transition-colors">− octave</button>
                  <button onClick={() => shiftPitch(12)}
                    className="flex-1 text-xs py-1.5 rounded-lg text-[#9490a0] hover:bg-white/5 hover:text-[#f0ece4] transition-colors">+ octave</button>
                </div>
              </Fold>

              <Fold id="length" title="Length & timing" open={open.has("length")} onToggle={toggleFold}
                note={mode === "shift" ? "shifts what follows" : "overwrites"}>
                <div className="grid grid-cols-7 gap-1 mb-1.5">
                  {LENGTHS.map(l => (
                    <button key={l.beats} onClick={() => setLength(l.beats)} title={`${l.name}${l.beats > room + 1e-6 ? " (fills the rest of the bar)" : ""}`} aria-label={l.name}
                      className={`${chip(Math.abs(sel.beats - l.beats) < 1e-6)} px-0 text-[15px] leading-none py-1 ${l.beats > room + 1e-6 ? "opacity-40" : ""}`}>{l.label}</button>
                  ))}
                </div>
                {note && <p className="text-[10.5px] text-[#e8b84a] mb-1.5">{note}</p>}
                <div className="flex gap-1.5">
                  <button onClick={() => nudgeTime(-1)} className={`${chip(false)} flex-1`}>← Earlier</button>
                  <button onClick={() => nudgeTime(1)} className={`${chip(false)} flex-1`}>Later →</button>
                </div>
              </Fold>

              {isTab && !spot?.harmonic && positionsFor(sel.midi).length > 1 && (
                <Fold id="string" title="Where to play it" open={open.has("string")} onToggle={toggleFold}
                  note={spot ? `${STANDARD_TUNING[spot.string].name} string` : undefined}>
                  <div className="flex flex-col gap-1">
                    {positionsFor(sel.midi).map(p => {
                      const current = spot?.string === p.string;
                      return (
                        <button key={p.string} onClick={() => chooseString(p.string)}
                          className={`${chip(current)} flex justify-between`}>
                          <span>{STANDARD_TUNING[p.string].name} string · {p.fret === 0 ? "open" : `fret ${p.fret}`}</span>
                          <span className="opacity-60">{current ? (typeof sel.string === "number" ? "your pick" : "easiest") : ""}</span>
                        </button>
                      );
                    })}
                    {typeof sel.string === "number" && (
                      <button onClick={() => chooseString(null)} className="text-[11px] text-[#9490a0] hover:text-[#f0ece4] self-start mt-0.5">
                        Back to the easiest position
                      </button>
                    )}
                  </div>
                </Fold>
              )}

              <Fold id="technique" title="Technique" open={open.has("technique")} onToggle={toggleFold}
                note={sel.techniques.length ? sel.techniques.map(t => TECHNIQUE_INFO[t].label).join(", ") : undefined}>
                <div className="grid grid-cols-2 gap-1.5">
                  {TECHNIQUES.map(t => {
                    const on = sel.techniques.includes(t);
                    return (
                      <button key={t} onClick={() => toggle(t)} aria-pressed={on}
                        className={`${chip(on)} flex items-center justify-between`}>
                        <span>{TECHNIQUE_INFO[t].label}</span>
                        <span className="text-[9px] opacity-50">{TECHNIQUE_INFO[t].key}</span>
                      </button>
                    );
                  })}
                </div>
                {sel.techniques.includes("harmonic") && (
                  <p className="text-[#5e5a70] text-[10px] mt-1.5">
                    {(() => {
                      const h = naturalHarmonicFor(sel.midi);
                      return h
                        ? `Natural harmonic: ${STANDARD_TUNING[h.string].name} string, touch the ${h.fret}th fret`
                        : "No natural harmonic gives this pitch — it's played as an artificial harmonic";
                    })()}
                  </p>
                )}
              </Fold>

              <Fold id="dynamics" title="Dynamics from here" open={open.has("dynamics")} onToggle={toggleFold}>
                <div className="grid grid-cols-2 gap-1.5">
                  <button onClick={() => startHairpin("cresc")} className={chip(false)}>𝆒 Crescendo</button>
                  <button onClick={() => startHairpin("decresc")} className={chip(false)}>𝆓 Decrescendo</button>
                </div>
              </Fold>

              <div className="flex justify-between pt-1">
                <button onClick={addAfter} className="text-[#9db8ef] hover:text-white text-xs transition-colors">
                  + Add a note after
                </button>
                <button onClick={removeSelected} className="text-[#e07a62] hover:text-[#f08a70] text-xs transition-colors">
                  Remove this note
                </button>
              </div>
            </>
          ) : hairpin ? (
            <div className="flex flex-col gap-3">
              <div className="bg-[#0e0e12] rounded-xl p-3 border border-white/6 text-center">
                <p style={{ fontFamily: "Fraunces,serif" }} className="text-[#f0c040] text-2xl font-light">
                  {hairpin.kind === "cresc" ? "Crescendo" : "Decrescendo"}
                </p>
                <p className="text-[#5e5a70] text-[10px] mt-1">
                  {describeSpan(hairpin)} · {covered.length} {covered.length === 1 ? "note" : "notes"}
                  {hairpin.detected && " · detected"}
                </p>
              </div>
              {(["start", "end"] as const).map(which => (
                <div key={which}>
                  <p className={section}>{which === "start" ? "Starts on" : "Ends on"}</p>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => moveHairpinEnd(hairpin.id, which, -1)} aria-label={`${which} one note earlier`}
                      className={`${chip(false)} px-2`}>◀</button>
                    <span className="flex-1 text-center text-xs text-[#f0ece4]">
                      {noteLabel(which === "start" ? covered[0] : covered[covered.length - 1])}
                    </span>
                    <button onClick={() => moveHairpinEnd(hairpin.id, which, 1)} aria-label={`${which} one note later`}
                      className={`${chip(false)} px-2`}>▶</button>
                  </div>
                </div>
              ))}
              <Btn variant="secondary" onClick={() => flipHairpin(hairpin.id)} className="justify-center">
                Make it a {hairpin.kind === "cresc" ? "decrescendo" : "crescendo"}
              </Btn>
              <button onClick={() => removeHairpin(hairpin.id)}
                className="text-[#e07a62] hover:text-[#f08a70] text-xs transition-colors self-start">
                Remove this marking
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[#5e5a70] text-[12px] leading-relaxed text-center px-2 pt-1">
                Select a note to change it, or add new ones.
              </p>
              <Btn variant={adding ? "primary" : "secondary"} onClick={() => { setPending(null); setAdding(v => !v); }}
                className="justify-center">
                {adding ? "Done adding" : "+ Add notes"}
              </Btn>
              <Fold id="chords" title="Chord suggestions" open={open.has("chords")} onToggle={toggleFold}
                note={chordsOn ? keyName(harmony.key) : "off"}>
                <div className="flex flex-col gap-1.5">
                  <div className="grid grid-cols-3 gap-1">
                    {([["off", "Off"], ["names", "C  G  Am"], ["roman", "I  V  vi"]] as const).map(([v, text]) => {
                      const on = v === "off" ? !chordsOn : chordsOn && (score.harmony?.labels ?? "names") === v;
                      return (
                        <button key={v} aria-pressed={on} className={`${chip(on)} px-1 py-1`}
                          onClick={() => setHarmony(v === "off" ? { ...score.harmony, show: false } : { ...score.harmony, show: true, labels: v })}>
                          {text}
                        </button>
                      );
                    })}
                  </div>
                  {chordsOn && (
                    <label className="flex items-center justify-between gap-2 text-xs text-[#9490a0]">
                      Key
                      <select aria-label="Key" value={score.harmony?.key ? `${score.harmony.key.tonic}:${score.harmony.key.mode}` : ""}
                        onChange={e => {
                          const v = e.target.value;
                          setHarmony({ ...score.harmony, key: v ? { tonic: Number(v.split(":")[0]), mode: v.split(":")[1] as "major" | "minor" } : null });
                        }}
                        className="bg-[#0e0e12] border border-white/10 rounded-lg px-2 py-1 text-[#f0ece4] flex-1">
                        <option value="">Detected: {keyName(harmony.detectedKey)}</option>
                        {ALL_KEYS.map(k => <option key={`${k.tonic}:${k.mode}`} value={`${k.tonic}:${k.mode}`}>{keyName(k)}</option>)}
                      </select>
                    </label>
                  )}
                  {chordsOn && <p className="text-[#5e5a70] text-[11px]">Tap a chord above the staff to change it.</p>}
                </div>
              </Fold>
              <Fold id="timing" title="Tempo & time signature" open={open.has("timing")} onToggle={toggleFold}
                note={`${meterLabel(meter)} · ${meter.den === 8 ? "♪" : "♩"}=${Math.round(pulseBpm(score.tempo.bpm, meter))}`}>
                <div className="flex flex-col gap-2">
                  <label className="flex items-center justify-between gap-2 text-xs text-[#9490a0]">
                    Time signature
                    <select aria-label="Edit time signature" value={meterLabel(meter)}
                      onChange={e => {
                        const m = METERS.find(x => meterLabel(x) === e.target.value);
                        // keep the counted tempo: ♪=180 in 6/8 is ♩=90
                        if (m) regrid({ ...score.tempo, meter: m, bpm: quarterBpm(pulseBpm(score.tempo.bpm, meter), m) });
                      }}
                      className="bg-[#0e0e12] border border-white/10 rounded-lg px-2 py-1 text-[#f0ece4]">
                      {METERS.map(m => <option key={meterLabel(m)} value={meterLabel(m)}>{meterLabel(m)}</option>)}
                    </select>
                  </label>
                  <div className="flex items-center justify-between gap-2 text-xs text-[#9490a0]">
                    Tempo
                    <span className="flex gap-1">
                      <button className={`${chip(false)} px-2 py-1`} onClick={() => regrid({ ...score.tempo, bpm: score.tempo.bpm / 2 })}
                        title="Half as fast: notes get longer values">÷2</button>
                      <button className={`${chip(false)} px-2 py-1`} onClick={() => regrid({ ...score.tempo, bpm: score.tempo.bpm * 2 })}
                        title="Twice as fast: notes get shorter values">×2</button>
                    </span>
                  </div>
                  <p className="text-[#5e5a70] text-[10.5px] leading-snug">
                    Fixes a wrong guess without re-recording: the notes keep their timing and the bars are redrawn.
                  </p>
                </div>
              </Fold>
              {score.hairpins.length > 0 && (
                <Fold id="dyn" title="Dynamics" open={open.has("dyn")} onToggle={toggleFold} note={`${score.hairpins.length}`}>
                  <div className="flex flex-col gap-1">
                    {score.hairpins.map(h => (
                      <div key={h.id} className="flex items-center justify-between text-xs rounded-lg bg-white/4 px-2.5 py-1.5">
                        <button onClick={() => onHairpin(h.id)} className="text-[#b8b4c4] hover:text-[#f0ece4] text-left">
                          {h.kind === "cresc" ? "Crescendo" : "Decrescendo"} · {describeSpan(h)}
                          {h.detected && <span className="ml-1.5 text-[9px] uppercase tracking-wider text-[#5e5a70]">detected</span>}
                        </button>
                        <button onClick={() => removeHairpin(h.id)} aria-label="Remove"
                          className="text-[#5e5a70] hover:text-[#e07a62]">✕</button>
                      </div>
                    ))}
                  </div>
                </Fold>
              )}
            </div>
          )}

          <div className="mt-auto flex flex-col gap-2 pt-2">
            <div className="flex justify-center items-center gap-2">
              <PlaybackBar score={score} onHighlight={onHighlight} instrument={instrument} compact />
              <button onClick={() => setHearEdits(!hearEdits)} aria-pressed={hearEdits}
                title={hearEdits ? "Each edited note plays — click to mute" : "Edits are silent — click to hear each edited note"}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs border transition-colors ${hearEdits
                  ? "border-[#30d8a0]/35 text-[#30d8a0] bg-[#30d8a0]/8" : "border-white/10 text-[#5e5a70]"}`}>
                {hearEdits ? <Volume2 size={11} /> : <VolumeX size={11} />}Hear edits
              </button>
            </div>
            <Btn variant="primary" onClick={onContinue} disabled={busy} className="w-full justify-center">
              {busy ? <><Spinner />Saving…</> : continueLabel}
            </Btn>
            <Btn variant="danger" onClick={onDelete} icon={<Trash2 size={13} />} className="w-full justify-center">
              {deleteLabel}
            </Btn>
          </div>
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: DOWNLOAD & SAVE ─── */
/** The edited music as a WAV, played by the same instrument sound as "Hear it". */
async function renderWav(score: Score, instrument: string): Promise<Blob> {
  const player = new ScorePlayer();
  try {
    const buffer = await player.render(playableNotes(score), instrument);
    const samples = buffer.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    // normalise to -1 dBFS so it's as loud as a normal recording
    if (peak > 0) { const g = 0.89 / peak; for (let i = 0; i < samples.length; i++) samples[i] *= g; }
    return encodeWav(samples, buffer.sampleRate);
  } finally {
    player.dispose();
  }
}

function DownloadScreen({ format, view, jobId, score, instrument, onFinish }: {
  format: Format; view: NotationView; jobId: string | null; score: Score; instrument: string;
  onFinish: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<null | "download" | "save">(null);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const fmtInfo = formatById(format);
  const inst = instrumentById(instrument);
  const placeholder = `${inst?.name ?? "Recording"} — ${new Date().toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  })}`;
  const isNotation = format === "sheet" || format === "tab" || format === "grand";
  const Renderer = rendererFor(view);
  const [original, setOriginal] = useState(false);
  const finalName = () => name.trim() || placeholder;

  async function saveOnly() {
    setError(null);
    setBusy("save");
    try { await onFinish(finalName()); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't save."); setBusy(null); }
  }

  async function downloadAudioFormat() {
    setError(null);
    setBusy("download");
    try {
      const label = finalName();
      if (format === "midi") {
        // Built from the score as edited — note fixes, removed notes and the
        // crescendo / decrescendo velocities all end up in the file.
        const url = URL.createObjectURL(notesToMidiBlob(midiNotesOf(score), instrument));
        triggerDownload(url, `${label}.mid`);
        setTimeout(() => URL.revokeObjectURL(url), 3000);
      } else if (original) {
        if (!jobId) throw new Error("The original audio for this take is no longer on the server.");
        await downloadTranscription(jobId, "wav", `${label} (recording).wav`);
      } else {
        // the edited notes, played back and rendered to lossless audio
        downloadBlob(await renderWav(score, instrument), `${label}.wav`);
      }
      await onFinish(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
      setBusy(null);
    }
  }

  return (
    <Screen>
      <NavBar title="Download" />
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-8">
        <div className="w-full max-w-sm">
          <div className="rounded-2xl bg-[#0e0e14] border border-white/6 overflow-hidden mb-5">
            {isNotation ? (
              <div ref={wrapRef} className="bg-white p-2 max-h-44 overflow-hidden">
                <Renderer score={score} instrument={instrument} />
              </div>
            ) : (
              <div className="h-24 flex items-center justify-center"
                style={{ background: `linear-gradient(135deg, ${fmtInfo.color}28, ${fmtInfo.color}10)` }}>
                <span style={{ color: fmtInfo.color, fontFamily: "serif" }} className="text-5xl opacity-90 select-none">
                  {fmtInfo.symbol}
                </span>
              </div>
            )}
            <div className="p-4">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[#f0ece4] font-medium text-sm">{fmtInfo.name}</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full"
                  style={{ background: `${fmtInfo.color}1e`, color: fmtInfo.color }}>{fmtInfo.ext}</span>
              </div>
              <p className="text-[#5e5a70] text-xs">{fmtInfo.desc}</p>
            </div>
          </div>

          <div className="mb-4">
            <Field label="Project name" type="text" value={name} placeholder={placeholder}
              onChange={e => setName(e.target.value)} />
          </div>

          {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}

          {isNotation ? (
            <div className="flex flex-col gap-3">
              <div className="flex justify-center">
                <ExportButtons wrapRef={wrapRef} score={score} view={view} name={finalName()} onError={setError} />
              </div>
              <Btn variant="secondary" onClick={saveOnly} disabled={busy !== null} className="w-full justify-center">
                {busy === "save" ? <><Spinner />Saving…</> : <><Save size={14} />Save to my transcriptions</>}
              </Btn>
            </div>
          ) : (
            <>
              <motion.button onClick={downloadAudioFormat} disabled={busy !== null}
                whileHover={busy ? {} : { scale: 1.02 }} whileTap={busy ? {} : { scale: 0.98 }}
                className="w-full py-4 rounded-full font-semibold text-sm transition-all duration-300 flex items-center justify-center gap-2.5 disabled:cursor-not-allowed"
                style={{
                  background: busy ? "#1e1e26" : fmtInfo.color,
                  color: busy ? "#5e5a70" : "#0b0b0f",
                  boxShadow: busy ? "none" : `0 8px 28px ${fmtInfo.color}44`,
                }}>
                {busy === "download" ? <><Spinner />Preparing…</> : <><Download size={15} />Download {fmtInfo.name}</>}
              </motion.button>
              {format === "wav" && jobId && (
                <label className="flex items-center justify-center gap-2 mt-3 text-[11px] text-[#9490a0]">
                  <input type="checkbox" checked={original} onChange={e => setOriginal(e.target.checked)} className="accent-[#e8603c]" />
                  The original recording instead of the edited music
                </label>
              )}
              <button onClick={saveOnly} disabled={busy !== null}
                className="w-full mt-3 py-2.5 text-[#9490a0] hover:text-[#f0ece4] transition-colors text-xs flex items-center justify-center gap-2 disabled:opacity-50">
                {busy === "save" ? <><Spinner />Saving…</> : <><Save size={13} />Save without downloading</>}
              </button>
            </>
          )}

          <p className="text-center text-[#3c3850] text-[11px] mt-4 leading-relaxed">
            Saving keeps this take in your account — you can reopen and re-export it any time.
          </p>
        </div>
      </div>
    </Screen>
  );
}

/* ─── SCREEN: SAVED TRANSCRIPTION ───
   Rebuilt from the notes stored in Firestore, so it keeps working long after
   the server-side job and its temp files have expired. */
/** The saved beat grid as a Tempo, so a reopened project has the same bars. */
function gridToTempo(g: TranscriptionRecord["grid"]): Score["tempo"] | undefined {
  if (!g) return undefined;
  const meter = METERS.find(m => meterLabel(m) === g.meter) ?? DEFAULT_METER;
  return { bpm: g.bpm, offset: g.offset, confidence: 1, meter, ...(g.fixed ? { fixed: true } : {}) };
}
function tempoToGrid(t: Score["tempo"]) {
  return { bpm: t.bpm, offset: t.offset, meter: meterLabel(meterOf(t)), ...(t.fixed ? { fixed: true } : {}) };
}
/** A saved project rebuilt into an editable score. */
function scoreOfRecord(record: TranscriptionRecord): Score {
  const tempo = gridToTempo(record.grid);
  return { ...buildScoreFromStoredNotes(record.notes, record.hairpins, tempo), ...(record.harmony ? { harmony: record.harmony } : {}) };
}

function ProjectScreen({ record, onBack, onDelete, onRename, onEdit, notation }: {
  record: TranscriptionRecord; onBack: () => void;
  onDelete: (id: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onEdit: (view: NotationView) => void;
  notation: NotationPreference | null;
}) {
  const [view, setView] = useState<NotationView>(() => viewFor((record.format || "sheet") as Format, record.instrument, notation));
  const [wavBusy, setWavBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(record.name);
  const [highlight, setHighlight] = useState<number[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);

  // How chords show here is a viewing choice; the saved picks and key stay as saved.
  const [chordView, setChordView] = useState<"off" | "names" | "roman">(
    record.harmony?.show === false ? "off" : record.harmony?.labels ?? "names");
  const score = useMemo(() => ({
    ...scoreOfRecord(record),
    harmony: { ...record.harmony, show: chordView !== "off", labels: chordView === "roman" ? "roman" as const : "names" as const },
  }), [record, chordView]);
  const Renderer = rendererFor(view);

  async function exportWav() {
    setError(null);
    setWavBusy(true);
    try { downloadBlob(await renderWav(score, record.instrument), `${record.name}.wav`); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't make the WAV."); }
    finally { setWavBusy(false); }
  }
  const onHighlight = useCallback((ids: number[]) => setHighlight(ids), []);

  function exportMidi() {
    setError(null);
    try {
      const url = URL.createObjectURL(notesToMidiBlob(midiNotesOf(score), record.instrument));
      triggerDownload(url, `${record.name}.mid`);
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    }
  }

  async function saveName() {
    try { await onRename(record.id, draftName); setRenaming(false); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't rename."); }
  }

  async function remove() {
    setDeleting(true);
    setError(null);
    try { await onDelete(record.id); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't delete that transcription."); setDeleting(false); }
  }

  return (
    <Screen>
      <NavBar onBack={onBack} title="Saved" />
      <div className="flex-1 flex flex-col px-6 py-6 max-w-3xl mx-auto w-full min-h-0">
        <div className="flex items-start justify-between gap-4 mb-4 shrink-0">
          <div className="min-w-0 flex-1">
            {renaming ? (
              <div className="flex items-center gap-2">
                <input autoFocus value={draftName} onChange={e => setDraftName(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") void saveName(); if (e.key === "Escape") { setDraftName(record.name); setRenaming(false); } }}
                  className="flex-1 min-w-0 bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-lg text-[#f0ece4] outline-none focus:border-[#f0c040]/50" />
                <Btn variant="secondary" onClick={saveName}>Save</Btn>
                <Btn variant="ghost" onClick={() => { setDraftName(record.name); setRenaming(false); }}>Cancel</Btn>
              </div>
            ) : (
              <button onClick={() => setRenaming(true)}
                className="group flex items-center gap-2 text-left max-w-full" title="Rename">
                <h2 style={{ fontFamily: "Fraunces,serif" }} className="text-2xl text-[#f0ece4] truncate">
                  {record.name}
                </h2>
                <Pencil size={13} className="text-[#3c3850] group-hover:text-[#9490a0] transition-colors shrink-0" />
              </button>
            )}
            <p className="text-[#5e5a70] text-xs mt-1">
              {record.instrumentName} · {record.noteCount} notes · {meterLabel(meterOf(score.tempo))} · {meterOf(score.tempo).den === 8 ? "♪" : "♩"}={Math.round(pulseBpm(score.tempo.bpm, meterOf(score.tempo)))} · {fmtTime(record.durationSeconds)} · {fmtDate(record.createdAtMs)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0">
          <ViewSwitch view={view} onView={setView} instrument={record.instrument} />
          <div className="flex rounded-full bg-white/5 border border-white/8 p-0.5" role="group" aria-label="Chord symbols">
            {([["off", "No chords"], ["names", "C G Am"], ["roman", "I V vi"]] as const).map(([v, text]) => (
              <button key={v} onClick={() => setChordView(v)} aria-pressed={chordView === v}
                className={`px-2.5 py-1 rounded-full text-[11px] transition-colors ${
                  chordView === v ? "bg-white/15 text-[#f0ece4]" : "text-[#5e5a70] hover:text-[#f0ece4]"}`}>
                {text}
              </button>
            ))}
          </div>
          </div>
        </div>

        <div ref={wrapRef} className="flex-1 min-h-0">
          <Document>
            <Renderer score={score} title={record.name} highlight={highlight} instrument={record.instrument} />
          </Document>
        </div>

        {error && <div className="mt-4"><Notice kind="error">{error}</Notice></div>}

        <div className="flex flex-wrap items-center justify-center gap-3 mt-5 shrink-0">
          <PlaybackBar score={score} onHighlight={onHighlight} instrument={record.instrument} />
          <Btn variant="secondary" onClick={() => onEdit(view)} icon={<Edit3 size={13} />}>Edit</Btn>
          <ExportButtons wrapRef={wrapRef} score={score} view={view} name={record.name} onError={setError} />
          <Btn variant="secondary" onClick={exportMidi}>MIDI</Btn>
          <Btn variant="secondary" onClick={() => void exportWav()} disabled={wavBusy}>
            {wavBusy ? <><Spinner />WAV…</> : "WAV"}
          </Btn>
          {!confirming ? (
            <Btn variant="danger" onClick={() => setConfirming(true)} icon={<Trash2 size={13} />}>Delete</Btn>
          ) : (
            <>
              <Btn variant="danger" onClick={remove} disabled={deleting}>
                {deleting ? <><Spinner />Deleting…</> : "Confirm delete"}
              </Btn>
              <Btn variant="ghost" onClick={() => setConfirming(false)}>Cancel</Btn>
            </>
          )}
        </div>
      </div>
    </Screen>
  );
}

/* ─── MAIN APP ─── */
export default function App() {
  /* auth */
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  /* flow */
  const [step, setStep] = useState<Step>("dashboard");
  const [instrument, setInstrument] = useState("guitar");
  const [format, setFormat] = useState<Format>("sheet");
  const [recDuration, setRecDuration] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [filename, setFilename] = useState("recording.webm");
  const [jobId, setJobId] = useState<string | null>(null);
  const [score, setScore] = useState<Score>(EMPTY_SCORE);
  /* tempo setup, and what the count-in / metronome told us about this take */
  const [setup, setSetup] = useState<TempoSetup>(() => loadSetup());
  const [timing, setTiming] = useState<TakeTiming | null>(null);
  /* a take is transcribed once; changing only the format reuses it */
  const [transcribed, setTranscribed] = useState<Transcribed | null>(null);
  /* how the user reads music (asked at sign-up), and the view chosen this take */
  const [notation, setNotation] = useState<NotationPreference | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [viewOverride, setViewOverride] = useState<NotationView | null>(null);
  /* editing a project from the library */
  const [projectScore, setProjectScore] = useState<Score | null>(null);
  const [projectView, setProjectView] = useState<NotationView>("sheet");
  const [projectSaving, setProjectSaving] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);

  /* saved work */
  const [projects, setProjects] = useState<TranscriptionRecord[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [, bumpProfile] = useState(0);

  /* Privacy, Terms and Feedback open from a #/… link, signed in or not. */
  const [infoPage, setInfoPage] = useState<InfoPage | null>(() => pageFromHash(window.location.hash));
  useEffect(() => {
    const onHash = () => { setInfoPage(pageFromHash(window.location.hash)); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const jobIdRef = useRef<string | null>(null);
  useEffect(() => { jobIdRef.current = jobId; }, [jobId]);

  const resetSession = useCallback(() => {
    if (jobIdRef.current) void deleteJob(jobIdRef.current);
    jobIdRef.current = null;
    setAudioBlob(null);
    setFilename("recording.webm");
    setJobId(null);
    setScore(EMPTY_SCORE);
    setRecDuration(0);
    setTiming(null);
    setTranscribed(null);
    setViewOverride(null);
  }, []);

  /* A new take, or the same take as a different instrument, must be transcribed
     afresh; the server's copy of the old one can go. */
  const dropTranscription = useCallback(() => {
    if (jobIdRef.current) void deleteJob(jobIdRef.current);
    jobIdRef.current = null;
    setJobId(null);
    setTranscribed(null);
  }, []);
  const changeInstrument = useCallback((id: string) => {
    setInstrument(prev => {
      if (prev !== id) dropTranscription();
      return id;
    });
    // a format the new instrument doesn't have (TAB on piano) falls back to sheet
    setFormat(f => (formatsFor(id).includes(f) ? f : "sheet"));
  }, [dropTranscription]);

  /* ─── auth session ─── */
  useEffect(() => {
    if (!isFirebaseConfigured) { setAuthReady(true); return; }
    return watchAuthState(nextUser => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) void ensureUserProfile(nextUser).catch(() => {});
    });
  }, []);

  /* the notation preference lives on the profile doc */
  useEffect(() => {
    setNotation(null);
    setProfileLoaded(false);
    if (!user) return;
    let alive = true;
    // a fresh sign-up writes its answer a moment after the account exists
    const read = () => getUserProfile(user.uid).then(p => { if (alive) { setNotation(p?.notation ?? null); setProfileLoaded(true); } });
    const t = setTimeout(() => void read().catch(() => { if (alive) setProfileLoaded(true); }), 600);
    return () => { alive = false; clearTimeout(t); };
  }, [user]);
  const chooseNotation = useCallback((n: NotationPreference) => {
    setNotation(n);
    if (user) void setNotationPreference(user.uid, n).catch(() => {});
  }, [user]);

  const uid = user?.uid ?? null;

  useEffect(() => {
    setStep("dashboard");
    setOpenProjectId(null);
    setSearch("");
    resetSession();
  }, [uid, resetSession]);

  /* ─── live list of saved transcriptions ─── */
  useEffect(() => {
    if (!uid) { setProjects([]); setProjectsLoading(false); return; }
    setProjectsLoading(true);
    setProjectsError(null);

    return subscribeToTranscriptions(
      uid,
      records => { setProjects(records); setProjectsLoading(false); setProjectsError(null); },
      err => {
        setProjectsLoading(false);
        setProjectsError(
          /permission|insufficient/i.test(err.message)
            ? "Firestore denied the read. Publish the rules from firestore.rules in the Firebase console, then reload."
            : `Couldn't load your transcriptions: ${err.message}`
        );
      }
    );
  }, [uid]);

  /* ─── backend reachability ─── */
  useEffect(() => {
    if (!uid) return;
    let alive = true;
    void checkBackend().then(ok => { if (alive) setBackendOnline(ok); });
    return () => { alive = false; };
  }, [uid]);

  /* ─── actions ─── */
  const handleGenerated = useCallback((newJobId: string, built: Score) => {
    setJobId(newJobId);
    jobIdRef.current = newJobId;
    setScore(built);
    setStep("review");
  }, []);

  const saveProject = useCallback(async (name: string) => {
    if (!uid) return;
    await saveTranscription(uid, {
      grid: tempoToGrid(score.tempo),
      name,
      instrument,
      instrumentName: instrumentById(instrument)?.name ?? "Unknown",
      format,
      formatName: formatById(format).name,
      durationSeconds: recDuration,
      color: CARD_PALETTE[projects.length % CARD_PALETTE.length],
      notes: toStoredNotes(score.events),
      hairpins: toStoredHairpins(score.hairpins),
      ...(score.harmony ? { harmony: score.harmony } : {}),
      bpm: score.tempo.bpm,
    });
    resetSession();
    setStep("dashboard");
  }, [uid, instrument, format, recDuration, score, projects.length, resetSession]);

  const removeProject = useCallback(async (id: string) => {
    if (!uid) return;
    await deleteTranscription(uid, id);
    setOpenProjectId(null);
    setStep("dashboard");
  }, [uid]);

  const renameProject = useCallback(async (id: string, name: string) => {
    if (!uid) return;
    await renameTranscription(uid, id, name);
  }, [uid]);

  /* editing a saved transcription */
  const saveProjectEdits = useCallback(async () => {
    if (!uid || !openProjectId || !projectScore) return;
    setProjectSaving(true);
    setProjectError(null);
    try {
      await updateTranscription(uid, openProjectId, {
        notes: toStoredNotes(projectScore.events),
        hairpins: toStoredHairpins(projectScore.hairpins),
        bpm: projectScore.tempo.bpm,
        grid: tempoToGrid(projectScore.tempo),
        ...(projectScore.harmony ? { harmony: projectScore.harmony } : {}),
      });
      setProjectScore(null);
      setStep("project");
    } catch (err) {
      setProjectError(err instanceof Error ? err.message : "Couldn't save your changes.");
    } finally {
      setProjectSaving(false);
    }
  }, [uid, openProjectId, projectScore]);

  /* The logo on every screen goes home. A take that hasn't been saved yet is
     lost by leaving, so that one asks first. */
  const goHome = () => {
    const inTake = ["setup", "record", "confirm", "format", "generate", "review", "edit", "download"].includes(step);
    const hasWork = inTake && (audioBlob !== null || score.noteCount > 0);
    if (hasWork && !window.confirm("Leave this take? It hasn't been saved yet.")) return;
    if (step === "projectEdit" && projectScore && !window.confirm("Leave without saving your changes?")) return;
    setProjectScore(null);
    if (inTake) resetSession();
    setOpenProjectId(null);
    setStep("dashboard");
  };

  /* ─── gates ─── */
  if (!isFirebaseConfigured) return <SetupScreen />;
  if (!authReady) return <Splash label="Starting Tabify…" />;
  if (infoPage) return <InfoPageScreen page={infoPage} user={user} />;
  if (!user) return <AuthScreen />;

  const openProject = projects.find(p => p.id === openProjectId) ?? null;
  const activeStep: Step = (step === "project" || step === "projectEdit") && !openProject ? "dashboard" : step;
  // MIDI and WAV are shown in the notation the user reads; sheet/TAB/piano as chosen
  const currentView: NotationView = viewOverride && viewsFor(instrument).includes(viewOverride)
    ? viewOverride : viewFor(format, instrument, notation);

  return (
    <HomeContext.Provider value={goHome}>
    <div className="dark">
      <AnimatePresence mode="wait">
        <motion.div key={activeStep}
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.26, ease: [0.4, 0, 0.2, 1] }}>

          {activeStep === "dashboard" && (
            <DashboardScreen
              user={user} projects={projects} loading={projectsLoading} error={projectsError}
              search={search} setSearch={setSearch} backendOnline={backendOnline}
              onStart={() => { resetSession(); setStep("instrument"); }}
              onOpenProject={p => { setOpenProjectId(p.id); setStep("project"); }}
              onProfile={() => setStep("profile")}
              askNotation={profileLoaded && notation === null} onNotation={chooseNotation}
            />
          )}

          {activeStep === "profile" && (
            <ProfileScreen user={user} projectCount={projects.length}
              onBack={() => setStep("dashboard")}
              onProfileChange={() => bumpProfile(v => v + 1)}
              notation={notation} onNotation={n => setNotation(n)} />
          )}

          {activeStep === "project" && openProject && (
            <ProjectScreen record={openProject} notation={notation}
              onBack={() => { setOpenProjectId(null); setStep("dashboard"); }}
              onDelete={removeProject} onRename={renameProject}
              onEdit={v => { setProjectScore(scoreOfRecord(openProject)); setProjectView(v); setProjectError(null); setStep("projectEdit"); }} />
          )}

          {activeStep === "projectEdit" && openProject && projectScore && (
            <>
              <EditScreen score={projectScore} setScore={setProjectScore} view={projectView} onView={setProjectView}
                instrument={openProject.instrument}
                onBack={() => { if (window.confirm("Leave without saving your changes?")) { setProjectScore(null); setStep("project"); } }}
                onContinue={() => void saveProjectEdits()} busy={projectSaving}
                continueLabel="Save changes" deleteLabel="Discard changes"
                onDelete={() => { setProjectScore(null); setStep("project"); }} />
              {projectError && (
                <div className="fixed bottom-4 left-1/2 -translate-x-1/2 max-w-md w-full px-4 z-50"><Notice kind="error">{projectError}</Notice></div>
              )}
            </>
          )}

          {activeStep === "instrument" && (
            <InstrumentScreen onBack={() => setStep("dashboard")}
              onSelect={id => { changeInstrument(id); setStep("setup"); }} />
          )}

          {activeStep === "setup" && (
            <TempoSetupScreen setup={setup} onChange={setSetup}
              onBack={() => setStep("instrument")} onContinue={() => setStep("record")} />
          )}

          {activeStep === "record" && (
            <RecordScreen onBack={() => setStep("setup")} instrument={instrument} onInstrument={changeInstrument}
              setup={setup} onEditTempo={() => setStep("setup")}
              onFinish={(sec, blob, name, takeTiming) => {
                dropTranscription();
                setRecDuration(sec); setAudioBlob(blob); setFilename(name); setTiming(takeTiming); setStep("confirm");
              }} />
          )}

          {activeStep === "confirm" && (
            <ConfirmScreen onBack={() => setStep("record")} onRetry={() => setStep("record")}
              onContinue={() => setStep("format")} duration={recDuration}
              audioBlob={audioBlob} filename={filename}
              instrument={instrument} onInstrument={changeInstrument} />
          )}

          {activeStep === "format" && (
            <FormatScreen onBack={() => setStep("confirm")} instrument={instrument}
              onSelect={f => {
                setFormat(f);
                setViewOverride(null);
                // already transcribed (and maybe edited): keep the music, just change the output
                if (transcribed && score.noteCount > 0) setStep("review");
                else setStep("generate");
              }} />
          )}

          {activeStep === "generate" && (
            <GenerateScreen view={currentView} audioBlob={audioBlob} filename={filename}
              instrument={instrument} setup={setup} timing={timing}
              cached={transcribed} onTranscribed={setTranscribed}
              onBack={() => setStep("format")} onDone={handleGenerated} />
          )}

          {activeStep === "review" && (
            <ReviewScreen score={score} view={currentView} onView={setViewOverride} instrument={instrument}
              onBack={() => setStep("format")}
              onEdit={() => setStep("edit")} onAccept={() => setStep("download")} />
          )}

          {activeStep === "edit" && (
            <EditScreen score={score} setScore={setScore} view={currentView} onView={setViewOverride} instrument={instrument}
              onBack={() => setStep("review")} onContinue={() => setStep("download")}
              onDelete={() => { resetSession(); setStep("dashboard"); }} />
          )}

          {activeStep === "download" && (
            <DownloadScreen format={format} view={currentView} jobId={jobId} score={score}
              instrument={instrument} onFinish={saveProject} />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
    </HomeContext.Provider>
  );
}



