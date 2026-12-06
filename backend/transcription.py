"""Tabify transcription: accurate notes, per-note confidence, playing techniques.

Pipeline (every threshold here was measured on a labelled test set — see
TRANSCRIPTION.md — not guessed):

1. basic-pitch, strict pass. Its defaults (onset 0.5 / frame 0.3) invent notes:
   on guitar, 125 of 194 false notes were one ringing note split into several,
   and 50 were octave ghosts. A strict pass (0.7 / 0.4) removes nearly all of
   them.
2. basic-pitch, lenient pass. Strict thresholds drop quiet strings in chords, so
   a lenient pass may ADD a note — but only if it is not a re-trigger of a note
   already sounding and not an overtone (+12/+19/+24/+28) of a stronger note.
3. SwiftF0 pass. SwiftF0 (MIT, ONNX, arXiv:2508.18440) is a monophonic pitch
   tracker. Where basic-pitch found nothing, a confident SwiftF0 note outside
   any chord is added. On compressed laptop-mic audio, SwiftF0 had the right
   pitch for 17 of 21 notes basic-pitch missed.
4. Confidence: a logistic model over basic-pitch strength, SwiftF0 agreement,
   polyphony, which pass found the note, and duration. Calibrated on held-out
   audio, notes >= 0.92 were right 95-99% of the time; the app flags the rest.
5. Techniques:
   - tremolo: back-to-back repeats of one pitch whose picks recur regularly at
     7-17 Hz (periodicity of basic-pitch's onset activations + spectral flux);
   - hammer-on / pull-off: a new pitch 1-5 semitones from a still-ringing note
     with no fresh pick (SwiftF0 loudness barely jumps);
   - vibrato: a regular 3.5-9 Hz pitch wobble of 20+ cents in SwiftF0's curve;
   - natural harmonic: a long, unaccompanied note at a harmonic pitch whose
     spectrum is fundamental-heavy with a soft attack.
6. Dynamics: crescendos / decrescendos from runs of 4+ notes whose attack level
   rises or falls steadily by 9 dB or more.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import List, Optional

import numpy as np
import bp_lite as _bp_notes          # basic-pitch's note decoding, vendored
from bp_lite import AUDIO_SAMPLE_RATE, FFT_HOP

# ─── note detection settings ───
STRICT_ONSET, STRICT_FRAME = 0.7, 0.4
LENIENT_ONSET, LENIENT_FRAME = 0.6, 0.3
MIN_NOTE_FRAMES = int(round(0.080 * AUDIO_SAMPLE_RATE / FFT_HOP))   # 80 ms
LENIENT_MIN_AMPLITUDE = 0.3
USE_HEAD_RECOVERY = True
HEAD_MAX_FRAMES = 12                    # look this far (~140 ms) before a note for its real onset
HEAD_MIN_ONSET = 0.6
HEAD_MIN_FRAME = 0.25
USE_ONSET_PASS = True
ONSET_PASS_MIN = 0.75                   # an onset this strong is a struck note…
ONSET_PASS_MIN_FRAME = 0.15             # …if its pitch is heard at all afterwards
ONSET_PASS_RETRIGGER = 0.10
ONSET_PASS_ROOT_RESTRIKE = 0.4
GHOST_RATIO = 0.8                       # an overtone must be this much weaker than its root
DAMP_NEAR_LEVEL_DB = 30.0               # …starting no more than this below the note's peak
DAMP_MIN_DROP_DB = 10.0                 # a level fall this steep within 60 ms is a damped note
OCTAVE_GHOST_MAX_CONF = 0.9             # an unsure note an overtone above a sure one, struck with it…
OCTAVE_GHOST_ROOT_CONF = 0.95           # …and no longer than it, is the lower note's overtone
OVERTONES = (12, 19, 24, 28)            # octave, octave+5th, 2 octaves, 2 octaves+maj 3rd
SWIFT_MIN_CONFIDENCE = 0.7
SWIFT_HOLD_MS = 80.0
SWIFT_MIN_SECONDS = 0.08

# ─── confidence model (logistic regression, fitted on clean audio,
#     validated on browser-compressed audio it never saw: AUC 0.89) ───
CONF_WEIGHTS = np.array([-0.84, 1.57, 2.46, 0.97, 0.39, 1.05, 1.86])
CONFIDENT = 0.92                        # >= this: right 95-99% of the time; the app flags notes below it

# ─── technique thresholds ───
HAMMER_MAX_JUMP_DB = 2.0                # loudness jump at the new note; picks jump far more
PULL_MAX_JUMP_DB = 3.2                  # a pull-off plucks the string a little
PULL_MAX_JUMP_DB_SOFT = 5.5             # ...up to this much, if there is no pick click above 2 kHz
PULL_MAX_HF_JUMP_DB = 14.0
LEGATO_MAX_JUMP_DB = 5.5                # level rise allowed with no pick click
LEGATO_MAX_HF_JUMP_DB = 6.0             # picks rise 17+ dB above 2 kHz (10th pct); legato ~0
LEGATO_MAX_HF_JUMP_DB_QUIET = 10.0      # when the level doesn't rise at all
LEGATO_MAX_GAP_RINGING = 0.8          # …or this, if SwiftF0 hears the old pitch to the end
LEGATO_MAX_GAP = 0.25                   # the old note may end this early if SwiftF0 still hears it
LEGATO_GHOST_CONF = 0.6                 # sounding notes below this confidence are treated as ghosts
LEGATO_PICK_LATEST = True
LEGATO_USE_MODEL = True
LEGATO_W = (-0.2793, -0.1461, -0.7474, 0.0289, -0.4029, 6.6831, -0.0087)
LEGATO_B = 2.2824
LEGATO_MIN_PROB = 0.5
LEGATO_MAX_INTERVAL = 5                 # semitones reachable without a new pick
LEGATO_MIN_RINGING = 0.6                # share of SwiftF0 frames voiced just before the new note
VIBRATO_MIN_EXTENT_CENTS = 20.0         # with vibrato: >= 32; without: <= 12.5 (10th/90th pct)
VIBRATO_RATE_HZ = (3.5, 9.0)
VIBRATO_MIN_SECONDS = 0.35
VIBRATO_MIN_FRAME_CONF = 0.5
VIBRATO_STOP_AT_NEXT = True
VIBRATO_NEAR_ONLY = True
VIBRATO_FRAGMENT_MAX_CONF = 0.9
VIBRATO_MIN_PERIODIC = 0.5              # share of pitch wobble inside 3.5-9 Hz
TREMOLO_MAX_IOI = 0.15                  # a chain this fast is tremolo outright
TREMOLO_MIN_NOTES = 4
TREMOLO_CHAIN_GAP = 0.06                # same-pitch notes this close form one chain
TREMOLO_MIN_SECONDS = 0.3
TREMOLO_LAGS = (4, 12)                  # model frames between picks: 21 Hz .. 7 Hz
PERIODICITY_SLACK = 0.15
TREMOLO_MIN_SCORE = 0.9                 # onset + flux periodicity, measured on the test sets
TREMOLO_MIN_SCORE_SINGLE = 1.0
TREMOLO_MIN_PICKS_PER_BEAT = 5.0       # with a known tempo: faster than sixteenths (4 a beat)
TREMOLO_MIN_ONSET_SINGLE = 0.45         # onset-activation periodicity a single note needs
EARLY_PICK_MIN = 0.35                   # onset activation that counts as a hidden first pick
HARMONIC_MIN_SECONDS = 0.2              # rings at least this long (measured from SwiftF0)
HARMONIC_MIN_PROB = 0.9                 # model probability; cross-validated: ~92% of marks right, ~80% found
# harmonic model: logistic regression on [purity, attack brightness, log ring time,
# partial 2 dB, partial 3 dB, mean partial 2-6 dB], trained on both test sets with
# grouped 5-fold cross-validation (see TRANSCRIPTION.md)
HARM_MEAN = np.array([0.2518, 0.3404, -0.6274, 0.4222, -2.5892, -6.6078])
HARM_STD = np.array([0.263, 0.2761, 0.5356, 8.2567, 11.8335, 12.2059])
HARM_COEF = np.array([-0.0624, -1.6394, 2.4209, 0.1953, -2.1562, 0.0863])
HARM_BIAS = -4.1815

# crescendo / decrescendo detection
DYN_MIN_NOTES = 4
DYN_MIN_CHANGE_DB = 9.0                 # rise or fall across the run (picks vary ~4 dB on their own)
DYN_MIN_R2 = 0.8                        # how steadily it rises
DYN_MAX_STEP_BACK_DB = 1.5              # one note may dip against the trend by this much
DYN_MAX_GAP = 1.5                       # seconds between notes that still continue a hairpin
DYN_MIN_STEP_DB = 0.5                   # end notes must move with the trend by at least this

RANGE_MIN_ACTIVATION = 0.2              # basic-pitch must hear the octave-corrected pitch too

TUNINGS = {
    "guitar": [40, 45, 50, 55, 59, 64],
    "bass": [28, 33, 38, 43],
    "ukulele": [67, 60, 64, 69],
}
# semitones above the open string -> the fret where that natural harmonic is played
HARMONIC_NODES = {12: 12, 19: 7, 24: 5, 28: 4}

SWIFT_FRAME = 0.016


@dataclass
class Note:
    start: float
    end: float
    pitch: int
    amplitude: float
    source: str                         # strict | lenient | swift
    confidence: float = 0.0
    techniques: List[str] = field(default_factory=list)
    harmonic_fret: Optional[int] = None
    harmonic_string: Optional[int] = None    # MIDI number of the open string
    tremolo_rate: Optional[float] = None
    vibrato_rate: Optional[float] = None
    vibrato_cents: Optional[float] = None
    legato_from: Optional["Note"] = None     # the note a hammer-on / pull-off slurs from
    damped: bool = False                     # the player stopped it before the next note


# ───────────────────────── note detection ─────────────────────────

def _prepare(model_output, min_freq, max_freq):
    """Frame and onset activations limited to the instrument's range, with onsets also
    inferred from sudden frame rises (basic-pitch's infer_onsets). Done once, in float32,
    for both passes: on a 5-minute clip this halves the memory basic-pitch would use."""
    frames = np.array(model_output["note"], dtype=np.float32)
    onsets = np.array(model_output["onset"], dtype=np.float32)
    if max_freq is not None:
        hi = int(np.round(69 + 12 * np.log2(max_freq / 440.0) - 21))
        frames[:, hi:] = 0
        onsets[:, hi:] = 0
    if min_freq is not None:
        lo = int(np.round(69 + 12 * np.log2(min_freq / 440.0) - 21))
        frames[:, :lo] = 0
        onsets[:, :lo] = 0
    rise = np.full_like(frames, np.inf)
    for n in (1, 2):
        d = np.empty_like(frames)
        d[:n] = frames[:n]
        d[n:] = frames[n:] - frames[:-n]
        np.minimum(rise, d, out=rise)
        del d
    np.maximum(rise, 0, out=rise)
    rise[:2] = 0
    top = float(rise.max())
    if top > 0:
        rise *= float(onsets.max()) / top
    np.maximum(onsets, rise, out=onsets)
    return frames, onsets


def _bp_pass(prepared, onset, frame):
    frames, onsets = prepared
    events = _bp_notes.output_to_notes_polyphonic(
        frames, onsets, onset_thresh=onset, frame_thresh=frame, min_note_len=MIN_NOTE_FRAMES,
        infer_onsets=False, max_freq=None, min_freq=None, melodia_trick=False)
    times = _bp_notes.model_frames_to_time(frames.shape[0])
    return [(float(times[s]), float(times[e]), int(p), float(a)) for s, e, p, a in events]


def _onset_peaks(onsets, b, thresh):
    """Frames where pitch bin b's onset activation peaks at or above thresh."""
    x = onsets[:, b]
    if len(x) < 3:
        return []
    m = (x[1:-1] >= thresh) & (x[1:-1] >= x[:-2]) & (x[1:-1] > x[2:])
    return list(np.nonzero(m)[0] + 1)


def recover_heads(notes: List[Note], prepared) -> None:
    """basic-pitch decodes backwards in time, and every note it keeps blanks out the
    energy after its start. A note followed soon by another onset at its pitch (a
    re-pick, tremolo, a wobble of vibrato) is left with a head shorter than the
    minimum length and thrown away; what remains starts late. When a strong onset
    peak sits just before a note at its pitch with the note's energy already there,
    the note really started at that peak (Dec 2026 bench: the largest single cause
    of missed notes on fast and fingerstyle material)."""
    frames, onsets = prepared
    times = _bp_notes.model_frames_to_time(frames.shape[0])
    for n in notes:
        b = n.pitch - 21
        if not 0 <= b < frames.shape[1]:
            continue
        f = int(np.searchsorted(times, n.start))
        lo = max(1, f - HEAD_MAX_FRAMES)
        peaks = [k for k in _onset_peaks(onsets[lo - 1:f + 1], b, HEAD_MIN_ONSET)]
        peaks = [k + lo - 1 for k in peaks if k + lo - 1 < f - 1]
        if not peaks:
            continue
        k = peaks[0]
        if float(np.min(frames[k:f, b])) < HEAD_MIN_FRAME:
            continue                                    # energy gap: a separate, earlier note
        if any(m is not n and m.pitch == n.pitch and m.start < n.start and m.end > float(times[k]) for m in notes):
            continue                                    # that onset already belongs to a note
        n.start = float(times[k])


def onset_pass(notes: List[Note], prepared) -> List[Note]:
    """Strong onsets no decoded note accounts for. basic-pitch drops a clearly struck
    note when its sustain is weak (a melody note over a ringing bass, a short note
    in a fast run): the onset is unmistakable but the frames fade before the minimum
    length. Each strong, isolated onset peak becomes a note lasting until its energy
    fades or the next onset at its pitch."""
    frames, onsets = prepared
    times = _bp_notes.model_frames_to_time(frames.shape[0])
    n_frames = frames.shape[0]
    found: List[Note] = []
    for b in range(frames.shape[1]):
        peaks = _onset_peaks(onsets, b, ONSET_PASS_MIN)
        for j, k in enumerate(peaks):
            t0 = float(times[k])
            p = b + 21
            if any(m.pitch == p and m.start - 0.06 <= t0 <= m.end + ONSET_PASS_RETRIGGER for m in notes + found):
                continue                                # this onset is a note already, or a re-pick inside it
            if float(np.mean(frames[k:k + 4, b])) < ONSET_PASS_MIN_FRAME:
                continue
            # an overtone of a lower note that is sounding and struck now (a re-pick
            # lights up its octave too), or the bleed of a stronger neighbouring semitone
            def explains(m):
                mb = m.pitch - 21
                if not (m.start - 0.06 <= t0 <= m.end + 0.03) or not 0 <= mb < frames.shape[1]:
                    return False
                if p - m.pitch in OVERTONES:
                    struck = abs(m.start - t0) <= 0.06 or float(onsets[max(0, k - 2):k + 3, mb].max()) >= ONSET_PASS_ROOT_RESTRIKE
                    return struck or float(frames[k, mb]) >= float(frames[k, b])
                if abs(m.pitch - p) <= 2:
                    return float(frames[k, mb]) >= float(frames[k, b])
                return False
            if any(explains(m) for m in notes + found):
                continue
            nxt = peaks[j + 1] if j + 1 < len(peaks) else n_frames
            e, low = k + 1, 0
            while e < nxt and e < n_frames - 1 and low < 5:
                low = low + 1 if frames[e, b] < ONSET_PASS_MIN_FRAME else 0
                e += 1
            e -= low
            if e - k < 3:
                continue
            found.append(Note(t0, float(times[min(e, n_frames - 1)]), p, float(np.mean(frames[k:e, b])), "onset"))
    return found


def detect_notes(model_output, swift, min_freq=None, max_freq=None) -> List[Note]:
    prepared = _prepare(model_output, min_freq, max_freq)
    notes = [Note(s, e, p, a, "strict") for s, e, p, a in _bp_pass(prepared, STRICT_ONSET, STRICT_FRAME)]

    for s, e, p, a in _bp_pass(prepared, LENIENT_ONSET, LENIENT_FRAME):
        if a < LENIENT_MIN_AMPLITUDE:
            continue
        if any(n.pitch == p and n.start - 0.10 <= s <= n.end + 0.05 for n in notes):
            continue                                            # same note, or a re-trigger of it
        if any(p - n.pitch in OVERTONES and abs(n.start - s) <= 0.06 and n.amplitude * GHOST_RATIO >= a
               for n in notes):
            continue                                            # an overtone of a stronger note
        notes.append(Note(s, e, p, a, "lenient"))

    if USE_HEAD_RECOVERY:
        recover_heads(notes, prepared)
    if USE_ONSET_PASS:
        notes += onset_pass(notes, prepared)

    if swift is not None:
        from swift_f0 import segment_notes
        for sn in segment_notes(swift, pitch_hold_ms=SWIFT_HOLD_MS):
            if sn.end - sn.start < SWIFT_MIN_SECONDS or sn.pitch_hz <= 0:
                continue
            p = int(round(69 + 12 * math.log2(sn.pitch_hz / 440.0)))
            if min_freq and sn.pitch_hz < min_freq * 0.97 or max_freq and sn.pitch_hz > max_freq * 1.03:
                continue
            sel = (swift.timestamps >= sn.start) & (swift.timestamps < sn.end)
            if not sel.any() or float(np.mean(swift.confidence[sel])) < SWIFT_MIN_CONFIDENCE:
                continue
            if any(n.pitch == p and n.start < sn.end and n.end > sn.start - 0.08 for n in notes):
                continue
            if any(abs(p - n.pitch) in OVERTONES and n.start < sn.end and n.end > sn.start for n in notes):
                continue                                        # SwiftF0 octave/overtone slip
            mid = (sn.start + sn.end) / 2
            if any(n.start <= mid <= n.end for n in notes):
                continue                                        # inside other notes: SwiftF0 is monophonic
            notes.append(Note(sn.start, sn.end, p, float(np.mean(swift.confidence[sel])), "swift"))

    notes.sort(key=lambda n: (n.start, n.pitch))
    return notes


# ───────────────────────── confidence ─────────────────────────

def _swift_midi(swift):
    return np.where(swift.pitch_hz > 0, 69 + 12 * np.log2(np.maximum(swift.pitch_hz, 1e-6) / 440.0), 0.0)


def _swift_agreement(swift, smidi, n: Note) -> float:
    """Fraction of confident SwiftF0 frames inside the note that land on its pitch; -1 if none."""
    sel = (swift.timestamps >= n.start + 0.03) & (swift.timestamps < min(n.end, n.start + 0.5)) & (swift.confidence > 0.5)
    if sel.sum() < 2:
        return -1.0
    return float(np.mean(np.abs(smidi[sel] - n.pitch) < 0.5))


def _polyphony(notes: List[Note], n: Note) -> int:
    mid = (n.start + n.end) / 2
    return sum(1 for m in notes if m is not n and m.start <= mid <= m.end)


def score_confidence(notes: List[Note], swift) -> None:
    smidi = _swift_midi(swift) if swift is not None else None
    for n in notes:
        agree = _swift_agreement(swift, smidi, n) if swift is not None else -1.0
        x = np.array([1.0, n.amplitude, max(agree, 0.0), float(agree < 0),
                      min(_polyphony(notes, n), 4) / 4, float(n.source == "strict"), min(n.end - n.start, 1.0)])
        n.confidence = float(1.0 / (1.0 + math.exp(-float(CONF_WEIGHTS @ x))))


# ───────────────────────── techniques ─────────────────────────

def _attack_jump_db(swift, t: float) -> float:
    before = (swift.timestamps >= t - 0.07) & (swift.timestamps < t - 0.012)
    after = (swift.timestamps >= t) & (swift.timestamps < t + 0.06)
    if not before.any() or not after.any():
        return float("inf")
    return float(np.max(swift.loudness_db[after]) - np.mean(swift.loudness_db[before]))


def _ringing_before(swift, t: float) -> float:
    sel = (swift.timestamps >= t - 0.05) & (swift.timestamps < t - 0.01)
    return float(np.mean(swift.confidence[sel] > 0.5)) if sel.any() else 0.0


def _periodicity(x, lo, hi):
    """Peak of the unbiased autocorrelation of x between lags lo..hi (frames): (strength, lag)."""
    x = np.asarray(x, float)
    if len(x) < hi * 2.5:
        return 0.0, 0
    x = x - x.mean()
    if x.std() < 1e-6:
        return 0.0, 0
    a = np.correlate(x, x, "full")[len(x) - 1:]
    a = a / a[0] / (1 - np.arange(len(a)) / len(a))
    seg = a[lo:hi + 1]
    best = float(np.max(seg))
    # a pattern repeating every L frames also repeats every 2L: take the shortest
    # lag that fits nearly as well, so fast picking isn't read at half its rate
    k = lo + int(np.argmax(seg >= best - PERIODICITY_SLACK * abs(best)))
    return float(a[k]), k


def _counted_pick_rate(audio, sr, start, end, midi) -> float:
    """Picks per second, counting attacks in the note's own partials: peaks of its
    spectral flux at least 35 ms apart and a quarter of the strongest. Counting sees
    every pick even when basic-pitch splits fast tremolo only at every other one."""
    flux = _partial_flux(audio, sr, start, end, midi)
    if len(flux) < 6:
        return 0.0
    fps = AUDIO_SAMPLE_RATE / FFT_HOP
    top = float(np.max(flux))
    if top <= 0:
        return 0.0
    peaks, last = [], -10
    for i in range(1, len(flux) - 1):
        if flux[i] >= 0.25 * top and flux[i] >= flux[i - 1] and flux[i] > flux[i + 1] and i - last >= 3:
            peaks.append(i); last = i
    if len(peaks) < 3:
        return 0.0
    return (len(peaks) - 1) / ((peaks[-1] - peaks[0]) / fps)


def _partial_flux(audio, sr, start, end, midi):
    """Spectral flux restricted to the note's own partials, one value per model frame."""
    i0, i1 = max(0, int(start * sr)), min(len(audio), int(end * sr))
    x = np.asarray(audio[i0:i1], float)
    n = 1024
    if len(x) < n + FFT_HOP * 8:
        return np.zeros(0)
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::FFT_HOP] * np.hanning(n)
    mag = np.abs(np.fft.rfft(frames, axis=1))
    freqs = np.fft.rfftfreq(n, 1 / sr)
    f0 = 440.0 * 2 ** ((midi - 69) / 12)
    mask = np.zeros(len(freqs), bool)
    for k in range(1, 11):
        mask |= np.abs(freqs - k * f0) < max(25.0, 0.03 * k * f0)
    logmag = np.log(mag[:, mask] + 1e-4)
    return np.maximum(np.diff(logmag, axis=0), 0).sum(1)


