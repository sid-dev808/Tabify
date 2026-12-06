# How Tabify turns audio into notes

`backend/transcription.py` sits between the basic-pitch model and the API
response. It decides which notes are real, how sure we are of each one, and
which playing techniques were used. This file explains the method and the
measurements behind each setting.

If anything in this code fails on a request, `app.py` falls back to the plain
basic-pitch output, so a bug here can never stop a transcription from working.
To turn it off entirely, set `TABIFY_LEGACY_TRANSCRIPTION=1` on Render.

---

## Dec 2026 (round 6): the 1000-take bench

A harder test set: 1000 synthetic takes of intermediate-to-advanced material
(8 bars each; lead runs with sixteenths and leaps, fingerstyle bass + melody,
ringing arpeggios, chord melody, harmonic passages, tremolo over bass; tempo
70-160; four metres; detuning, brightness and timing varied; 1 in 5 degraded to a
laptop mic; rests). 55,279 notes. Settings were tuned on takes 0-699 and the
results below are on takes 700-999, which tuning never looked at.

| Held-out 300 takes | Before (round 5) | Now |
|---|---|---|
| Notes found (recall) | 91.0% | 92.9% |
| Notes correct (precision) | 91.2% | 92.7% |
| Takes with every note right | 25 | 47 |
| Written length right | 86.7% | 93.3% |
| Vibrato P / R | 63 / 69 | 89 / 84 |
| Hammer-on P / R | 77 / 33 | 89 / 88 |
| Pull-off P / R | 73 / 29 | 90 / 86 |
| Harmonic P / R | 92 / 92 | 91 / 92 |
| Tremolo P / R | 57 / 90 | 74 / 88 |

What changed, in pipeline order:

- **basic-pitch vendored** (`bp_lite.py`, Apache-2.0, model in `models/`): the
  package is no longer installed. Outputs are bit-identical (checked on the
  bench); server start-up imports fell from 2.5 s to 0.26 s and the install from
  ~2.3 GB to ~0.5 GB.
- **Head recovery** (`recover_heads`): basic-pitch decodes backwards in time, so a
  note followed quickly by another onset at its pitch lost its head and started
  late. A strong onset peak just before a note, with the note's energy already
  present, is now its start.
- **Onset pass** (`onset_pass`): strong onset peaks (≥ 0.75) that no note accounts
  for become notes, unless they are an overtone of a lower note that is struck at
  that moment, the bleed of a stronger neighbouring semitone, or a re-pick inside
  a note already found.
- **Hammer-on / pull-off**: the slur comes from the note played just before (in a
  fast run several earlier notes still ring, and requiring a single candidate
  lost ~45% of real slurs); only notes struck at the same moment make it a chord;
  the "was it picked?" test is a small logistic model of level jump, pick click,
  direction, gap and interval (`legato_probability`).
- **Vibrato**: measured only up to the next note within a fourth (other pitches
  are filtered frame by frame), so SwiftF0 hopping between two ringing notes no
  longer looks like a wobble; short unsure notes a semitone from a vibrato note,
  inside it, are dropped as the wobble itself (`drop_vibrato_fragments`).
