# Copyright 2022 Spotify AB  (basic-pitch, https://github.com/spotify/basic-pitch)
# Copyright 2026 Tabify      (trimmed to what Tabify uses; ONNX only)
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
"""The parts of Spotify's basic-pitch that Tabify uses, without the package.

Importing basic-pitch loads mir_eval, scipy.stats, resampy and numba — about two
seconds of imports on a fast laptop, far more on a fraction of a CPU — for
functions Tabify never calls, and on Linux it also installs a TFLite or
TensorFlow runtime it doesn't use. This module keeps only:

  · the ONNX model run (windowing, overlap removal), and
  · the note decoding (onsets, frames, the "melodia trick", pitch bends, MIDI).

The code is basic-pitch 0.4.0's, with librosa calls replaced by the same
formulas in numpy (identical results; see the bench in TESTING.md). The model
file `models/nmp.onnx` is basic-pitch's ICASSP 2022 model, unchanged.
"""
from __future__ import annotations

import os
from collections import defaultdict
from math import gcd
from typing import Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

# scipy.signal costs ~0.7 s to import; these are the two small pieces of it the
# decoder needs, with scipy's exact definitions (argrelmax: order 1, mode
# "clip"; windows.gaussian: symmetric).


def _argrelmax0(data):
    prev = np.concatenate([data[:1], data[:-1]], axis=0)
    nxt = np.concatenate([data[1:], data[-1:]], axis=0)
    return np.nonzero((data > prev) & (data > nxt))


def _gaussian(m: int, std: float):
    n = np.arange(0, m) - (m - 1.0) / 2.0
    return np.exp(-(n ** 2) / (2 * std * std))

# ── constants (basic_pitch/constants.py, note_creation.py) ──
FFT_HOP = 256
AUDIO_SAMPLE_RATE = 22050
CONTOURS_BINS_PER_SEMITONE = 3
ANNOTATIONS_BASE_FREQUENCY = 27.5
ANNOTATIONS_N_SEMITONES = 88
N_FREQ_BINS_CONTOURS = ANNOTATIONS_N_SEMITONES * CONTOURS_BINS_PER_SEMITONE
AUDIO_WINDOW_LENGTH = 2
ANNOTATIONS_FPS = AUDIO_SAMPLE_RATE // FFT_HOP
ANNOT_N_FRAMES = ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH
AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - FFT_HOP
MIDI_OFFSET = 21
N_PITCH_BEND_TICKS = 8192
MAX_FREQ_IDX = 87

MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "nmp.onnx")
_OUTPUTS = ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0"]
_INPUT = "serving_default_input_2:0"


def hz_to_midi(f):
    return 12 * (np.log2(np.asanyarray(f)) - np.log2(440.0)) + 69


def midi_to_hz(m):
    return 440.0 * (2.0 ** ((np.asanyarray(m) - 69.0) / 12.0))