def tremolo_score(model_output, audio, sr, start, end, midi):
    """How strongly the note is re-picked at 7-17 Hz: onset-activation periodicity plus
    partial-flux periodicity (each 0..1). Returns (score, picks_per_second)."""
    fps = AUDIO_SAMPLE_RATE / FFT_HOP
    lo, hi = TREMOLO_LAGS
    k = int(midi) - 21
    onset = model_output.get("onset") if isinstance(model_output, dict) else None
    s1, lag = 0.0, 0
    if onset is not None and 0 <= k < onset.shape[1]:
        s1, lag = _periodicity(onset[int(start * fps) + 2:int(end * fps) - 2, k], lo, hi)
    s2, lag2 = _periodicity(_partial_flux(audio, sr, start + 0.02, end - 0.02, midi), lo, hi)
    lag = lag or lag2
    return max(s1, 0.0) + max(s2, 0.0), (fps / lag if lag else 0.0), max(s1, 0.0)


def _earlier_pick(model_output, start, midi, before):
    """Fast picking often hides the first pick; pull the start back to an onset peak at
    this pitch up to 150 ms earlier, never into a note already placed at the same pitch."""
    onset = model_output.get("onset") if isinstance(model_output, dict) else None
    k = int(midi) - 21
    if onset is None or not 0 <= k < onset.shape[1]:
        return start
    fps = AUDIO_SAMPLE_RATE / FFT_HOP
    floor = max([b.end for b in before if b.pitch == midi and b.end <= start] + [start - 0.15])
    i0, i1 = max(0, int(math.ceil(floor * fps))), int(start * fps) - 2
    for i in range(i0, max(i0, i1)):
        if onset[i, k] >= EARLY_PICK_MIN and onset[i, k] >= onset[max(0, i - 1), k] and onset[i, k] >= onset[i + 1, k]:
            return i / fps
    return start