- **Tremolo**: with the player's tempo (the app now sends `bpm`), picking no
  faster than sixteenths is written as notes; the pick rate is the fastest of the
  chain rate, the periodicity rate (now up to 21 Hz, shortest matching lag) and a
  direct count of attacks in the note's partials; a single unsplit note under or
  over a real tremolo is not tremolo (classical tremolo's bass).
- **Damped notes** end where the level first falls steeply from near the note's
  own level (the largest fall is the tail sliding into silence, 110-160 ms late).

Not solved: an octave or twelfth struck together with its root is often
indistinguishable from that note's overtone in the model's output (41,000
candidates of this shape on the tuning set, 1,355 real; the best classifier tried
recovers ~20% at acceptable precision). This, missed notes under ringing chords
and short notes in dense fingerstyle are most of the remaining 7% of missed notes.

---

## Results

These were measured on 31 labelled guitar takes (612 notes) in two versions:
**clean** recordings, and **browser-like** ones, which have a high-pass filter,
low gain, mains hum, rumble and Opus 32 kbps compression applied, to imitate a
laptop mic recording in Chrome. A note counts as correct if its pitch is right
and it starts within 50 ms of the true note (standard `mir_eval` scoring).

| | Before (production) | Now |
|---|---|---|
| Notes, clean: F1 | 69.5% | **92.8%** |
| Notes, browser-like: F1 | 69.6% | **86.3%** |
| Wrong notes shown, browser-like (precision) | 59% correct | **89% correct** |

Most of the gain comes from removing false notes. With the old settings, about
four in ten notes on the page were wrong: one ringing note split into several,
octave "ghosts", and tremolo picking written as a pile of separate notes.

### Confidence

Each note has a `confidence` between 0 and 1, calibrated against these takes:

| Confidence | Clean audio: right | Browser-like audio: right |
|---|---|---|
| 0.92 or more | 99% | 95% |
| 0.85 – 0.92 | 100% | 90% |
| below 0.85 | about 27% | about 47% |

The editor shows notes below **0.92** faded as "unsure" and offers **Check next**
and **Remove all unsure**. We flag them rather than deleting them, because
removing them automatically didn't improve accuracy: about half of them are
real notes.

### Techniques (precision = how often a flag is right, recall = how many real ones are found)

| Technique | Clean: precision / recall | Browser-like: precision / recall | Change in Nov 2026 |
|---|---|---|---|
| Hammer-on | 100% / 100% | 93% / 85% | precision up on clean audio |
| Pull-off | 92% / 82% | 90% / 96% | recall up from 67% / 70% |
| Vibrato | 95% / 100% | 91% / 83% | recall up from 86% / 64% |
| Tremolo picking | 91% / 97% | 72% / 41% | unchanged |
| Natural harmonic | 87% / 87% * | 100% / 74% * | learned model (Nov 2026); was 100% / 43–52% |
| Crescendo / decrescendo | 92% / 85% | 100% / 85% | new; 1 false marking in 26 takes without any |

The detectors are tuned to be cautious. A wrong technique mark is more
annoying than a missing one, because adding a mark in the editor takes one
key press.

**Caveat:** the test takes are synthesized (a physical string model with
labelled techniques), because the public guitar datasets with technique labels
couldn't be downloaded from this environment. The *Before → Now* comparison is
fair, but real recordings will score differently. The harmonic and vibrato
thresholds are the ones most worth re-checking on your own recordings.

---

\* Harmonic numbers are from grouped 5-fold cross-validation, so each take is
scored by a model that never saw it. On 16 more takes with no harmonics at all
(445 notes), it marked none.

## The pipeline

1. **Strict basic-pitch pass** (onset 0.7, frame 0.4, notes at least 80 ms, no
   "melodia" trick). basic-pitch's defaults (0.5 / 0.3) invent notes. On guitar,
   125 of 194 false notes were one ringing note re-triggered and 50 were octave
   ghosts.
2. **Lenient pass** (0.6 / 0.3). Strict thresholds lose quiet strings in
   chords. A lenient note is added only if it isn't a re-trigger of a note
   already sounding (same pitch, within 100 ms) and isn't an overtone
   (+12/+19/+24/+28 semitones) of a stronger note starting with it.
3. **SwiftF0 pass.** [SwiftF0](https://github.com/lars76/swift-f0) is a small
   pitch tracker (MIT license, ONNX, 0.12 MB). It covers notes basic-pitch
   misses in single-note passages. A SwiftF0 note is added only where nothing
   else is sounding and its mean confidence is at least 0.7. On the
   browser-like audio this raised F1 from 87.3% to 88.8% with no loss of
   precision.
4. **Confidence.** A logistic model scores each note from these features:
   basic-pitch's amplitude, how much SwiftF0 agrees on the pitch, whether
   SwiftF0 heard anything, how many other notes are sounding, which pass found
   the note, and its duration. The model was fitted on the clean takes and
   validated on the browser-like ones, which it never saw (AUC 0.89; amplitude
   alone gives 0.85).
5. **Techniques**, in this order:
   - **Tremolo.** The model often splits fast re-picking into 2–10 notes of
     the same pitch. Back-to-back same-pitch notes are checked for picks that
     repeat at a regular 7–17 Hz. The check uses the autocorrelation of
     basic-pitch's onset activations plus spectral flux measured only at that
     note's harmonics. If the picks are regular, the notes merge into one note
     marked tremolo, with its rate. A note that already has vibrato is never
     marked tremolo, because vibrato also makes the spectrum pulse.
   - **Hammer-on / pull-off.** A new pitch 1–5 semitones from the previous
     note, where the previous note is still ringing, no other note is
     sounding, and SwiftF0's loudness barely rises. The limit is 2 dB for a
     hammer-on. A pull-off plucks the string slightly, so it may rise 3.2 dB,
     or up to 5.5 dB when there is no pick click (energy above 2 kHz rising
     less than 14 dB). A real pick rises by about 12 dB (10th percentile 5 dB).
     basic-pitch often ends the first note early on quiet audio, so "still
     ringing" is also checked in SwiftF0's pitch curve at the old pitch, up to
     0.25 s after the note's end. Unsure notes and overtones sounding at the
     same time no longer block the detection.
   - **Vibrato.** SwiftF0's pitch curve over the note, detrended, must have at
     least 50% of its wobble at 3.5–9 Hz, and that wobble must be at least
     20 cents wide. The curve is read for as long as SwiftF0 still hears the
     pitch, not only until basic-pitch's note ends: held notes with vibrato
     were often cut short, which hid the wobble. Notes with vibrato were 32+ cents (10th percentile). Notes
     without were 12.5 cents or less (90th percentile).
   - **Natural harmonic.** Candidates are unaccompanied notes at a pitch an
     open string makes as a harmonic (+12, +19, +24 or +28 semitones, at the
     12th, 7th, 5th or 4th fret). A logistic model then decides, from six
     measurements:
     - how much of the energy sits in the fundamental,
     - how bright the attack is (a pick clicks; a touched harmonic doesn't),
     - how long the note really rings, measured from SwiftF0 rather than
       basic-pitch, which cuts harmonics short,
     - the levels of partials 2, 3 and 2–6 relative to the fundamental (a
       harmonic's fall away steeply).

     It was trained on both test sets, and a harmonic needs a probability of
     at least 0.9. The note is then lengthened to its real ringing time.

     Before this, about half of all real harmonics were missed. 11 of the 23
     misses were notes basic-pitch had ended early, and 12 were bell-like but
     not "pure" enough for the old fixed threshold.
6. **Dynamics.** Each note's attack level is read from SwiftF0's loudness
   curve (chords count once, at their loudest note). A run of 4 or more
   consecutive notes whose level rises (crescendo) or falls (decrescendo)
   steadily — fitted change of at least 9 dB, R² ≥ 0.8, no note moving more
   than 1.5 dB against the trend — becomes a hairpin from its first note to
   its last. Ordinary picking varies by about 4 dB note to note, which is why
   the bar is 9 dB.

7. **Instrument range.** A note the instrument can't sound (below the low
   string, or above the top of the neck) is moved by octaves into range when
   basic-pitch also hears the corrected pitch. Otherwise it is kept but
   marked unsure.

## Playability (frontend, `lib/playability.ts`)

After a guitar take is fingered, every spot one player couldn't play as
written is found:
- a hammer-on or pull-off across two strings, or more than 5 frets,
- two notes on one string at once,
- a chord wider than 5 frets, or needing more than 4 fingers (a barre counts
  as one),
- a jump of more than 7 frets in under 0.15 s,
- a note outside the neck.

On a fresh transcription, the safe fixes are applied automatically:
overlapping notes on a string are shortened, and impossible slurs are moved
onto one string or dropped. The least certain note of an impossible chord is
marked unsure rather than deleted. Anything left over is circled red in Edit,
with an explanation and a one-click fix.

The server now sends which note each hammer-on or pull-off slurs from
(`id` / `legato_from`), so the screen never has to guess. Guessing was the
source of the "hammer-on from fret 12 to fret 3" reports.

Across the 62 test takes (1,191 notes), the code in production on Nov 1 had 8
spots of two notes sounding on one string. The new fingering avoids open
strings, so it starts with 21 problems, and after the automatic fixes 1 is
left: a chord whose least certain note is marked unsure.

## Recording

The recorder switches off the browser's voice-call processing (noise
suppression, automatic gain, echo cancellation), all of which damage music.
It captures raw samples and uploads a lossless 22.05 kHz WAV, about 2.6 MB a
minute, instead of 32–64 kbps Opus. It shows a live level meter with advice
("too quiet", "clipping"), lets you choose the microphone, and stops at the
5-minute limit.

The server returns `recording: {peak_db, snr_db, clipped_pct, advice}`.
Review then tells the player if the take was quiet, distorted or noisy, and
what to change next time.

## API fields

`POST /api/transcribe` still returns `{job_id, notes, duration}`. It now also
returns `engine`, which is `"tabify-analysis"`, or `"basic-pitch"` if it fell
back. Each note gains these fields:

```json
{
  "start": 0.685, "end": 1.126, "pitch_midi": 62, "pitch": "D4", "amplitude": 0.334,
  "confidence": 0.951,
  "techniques": ["pull_off"],
  "harmonic_fret": 12, "harmonic_string": 45,
  "tremolo_rate": 14.4,
  "vibrato_rate": 6.7, "vibrato_cents": 49
}
```

`harmonic_string` is the MIDI number of the open string. The last three
groups of fields appear only when they apply. Older frontends ignore all the
new fields.

The response also has `dynamics`, a list of detected hairpins:
`{"kind": "cresc" | "decresc", "start": <first note's start>, "end": <last note's start>}`.

## Cost on Render's free instance

These were measured with the process held to 0.1 CPU (10 ms on, 90 ms off) on
a 5-minute clip:

- **Time:** 106 s with plain basic-pitch → 152–175 s now. That is inside
  gunicorn's 300 s timeout, and `/api/health` kept answering in under a
  second throughout.
- **Peak memory:** 546 MB before, 497–541 MB now, so no increase. This needed
  three changes:
  - SwiftF0's ONNX memory arena is off, which saves 170 MB on long clips.
  - SwiftF0 runs before basic-pitch, so the two peaks never stack.
  - Inferred onsets are computed once, in float32, instead of twice in
    float64.

## Re-measuring

The evaluation scripts (synth, test-set builder, scorer) aren't part of the
app. If you want to tune thresholds on your own labelled recordings, the
scoring is `mir_eval.transcription.match_notes` with a 50 ms onset tolerance
and a 50-cent pitch tolerance, run on the output of `transcription.analyse()`.
