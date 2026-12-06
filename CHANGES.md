# Changes — Dec 2026 (6): guitar accuracy on harder music, faster server, smaller uploads

### A. Guitar accuracy — tested on 1000 intermediate/advanced takes
Measured on 300 takes held back from tuning (details: `backend/TRANSCRIPTION.md`,
`TESTING.md`):

| | Before | Now |
|---|---|---|
| Missed notes | 9.0% | 7.1% |
| Takes with every note right | 25 / 300 | 47 / 300 |
| Note lengths written right | 86.7% | 93.3% |
| Hammer-ons / pull-offs found | 33% / 29% | 88% / 86% |
| Vibrato marked correctly (precision) | 63% | 89% |
| Harmonics found | 92% | 92% |
| Tremolo found / correct | 90% / 57% | 88% / 74% |

- Notes cut off or missed by the note model's decoder are recovered from its
  onset signal (fast runs, re-picked notes, melody over a ringing bass).
- Hammer-ons and pull-offs are found inside fast runs, and judged by a small
  fitted model of how the note started.
- Vibrato is no longer reported on ringing arpeggio and fingerstyle notes, and the
  wobble of a wide vibrato no longer shows up as extra notes.
- Tremolo: when you set a tempo, the app sends it, and repeated sixteenth notes are
  written as notes rather than tremolo; fast tremolo is measured at its real speed.
- Note lengths: a note you stop is measured to where you stopped it; a rebuild of
  the score (e.g. after a playability fix) no longer forgets which notes were
  stopped; a ringing low note in an arpeggio is part of the line, while a bass held
  until the next bass note is its own voice.

### B. Faster server start (approved items 1, 3 and 4)
- **Wake-up on page load**: the site pings the server as soon as it opens, so on
  Render's free plan it starts while you sign in rather than when you press record.