def collapse_tremolo(notes: List[Note], model_output=None, audio=None, sr=None, swift=None,
                     bpm: Optional[float] = None) -> List[Note]:
    """Rapid repeated picks of one pitch become a single note marked tremolo.

    Candidates are chains of back-to-back notes at one pitch (the model re-triggering).
    A chain is tremolo when its picks repeat regularly at 7-17 Hz, measured from the
    model's onset activations and the note's own spectral flux, or when it plainly
    holds many fast re-picks."""
    by_time = sorted(notes, key=lambda n: (n.start, n.pitch))
    used = set()
    out: List[Note] = []
    for i, n in enumerate(by_time):
        if id(n) in used:
            continue
        chain = [n]
        for m in by_time[i + 1:]:
            if m.start > chain[-1].end + TREMOLO_CHAIN_GAP:
                break
            if id(m) in used or m.pitch != n.pitch:
                continue
            if m.start - chain[-1].start >= 0.04:
                chain.append(m)
        start, end = chain[0].start, max(c.end for c in chain)
        is_trem, rate = False, None
        measured_picks = 0.0
        if end - start >= TREMOLO_MIN_SECONDS:
            iois = np.diff([c.start for c in chain])
            if len(chain) >= TREMOLO_MIN_NOTES and float(np.median(iois)) <= TREMOLO_MAX_IOI:
                is_trem, rate = True, float(1.0 / np.median(iois))
            # vibrato also makes the spectrum pulse; a single bent note is not tremolo
            if audio is not None and (len(chain) >= 2 or not _has_vibrato(_vibrato_of(n, swift))):
                score, picks, onset_part = tremolo_score(model_output, audio, sr, start, end, n.pitch)
                measured_picks = picks
                # A single long note needs stronger evidence than a chain the model
                # already split: the model must itself hear regular re-picks. A plain
                # decaying note can make the spectral flux look periodic on its own
                # (Dec 2026 bench: 48 false marks in 1,227 notes without this, 3 with it).
                single_ok = score >= TREMOLO_MIN_SCORE_SINGLE and onset_part >= TREMOLO_MIN_ONSET_SINGLE
                # two or three repeated notes are usually just repeated notes (and a held
                # note with vibrato pulses too): they need the model's re-picks as well
                short_ok = score >= TREMOLO_MIN_SCORE and onset_part >= TREMOLO_MIN_ONSET_SINGLE
                if (score >= TREMOLO_MIN_SCORE) if len(chain) >= 4 else short_ok if len(chain) >= 2 else single_ok:
                    is_trem, rate = True, picks or rate
        if is_trem and bpm:
            # the fastest rate heard: the model often skips picks, so the gaps between
            # the notes it did split can read slower than the playing
            fastest = max(rate or 0.0, measured_picks if audio is not None else 0.0,
                          _counted_pick_rate(audio, sr, start, end, n.pitch) if audio is not None else 0.0)
            if fastest and fastest < TREMOLO_MIN_PICKS_PER_BEAT * bpm / 60.0:
                is_trem = False     # no faster than sixteenths at the player's tempo: written as notes
        if is_trem:
            start = _earlier_pick(model_output, start, n.pitch, out)
            for c in chain:
                used.add(id(c))
            t = Note(start, end, n.pitch, float(max(c.amplitude for c in chain)), chain[0].source,
                     confidence=float(max(c.confidence for c in chain)),
                     techniques=["tremolo"], tremolo_rate=round(rate, 1) if rate else None)
            t._chain = len(chain)
            out.append(t)
        else:
            used.add(id(n))
            out.append(n)
    # A note the model heard as one unbroken note, under or over another note that
    # really is re-picked, only picks up that note's picks through shared partials
    # (classical tremolo: the bass is plucked once under a trembling melody).
    trem = [n for n in out if "tremolo" in n.techniques]
    for a in trem:
        if getattr(a, "_chain", 2) != 1:
            continue
        for b in trem:
            if b is a or getattr(b, "_chain", 1) < 2 or abs(b.pitch - a.pitch) < 5:
                continue
            overlap = min(a.end, b.end) - max(a.start, b.start)
            if overlap >= 0.5 * (a.end - a.start):
                a.techniques.remove("tremolo")
                a.tremolo_rate = None
                break
    out.sort(key=lambda n: (n.start, n.pitch))
    return out


