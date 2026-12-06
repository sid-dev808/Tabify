import os
import tempfile as _tempfile

# ─── CPU: ONE THREAD, NO SPINNING (must run before numpy/onnxruntime load) ───
# Render's free instance is a slice of a large shared machine: the process sees
# every core on the host, but may only use ~0.1 of one. Native libraries size
# their thread pools from the visible core count, and ONNX Runtime's workers
# busy-wait ("spin") between operations. So a single transcription launched a
# crowd of spinning threads that burned the entire CPU quota; the kernel then
# throttled the whole process — including the threads answering /api/health —
# and the server stopped responding mid warm-up. Measured locally: 16 spinning
# threads cost 7.5x the CPU of one quiet thread for identical output.
for _var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
             "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ.setdefault(_var, "1")
ORT_THREADS = max(1, int(os.environ.get("TABIFY_ORT_THREADS", "1") or 1))

# ─── NUMBA CACHE (must run before anything imports librosa) ───
# librosa JIT-compiles helpers like _localmax with numba and caches the result
# inside its own site-packages directory. On Render that path is read-only at
# runtime, so every worker recompiles from scratch — 14s on a fast machine, far
# longer on a 0.1-CPU instance — and it eventually fails from deep inside
# basic-pitch with:
#     "no compiled object yet for <Library '_localmax' ...>"
# which is what the 31-second 500s in production actually were. Pointing the
# cache at writable scratch space makes the compile happen once and load in
# milliseconds afterwards.
_NUMBA_CACHE_DIR = os.path.join(_tempfile.gettempdir(), "tabify-numba-cache")
try:
    os.makedirs(_NUMBA_CACHE_DIR, exist_ok=True)
    os.environ.setdefault("NUMBA_CACHE_DIR", _NUMBA_CACHE_DIR)
except OSError:  # pragma: no cover - scratch space should always be writable
    _NUMBA_CACHE_DIR = None

import json
import math
import re
import shutil
import struct
import subprocess
import threading
import time
import tempfile
import uuid
from functools import wraps

import soundfile as sf
from basic_pitch import (
    CT_PRESENT,
    ONNX_PRESENT,
    TFLITE_PRESENT,
    TF_PRESENT,
    FilenameSuffix,
    build_icassp_2022_model_path,
)
from basic_pitch.inference import Model, predict
import numpy as np

# ─── KEEP NUMBA OUT OF THE REQUEST PATH ───
# basic-pitch reaches into librosa for five small helpers: load(),
# frames_to_time(), midi_to_hz(), hz_to_midi() and cqt_frequencies(). But the
# first touch of librosa.load imports librosa.core.audio and librosa.util.utils,
# whose @guvectorize decorators JIT-compile ten numba kernels (_localmax,
# _localmin, __peak_pick, _zc_wrapper, ...) that basic-pitch never calls.
#
# That compile costs ~16 s and ~190 MB on a fast machine. On Render's
# fraction-of-a-CPU, 512 MB instance it runs for minutes at the edge of memory:
# warm-up never finishes, requests die mid-flight with no response (so the
# browser reports a missing CORS header), and when it does complete it can fail
# with "no compiled object yet for <Library ...>".
#
# So basic-pitch gets these five functions directly, written in numpy with the
# exact formulas librosa uses (verified bit-for-bit against librosa's output).
# librosa's numba modules are then never imported, and nothing is compiled.
# Set TABIFY_USE_LIBROSA=1 to fall back to real librosa.
class _LibrosaShim:
    """The slice of librosa basic-pitch's predict() path actually uses."""

    @staticmethod
    def load(path, sr=22050, mono=True, **_ignored):
        audio, native_sr = sf.read(str(path), dtype="float32", always_2d=True)
        audio = audio.mean(axis=1) if mono else audio.T
        if sr is not None and native_sr != sr:
            # Uploads are transcoded to 22.05 kHz first, so this only runs for
            # direct callers; polyphase resampling needs no JIT.
            from math import gcd
            from scipy.signal import resample_poly
            g = gcd(int(native_sr), int(sr))
            audio = resample_poly(audio, int(sr) // g, int(native_sr) // g, axis=-1).astype(np.float32)
            native_sr = sr
        return np.ascontiguousarray(audio, dtype=np.float32), native_sr

    @staticmethod
    def midi_to_hz(notes):
        return 440.0 * (2.0 ** ((np.asanyarray(notes) - 69.0) / 12.0))

    @staticmethod
    def hz_to_midi(frequencies):
        return 12 * (np.log2(np.asanyarray(frequencies)) - np.log2(440.0)) + 69

    class core:  # noqa: N801 - mirrors the librosa.core namespace
        @staticmethod
        def frames_to_time(frames, *, sr=22050, hop_length=512, n_fft=None):
            offset = int(n_fft // 2) if n_fft else 0
            samples = (np.asanyarray(frames) * hop_length + offset).astype(int)
            return np.asanyarray(samples) / float(sr)

        @staticmethod
        def cqt_frequencies(n_bins, *, fmin, bins_per_octave=12, tuning=0.0):
            correction = 2.0 ** (float(tuning) / bins_per_octave)
            return correction * fmin * 2.0 ** (np.arange(0, n_bins, dtype=float) / bins_per_octave)


LIBROSA_SHIMMED = os.environ.get("TABIFY_USE_LIBROSA", "").strip() not in ("1", "true", "yes")
if LIBROSA_SHIMMED:
    import basic_pitch.inference as _bp_inference
    import basic_pitch.note_creation as _bp_note_creation

    _bp_inference.librosa = _LibrosaShim
    _bp_note_creation.librosa = _LibrosaShim
    print("[tabify] basic-pitch is using the numpy librosa shim (no numba JIT)")
from flask import Flask, jsonify, request, send_file
from flask_cors import CORS

app = Flask(__name__)

# Cap uploads so a runaway recording can't exhaust the dyno's disk.
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024  # 32 MB

# ─── CORS ───
# The browser will not read a response that lacks Access-Control-Allow-Origin,
# so an unset FRONTEND_URL turns every API call into an opaque "CORS policy"
# error in the console. Set FRONTEND_URL (comma-separated is fine) to lock this
# down; if it is missing we still accept Render-hosted frontends rather than
# silently blocking the deployment, and say so in the log.
DEV_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]
RENDER_ORIGIN = re.compile(r"^https://[A-Za-z0-9-]+\.onrender\.com$")

CONFIGURED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.environ.get("FRONTEND_URL", "").split(",")
    if origin.strip()
]