- **basic-pitch no longer installed**: the model and the parts of its code Tabify
  uses are now in `backend/bp_lite.py` and `backend/models/nmp.onnx` (Apache-2.0,
  credited). Same results bit for bit; start-up imports 2.5 s → 0.26 s locally
  (roughly ten times that on Render's free CPU); dependencies ~2.3 GB → ~0.5 GB, so
  builds are faster too. `librosa` and `mir_eval` are dropped from requirements.
- **Smaller uploads**: recordings are sent as lossless FLAC (a small encoder in
  `recorder.ts`) — typically a quarter to two-thirds of the WAV size, identical
  samples. WAV is kept in the rare case FLAC would be bigger.

### Files
Frontend: `src/api.js`, `src/main.tsx`, `src/app/App.tsx`, `src/app/lib/recorder.ts`,
`src/app/lib/rhythm.ts`, `src/app/lib/score.ts`, `ATTRIBUTIONS.md`.
Backend: `app.py`, `transcription.py`, `requirements.txt`, `TRANSCRIPTION.md`, new
`bp_lite.py`, new `models/nmp.onnx`, `models/basic-pitch.LICENSE`,
`models/basic-pitch.NOTICE`.

---

# Changes — Dec 2026 (5): engraved notation, guitar accuracy, "not ready yet"

### A. Standard notation and TAB, engraved properly
- All music symbols now come from **Bravura**, the reference music font of the
  SMuFL standard (used by Dorico; SIL Open Font License — see
  `frontend/src/app/lib/glyphs.LICENSE.txt`). Glyph outlines are built into the
  app as SVG paths, so nothing extra loads. Regenerate with
  `frontend/scripts/extract-glyphs.py`.
- Line weights follow Bravura's engraving defaults: thin staff lines, stems and
  ledger lines; noteheads, beams and barlines in proportion. Notes are no longer
  thick blobs.
- Engraving rules from published engraving practice: stems up below the middle
  line and down above it, with standard length (reaching the middle line from far
  ledger notes); beams grouped by the beat (4/4 eighths in half bars, 6/8 in
  dotted quarters) with limited slant; seconds in chords set on both sides of the
  stem; ties across bar lines instead of cutting notes at the bar; spacing that
  grows with note length and makes room for accidentals and dots; bar widths that
  follow how busy each bar is.
- Correct key signatures and accidentals: notes are spelled for the key (F♯ in D
  major, B♭ in F major), accidentals last to the end of the bar, naturals cancel
  them.
- Guitar is written an octave up with the "treble clef with 8 below", as in
  printed guitar music; bass uses the matching bass clef.
- Classical-guitar markings: circled string numbers (when you chose a string, or
  high on a low string), **harm. 12** with diamond noteheads for natural
  harmonics, a vibrato wiggle, slurs for hammer-ons and pull-offs, tremolo strokes
  on the stem. The tempo mark (♩ = 120) sits top left.
- TAB has its proper clef and time signature, rhythm stems and beams under the
  staff, harmonics as `<12>` with "Harm.", vibrato wiggles, H/P slurs and tremolo.

### B. Guitar accuracy (100-take test bench, see TESTING.md)
- Octave "ghost" notes basic-pitch adds above low notes are removed.
- Natural harmonics: no longer blocked by notes still ringing from before (they
  are usually let ring); notes with vibrato are never called harmonics.
- Hammer-ons/pull-offs: found when basic-pitch ended the earlier note too soon,
  as long as the pitch tracker still hears it ringing.
- Written note lengths: a note left to ring is written up to the next one, as a
  copyist would; a note you **damp** gets a rest after it. The server now tells
  the app which notes were damped (new `damped` field; older servers fall back
  on how long the note sounded). A bass note ringing under higher notes keeps its
  own length.

### C. Other instruments marked "not ready yet"
- Only guitar has been accuracy-tested, so every other instrument shows a **Not
  ready yet** badge. Choosing one explains why and offers "Use guitar", "Try it
  anyway" or "Cancel". The instrument menu says the same.

### Files
Frontend: `App.tsx`, `components/Notation.tsx`, `lib/editing.ts`, `lib/rhythm.ts`,
`lib/score.ts`, new `lib/engrave.ts`, `lib/glyphs.ts`, `lib/glyphs.LICENSE.txt`,
`scripts/extract-glyphs.py`, `ATTRIBUTIONS.md`.
Backend: `app.py` (sends `damped`), `transcription.py`.

---

# Changes — Nov 2026 (4): tempo & metronome, shift/overwrite editing, formats

### A. Tempo, time signature, count-in and metronome
- A new **Tempo** screen before recording: tempo (♩ = 40–208, with names like
  Andante, plus a **Tap** button) and time signature (4/4, 3/4, 2/4, 6/8). Both
  can be left on **Detect automatically**.
- **Count-in** of 1 or 2 bars, shown as a big 4-3-2-1 on screen, optionally as
  clicks. **Metronome** while playing: off, on screen, or on screen + click.
  "Try the tempo" plays it before you record.
- The Record screen shows a **1 2 3 4** box with the current beat in bold and the
  **time signature** in bold beside it, plus **Count-in on/off**, **Start/Stop
  metronome** and click on/off buttons, so you can change your mind there.
- With a chosen tempo the notation no longer guesses: the bars come from your
  tempo, and after a count-in beat 1 is known exactly. A steady delay from
  speakers or Bluetooth headphones is absorbed automatically.
- When the tempo is left on detect, a second opinion comes from the audio itself
  (the MIT-licensed `web-audio-beat-detector` library) and is used to settle
  ties. Time signature detection picks 3/4 or 4/4 from where the strong beats fall.
- **Does the click get into the transcription?** It can, if you use speakers. The
  server skips the count-in entirely, the clicks are high blips (1.6/2 kHz)
  outside most instruments' range, and any short high note that lands right on
  a click is removed. Headphones are still recommended (the app says so).
- **Time signatures everywhere:** notation, chord symbols, rests (whole-bar rests
  in any metre, dotted-quarter grouping in 6/8), playback and saved projects.
  A note is never written past its bar line.
- Tempo and time signature can be fixed after recording in Edit (time signature
  menu, ×2 / ÷2 tempo).

### B. Silence trimmed
- The server transcribes only the part of the take where something is playing
  (and nothing before the end of the count-in). Note times stay on the
  recording's clock. Empty bars before the music are dropped from the score.

### C. Editing
- **Shift / Overwrite switch** (also the M key). Shift: adding or lengthening a
  note pushes everything after it later; shortening or removing pulls it back.
  Overwrite: new and longer notes replace what they cover. Moved notes are put
  exactly on their new beat, and crescendos and chord picks move with them.
- **Hear edits:** every note you add or change plays (can be muted).
- **Compact panel:** sections fold open and shut (remembered); the bar you're
  working on is tinted on the score. Number keys 1–7 set the length. More
  lengths (dotted quarter, dotted half).
- "Stack on notes already there" adds chord notes without shifting anything.

### D. The 90% hang (WAV / MIDI)
- Cause: every time you went back and picked another output format (e.g. WAV
  or MIDI after Sheet), the whole take was uploaded and transcribed again. On
  the small Render server that often took minutes, with the bar parked at 90%.
- Now a take is transcribed **once**; changing the format reuses it (and keeps
  your edits). Long waits show the elapsed time and a Cancel button, and after
  6 minutes there's a clear message with **Try again** instead of an endless bar.
- **WAV now contains your edited music** (played by the same instrument sound as
  "Hear it"), not just the raw recording; the original recording is still an option.

### E. Notation preference, instruments, saved work
- Sign-up asks **"How do you read music?"** (standard notation or TAB); it's saved
  to the account, changeable on Profile, and asked once on the dashboard for
  older accounts. MIDI and WAV takes are edited in that notation.
- **Piano** gets a **Piano Score** (grand staff: treble + bass clef) instead of
  guitar TAB. **TAB is only offered for guitar, bass and ukulele** (not violin,
  voice, sax or drums).
- **Change the instrument** on the Record and Review-take screens without losing
  the recording.
- **Saved transcriptions can be edited** (Edit → Save changes) and downloaded
  in **any format**: PDF/PNG/SVG in any view, MIDI, and WAV.
- Saves now keep the exact beat grid (tempo, beat 1, time signature).

### Known limits
- Notes don't tie across bar lines yet: a note that would cross one is written
  up to the bar line (it still plays for its full length).
- Bass and ukulele TAB still use guitar tuning.
- No transcription can be guaranteed 100% right. Setting the tempo and
  using the count-in are the biggest accuracy wins.

---

# Changes — Nov 2026 (3): chord suggestions, feedback & contact, privacy and terms

### A. Chord suggestions above every bar
Like the chord symbols on MuseScore, Ultimate Guitar or Hooktheory, every bar
now shows a chord above the staff (and above the TAB) that fits both its notes
and the key of the piece.
- **Key** is detected with the standard Krumhansl–Kessler method (notes weighted
  by length, strong beats and the bass) and shown in the header, e.g.
  "♩ = 120 • C MAJOR".
- **Chords** come from the key's own chords (plus the borrowed V / V7 in minor).
  Seventh chords only appear when the seventh is really played. A short
  progression pass prefers moves real music makes (IV→V→I, ii→V…) and starting
  and ending on the tonic.
- A bar gets **two chords** when the harmony clearly changes halfway, e.g. the
  cadence "G C" at the end of a phrase.
- **Edit:** tap a chord to change it. The panel shows other chords that fit those
  notes, every chord in the key, "No chord here" and "Back to the suggestion".
  The idle panel has Off / C G Am / I V vi (chord names or Roman numerals) and a
  **Key** picker for when the detected key is wrong.
- Chord picks, the key and the display choice are **saved with the
  transcription** and survive note edits. Saved projects have their own
  No chords / C G Am / I V vi switch. PDF, PNG and SVG exports include the chords.
- Tested on I–IV–V–I, i–iv–V–i, I–V–vi–IV, flat keys, G7, melody-only and
  harmonized "Twinkle" (C F | F C | G C).

### B. Feedback & contact page
- Bug / Idea / Question / Other, a message (up to 5,000 characters), an opt-in
  "you can reply to me" (only then is the account email attached) and an opt-in
  browser/device description.
- Saved to a new write-only Firestore collection, `feedback`. **Republish
  `firestore.rules`** for it to work (see SETUP.md).
- Shows a contact email when `VITE_CONTACT_EMAIL` is set.

### C. Privacy Policy and Terms of Service
- Written from what the app actually does: Firebase accounts and saved work,
  recordings deleted after transcription (within an hour at most), Render
  hosting, Google Fonts, the remembered microphone, no analytics or ads,
  account deletion from Profile.
- Linked from a footer on the sign-in, dashboard and profile screens, and from
  "By creating an account you agree to…" on sign-up (those open in a new tab so
  the form isn't lost). Direct links: `/#/privacy`, `/#/terms`, `/#/feedback`.
- A template, not legal advice: have it reviewed before a public launch.

### Also
- Page layout has a little more room above each staff for the chord symbols.
- Stored chord settings are validated when loaded.

---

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