def _string_rings_at(swift, t: float, pitch: int) -> float:
    """Share of SwiftF0 frames just before t that are voiced at `pitch` (the old note still sounding)."""
    sel = (swift.timestamps >= t - 0.05) & (swift.timestamps < t - 0.01)
    if not sel.any():
        return 0.0
    voiced = (swift.confidence[sel] > 0.5) & (swift.pitch_hz[sel] > 0)
    midi = 69 + 12 * np.log2(np.maximum(swift.pitch_hz[sel], 1e-6) / 440.0)
    return float(np.mean(voiced & (np.abs(midi - pitch) < 0.6)))


def _attack_hf_jump_db(audio, sr, t: float) -> float:
    """Rise in energy above 2 kHz at t. A pick is a broadband click; a pull-off is not."""
    if audio is None:
        return float("inf")
    a = np.asarray(audio[int(t * sr):int((t + 0.03) * sr)], float)
    b = np.asarray(audio[max(0, int((t - 0.04) * sr)):max(0, int((t - 0.01) * sr))], float)
    if len(a) < 64 or len(b) < 64:
        return float("inf")
    def hf(x):
        spec = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
        return float(spec[np.fft.rfftfreq(len(x), 1 / sr) > 2000].sum()) + 1e-12
    return 10 * math.log10(hf(a) / hf(b))


