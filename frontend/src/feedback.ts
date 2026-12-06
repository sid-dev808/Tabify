import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import type { User } from "firebase/auth";
import { db } from "./firebase";

/* Feedback goes to a top-level `feedback` collection that signed-in users can
   add to but nobody can read back through the app: the owner reads it in the
   Firebase console. firestore.rules enforces the exact shape written here. */

export const FEEDBACK_KINDS = ["bug", "idea", "question", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_MAX = 5000;
const SEND_TIMEOUT_MS = 15000;

export interface FeedbackInput {
  kind: FeedbackKind;
  message: string;
  /** May we email a reply? Only then is the account email attached. */
  replyOk: boolean;
  /** Which screen / browser, so bug reports are reproducible. */
  includeDevice: boolean;
}

export async function submitFeedback(user: User, input: FeedbackInput) {
  const message = input.message.trim().slice(0, FEEDBACK_MAX);
  if (!message) throw new Error("Write a message first.");
  // addDoc only settles once the server confirms, which never happens offline
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("couldn't reach the server. Check your connection and try again.")), SEND_TIMEOUT_MS);
  });
  const write = addDoc(collection(db, "feedback"), {
    uid: user.uid,
    kind: input.kind,
    message,
    replyTo: input.replyOk && user.email ? user.email : "",
    device: input.includeDevice ? navigator.userAgent.slice(0, 300) : "",
    createdAt: serverTimestamp(),
  });
  try { await Promise.race([write, timeout]); } finally { clearTimeout(timer); }
}
