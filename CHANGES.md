# Changes — Nov 2026 (2): harmonics, recording quality, playable transcriptions

### A. Far more real harmonics are found
Harmonics are now judged by a small trained model instead of fixed
thresholds. It also measures how long a note really rings, because the
transcriber was cutting harmonics short. Measured on recordings each model
never saw: **74–87% of real harmonics found, up from 43–52%**, with 87–100% of
harmonic marks correct, and **none** marked in 445 notes of music with no
harmonics.

### B. Recording captures much more of the instrument
- The browser's voice-call filters are off: noise suppression (it fades
  sustained notes), automatic gain (it flattens crescendos) and echo
  cancellation.
- Takes upload as **lossless WAV** at the server's own sample rate (about
  2.6 MB a minute) instead of heavily compressed audio. Older browsers fall
  back to the highest-quality compression available.
- A **live level meter** says "too quiet", "good" or "clipping" while you play.
- **Choose your microphone** (an external or USB mic beats a laptop's). The
  choice is remembered.
- Recording stops on its own at the 5-minute limit, instead of failing on
  upload.
- After transcribing, **Review says if the take was quiet, distorted or
  noisy**, and what to change next time.

### C. Transcriptions are checked against what a player can physically do
- Hammer-ons and pull-offs now come with the note they slur from, straight
  from the server. That fixes "hammer-on from fret 12 to fret 3" and slurs
  across strings.
- Two notes on one string at once: the first is shortened automatically.
- Impossible chords (more than a 5-fret stretch, or more than 4 fingers): the
  least certain note is marked unsure.
- Notes outside the instrument's range are moved by an octave when the audio
  agrees; otherwise they're marked unsure.
- Anything still impossible is **circled red in Edit**, with a plain
  explanation and a one-click fix ("Play G3 on the D string", "It was picked —
  remove the hammer-on", "Shorten E4"…). A banner counts them, with **Check
  next**.

---

# Changes — Nov 2026: playable TAB, instrument playback, editing

### A. TAB picks the easiest place to play each note
The whole piece is fingered at once, choosing low frets, small hand shifts,
chords within a four-fret stretch, and hammer-ons / pull-offs on the same
string as the note they slur from. E3 now comes out as D-string fret 2, not
A-string fret 7.

### B. Open strings are offered, not forced
A note is only put on an open string when it can't be fretted (or the
alternative is a big stretch). Where an open string would work, the editor
says so: **Use open string** or **Keep fret N** per note, a **Check next**
banner, and **Use open strings for all**.

### C. Choose where each note is played
Select a note and **Where to play it** lists every string and fret that plays
it. Your choice is kept, saved with the project, and ↑ / ↓ then move the note
along that string. **Back to the easiest position** undoes it.

### D. Add notes, and change their length and timing
- **+ Add notes** (or the **A** key), then click the staff. On sheet music the
  height sets the pitch; on TAB you click the string. New notes can be
  sixteenth to whole notes.
- **+ Add a note after** repeats the selected note right after it.
- **Length** buttons (sixteenth to whole) and **← Earlier / Later →** (also
  the ← / → keys) work on any note.

### E. "Hear it" sounds like the instrument
Guitar, bass and ukulele use a plucked-string model (Karplus-Strong), tuned to
within 1 cent. Piano uses decaying partials; violin, sax and voice use shaped,
sustained tones; drums use kick, snare and hat sounds. Techniques are heard
too: vibrato, tremolo re-picks, a hammer-on or pull-off with no pick attack,
and bell-like harmonics. MIDI downloads are tagged with the instrument, so
they open as a guitar (or piano…) elsewhere.

### F. Crescendos land exactly on the notes you pick
A hairpin now covers exactly the notes from the first one you tapped to the
last, and is drawn from notehead to notehead. Select it to see which notes it
covers (they're tinted) and move either end one note at a time with ◀ ▶.

### G. Crescendos and decrescendos are detected
The server marks runs of 4 or more notes that steadily get louder or softer.
These are shown as "detected" in Edit and can be adjusted or removed like any
other hairpin. On the test recordings they were right 92–100% of the time,
with 85% of real hairpins found.

### H. Detection changes
| | Before | Now |
|---|---|---|
| Unsure-note threshold | 85% | **92%**. Notes above it were right 95–99% of the time. |
| Pull-offs found | 67–70% | **82–96%** |
| Vibrato found | 64–86% | **83–100%** |
| Harmonic false alarms | some | **none on the test set**, by requiring 0.5 s of ringing |

### I. Navigation
The Tabify logo in the top-left is a home button on every screen; it asks
first if leaving would lose an unsaved take. **Back** sits in the middle of the
bar.

---

# Changes — Oct 2026: accurate notes, confidence, techniques, dynamics

### A. Fewer wrong notes

On a labelled guitar test set, the share of notes on the page that are
actually right went from **57–59% to 89–93%**. F1 went from **70% to 86–93%**
(browser-quality and clean audio). basic-pitch now runs with stricter
thresholds. A second, lenient pass recovers quiet chord tones, and the
**SwiftF0** pitch tracker (MIT, a 120 KB ONNX model) fills in notes basic-pitch
missed. Method and numbers: `backend/TRANSCRIPTION.md`.

### B. Every note has a confidence

Notes the server is unsure of (below 0.85, which are right only about half
the time) are drawn faded in Review and Edit. The editor has **Check next**
and **Remove all unsure** buttons, and an **It's right** button per note.
Exports never show the fading.

### C. Techniques in the editor: harmonics, hammer-ons, pull-offs, vibrato, tremolo

Select a note and toggle any of these, either with the buttons or the keys
**N H P V T**. Hammer-ons and pull-offs are mutually exclusive. They are drawn
as follows:

| Technique | Sheet music | TAB |
|---|---|---|
| Harmonic | Diamond notehead | `<12>` at the touched fret, on the right string |
| Hammer-on / pull-off | Slur marked H / P | Arc marked h / p; both notes are kept on one string |
| Vibrato | Wavy line | Wavy line |
| Tremolo | Three slashes through the stem | Three slashes |

Playback plays each technique: a pitch LFO for vibrato, re-picked pulses for
tremolo, no pick attack on hammer-ons and pull-offs, and a pure tone for
harmonics.

### D. They are also detected automatically

The server marks tremolo picking, hammer-ons, pull-offs, vibrato and natural
harmonics. Tremolo picking that used to come out as a pile of separate notes
now becomes one note with tremolo slashes. The detectors are cautious: a mark
is right 86–100% of the time, but some techniques go unmarked, especially on
noisy recordings. You can add any missed ones in Edit.

### E. Crescendo and decrescendo

In Edit, select the note where the change starts, press **Crescendo** or
**Decrescendo** (or the `<` / `>` keys), then tap the note where it ends.
Hairpins are drawn under the staff in both sheet music and TAB. Tap a hairpin
to flip or remove it. They also change playback volume and MIDI velocities.

### F. Smaller fixes found along the way

- MIDI downloads are now built from the score as you edited it. Before, a
  fresh take downloaded the server's unedited MIDI.
- TAB never puts two notes of a chord on the same string.
- Low notes on the last line of sheet music are no longer cut off at the
  bottom.
- Saved projects store techniques, confidence and hairpins. Older saves still
  open.

---

# Changes — Sept 2026

Ten changes, chosen by walking the app as a first-time user and asking where it
would lose someone. Ordered by how much they matter.

---

### 1. Rhythm is real now

**Was:** notes were spaced evenly across the staff, twelve per line, regardless of
when they were played. Bar lines sat at four fixed pixel positions and meant
nothing. A quarter note and a sixteenth looked identical unless the duration
happened to cross a threshold.

**Now:** a tempo is estimated from the onsets, notes are quantized to a sixteenth
grid, grouped into 4/4 measures, and given real note values — whole through
sixteenth, dotted included. Bar lines fall on actual bar lines. Notes played at
the same instant now stack as a chord instead of being smeared across the page.

This is the difference between a picture of sheet music and sheet music.

*Detail worth knowing:* tempo detection has a genuine ambiguity — eighths at 72 BPM
and quarters at 144 BPM are the same music written two ways, and the app may pick
either. What it will **not** do is pick 108, which fits the same onsets but makes
every note syncopated; a metrical-weight term rules that out.

### 2. Rests

An empty bar used to be an empty bar. Now silence is written: whole, half, dotted
and quarter rests, placed where nothing sounds, with whole-bar rests centred the
way a copyist would centre them.

### 3. The last line stops where the music stops

A five-bar piece used to draw eight bars, three of them empty with numbers over
them. Now a partial final system ends at the last bar with a double bar line.

### 4. PDF and PNG export

**Was:** sheet music and TAB downloaded as `.svg` — a format most people can't
open, print, or send to a teacher.

**Now:** PDF is the default, with PNG and SVG alongside. The PDF is US Letter,
paginates at staff boundaries (never mid-stave), and is built without adding a
single dependency — the image is embedded losslessly using the browser's own
compression. Verified against a real PDF parser, pixel-for-pixel.

### 5. Upload an audio file

**Was:** you could only record live, through the browser mic.

**Now:** the Record screen also takes a file — wav, mp3, m4a, ogg, flac, up to
32 MB. This is the single biggest unblock for testing: you can run the same
passage through twenty times while tuning things, and someone without an
instrument in the room can still try the app.

### 6. "Hear it"

Playback of the transcription through Web Audio, with the notes lighting up as
they sound, on the review, edit and saved-project screens.

A tester can judge accuracy in three seconds by ear. Reading the notation to check
it takes a minute and most people can't do it at all. This is the feature that
makes the accuracy question in `TESTING.md` answerable.

### 7. Better errors before the model runs

The backend now decodes one second of the upload before handing it to basic-pitch.
An unreadable file returns *"Couldn't read that audio file. Try converting it to
WAV or M4A"* instead of a stack trace. Silent files and clips over five minutes are
refused up front with the reason, rather than tying up the single worker and timing
out.

### 8. `start_script.sh`

One command starts both servers, creates the virtualenv if it's missing, waits for
the backend's health check before declaring it ready (the model takes ~30s to
load), warns if `.env.local` looks unfilled, and shuts everything down together on
Ctrl-C. `--backend`, `--frontend`, `--install` for the other cases.

### 9. Saved transcriptions got useful

Rename in place by clicking the title. Cards show the note count and detected
tempo. The tempo is stored with the transcription, so reopening it months later
lays out exactly as it did the day it was made.

### 10. Keyboard editing

Arrow keys move a selected note by a semitone, shift-arrow by an octave, delete
removes it, escape deselects. Editing a score one mouse click at a time is
miserable.

---

## Considered and deliberately not done

These are the next candidates. Listed with what they'd cost, so they can be picked
off deliberately rather than drifted into.

| Change | Why it's not done yet |
| --- | --- |
| **Engraved vector PDF** (real glyphs, selectable text) instead of an embedded image | Needs a music font (Bravura) and a text-layout pass in the PDF writer. Current output prints fine; it only matters if someone zooms in hard. |
| **Beaming eighth notes** together under one bar | Purely visual, moderately fiddly. Individual flags are correct, just less pretty. |
| **Time signatures other than 4/4** | Needs metre detection, which is a harder problem than tempo detection. A waltz currently comes out wrong. Worth doing if testers play in 3. |
| **Key signature detection** | Everything is spelled with sharps today. A key estimate would let it spell flats correctly. Self-contained, maybe half a day. |
| **Count-in / metronome before recording** | Would measurably improve tempo detection, because people play steadier to a click. Cheap to build. Strong candidate. |
| **Share a transcription by link** | Needs a public read path in the Firestore rules and a share token. Real product decision, not just code. |
| **Re-transcribe with different settings** without re-recording | The backend already keeps the audio for an hour; this is mostly UI. |

**My pick for next:** the count-in. It's a couple of hours, it makes the rhythm
engine visibly better, and it costs the user nothing.