def legato_probability(jump_db, hf_db, up, gap, interval) -> float:
    """How likely the new note was not picked: a logistic model of the level jump,
    the pick click above 2 kHz, direction, how the old note ended and the interval.
    Fitted on the Dec 2026 1000-take bench (tuning half): 87% precision, 96% recall
    on held-out pairs, against 81% / 93% for the earlier hand-set thresholds."""
    j = min(max(jump_db, -20.0), 40.0)
    h = min(max(hf_db, -30.0), 60.0)
    x = (LEGATO_W[0] * j + LEGATO_W[1] * h + LEGATO_W[2] * max(j, 0.0) + LEGATO_W[3] * max(h, 0.0)
         + LEGATO_W[4] * float(up) + LEGATO_W[5] * min(max(gap, -0.5), 0.5) + LEGATO_W[6] * interval + LEGATO_B)
    return 1.0 / (1.0 + math.exp(-x))


def detect_legato(notes: List[Note], swift, audio=None, sr=None) -> None:
    """Hammer-on / pull-off: the pitch changes but the string is not picked again.

    The previous note must still be sounding when the new one starts. basic-pitch
    often ends a note early on quiet audio, so "still sounding" is checked in
    SwiftF0's pitch curve at the old pitch, not only from the note's end time."""
    for i, n2 in enumerate(notes):
        if "tremolo" in n2.techniques:
            continue
        # basic-pitch often ends the old note well before it really stops: allow a
        # longer gap when SwiftF0 still hears the old pitch right up to the new note
        near = [m for m in notes[:i] if m.start < n2.start - 0.04 and 1 <= abs(m.pitch - n2.pitch) <= LEGATO_MAX_INTERVAL]
        cands = [m for m in near if m.end >= n2.start - LEGATO_MAX_GAP]
        if not cands:
            cands = [m for m in near if m.end >= n2.start - LEGATO_MAX_GAP_RINGING
                     and _string_rings_at(swift, n2.start, m.pitch) >= LEGATO_MIN_RINGING]
        # ghost notes (unsure, or an overtone of one of the two) don't break a single-line context
        def ghost(m):
            return m.confidence < LEGATO_GHOST_CONF or any(abs(m.pitch - c.pitch) in OVERTONES for c in [n2] + cands)
        cands = [m for m in cands if not ghost(m)] or cands
        if not cands:
            continue
        if LEGATO_PICK_LATEST:
            # in a fast run several earlier notes are still ringing: the slur comes
            # from the one played just before, provided nothing else was struck in
            # between (Dec 2026 bench: requiring a single candidate lost ~45% of
            # real hammer-ons / pull-offs)
            n1 = max(cands, key=lambda m: m.start)
            between = [m for m in notes if m is not n1 and m is not n2 and n1.start + 0.04 < m.start < n2.start - 0.04
                       and not ghost(m)]
            if between:
                continue
            # struck together with the new note means a chord, which is picked;
            # notes merely ringing on from before don't matter
            others = [m for m in notes if m is not n2 and m is not n1 and abs(m.start - n2.start) <= 0.04 and not ghost(m)]
        else:
            if len(cands) != 1:
                continue
            n1 = cands[0]
            others = [m for m in notes if m is not n2 and m is not n1 and m.start <= n2.start <= m.end and not ghost(m)]
        if others:
            continue                                    # needs a single-line context
        if n1.end < n2.start - 0.08 and _string_rings_at(swift, n2.start, n1.pitch) < LEGATO_MIN_RINGING:
            continue                                    # the old note had stopped
        if _ringing_before(swift, n2.start) < LEGATO_MIN_RINGING:
            continue                                    # the string stopped: it was picked again
        up = n2.pitch > n1.pitch
        jump = _attack_jump_db(swift, n2.start)
        hf = _attack_hf_jump_db(audio, sr, n2.start)
        # No new pick means two things at once: the level barely rises, and there is
        # no pick click above 2 kHz. Checking both (Dec 2026 bench, 100 takes) took
        # precision from ~45% to ~85%: soft picks often pass the level test alone.
        # A pull-off plucks the string a little, so it may be somewhat louder.
        if audio is None:
            ok = jump <= (HAMMER_MAX_JUMP_DB if up else PULL_MAX_JUMP_DB)
        elif LEGATO_USE_MODEL:
            ok = legato_probability(jump, hf, up, n2.start - n1.end, abs(n2.pitch - n1.pitch)) >= LEGATO_MIN_PROB
        else:
            ok = (jump <= LEGATO_MAX_JUMP_DB and hf <= LEGATO_MAX_HF_JUMP_DB) or (
                jump <= HAMMER_MAX_JUMP_DB and hf <= LEGATO_MAX_HF_JUMP_DB_QUIET)
        if ok:
            n2.techniques.append("hammer_on" if up else "pull_off")
            n2.legato_from = n1