if CONFIGURED_ORIGINS:
    CORS_ORIGINS = CONFIGURED_ORIGINS + DEV_ORIGINS
    print(f"[tabify] CORS: allowing {CONFIGURED_ORIGINS} plus local dev origins")
else:
    CORS_ORIGINS = DEV_ORIGINS + [RENDER_ORIGIN]
    print("[tabify] CORS: FRONTEND_URL is not set - allowing any *.onrender.com "
          "origin plus local dev. Set FRONTEND_URL to restrict this.")

CORS(
    app,
    resources={r"/api/*": {"origins": CORS_ORIGINS}},
    allow_headers=["Content-Type", "Authorization"],
    methods=["GET", "POST", "DELETE", "OPTIONS"],
)

# ─── FIREBASE AUTH ───
# When FIREBASE_SERVICE_ACCOUNT_JSON is present (set it in the Render dashboard)
# every /api call must carry a valid Firebase ID token. Without it the server
# runs open so local development doesn't need a service-account key.
_firebase_auth = None
try:
    _service_account = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
    if _service_account:
        import firebase_admin
        from firebase_admin import auth as firebase_auth_module
        from firebase_admin import credentials

        if not firebase_admin._apps:
            firebase_admin.initialize_app(credentials.Certificate(json.loads(_service_account)))
        _firebase_auth = firebase_auth_module
        print("[tabify] Firebase token verification ENABLED")
    else:
        print("[tabify] FIREBASE_SERVICE_ACCOUNT_JSON not set - running without token verification")
except Exception as exc:  # noqa: BLE001 - never let auth setup crash boot
    print(f"[tabify] Firebase admin init failed ({exc}) - running without token verification")
    _firebase_auth = None


def require_auth(view):
    """Verify the bearer token and stash the caller's uid on the request."""

    @wraps(view)
    def wrapper(*args, **kwargs):
        request.uid = None
        if _firebase_auth is None:
            return view(*args, **kwargs)

        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return jsonify({"detail": "Missing authentication token."}), 401
        try:
            decoded = _firebase_auth.verify_id_token(header.split(" ", 1)[1])
        except Exception:  # noqa: BLE001 - any verification failure is a 401
            return jsonify({"detail": "Invalid or expired authentication token."}), 401

        request.uid = decoded.get("uid")
        return view(*args, **kwargs)

    return wrapper


# Per-instrument pitch bounds (Hz) passed to basic-pitch so transcription is
# tuned to the playable range of the selected instrument instead of guessing.
INSTRUMENT_FREQUENCY_BOUNDS = {
    "guitar":  (82.41, 1318.51),    # E2 - E6
    "bass":    (30.87, 392.00),     # B0 - G4
    "violin":  (196.00, 3520.00),   # G3 - A7
    "piano":   (27.50, 4186.01),    # A0 - C8
    "sax":     (103.83, 830.61),    # Ab2 - Ab5
    "voice":   (82.41, 1046.50),    # E2 - C6
    "ukulele": (196.00, 1760.00),   # G3 - A6
    "drums":   (None, None),
}

# job_id -> {"dir", "input_path", "midi_path", "wav_path", "uid", "created": float}
JOBS = {}
JOBS_LOCK = threading.Lock()
JOB_TTL_SECONDS = 60 * 60  # temp files older than an hour are swept
# basic-pitch is slow and this service runs a single worker, so a long upload
# would tie it up and time out the request anyway. Refuse it up front instead.
MAX_CLIP_SECONDS = 5 * 60


def purge_expired_jobs():
    cutoff = time.time() - JOB_TTL_SECONDS
    with JOBS_LOCK:
        stale = [jid for jid, job in JOBS.items() if job["created"] < cutoff]
        for jid in stale:
            job = JOBS.pop(jid, None)
            if job:
                try:
                    job["dir"].cleanup()
                except Exception:  # noqa: BLE001
                    pass


def get_owned_job(job_id):
    """Return (job, error_response). A job is only visible to the user who made it."""
    purge_expired_jobs()
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        return None, (jsonify({"detail": "That transcription has expired. Please record again."}), 404)
    if job["uid"] and getattr(request, "uid", None) and job["uid"] != request.uid:
        return None, (jsonify({"detail": "Not your transcription."}), 403)
    return job, None