def load_audio(path, sr=AUDIO_SAMPLE_RATE) -> np.ndarray:
    """Mono float32 at `sr` (uploads are already transcoded to 22.05 kHz)."""
    audio, native = sf.read(str(path), dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if native != sr:
        g = gcd(int(native), int(sr))
        from scipy.signal import resample_poly   # only for files not already at 22.05 kHz
        audio = resample_poly(audio, int(sr) // g, int(native) // g).astype(np.float32)
    return np.ascontiguousarray(audio, dtype=np.float32)


# ── model run (basic_pitch/inference.py) ──

def _windows(audio: np.ndarray, hop_size: int):
    for i in range(0, audio.shape[0], hop_size):
        window = audio[i:i + AUDIO_N_SAMPLES]
        if len(window) < AUDIO_N_SAMPLES:
            window = np.pad(window, pad_width=[[0, AUDIO_N_SAMPLES - len(window)]])
        yield window[np.newaxis, :, np.newaxis]


def _unwrap(output: np.ndarray, original_length: int, n_overlapping_frames: int):
    if len(output.shape) != 3:
        return None
    n_olap = int(0.5 * n_overlapping_frames)
    if n_olap > 0:
        output = output[:, n_olap:-n_olap, :]
    n_frames = int(np.floor(original_length * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE)))
    return output.reshape(output.shape[0] * output.shape[1], output.shape[2])[:n_frames, :]


def run_inference(audio_path, session) -> Dict[str, np.ndarray]:
    """{'note', 'onset', 'contour'} activation matrices for a file.
    `session` is an onnxruntime.InferenceSession on MODEL_PATH."""
    n_overlapping_frames = 30
    overlap_len = n_overlapping_frames * FFT_HOP
    hop_size = AUDIO_N_SAMPLES - overlap_len
    audio = load_audio(audio_path)
    original_length = audio.shape[0]
    audio = np.concatenate([np.zeros((overlap_len // 2,), dtype=np.float32), audio])
    out: Dict[str, list] = {"note": [], "onset": [], "contour": []}
    for window in _windows(audio, hop_size):
        for k, v in zip(["note", "onset", "contour"], session.run(_OUTPUTS, {_INPUT: window.astype(np.float32)})):
            out[k].append(v)
    return {k: _unwrap(np.concatenate(v), original_length, n_overlapping_frames) for k, v in out.items()}


# ── note decoding (basic_pitch/note_creation.py) ──

def model_frames_to_time(n_frames: int) -> np.ndarray:
    original = np.arange(n_frames) * FFT_HOP / float(AUDIO_SAMPLE_RATE)
    window_numbers = np.floor(np.arange(n_frames) / ANNOT_N_FRAMES)
    window_offset = (FFT_HOP / AUDIO_SAMPLE_RATE) * (ANNOT_N_FRAMES - (AUDIO_N_SAMPLES / FFT_HOP)) + 0.0018
    return original - (window_offset * window_numbers)


def get_infered_onsets(onsets, frames, n_diff: int = 2):
    diffs = []
    for n in range(1, n_diff + 1):
        appended = np.concatenate([np.zeros((n, frames.shape[1])), frames])
        diffs.append(appended[n:, :] - appended[:-n, :])
    frame_diff = np.min(diffs, axis=0)
    frame_diff[frame_diff < 0] = 0
    frame_diff[:n_diff, :] = 0
    frame_diff = np.max(onsets) * frame_diff / np.max(frame_diff)
    return np.max([onsets, frame_diff], axis=0)


def constrain_frequency(onsets, frames, max_freq, min_freq):
    if max_freq is not None:
        i = int(np.round(hz_to_midi(max_freq) - MIDI_OFFSET))
        onsets[:, i:] = 0
        frames[:, i:] = 0
    if min_freq is not None:
        i = int(np.round(hz_to_midi(min_freq) - MIDI_OFFSET))
        onsets[:, :i] = 0
        frames[:, :i] = 0
    return onsets, frames


def output_to_notes_polyphonic(frames, onsets, onset_thresh: float, frame_thresh: float, min_note_len: int,
                               infer_onsets: bool, max_freq: Optional[float], min_freq: Optional[float],
                               melodia_trick: bool = True, energy_tol: int = 11) -> List[Tuple[int, int, int, float]]:
    n_frames = frames.shape[0]
    onsets, frames = constrain_frequency(onsets, frames, max_freq, min_freq)
    if infer_onsets:
        onsets = get_infered_onsets(onsets, frames)

    peak_thresh_mat = np.zeros(onsets.shape)
    peaks = _argrelmax0(onsets)
    peak_thresh_mat[peaks] = onsets[peaks]
    onset_idx = np.where(peak_thresh_mat >= onset_thresh)
    onset_time_idx = onset_idx[0][::-1]
    onset_freq_idx = onset_idx[1][::-1]

    remaining = np.array(frames, dtype=float, copy=True)
    events = []
    for start, f in zip(onset_time_idx, onset_freq_idx):
        if start >= n_frames - 1:
            continue
        i, k = start + 1, 0
        while i < n_frames - 1 and k < energy_tol:
            k = k + 1 if remaining[i, f] < frame_thresh else 0
            i += 1
        i -= k
        if i - start <= min_note_len:
            continue
        remaining[start:i, f] = 0
        if f < MAX_FREQ_IDX:
            remaining[start:i, f + 1] = 0
        if f > 0:
            remaining[start:i, f - 1] = 0
        events.append((start, i, f + MIDI_OFFSET, np.mean(frames[start:i, f])))

    if melodia_trick:
        shape = remaining.shape
        while np.max(remaining) > frame_thresh:
            i_mid, f = np.unravel_index(np.argmax(remaining), shape)
            remaining[i_mid, f] = 0
            i, k = i_mid + 1, 0
            while i < n_frames - 1 and k < energy_tol:
                k = k + 1 if remaining[i, f] < frame_thresh else 0
                remaining[i, f] = 0
                if f < MAX_FREQ_IDX:
                    remaining[i, f + 1] = 0
                if f > 0:
                    remaining[i, f - 1] = 0
                i += 1
            i_end = i - 1 - k
            i, k = i_mid - 1, 0
            while i > 0 and k < energy_tol:
                k = k + 1 if remaining[i, f] < frame_thresh else 0
                remaining[i, f] = 0
                if f < MAX_FREQ_IDX:
                    remaining[i, f + 1] = 0
                if f > 0:
                    remaining[i, f - 1] = 0
                i -= 1
            i_start = i + 1 + k
            if i_end - i_start <= min_note_len:
                continue
            events.append((i_start, i_end, f + MIDI_OFFSET, np.mean(frames[i_start:i_end, f])))
    return events


def get_pitch_bends(contours, note_events, n_bins_tolerance: int = 25):
    window_length = n_bins_tolerance * 2 + 1
    gauss = _gaussian(window_length, std=5)
    out = []
    for start, end, pitch, amp in note_events:
        idx = int(np.round(12.0 * CONTOURS_BINS_PER_SEMITONE * np.log2(midi_to_hz(pitch) / ANNOTATIONS_BASE_FREQUENCY)))
        lo = max(idx - n_bins_tolerance, 0)
        hi = min(N_FREQ_BINS_CONTOURS, idx + n_bins_tolerance + 1)
        sub = contours[start:end, lo:hi] * gauss[
            max(0, n_bins_tolerance - idx): window_length - max(0, idx - (N_FREQ_BINS_CONTOURS - n_bins_tolerance - 1))]
        shift = n_bins_tolerance - max(0, n_bins_tolerance - idx)
        out.append((start, end, pitch, amp, list(np.argmax(sub, axis=1) - shift)))
    return out


def _drop_overlapping_bends(events):
    events = sorted(events)
    for i in range(len(events) - 1):
        for j in range(i + 1, len(events)):
            if events[j][0] >= events[i][1]:
                break
            events[i] = events[i][:-1] + (None,)
            events[j] = events[j][:-1] + (None,)
    return events


def note_events_to_midi(events, midi_tempo: float = 120):
    import pretty_midi
    mid = pretty_midi.PrettyMIDI(initial_tempo=midi_tempo)
    inst = pretty_midi.Instrument(program=pretty_midi.instrument_name_to_program("Electric Piano 1"))
    for start, end, pitch, amp, bend in _drop_overlapping_bends(events):
        inst.notes.append(pretty_midi.Note(velocity=int(np.round(127 * amp)), pitch=int(pitch), start=start, end=end))
        if not bend:
            continue
        times = np.linspace(start, end, len(bend))
        ticks = np.clip(np.round(np.array(bend) * 4096 / CONTOURS_BINS_PER_SEMITONE).astype(int),
                        -N_PITCH_BEND_TICKS, N_PITCH_BEND_TICKS - 1)
        for t, b in zip(times, ticks):
            inst.pitch_bends.append(pretty_midi.PitchBend(int(b), t))
    mid.instruments.append(inst)
    return mid


def predict(audio_path, session, onset_threshold=0.5, frame_threshold=0.3, minimum_note_length=127.70,
            minimum_frequency=None, maximum_frequency=None, melodia_trick=True, midi_tempo=120):
    """basic-pitch's predict(): (model_output, midi, note_events)."""
    output = run_inference(audio_path, session)
    min_len = int(np.round(minimum_note_length / 1000 * (AUDIO_SAMPLE_RATE / FFT_HOP)))
    notes = output_to_notes_polyphonic(output["note"], output["onset"], onset_thresh=onset_threshold,
                                       frame_thresh=frame_threshold, infer_onsets=True, min_note_len=min_len,
                                       min_freq=minimum_frequency, max_freq=maximum_frequency,
                                       melodia_trick=melodia_trick)
    bent = get_pitch_bends(output["contour"], notes)
    times = model_frames_to_time(output["contour"].shape[0])
    events = [(times[s], times[e], p, a, b) for s, e, p, a, b in bent]
    return output, note_events_to_midi(events, midi_tempo), events