def _sounding_end(n: Note, swift, until: float) -> float:
    """Where SwiftF0 stops hearing this pitch after the note's end. basic-pitch often
    ends a held note early, especially one with vibrato, whose pitch keeps moving."""
    if swift is None:
        return n.end
    t = swift.timestamps
    i = int(np.searchsorted(t, n.end))
    end = n.end
    while i < len(t) and t[i] < until:
        p = swift.pitch_hz[i]
        if swift.confidence[i] < 0.3 or p <= 0 or abs(69 + 12 * math.log2(p / 440.0) - n.pitch) > 1.0:
            break
        end = float(t[i]) + SWIFT_FRAME
        i += 1
    return end


def _vibrato_of(n: Note, swift, until: Optional[float] = None):
    """(extent_cents, periodic_share, rate_hz) of the note's pitch wobble, or None."""
    if swift is None:
        return None
    end = max(n.end, _sounding_end(n, swift, until)) if until is not None else n.end
    if VIBRATO_STOP_AT_NEXT and until is not None and until < end:
        # once another note starts, SwiftF0 (one pitch at a time) may hop between
        # the two, which looks like a wobble: measure only up to the next note
        end = until
    if end - n.start < VIBRATO_MIN_SECONDS:
        return None
    sel = ((swift.timestamps >= n.start + 0.08) & (swift.timestamps < end - 0.03)
           & (swift.confidence > VIBRATO_MIN_FRAME_CONF) & (swift.pitch_hz > 0))
    if VIBRATO_STOP_AT_NEXT:
        # frames a semitone or more away are another note, not the bend of this one
        near = np.abs(69 + 12 * np.log2(np.maximum(swift.pitch_hz, 1e-6) / 440.0) - n.pitch) < 1.0
        sel &= near
    if sel.sum() < 16:
        return None
    t = swift.timestamps[sel]
    cents = 1200 * np.log2(swift.pitch_hz[sel] / 440.0)
    if np.median(np.abs(cents / 100 + 69 - n.pitch)) > 0.6:
        return None                                     # SwiftF0 is tracking another note
    cents = cents - np.polyval(np.polyfit(t, cents, 1), t)
    spec = np.fft.rfft(cents)
    freqs = np.fft.rfftfreq(len(cents), SWIFT_FRAME)
    band = (freqs >= VIBRATO_RATE_HZ[0]) & (freqs <= VIBRATO_RATE_HZ[1])
    if not band.any():
        return None
    power = np.abs(spec) ** 2
    periodic = float(power[band].sum() / (power[1:].sum() + 1e-12))   # share of wobble that is regular
    extent = float(2 * math.sqrt(2) * np.std(np.fft.irfft(np.where(band, spec, 0), len(cents))))
    k = int(np.argmax(np.where(band, power, 0)))
    return extent, periodic, float(freqs[k])


def _has_vibrato(v) -> bool:
    return v is not None and v[0] >= VIBRATO_MIN_EXTENT_CENTS and v[1] >= VIBRATO_MIN_PERIODIC


def detect_vibrato(notes: List[Note], swift) -> None:
    """Regular pitch wobble of 3.5-9 Hz and at least 20 cents, from the SwiftF0 pitch curve."""
    for n in notes:
        # the next note that could pull SwiftF0 away: one within a fourth (a bass or
        # chord note far below is filtered out frame by frame instead)
        # (a semitone either side doesn't count: a wide vibrato makes the model
        # report short notes there, which are the wobble itself)
        later = sorted(m.start for m in notes if m.start > n.start + 0.05
                       and (not VIBRATO_NEAR_ONLY or abs(m.pitch - n.pitch) <= 5)
                       and abs(m.pitch - n.pitch) != 1)
        v = _vibrato_of(n, swift, until=later[0] if later else float("inf"))
        if _has_vibrato(v):
            n.techniques.append("vibrato")
            n.vibrato_rate = round(v[2], 1)
            n.vibrato_cents = round(v[0])


def drop_vibrato_fragments(notes: List[Note], swift) -> List[Note]:
    """Short, unsure notes a semitone from a note with vibrato, inside it, are the
    wobble heard as separate notes. The vibrato note is extended over them."""
    vib = [n for n in notes if "vibrato" in n.techniques]
    if not vib:
        return notes
    keep = []
    for m in notes:
        host = next((n for n in vib if n is not m and abs(n.pitch - m.pitch) == 1
                     and n.start + 0.05 < m.start and m.end <= max(n.end, _sounding_end(n, swift, float("inf"))) + 0.05
                     and m.confidence < VIBRATO_FRAGMENT_MAX_CONF), None)
        if host is None:
            keep.append(m)
        else:
            host.end = max(host.end, m.end)
    return keep