# ─── AUDIO DECODING ───
# Everything the app records is WebM/Opus (that is what MediaRecorder produces),
# and libsndfile cannot read WebM at all. librosa then falls back to audioread,
# which shells out to ffmpeg — absent from Render's Python image — and spends
# ~30 seconds discovering that before failing. That is the "Couldn't read that
# audio file" / 31-second hang seen in production.
#
# So we never ask librosa to decode the upload. Every file is transcoded up
# front to a canonical 22.05 kHz mono PCM WAV with ffmpeg, and only that plain
# WAV is handed to basic-pitch. ffmpeg comes from the imageio-ffmpeg wheel, so
# it is a pip dependency rather than a system package Render would have to
# provide. This also fixes mp3/m4a/aac uploads, which libsndfile cannot read
# either, and turns a 30-second failure into a 10-millisecond conversion.
TARGET_SAMPLE_RATE = 22050
FFMPEG_TIMEOUT_SECONDS = 120


def find_ffmpeg():
    system = shutil.which("ffmpeg")
    if system:
        return system, "system"
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe(), "imageio-ffmpeg"
    except Exception as exc:  # noqa: BLE001
        print(f"[tabify] no ffmpeg available ({exc}); falling back to libsndfile only")
        return None, None


FFMPEG, FFMPEG_SOURCE = find_ffmpeg()
if FFMPEG:
    print(f"[tabify] ffmpeg: {FFMPEG} ({FFMPEG_SOURCE})")


class AudioDecodeError(Exception):
    """Raised with a reason worth showing the person who uploaded the file."""


def transcode_to_wav(source_path, target_path):
    """Decode any supported upload into a canonical mono PCM WAV."""
    if FFMPEG:
        try:
            result = subprocess.run(
                [FFMPEG, "-v", "error", "-y", "-i", source_path,
                 "-ac", "1", "-ar", str(TARGET_SAMPLE_RATE), "-f", "wav", target_path],
                capture_output=True, text=True, timeout=FFMPEG_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            raise AudioDecodeError("Decoding took too long. Try a shorter clip.")
        if result.returncode != 0 or not os.path.exists(target_path) or os.path.getsize(target_path) < 64:
            detail = (result.stderr or "").strip().splitlines()
            raise AudioDecodeError(detail[-1][:200] if detail else "ffmpeg could not decode this file")
        return

    # No ffmpeg: libsndfile handles wav/flac/ogg, and nothing else.
    try:
        audio, sample_rate = sf.read(source_path, dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001
        raise AudioDecodeError(f"{type(exc).__name__}: {exc}") from exc
    sf.write(target_path, audio.mean(axis=1), sample_rate, subtype="PCM_16")


def wav_duration_seconds(path):
    info = sf.info(path)
    return info.frames / float(info.samplerate or TARGET_SAMPLE_RATE)


# ─── TRANSCRIPTION MODEL ───
# basic-pitch does NOT let you ask for a runtime. It picks one at import time
# from whichever of TensorFlow / CoreML / TFLite / ONNX happens to be installed,
# and which of those gets installed is decided by its own dependency markers:
#
#     macOS            -> coremltools     (CoreML)
#     Linux, py < 3.11 -> tflite-runtime  (TFLite)
#     Linux, py >= 3.11-> tensorflow      (TF, ~600 MB)
#
# That is why this worked locally on a Mac and failed on Render: the Linux box
# resolved to tflite-runtime, whose C extension is compiled against NumPy 1.x
# and raises "_ARRAY_API not found" the moment you build an Interpreter under
# NumPy 2. basic-pitch swallows that and reports the confusing
# "nmp.tflite cannot be loaded into either TensorFlow, CoreML, TFLite or ONNX".
#
# So we choose the runtime ourselves, preferring ONNX: it is the one backend
# that behaves identically on every platform we run on, it is NumPy-2 clean,
# it loads in milliseconds, and its model file ships inside the package.
# Set BASIC_PITCH_BACKEND to force a specific one (onnx / coreml / tflite / tf).
BACKEND_PREFERENCE = [
    ("onnx", FilenameSuffix.onnx, ONNX_PRESENT),
    ("coreml", FilenameSuffix.coreml, CT_PRESENT),
    ("tflite", FilenameSuffix.tflite, TFLITE_PRESENT),
    ("tf", FilenameSuffix.tf, TF_PRESENT),
]


def build_onnx_session(path):
    """An ONNX Runtime session that cannot starve a CPU-capped container.

    basic-pitch creates its session with defaults: one intra-op thread per
    visible core, all spin-waiting. Here: a fixed small pool, sequential
    execution, and spinning off, so idle threads sleep instead of burning quota.
    """
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = ORT_THREADS
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])


def load_transcription_model():
    """Return (model, backend_name, failure_notes). Never raises."""
    forced = os.environ.get("BASIC_PITCH_BACKEND", "").strip().lower()
    # A forced backend goes first; sorted() is stable so the rest keep their order.
    candidates = sorted(BACKEND_PREFERENCE, key=lambda entry: 0 if entry[0] == forced else 1)

    notes = []
    for name, suffix, installed in candidates:
        if not installed:
            notes.append(f"{name}: runtime not installed")
            continue
        path = build_icassp_2022_model_path(suffix)
        if not path.exists():
            notes.append(f"{name}: model file missing ({path})")
            continue
        try:
            model = Model(path)
            if name == "onnx":
                model.model = build_onnx_session(path)
        except Exception as exc:  # noqa: BLE001 - try the next backend instead
            notes.append(f"{name}: {type(exc).__name__}: {exc}")
            continue
        print(f"[tabify] transcription backend: {name} ({path.name})")
        return model, name, notes

    print("[tabify] NO TRANSCRIPTION BACKEND AVAILABLE:")
    for note in notes:
        print(f"[tabify]   - {note}")
    print("[tabify] fix: add 'onnxruntime' to backend/requirements.txt and redeploy")
    return None, None, notes


