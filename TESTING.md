# Testing Tabify with real people

The point of these sessions is not to show off the app. It's to find the places
where it breaks, confuses, or disappoints — which only happens when someone who
didn't build it tries to use it.

**Run it first:** `./start_script.sh`, then open http://localhost:5173.

---

## Before anyone arrives (5 min)

- [ ] `./start_script.sh` gets to "Open http://localhost:5173" with no warnings
- [ ] You can sign up with a throwaway email, record 10 seconds, and see notation
- [ ] Have a backup audio file ready (a .wav or .m4a of someone playing) in case
      their instrument isn't to hand — the Record screen takes uploads too

---

## The golden rule

**Don't help them.** Every time you want to say "oh, you have to click that one" —
write it down instead. That sentence is the bug. If they're truly stuck for more
than a minute, note where, then help.

Ask them to think out loud. "What do you expect this to do?" is the best question
you have.

---

## Session script (~15 minutes each)

### 1. Cold open (2 min)
Hand them the laptop on the sign-in screen. Say only: *"This turns a recording of
you playing into sheet music. See what you can do with it."*

Watch for:
- Do they know what to do first?
- Does the signup form frustrate them (password rules, confirm field)?
- Do they understand what "instrument" is being asked for and why?

### 2. Their own playing (5 min)
Let them record something they actually know — 15-30 seconds, not a full song.

Watch for:
- Do they play near the mic, or across the room?
- Do they wait for the transcription, or think it froze? (it takes ~10-30s)
- **Their face when the notation appears.** This is the whole experiment.

### 3. The accuracy question (3 min)
Have them press **Hear it** and compare it to what they played.

Ask: *"On a scale of 1-10, how close is that to what you played?"*
Then: *"What's wrong with it?"* — get specifics: wrong notes, wrong rhythm, extra
notes, missing notes, wrong octave.

Record the number. It's the single most important metric you have.

### 3b. Techniques, unsure notes and dynamics (3 min) — guitarists only
Ask them to play a few hammer-ons and pull-offs, a note with vibrato, a
12th-fret harmonic, and some fast tremolo picking on one note.

Watch for:
- Did the marks show up (H/P slurs, wavy line, diamond, slashes)? Note which
  ones were missed and which appeared where they didn't play them.
- Do they understand the faded "unsure" notes without being told? Do they use
  **Check next**?
- Can they add a crescendo without help? (Select a note, press Crescendo, tap
  the end note.)

### 3c. Fingering and playback (2 min) — guitarists only
Open the TAB view in Edit.

Watch for:
- Would they play the notes where the TAB puts them? If not, can they find
  **Where to play it** and pick their own string?
- Do they understand the green "could be played on an open string" offer?
- Ask: does **Hear it** sound like their instrument?
- Can they add a missing note (**+ Add notes**, then click the staff)?

### 3d. Recording setup (1 min)
Before they record, watch for:
- Do they pick their best microphone if they have more than one?
- Does the level meter stay green? Do they react to "too quiet" or "clipping"?
- After transcribing, did Review say anything about the recording, and did it make sense to them?

### 3f. Tempo, count-in and metronome (3 min)
Ask them to record once with the tempo on **Detect**, then again with a tempo
they choose, a 1-bar count-in and the metronome on.
Watch for:
- Do they understand the Tempo screen? Do they use Tap or Try the tempo?
- Can they follow the 4-3-2-1 countdown and the bold beat in the 1 2 3 4 box?
- Did the second take come out with cleaner rhythm? Did clicks show up as notes (speakers vs headphones)?

### 3g. Shift vs overwrite (2 min)
Ask them to make one note longer, then add a note in the middle of a bar.
- Do they notice the Shift / Overwrite switch? Does what happened match what they expected?
- Do they like hearing each edited note?

### 3e. Chord suggestions (2 min)
Point at the chord symbols above the staff only if they don't notice them.
Watch for:
- Do the chords sound right to them when they play along? Which bars feel wrong?
- Do they find that tapping a chord lets them change it? Do they understand "Also fits these notes"?
- Is the key (shown next to the tempo) right? Do they try the Key picker or the I V vi numbers?

### 4. Getting it out (3 min)
Ask them to save it and get a copy they could send to a friend.

Watch for:
- Do they find the download? Do they understand PDF vs PNG vs SVG?
- Do they try TAB? Does the TAB make sense to them if they play guitar?
- Do they find their saved transcriptions again afterwards?

### 5. The closing questions (2 min)
1. *"Would you use this? For what?"*
2. *"What would have to be true for you to use it every week?"*
3. *"What did you expect it to do that it didn't?"*
4. *"If you could change one thing, what?"*

Question 2 is the one that tells you what to build next.

Then ask them to send one piece of feedback through **Feedback & contact** (bottom
of the dashboard) and check it arrives in Firestore → `feedback`.

---

## What to write down per session

Copy this block for each tester.

```
Tester:                    Instrument:              Plays for:  ___ years
Date:

Accuracy score (1-10):     ___
What was wrong:

Got stuck at (with timestamps if you can):
  -
  -

Things I had to explain:
  -

Exact quotes worth keeping:
  "
  "

Would use it for:
Would need before weekly use:
```