def _harmonic_spectrum(audio, sr, start, end, midi):
    x = audio[int((start + 0.03) * sr):int(min(start + 0.23, end) * sr)]
    if len(x) < int(0.08 * sr):
        return None
    size = 1 << 15
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x)), size))
    f0 = 440.0 * 2 ** ((midi - 69) / 12)
    partials = []
    for k in range(1, 7):
        lo, hi = int(k * f0 * 0.97 * size / sr), int(k * f0 * 1.03 * size / sr) + 1
        partials.append(float(np.max(spec[lo:hi]) ** 2) if hi < len(spec) else 0.0)
    partials = np.array(partials)
    purity = float(partials[0] / (partials.sum() + 1e-12))
    a = audio[int(start * sr):int((start + 0.04) * sr)]
    if len(a) < 64:
        return None
    asz = 4096
    aspec = np.abs(np.fft.rfft(a * np.hanning(len(a)), asz)) ** 2
    af = np.fft.rfftfreq(asz, 1.0 / sr)
    brightness = float(np.sum(aspec[af > 6 * f0]) / (np.sum(aspec[af > 50]) + 1e-12))
    return purity, brightness


def _partial_profile(audio, sr, start, end, midi):
    """Levels (dB) of partials 2..6 relative to the fundamental, over the first 400 ms."""
    seg = np.asarray(audio[int((start + 0.03) * sr):int(min(start + 0.4, end) * sr)], float)
    if len(seg) < int(0.08 * sr):
        return None
    size = 1 << 15
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), size))
    freqs = np.fft.rfftfreq(size, 1 / sr)
    f0 = 440.0 * 2 ** ((midi - 69) / 12)
    levels = []
    for k in range(1, 7):
        sel = np.abs(freqs - k * f0) < 0.03 * k * f0
        levels.append(10 * math.log10((float(spec[sel].max()) ** 2 if sel.any() else 0.0) + 1e-12))
    rel = np.clip(np.array(levels[1:]) - levels[0], -40, 15)
    return float(rel[0]), float(rel[1]), float(rel.mean())


def harmonic_probability(audio, sr, start, end, midi) -> Optional[float]:
    """Chance (0-1) that a note is a natural harmonic rather than fretted. A logistic
    model over six measurements: fundamental purity, attack brightness, how long the
    note rings, and the level of its upper partials (a harmonic's fall away steeply)."""
    spec = _harmonic_spectrum(audio, sr, start, end, midi)
    prof = _partial_profile(audio, sr, start, end, midi)
    if spec is None or prof is None or end - start <= 0:
        return None
    x = (np.array([spec[0], spec[1], math.log(end - start), *prof]) - HARM_MEAN) / HARM_STD
    return float(1.0 / (1.0 + math.exp(-(float(HARM_COEF @ x) + HARM_BIAS))))


def detect_harmonics(notes: List[Note], audio, sr, instrument: str, swift=None) -> None:
    """Natural harmonics. Candidates are unaccompanied notes at a pitch an open string
    makes as a harmonic; the model above decides. A harmonic rings much longer than
    basic-pitch's note usually says, so its length is measured from SwiftF0, and the
    note is lengthened to match when it is one."""
    tuning = TUNINGS.get(instrument)
    if not tuning:
        return
    starts = sorted(m.start for m in notes)
    for n in notes:
        # no other note struck with it. Notes still ringing from before don't count:
        # harmonics are usually let ring into each other (Dec 2026 bench: counting
        # them was behind most of the missed harmonics)
        at_start = [m for m in notes if m is not n and m.confidence >= LEGATO_GHOST_CONF
                    and abs(m.pitch - n.pitch) not in OVERTONES
                    and abs(m.start - n.start) <= 0.04]
        # a note bent in pitch (vibrato) isn't a harmonic: harmonics are played still
        if "tremolo" in n.techniques or "vibrato" in n.techniques or at_start:
            continue
        nodes = [(open_m, HARMONIC_NODES[n.pitch - open_m]) for open_m in tuning
                 if (n.pitch - open_m) in HARMONIC_NODES]
        if not nodes:
            continue                                    # not a pitch any open string makes as a harmonic
        later = [t for t in starts if t > n.start + 0.05]
        end = max(n.end, _sounding_end(n, swift, later[0] if later else float("inf")))
        if end - n.start < HARMONIC_MIN_SECONDS:
            continue
        p = harmonic_probability(audio, sr, n.start, end, n.pitch)
        if p is not None and p >= HARMONIC_MIN_PROB:
            # prefer the easiest node to play: 12th fret, then 7th, 5th, 4th
            open_m, fret = sorted(nodes, key=lambda x: -x[1])[0]
            n.techniques.append("harmonic")
            n.harmonic_fret, n.harmonic_string = fret, open_m
            n.end = end


# ───────────────────────── dynamics ─────────────────────────

@dataclass
class Hairpin:
    kind: str                           # cresc | decresc
    start: float                        # start of the first note under it
    end: float                          # start of the last note under it


def _note_level_db(n: Note, swift, audio, sr) -> float:
    """How loud a note was struck: peak short-term level over its first 80 ms."""
    if swift is not None:
        sel = (swift.timestamps >= n.start - 0.01) & (swift.timestamps < n.start + 0.08)
        if sel.any():
            return float(np.max(swift.loudness_db[sel]))
    x = np.asarray(audio[int(n.start * sr):int((n.start + 0.08) * sr)], float)
    return 20 * math.log10(float(np.sqrt(np.mean(x ** 2))) + 1e-9) if len(x) else -120.0