# Loaded once at boot rather than per request, so a misconfigured deploy fails
# visibly in the logs instead of on someone's first upload.
MODEL, MODEL_BACKEND, MODEL_NOTES = load_transcription_model()

# One inference at a time. This box has a fraction of a CPU and 512 MB, and two
# concurrent requests both JIT-compiling librosa's numba helpers is exactly how
# the "_localmax" failure shows up. Serializing costs nothing at this scale.
INFERENCE_LOCK = threading.Lock()

MODEL_WARM = False
WARMUP_NOTE = None
WARMUP_STALL_SECONDS = 90
NUMBA_CACHE_RESETS = 0


def is_numba_cache_error(exc):
    """The signature of a numba cache entry that loaded but cannot be reused."""
    text = f"{type(exc).__name__} {exc}"
    return ("no compiled object yet" in text
            or "cannot cache function" in text.lower()
            or "_GufuncWrapper" in text)


def reset_numba_cache():
    """Throw away the numba cache so the next compile starts clean.

    numba keys cached machine code by CPU features and library versions. An
    entry written on one machine — Render's build container — can be found and
    loaded on another with a different CPU, yet not actually apply, which leaves
    numba trying to re-serialize a library it never compiled. That is exactly
    the "no compiled object yet for <Library '_GufuncWrapper ...'>" failure.
    Deleting the cache and recompiling in memory is the recovery.
    """
    global NUMBA_CACHE_RESETS
    if not _NUMBA_CACHE_DIR:
        return False
    try:
        shutil.rmtree(_NUMBA_CACHE_DIR, ignore_errors=True)
        os.makedirs(_NUMBA_CACHE_DIR, exist_ok=True)
        NUMBA_CACHE_RESETS += 1
        print("[tabify] cleared the numba cache after a stale-entry error")
        return True
    except OSError:
        return False


def run_prediction(audio_path, min_freq, max_freq):
    """predict(), retrying once against a poisoned numba cache."""
    def attempt():
        with INFERENCE_LOCK:
            return predict(
                audio_path,
                MODEL,
                minimum_frequency=min_freq,
                maximum_frequency=max_freq,
                melodia_trick=True,
            )

    try:
        return attempt()
    except Exception as exc:  # noqa: BLE001
        if not is_numba_cache_error(exc):
            raise
        print(f"[tabify] numba cache error, retrying once: {exc}")
        if not reset_numba_cache():
            raise
        return attempt()


# ─── NOTE ANALYSIS (transcription.py) ───
# basic-pitch's raw posteriorgrams are read with stricter thresholds plus a
# second, lenient pass and the SwiftF0 pitch tracker, then every note gets a
# calibrated confidence and playing-technique flags. See TRANSCRIPTION.md.
# If anything in this path fails, the request falls back to the plain
# basic-pitch result, so the new code can never make a transcription fail.
# TABIFY_LEGACY_TRANSCRIPTION=1 switches it off entirely.
import sys as _sys
_sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # transcription.py sits beside app.py
try:
    import transcription as note_analysis
    from basic_pitch.inference import run_inference as _bp_run_inference
    ANALYSIS_NOTE = None
except Exception as _exc:  # noqa: BLE001
    note_analysis = None
    ANALYSIS_NOTE = f"{type(_exc).__name__}: {_exc}"
    print(f"[tabify] note analysis unavailable ({ANALYSIS_NOTE}); using plain basic-pitch")
USE_ANALYSIS = os.environ.get("TABIFY_LEGACY_TRANSCRIPTION", "") not in ("1", "true", "yes")

_PITCH_TRACKER = None
_PITCH_TRACKER_LOCK = threading.Lock()


def pitch_tracker():
    """The SwiftF0 detector: one thread, no spinning, built once."""
    global _PITCH_TRACKER, ANALYSIS_NOTE
    if _PITCH_TRACKER is None:
        with _PITCH_TRACKER_LOCK:
            if _PITCH_TRACKER is None:
                try:
                    from swift_f0 import SwiftF0
                    tracker = SwiftF0(threads=1, spin=False)
                    tracker.session = quiet_swift_session(tracker.session)
                    _PITCH_TRACKER = tracker
                except Exception as exc:  # noqa: BLE001
                    ANALYSIS_NOTE = f"SwiftF0 unavailable: {type(exc).__name__}: {exc}"
                    print(f"[tabify] {ANALYSIS_NOTE}; notes are found without it")
                    _PITCH_TRACKER = False
    return _PITCH_TRACKER or None


def quiet_swift_session(default_session):
    """SwiftF0's own session, rebuilt without ONNX Runtime's memory arena.

    SwiftF0 runs 30-second windows; with the arena on, ONNX Runtime keeps the
    largest window's buffers for good (+170 MB on a 5-minute clip), which is
    too much on a 512 MB instance. Without it the extra memory is ~30 MB and
    is handed back after each call. Results are identical."""
    try:
        import onnxruntime as ort
        import swift_f0
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        model = os.path.join(os.path.dirname(swift_f0.__file__), "model.onnx")
        return ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
    except Exception as exc:  # noqa: BLE001 - the default session still works
        print(f"[tabify] keeping SwiftF0's default session ({type(exc).__name__}: {exc})")
        return default_session


SWIFT_RANGE = (46.875, 2093.75)

