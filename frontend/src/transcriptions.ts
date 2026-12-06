import { sanitizeHarmony, type HarmonySettings } from "./app/lib/harmony";
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  updateDoc,
  orderBy,
  query,
  serverTimestamp,
  addDoc,
  writeBatch,
} from "firebase/firestore";
import { db } from "./firebase";

/* Transcriptions live at users/{uid}/transcriptions/{id}.

   Nesting them under the user (rather than one flat collection filtered by a
   uid field) means: the security rules are a one-liner, listing a user's work
   needs no composite index, and deleting an account is a single subtree walk. */

/** The transcribed notes, stored compactly (s=start, e=end, m=midi) so a saved
    project can be re-rendered later. Optional extras: c=confidence, a=amplitude,
    t=technique letters (N harmonic, H hammer-on, P pull-off, V vibrato, T tremolo),
    hf=harmonic fret. Projects saved before these existed still load. */
export interface StoredNote {
  s: number;
  e: number;
  m: number;
  c?: number;
  a?: number;
  t?: string;
  hf?: number;
  /** String chosen in the editor for TAB (0 = high e). */
  st?: number;
  /** Hammer-on / pull-off: index in this list of the note it slurs from. */
  lf?: number;
}

/** A crescendo (<) or decrescendo (>) between two times in seconds. */
export interface StoredHairpin {
  k: "<" | ">";
  s: number;
  e: number;
  /** 1 when the server detected it rather than the user drawing it. */
  d?: 1;
}

export interface TranscriptionInput {
  name: string;
  instrument: string;
  instrumentName: string;
  format: string;
  formatName: string;
  durationSeconds: number;
  color: string;
  notes: StoredNote[];
  /** Detected tempo, so a reopened project shows the same bar lines. */
  bpm: number;
  hairpins?: StoredHairpin[];
  /** Chord-symbol settings and the user's chord picks. */
  harmony?: HarmonySettings;
  /** The beat grid, so a reopened project has exactly the same bars: tempo
      (quarter notes per minute), where beat 1 falls, the time signature, and
      whether the player chose the tempo. */
  grid?: StoredGrid;
}

export interface StoredGrid { bpm: number; offset: number; meter: string; fixed?: boolean }

/** Check a stored grid before trusting it. */
export function sanitizeGrid(raw: unknown): StoredGrid | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const g = raw as Record<string, unknown>;
  const ok = typeof g.bpm === "number" && g.bpm >= 20 && g.bpm <= 400
    && typeof g.offset === "number" && Number.isFinite(g.offset) && g.offset >= -60 && g.offset <= 600
    && typeof g.meter === "string" && /^(2|3|4|6)\/(4|8)$/.test(g.meter);
  if (!ok) return undefined;
  return { bpm: g.bpm as number, offset: g.offset as number, meter: g.meter as string, ...(g.fixed === true ? { fixed: true } : {}) };
}

export interface TranscriptionRecord extends TranscriptionInput {
  id: string;
  noteCount: number;
  createdAtMs: number;
}

// Firestore documents cap out at 1 MB; this keeps even a long take far under.
const MAX_STORED_NOTES = 2000;

function transcriptionsRef(uid: string) {
  return collection(db, "users", uid, "transcriptions");
}

function compactNotes(list: StoredNote[]) {
  // Firestore rejects undefined values, so optional keys are only written when set.
  return list.slice(0, MAX_STORED_NOTES).map(n => {
    const out: StoredNote = { s: Number(n.s.toFixed(3)), e: Number(n.e.toFixed(3)), m: Math.round(n.m) };
    if (typeof n.c === "number") out.c = Number(n.c.toFixed(2));
    if (typeof n.a === "number") out.a = Number(n.a.toFixed(2));
    if (n.t) out.t = n.t;
    if (n.hf) out.hf = n.hf;
    if (typeof n.st === "number") out.st = n.st;
    if (typeof n.lf === "number") out.lf = n.lf;
    return out;
  });
}

const compactHairpins = (list: StoredHairpin[] | undefined) => (list ?? []).map(h => ({
  k: h.k, s: Number(h.s.toFixed(3)), e: Number(h.e.toFixed(3)), ...(h.d ? { d: 1 as const } : {}),
}));