def detect_dynamics(notes: List[Note], swift, audio, sr) -> List[Hairpin]:
    """Crescendos and decrescendos: runs of 4+ consecutive notes whose attack level
    climbs (or falls) steadily by at least DYN_MIN_CHANGE_DB. Chords count once,
    at their loudest note; unsure notes are skipped."""
    events = []
    for n in sorted(notes, key=lambda m: m.start):
        if n.confidence < LEGATO_GHOST_CONF:
            continue
        level = _note_level_db(n, swift, audio, sr)
        if events and n.start - events[-1][0] < 0.045:
            if level > events[-1][1]:
                events[-1] = (events[-1][0], level)
            continue
        events.append((n.start, level))
    out: List[Hairpin] = []
    i = 0
    while i + DYN_MIN_NOTES <= len(events):
        best = None
        for j in range(i + DYN_MIN_NOTES - 1, len(events)):
            if events[j][0] - events[j - 1][0] > DYN_MAX_GAP:
                break                                   # a long silence ends any hairpin
            t = np.array([e[0] for e in events[i:j + 1]]); y = np.array([e[1] for e in events[i:j + 1]])
            steps = np.diff(y)
            idx = np.arange(len(y))
            slope, icpt = np.polyfit(idx, y, 1)
            fit = slope * idx + icpt
            r2 = 1 - float(np.sum((y - fit) ** 2)) / (float(np.sum((y - y.mean()) ** 2)) + 1e-9)
            change = float(fit[-1] - fit[0])
            against = steps * np.sign(slope)
            if r2 < DYN_MIN_R2 or float(np.min(against)) < -DYN_MAX_STEP_BACK_DB:
                if best is not None:
                    break
                continue
            if abs(change) >= DYN_MIN_CHANGE_DB:
                best = (j, "cresc" if change > 0 else "decresc")
        if best is None:
            i += 1
            continue
        j, kind = best
        sign = 1 if kind == "cresc" else -1
        # trim notes at either end that don't move with the trend
        while j - i + 1 > DYN_MIN_NOTES and sign * (events[j][1] - events[j - 1][1]) < DYN_MIN_STEP_DB:
            j -= 1
        while j - i + 1 > DYN_MIN_NOTES and sign * (events[i + 1][1] - events[i][1]) < DYN_MIN_STEP_DB:
            i += 1
        if sign * (events[j][1] - events[i][1]) < DYN_MIN_CHANGE_DB:
            i += 1
            continue
        out.append(Hairpin(kind, events[i][0], events[j][0]))
        i = j                                           # the next hairpin may start on this note
    return out


# ───────────────────────── entry point ─────────────────────────

# ───────────────────────── instrument range ─────────────────────────

# lowest open string to highest note the instrument sounds (top fret, or a high harmonic)
RANGES = {"guitar": (40, 88), "bass": (28, 67), "ukulele": (60, 88)}


def _activation(model_output, n: Note, pitch: int) -> float:
    """basic-pitch's mean frame activation for `pitch` over the note."""
    frames = model_output.get("note") if isinstance(model_output, dict) else None
    k = pitch - 21
    if frames is None or not 0 <= k < frames.shape[1]:
        return 0.0
    fps = AUDIO_SAMPLE_RATE / FFT_HOP
    i0, i1 = int(n.start * fps), max(int(n.start * fps) + 1, int(n.end * fps))
    return float(np.mean(frames[i0:i1, k]))


def fit_to_instrument(notes: List[Note], model_output, instrument: str) -> List[Note]:
    """A note the instrument can't play is almost always heard an octave off. Move it
    by octaves into range when the model also hears the new pitch; otherwise keep it
    but mark it unsure so the player checks it."""
    rng = RANGES.get(instrument)
    if not rng:
        return notes
    lo, hi = rng
    for n in notes:
        if lo <= n.pitch <= hi:
            continue
        target = n.pitch
        while target < lo:
            target += 12
        while target > hi:
            target -= 12
        if lo <= target <= hi and _activation(model_output, n, target) >= RANGE_MIN_ACTIVATION:
            n.pitch = target
        else:
            n.confidence = min(n.confidence, 0.5)
    return notes


def mark_damped(notes: List[Note], audio, sr) -> None:
    """Whether each note was stopped (a rest follows) or left to ring into the next.

    A pick fades slowly — on a noisy mic it fades into the noise well before the
    next note — but a player damping the string makes the level fall off a cliff.
    The app writes a note up to the next one unless it was damped. Dec 2026 bench:
    notes before a rest fall 55–87 dB in 60 ms on clean takes (≈9 dB median on noisy
    ones); notes meant to ring on never fall more than ~7 dB."""
    if audio is None or not len(audio) or not notes:
        return
    hop, win = int(0.01 * sr), int(0.02 * sr)
    if len(audio) <= win:
        return
    frames = np.lib.stride_tricks.sliding_window_view(np.asarray(audio, np.float32), win)[::hop]
    env = 20 * np.log10(np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1)) + 1e-9)
    onsets = sorted({round(n.start, 3) for n in notes})
    for n in notes:
        later = [t for t in onsets if t > n.start + 0.05]
        until = later[0] - 0.04 if later else n.end + 0.3
        a, b = max(0, int((n.end - 0.12) / 0.01)), min(len(env) - 6, int(until / 0.01) - 6)
        if b <= a:
            continue
        drops = env[a:b] - env[a + 6:b + 6]
        n.damped = float(np.max(drops)) >= DAMP_MIN_DROP_DB
        if n.damped:
            # the note lasted until the player stopped it, whatever basic-pitch's end
            # says (it often stops hearing a note well before): the FIRST steep fall
            # from near the note's own level. (The largest fall is usually later —
            # the faint tail sliding into silence — and measured 110-160 ms late.)
            i0 = max(0, int(n.start / 0.01))
            level = float(np.max(env[i0:max(i0 + 1, a + 1)])) if a > i0 else float(env[a])
            ok = np.nonzero((drops >= DAMP_MIN_DROP_DB) & (env[a:b] >= level - DAMP_NEAR_LEVEL_DB))[0]
            k = int(ok[0]) if len(ok) else int(np.argmax(drops))
            stop = (a + k + 1) * 0.01
            if stop > n.start + 0.05:
                n.end = stop


def drop_octave_ghosts(notes: List[Note]) -> List[Note]:
    """basic-pitch often adds a quiet copy of a low note an octave (or two) up, struck
    at the same moment. Once confidence is known, drop such a copy when it is unsure,
    its root is sure, and it doesn't outlast the root. A real octave played with it is
    heard with full confidence and stays (Dec 2026 bench: ~45 of 90 extra notes)."""
    def ghost(n):
        return n.confidence < OCTAVE_GHOST_MAX_CONF and any(
            m is not n and n.pitch - m.pitch in OVERTONES and abs(m.start - n.start) <= 0.04
            and m.confidence >= OCTAVE_GHOST_ROOT_CONF and n.end <= m.end + 0.05
            for m in notes)
    return [n for n in notes if not ghost(n)]


def analyse(model_output, swift, audio, sr, instrument, min_freq=None, max_freq=None,
            bpm: Optional[float] = None) -> List[Note]:
    """`bpm`: the player's tempo in quarter notes per minute, when they set one."""
    notes = detect_notes(model_output, swift, min_freq, max_freq)
    score_confidence(notes, swift)          # without SwiftF0 it falls back to the other cues
    notes = drop_octave_ghosts(notes)
    notes = fit_to_instrument(notes, model_output, instrument)
    notes = collapse_tremolo(notes, model_output, audio, sr, swift, bpm)
    if swift is not None:
        detect_legato(notes, swift, audio, sr)
        detect_vibrato(notes, swift)
        notes = drop_vibrato_fragments(notes, swift)
    detect_harmonics(notes, audio, sr, instrument, swift)
    mark_damped(notes, audio, sr)
    return notes