---

## Known rough edges (don't be surprised, do note reactions)

- **Rhythm is estimated, not perfect.** Tempo is detected from your onsets; a
  steady take detects far better than a rubato one. The score prints
  "(approx)" next to the tempo when it isn't confident.
- **Polyphony is hard.** Strummed chords come out messier than single notes.
  Basic-pitch is doing the heavy lifting and it has limits.
- **First transcription of a session is slow** — the model loads on first use.
- **Bar lines assume 4/4.** A waltz will look wrong. Worth noting how much
  testers care.
- **Sheet/TAB export is an image inside a PDF**, not engraved vector text, so
  zooming in far enough gets fuzzy.

---

## After 5 testers, look for

- The same confusion twice = a design bug, fix it before testing again
- Accuracy scores clustering below 6 = work on transcription, not UI
- Accuracy above 7 but nobody would use it weekly = the problem is the workflow,
  not the notes
- Anyone asking for a feature twice = that's your next build

Log the sessions somewhere durable and revisit before the next round of changes.

---

## Automatic guitar accuracy bench (Dec 2026)

100 synthetic guitar takes with known answers, run through the real server and
the app's own notation code. Families: 20 melodies, 15 with vibrato, 15 with
hammer-ons/pull-offs, 10 with natural harmonics, 8 with tremolo picking, 12 with
chords, 10 in 3/4, 6/8 and 2/4, 10 mixed. One take in five (and all mixed ones)
is degraded to sound like a laptop mic; one in seven has metronome clicks bleeding
in; rests were added so damped notes are tested too. A note counts as right when
its pitch is exact and it starts within 50 ms. The tempo and time signature are
set as a player would on the Tempo screen; "auto" rows test leaving them on detect.

| Measure | Before this round | Now |
|---|---|---|
| Notes found (recall) | 98.6% | 98.3% |
| Notes correct (precision) | 95.3% | 97.2% |
| Takes with every note right | — | 66 / 100 |
| Notes on the right beat | 98.5% | 96.8%* |
| Written length right | 88.3% | 91.5%* |
| Auto tempo (or ×2/÷2) | 99 | 98 / 100 |
| Auto time signature | 86 | 80 / 100* |
| Vibrato P / R | 92 / 94 | 89 / 98 |
| Hammer-on P / R | 0 / 0 | 70 / 87 |
| Pull-off P / R | 0 / 0 | 89 / 73 |
| Harmonic P / R | 76 / 45 | 94 / 92 |
| Tremolo P / R | 51 / 94 | 83 / 94 |

\* measured on the harder bench with rests; the old bench had none.

Known weak spots: very wide vibrato (a whole tone) can be split into separate
notes; slow tremolo is sometimes written as repeated notes; auto time signature
on short phrases (set it on the Tempo screen); a few faint low notes on noisy mics.
No automatic test can promise every note — have players check with **Hear it**.
Per-take results: `Claude outputs/guitar-bench-results.txt`.

---

## 1000-take bench: intermediate/advanced guitar (Dec 2026, round 6)

1000 synthetic takes, 8 bars each, in six styles (lead runs, fingerstyle,
arpeggios, chord melody, harmonics, tremolo), 70-160 bpm, 4/4 3/4 6/8 2/4,
55,279 notes, ~5¼ hours of audio; techniques mixed in (3,654 hammer-ons, 3,569
pull-offs, 2,260 harmonics, 1,650 vibrato, 1,470 tremolo). One take in five is
degraded to sound like a laptop mic. Takes 0-699 were used for tuning; **the
numbers below are the 300 takes never used for tuning** (takes 700-999), run
through the server's analysis and the app's own notation code with the tempo set
as a player would.

| | Round 5 code | Now |
|---|---|---|
| Notes found | 91.0% | 92.9% |
| Notes correct | 91.2% | 92.7% |
| Takes with every note right | 25 | 47 |
| Written length right | 86.7% | 93.3% |
| Vibrato P / R | 63 / 69 | 89 / 84 |
| Hammer-on P / R | 77 / 33 | 89 / 88 |
| Pull-off P / R | 73 / 29 | 90 / 86 |
| Harmonic P / R | 92 / 92 | 91 / 92 |
| Tremolo P / R | 57 / 90 | 74 / 88 |

The live server matched these numbers on a 40-take spot check (same notes; 92%
vs 94% lengths), at 0.76 s per 15-25 s take and 207 MB of memory. The earlier
100-take bench (simpler material) now reads: notes 98.7% found / 95.9% correct,
69/100 perfect, lengths 92.8%.

**These are not the targets yet.** Targets were ≤0.01% missed notes, ≥99% lengths,
≥97% harmonics, ≥95% hammer-ons/pull-offs and tremolo. What stands in the way:
an octave or twelfth played together with the note below it looks almost exactly
like that note's overtone to the note model; short notes under ringing chords in
dense fingerstyle are faint in its output; and some "length" differences are a
notation-style choice (e.g. whether an arpeggio's low note is a separate voice).
Published guitar transcription systems reach about 87-91% note F1 on real
recordings, so a 0.01% miss rate is not something any current method can promise.

Per-take results: `Claude outputs/guitar-bench-1000-heldout.txt`.