export async function saveTranscription(uid: string, input: TranscriptionInput) {
  const { grid, harmony, ...rest } = input;
  const cleanGrid = sanitizeGrid(grid);
  return addDoc(transcriptionsRef(uid), {
    ...rest,
    notes: compactNotes(input.notes),
    hairpins: compactHairpins(input.hairpins),
    ...(harmony ? { harmony: sanitizeHarmony(harmony) } : {}),
    ...(cleanGrid ? { grid: cleanGrid } : {}),
    noteCount: input.notes.length,
    createdAtMs: Date.now(),
    createdAt: serverTimestamp(),
  });
}

/** Save edits to a transcription that was already in the library. */
export async function updateTranscription(uid: string, id: string,
  changes: Pick<TranscriptionInput, "notes" | "bpm" | "hairpins" | "harmony" | "grid">) {
  const cleanGrid = sanitizeGrid(changes.grid);
  const cleanHarmony = changes.harmony ? sanitizeHarmony(changes.harmony) : undefined;
  await updateDoc(doc(db, "users", uid, "transcriptions", id), {
    notes: compactNotes(changes.notes),
    noteCount: changes.notes.length,
    bpm: changes.bpm,
    hairpins: compactHairpins(changes.hairpins),
    ...(cleanHarmony ? { harmony: cleanHarmony } : {}),
    ...(cleanGrid ? { grid: cleanGrid } : {}),
    updatedAtMs: Date.now(),
  });
}

function toRecord(id: string, data: Record<string, unknown>): TranscriptionRecord {
  return {
    id,
    name: (data.name as string) ?? "Untitled",
    instrument: (data.instrument as string) ?? "",
    instrumentName: (data.instrumentName as string) ?? "Unknown",
    format: (data.format as string) ?? "",
    formatName: (data.formatName as string) ?? "",
    durationSeconds: (data.durationSeconds as number) ?? 0,
    color: (data.color as string) ?? "#4a6fa5",
    notes: (data.notes as StoredNote[]) ?? [],
    noteCount: (data.noteCount as number) ?? ((data.notes as StoredNote[]) ?? []).length,
    createdAtMs: (data.createdAtMs as number) ?? 0,
    bpm: (data.bpm as number) ?? 120,
    hairpins: (data.hairpins as StoredHairpin[]) ?? [],
    ...(sanitizeHarmony(data.harmony) ? { harmony: sanitizeHarmony(data.harmony) } : {}),
    ...(sanitizeGrid(data.grid) ? { grid: sanitizeGrid(data.grid) } : {}),
  };
}

export async function renameTranscription(uid: string, id: string, name: string) {
  await updateDoc(doc(db, "users", uid, "transcriptions", id), { name: name.trim() || "Untitled" });
}

/** Live list of the user's saved transcriptions; returns an unsubscribe fn. */
export function subscribeToTranscriptions(
  uid: string,
  onChange: (records: TranscriptionRecord[]) => void,
  onError?: (error: Error) => void
) {
  const q = query(transcriptionsRef(uid), orderBy("createdAtMs", "desc"));
  return onSnapshot(
    q,
    snapshot => onChange(snapshot.docs.map(d => toRecord(d.id, d.data()))),
    error => onError?.(error)
  );
}

export async function getUserTranscriptions(uid: string): Promise<TranscriptionRecord[]> {
  const snapshot = await getDocs(query(transcriptionsRef(uid), orderBy("createdAtMs", "desc")));
  return snapshot.docs.map(d => toRecord(d.id, d.data()));
}

export async function deleteTranscription(uid: string, id: string) {
  await deleteDoc(doc(db, "users", uid, "transcriptions", id));
}

/** Wipe every transcription plus the profile doc — used when deleting an
    account, and run while the user is still authenticated so rules allow it. */
export async function deleteAllUserData(uid: string) {
  const snapshot = await getDocs(transcriptionsRef(uid));
  const docs = snapshot.docs;

  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db);
    docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  await deleteDoc(doc(db, "users", uid));
}