GM_PROGRAMS = {"guitar": 25, "bass": 33, "ukulele": 24, "violin": 40, "piano": 0,
               "sax": 65, "voice": 52}


def run_analysis(audio_path, instrument, min_freq, max_freq):
    """(notes, hairpins): transcription.Note objects with confidence and techniques,
    plus detected crescendos / decrescendos."""
    audio, sample_rate = sf.read(audio_path, dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)

    # SwiftF0 first: its working memory is freed before basic-pitch's large
    # activation matrices exist, so the two peaks never stack.
    swift = None
    tracker = pitch_tracker()
    if tracker is not None:
        lo = max(SWIFT_RANGE[0], (min_freq or SWIFT_RANGE[0]) * 0.85)
        hi = min(SWIFT_RANGE[1], (max_freq or SWIFT_RANGE[1]) * 1.05)
        try:
            with INFERENCE_LOCK:
                swift = tracker.detect(audio, sample_rate, fmin=lo, fmax=hi)
        except Exception as exc:  # noqa: BLE001
            print(f"[tabify] SwiftF0 failed on this clip ({exc}); continuing without it")

    def infer():
        with INFERENCE_LOCK:
            return _bp_run_inference(audio_path, MODEL)

    try:
        model_output = infer()
    except Exception as exc:  # noqa: BLE001
        if not is_numba_cache_error(exc) or not reset_numba_cache():
            raise
        model_output = infer()
    model_output.pop("contour", None)   # pitch-bend detail we don't use; ~25 MB on a long clip

    notes = note_analysis.analyse(model_output, swift, audio, sample_rate, instrument, min_freq, max_freq)
    try:
        hairpins = note_analysis.detect_dynamics(notes, swift, audio, sample_rate)
    except Exception as exc:  # noqa: BLE001 - dynamics are a bonus, never a failure
        print(f"[tabify] dynamics detection failed ({type(exc).__name__}: {exc})")
        hairpins = []
    del model_output, swift, audio
    return notes, hairpins


# ── silence trimming ──
# A take usually starts with a second or two of silence (reaching for the
# instrument, the count-in) and ends with some more. Transcribing silence only
# costs time on a small server and invites the model to "hear" notes in room
# noise, so only the part where something is actually playing is transcribed.
# Note times are reported on the original recording's clock.
TRIM_HOP_SECONDS = 0.02
TRIM_PAD_BEFORE = 0.15      # keep the very start of the first attack
TRIM_PAD_AFTER = 0.5        # and the ring of the last note


def active_bounds(audio, rate, skip_until=0.0):
    """(start, end) in seconds of the part of `audio` where something plays,
    ignoring everything before `skip_until` (the count-in). None if nothing does."""
    hop = max(1, int(rate * TRIM_HOP_SECONDS))
    first = int(max(0.0, skip_until) * rate) // hop
    frames = audio[: len(audio) // hop * hop].reshape(-1, hop)
    if len(frames) <= first + 2:
        return None
    db = 20 * np.log10(np.sqrt(np.mean(frames ** 2, axis=1)) + 1e-9)
    noise = float(np.percentile(db, 10))
    peak = float(np.max(db[first:]))
    threshold = max(noise + 12.0, peak - 45.0)
    loud = db > threshold
    loud[:first] = False
    # two loud frames in a row: a lone pop or click doesn't start the music
    steady = loud[:-1] & loud[1:]
    idx = np.flatnonzero(steady)
    if len(idx) == 0:
        return None
    start = max(skip_until, idx[0] * TRIM_HOP_SECONDS - TRIM_PAD_BEFORE)
    end = min(len(audio) / rate, (idx[-1] + 2) * TRIM_HOP_SECONDS + TRIM_PAD_AFTER)
    return max(0.0, start), end


def trim_for_analysis(canonical_path, target_path, skip_until=0.0):
    """Write just the playing part of the take to target_path. Returns
    (path to transcribe, seconds cut from the start, (start, end) kept)."""
    try:
        audio, rate = sf.read(canonical_path, dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        total = len(audio) / rate
        bounds = active_bounds(audio, rate, skip_until)
        if bounds is None:
            # nothing above the noise after the count-in: still skip the count-in
            if skip_until <= 0.05:
                return canonical_path, 0.0, (0.0, total)
            bounds = (min(skip_until, total), total)
        start, end = bounds
        if start < 0.05 and end > total - 0.05:
            return canonical_path, 0.0, (0.0, total)
        a, b = int(start * rate), int(end * rate)
        if b - a < int(0.1 * rate):
            return canonical_path, 0.0, (0.0, total)
        sf.write(target_path, audio[a:b], rate, subtype="PCM_16")
        return target_path, a / rate, (a / rate, b / rate)
    except Exception as exc:  # noqa: BLE001 - trimming is an optimisation, never fatal
        print(f"[tabify] silence trim skipped: {type(exc).__name__}: {exc}")
        return canonical_path, 0.0, None


def recording_quality(path):
    """How good the take is as a recording, so the app can say how to make the next
    one better: loudest point, how far the playing sits above the room's noise, and
    how much of it hit the top of the scale (clipping)."""
    try:
        audio, rate = sf.read(path, dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        if len(audio) < rate // 4:
            return None
        hop = max(1, int(rate * 0.05))
        frames = audio[: len(audio) // hop * hop].reshape(-1, hop)
        rms_db = 20 * np.log10(np.sqrt(np.mean(frames ** 2, axis=1)) + 1e-9)
        peak = float(np.max(np.abs(audio)))
        # the room's noise: the quietest stretch, or the moment before playing starts
        lead = rms_db[: max(1, int(0.3 * rate / hop))]
        noise = min(float(np.percentile(rms_db, 10)), float(np.median(lead)))
        signal = float(np.percentile(rms_db, 95))
        clipped = float(np.mean(np.abs(audio) >= 0.99)) * 100
        snr = signal - noise
        advice = None
        if clipped > 0.05:
            advice = "clipping"         # distorted: move the mic back or lower the input
        elif 20 * math.log10(peak + 1e-9) < -24:
            advice = "quiet"            # move closer or raise the input
        elif snr < 15:
            advice = "noisy"            # the room is loud compared with the playing
        return {"peak_db": round(20 * math.log10(peak + 1e-9), 1), "snr_db": round(snr, 1),
                "clipped_pct": round(clipped, 3), "advice": advice}
    except Exception:  # noqa: BLE001 - advice only
        return None


def notes_to_midi(notes, instrument):
    import pretty_midi
    midi = pretty_midi.PrettyMIDI(initial_tempo=120)
    track = pretty_midi.Instrument(program=GM_PROGRAMS.get(instrument, 0),
                                   is_drum=instrument == "drums", name=f"Tabify {instrument}")
    for n in notes:
        track.notes.append(pretty_midi.Note(
            velocity=int(min(127, max(1, round(n.amplitude * 127)))),
            pitch=int(n.pitch), start=float(n.start), end=float(max(n.end, n.start + 0.02))))
    midi.instruments.append(track)
    return midi


def write_test_tone(path, seconds=0.6, freq=440.0, sample_rate=TARGET_SAMPLE_RATE):
    """A plain PCM WAV, written without needing ffmpeg or numpy."""
    frames = b"".join(
        struct.pack("<h", int(math.sin(2 * math.pi * freq * i / sample_rate) * 18000))
        for i in range(int(sample_rate * seconds))
    )
    header = (b"RIFF" + struct.pack("<I", 36 + len(frames)) + b"WAVEfmt "
              + struct.pack("<IHHIIHH", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16)
              + b"data" + struct.pack("<I", len(frames)))
    with open(path, "wb") as handle:
        handle.write(header + frames)


def cpu_quota():
    """The container's real CPU allowance, from cgroup v2 or v1. None if unlimited."""
    try:
        with open("/sys/fs/cgroup/cpu.max") as handle:
            quota, period = handle.read().split()[:2]
            return None if quota == "max" else round(int(quota) / int(period), 3)
    except (OSError, ValueError):
        pass
    try:
        with open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us") as q, open("/sys/fs/cgroup/cpu/cpu.cfs_period_us") as per:
            quota, period = int(q.read()), int(per.read())
            return None if quota <= 0 else round(quota / period, 3)
    except (OSError, ValueError):
        return None


def warm_up_model():
    """Pay the numba compilation cost at boot instead of on someone's upload."""
    global MODEL_WARM, WARMUP_NOTE
    if MODEL is None:
        WARMUP_NOTE = "no model loaded"
        return
    started = time.time()
    print(f"[tabify] warm-up starting (onnx threads={ORT_THREADS}, "
          f"visible cores={os.cpu_count()}, cpu quota={cpu_quota()})", flush=True)
    # If warm-up stalls, print every thread's stack to the logs after 90 s.
    # faulthandler's watchdog is a C thread that does not need the GIL, so this
    # fires even if the interpreter itself is wedged — the logs then show
    # exactly which call is stuck instead of leaving us to guess.
    import faulthandler
    import sys as _sys
    faulthandler.dump_traceback_later(WARMUP_STALL_SECONDS, repeat=False, file=_sys.stderr, exit=False)
    try:
        with _tempfile.TemporaryDirectory() as tmp:
            tone = os.path.join(tmp, "warmup.wav")
            write_test_tone(tone)
            # Compiles librosa's numba gufuncs here, at boot, where a failure is
            # visible in the logs instead of on a user's first upload.
            run_prediction(tone, None, None)
            if note_analysis is not None and USE_ANALYSIS:
                try:
                    run_analysis(tone, "guitar", 82.41, 1318.51)
                except Exception as exc:  # noqa: BLE001 - the plain path still works
                    print(f"[tabify] note-analysis warm-up failed: {type(exc).__name__}: {exc}")
        faulthandler.cancel_dump_traceback_later()
        MODEL_WARM = True
        WARMUP_NOTE = f"warmed in {time.time() - started:.1f}s"
        print(f"[tabify] model warm-up complete ({WARMUP_NOTE})")
    except Exception as exc:  # noqa: BLE001 - warm-up must never stop the server
        faulthandler.cancel_dump_traceback_later()
        WARMUP_NOTE = f"{type(exc).__name__}: {exc}"
        print(f"[tabify] model warm-up FAILED: {WARMUP_NOTE}")
        print("[tabify] transcription will still be attempted per request")


# In a daemon thread so health checks answer immediately while this runs.
threading.Thread(target=warm_up_model, name="tabify-warmup", daemon=True).start()


def midi_note_to_name(midi_num):
    names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    name = names[int(round(midi_num)) % 12]
    octave = int(round(midi_num)) // 12 - 1
    return f"{name}{octave}"


@app.route("/api/health")
def health():
    return jsonify({
        "ok": True,
        "auth_required": _firebase_auth is not None,
        "active_jobs": len(JOBS),
        "model_ready": MODEL is not None,
        "model_backend": MODEL_BACKEND,
        "model_warm": MODEL_WARM,
        "model_notes": None if MODEL is not None else MODEL_NOTES,
        "note_analysis": bool(note_analysis is not None and USE_ANALYSIS),
        "pitch_tracker": _PITCH_TRACKER is not None and _PITCH_TRACKER is not False,
        "analysis_notes": ANALYSIS_NOTE,
    })


@app.route("/api/diagnostics")
def diagnostics():
    """What the audio and model stack actually looks like on this box.

    Added because diagnosing the production failure from the browser meant
    guessing at which of libsndfile / audioread / ffmpeg was missing. Reports
    versions only — no secrets, no user data.
    """
    import platform
    import sys

    report = {
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "model_backend": MODEL_BACKEND,
        "model_ready": MODEL is not None,
        "ffmpeg": {"path": FFMPEG, "source": FFMPEG_SOURCE, "available": FFMPEG is not None},
        "soundfile": getattr(sf, "__version__", "unknown"),
        "librosa_shimmed": LIBROSA_SHIMMED,
        "cpu": {
            "visible_cores": os.cpu_count(),
            "usable_cores": len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
            "quota": cpu_quota(),
            "onnx_threads": ORT_THREADS,
        },
        "numba_cache_dir": os.environ.get("NUMBA_CACHE_DIR"),
        "model_warm": MODEL_WARM,
        "warmup": WARMUP_NOTE,
        "numba_cache_resets": NUMBA_CACHE_RESETS,
        "libsndfile": getattr(sf, "__libsndfile_version__", "unknown"),
        "cors_origins": [o if isinstance(o, str) else o.pattern for o in CORS_ORIGINS],
        "frontend_url_set": bool(CONFIGURED_ORIGINS),
        "auth_required": _firebase_auth is not None,
    }

    # Round-trip a tiny tone through the real decode path, so a broken audio
    # stack shows up here rather than on someone's first upload.
    try:
        import math
        import struct

        with tempfile.TemporaryDirectory() as tmp:
            raw = os.path.join(tmp, "probe.wav")
            out = os.path.join(tmp, "out.wav")
            frames = b"".join(
                struct.pack("<h", int(math.sin(2 * math.pi * 440 * i / 22050) * 20000))
                for i in range(4410)
            )
            header = (b"RIFF" + struct.pack("<I", 36 + len(frames)) + b"WAVEfmt "
                      + struct.pack("<IHHIIHH", 16, 1, 1, 22050, 44100, 2, 16)
                      + b"data" + struct.pack("<I", len(frames)))
            with open(raw, "wb") as handle:
                handle.write(header + frames)

            started = time.time()
            transcode_to_wav(raw, out)
            report["decode_self_test"] = {
                "ok": True,
                "seconds": round(time.time() - started, 3),
                "duration": round(wav_duration_seconds(out), 3),
            }
    except Exception as exc:  # noqa: BLE001
        report["decode_self_test"] = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    return jsonify(report)


@app.route("/hello")
def hello():
    return jsonify({"message": "Hello from Flask!"})


@app.route("/api/transcribe", methods=["POST"])
@require_auth
def transcribe():
    purge_expired_jobs()

    if MODEL is None:
        return jsonify({
            "detail": "The transcription model isn't loaded on the server. "
                      "Check the deploy logs for '[tabify] NO TRANSCRIPTION BACKEND AVAILABLE'."
        }), 503

    if "file" not in request.files:
        return jsonify({"detail": "No audio file uploaded (expected form field 'file')."}), 400

    upload = request.files["file"]
    instrument = request.form.get("instrument", "guitar")

    job_dir = tempfile.TemporaryDirectory()
    input_path = os.path.join(
        job_dir.name, "input" + (os.path.splitext(upload.filename or "")[1] or ".webm")
    )
    upload.save(input_path)

    if os.path.getsize(input_path) == 0:
        job_dir.cleanup()
        return jsonify({"detail": "The recording came through empty. Please try again."}), 400

    # Convert to a canonical WAV before anything else. basic-pitch reads the
    # file with librosa, which cannot handle the WebM the recorder produces.
    canonical_path = os.path.join(job_dir.name, "canonical.wav")
    try:
        transcode_to_wav(input_path, canonical_path)
    except AudioDecodeError as exc:
        job_dir.cleanup()
        return jsonify({
            "detail": f"Couldn't read that audio file ({exc}). "
                      "Try a WAV, MP3 or M4A file."
        }), 400

    try:
        clip_seconds = wav_duration_seconds(canonical_path)
    except Exception:  # noqa: BLE001 - a missing duration is not fatal
        clip_seconds = 0.0

    if clip_seconds < 0.1:
        job_dir.cleanup()
        return jsonify({"detail": "That audio file appears to be empty or far too short."}), 400

    if clip_seconds > MAX_CLIP_SECONDS:
        job_dir.cleanup()
        return jsonify({
            "detail": f"That clip is {clip_seconds / 60:.1f} minutes long. "
                      f"Please keep takes under {MAX_CLIP_SECONDS // 60} minutes."
        }), 400

    min_freq, max_freq = INSTRUMENT_FREQUENCY_BOUNDS.get(instrument, (None, None))

    # The app sends skip_until = end of the count-in, so its clicks are never
    # transcribed; trim=0 turns the silence trimming off.
    try:
        skip_until = min(max(0.0, float(request.form.get("skip_until", 0) or 0)), clip_seconds)
    except ValueError:
        skip_until = 0.0
    analysis_path, lead, kept = canonical_path, 0.0, None
    if request.form.get("trim", "1") != "0" or skip_until > 0:
        analysis_path, lead, kept = trim_for_analysis(
            canonical_path, os.path.join(job_dir.name, "trimmed.wav"), skip_until)

    notes = None
    dynamics = []
    engine = "basic-pitch"
    if note_analysis is not None and USE_ANALYSIS:
        try:
            analysed, hairpins = run_analysis(analysis_path, instrument, min_freq, max_freq)
            for n in analysed:              # back onto the full recording's clock
                n.start += lead
                n.end += lead
            dynamics = [{"kind": h.kind, "start": round(h.start + lead, 4), "end": round(h.end + lead, 4)} for h in hairpins]
            midi_data = notes_to_midi(analysed, instrument)
            ids = {id(n): i for i, n in enumerate(sorted(analysed, key=lambda m: (m.start, m.pitch)))}
            notes = [
                {
                    "id": ids[id(n)],
                    **({"legato_from": ids[id(n.legato_from)]}
                       if n.legato_from is not None and id(n.legato_from) in ids else {}),
                    "start": round(float(n.start), 4),
                    "end": round(float(n.end), 4),
                    "pitch_midi": int(n.pitch),
                    "pitch": midi_note_to_name(n.pitch),
                    "amplitude": round(float(n.amplitude), 3),
                    "confidence": round(float(n.confidence), 3),
                    "techniques": list(n.techniques),
                    "damped": bool(getattr(n, "damped", False)),
                    **({"harmonic_fret": n.harmonic_fret, "harmonic_string": n.harmonic_string}
                       if n.harmonic_fret is not None else {}),
                    **({"tremolo_rate": n.tremolo_rate} if n.tremolo_rate else {}),
                    **({"vibrato_rate": n.vibrato_rate, "vibrato_cents": n.vibrato_cents}
                       if n.vibrato_rate else {}),
                }
                for n in analysed
            ]
            engine = "tabify-analysis"
        except Exception as exc:  # noqa: BLE001 - fall back to the plain model below
            print(f"[tabify] note analysis failed, using plain basic-pitch: {type(exc).__name__}: {exc}")
            notes, dynamics = None, []

    if notes is None:
        try:
            _, midi_data, note_events = run_prediction(analysis_path, min_freq, max_freq)
            if lead:
                note_events = [(s + lead, e + lead, *rest) for s, e, *rest in note_events]
                for inst in midi_data.instruments:
                    for mn in inst.notes:
                        mn.start += lead
                        mn.end += lead
        except Exception as exc:  # noqa: BLE001
            job_dir.cleanup()
            # NoBackendError and friends stringify to "", which used to produce the
            # useless message "Transcription failed: ".
            reason = str(exc).strip() or type(exc).__name__
            if is_numba_cache_error(exc):
                reason = ("the audio library failed to compile on the server "
                          "(numba cache). Restarting the service usually clears it.")
            return jsonify({"detail": f"Transcription failed: {reason}"}), 500

        notes = [
            {
                "start": float(start),
                "end": float(end),
                "pitch_midi": int(round(pitch)),
                "pitch": midi_note_to_name(pitch),
                "amplitude": float(amplitude),
            }
            for start, end, pitch, amplitude, _pitch_bend in note_events
        ]
    notes.sort(key=lambda n: (n["start"], n["pitch_midi"]))
    duration = max((n["end"] for n in notes), default=0.0)

    job_id = uuid.uuid4().hex
    midi_path = os.path.join(job_dir.name, "transcription.mid")
    midi_data.write(midi_path)

    with JOBS_LOCK:
        JOBS[job_id] = {
            "dir": job_dir,
            "input_path": input_path,
            "midi_path": midi_path,
            "wav_path": canonical_path,
            "uid": getattr(request, "uid", None),
            "created": time.time(),
        }

    return jsonify({"job_id": job_id, "notes": notes, "duration": duration, "engine": engine,
                    "dynamics": dynamics, "recording": recording_quality(canonical_path),
                    "clip_seconds": round(clip_seconds, 3),
                    "trimmed": {"start": round(kept[0], 3), "end": round(kept[1], 3)} if kept else None})


@app.route("/api/download/<job_id>/midi", methods=["GET"])
@require_auth
def download_midi(job_id):
    job, error = get_owned_job(job_id)
    if error:
        return error
    return send_file(job["midi_path"], as_attachment=True, download_name="transcription.mid")


@app.route("/api/download/<job_id>/wav", methods=["GET"])
@require_auth
def download_wav(job_id):
    job, error = get_owned_job(job_id)
    if error:
        return error
    # Already decoded at upload time, so there is nothing to convert here.
    if not job["wav_path"] or not os.path.exists(job["wav_path"]):
        return jsonify({"detail": "That recording is no longer available."}), 404
    return send_file(job["wav_path"], as_attachment=True, download_name="recording.wav")


@app.route("/api/jobs/<job_id>", methods=["DELETE"])
@require_auth
def delete_job(job_id):
    job, error = get_owned_job(job_id)
    if error:
        return error
    with JOBS_LOCK:
        JOBS.pop(job_id, None)
    try:
        job["dir"].cleanup()
    except Exception:  # noqa: BLE001
        pass
    return jsonify({"ok": True})


@app.errorhandler(413)
def too_large(_error):
    return jsonify({"detail": "That recording is too large. Try a shorter take."}), 413


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 2000))
    app.run(host="0.0.0.0", port=port)
