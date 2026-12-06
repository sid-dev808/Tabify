import { useState, type ReactNode } from "react";
import type { User } from "firebase/auth";
import { Bug, HelpCircle, Lightbulb, Mail, MessageSquare } from "lucide-react";

import { Btn, NavBar, Notice, Screen, Spinner } from "../components/Shell";
import { SITE, closeInfoPage, hrefFor, type InfoPage } from "../site";
import { FEEDBACK_MAX, submitFeedback, type FeedbackKind } from "../../feedback";

/* Contact & feedback, Privacy Policy and Terms of Service.

   The policy describes what this codebase actually does: Firebase Auth and
   Firestore for accounts and saved work, the transcription server that holds
   uploaded audio for at most an hour, Google Fonts, and two small browser
   preferences. No analytics, ads or selling of data. If any of that changes,
   update the text here and SITE.policyUpdated. */

/** The links at the bottom of the dashboard, sign-in and profile screens. */
export function SiteFooter({ className = "", newTab = false }: { className?: string; newTab?: boolean }) {
  const link = "hover:text-[#9490a0] transition-colors";
  // On the sign-in form a new tab keeps what the user has typed.
  const tab = newTab ? { target: "_blank", rel: "noopener noreferrer" } : {};
  return (
    <footer className={`flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-[#5e5a70] py-5 ${className}`}>
      <a href={hrefFor("feedback")} className={link} {...tab}>Feedback &amp; contact</a>
      <span aria-hidden>·</span>
      <a href={hrefFor("privacy")} className={link} {...tab}>Privacy</a>
      <span aria-hidden>·</span>
      <a href={hrefFor("terms")} className={link} {...tab}>Terms</a>
    </footer>
  );
}

export default function InfoPageScreen({ page, user }: { page: InfoPage; user: User | null }) {
  const title = page === "privacy" ? "Privacy" : page === "terms" ? "Terms" : "Contact";
  return (
    <Screen>
      <NavBar onBack={closeInfoPage} title={title} />
      <main className="flex-1 w-full max-w-2xl mx-auto px-6 py-10">
        {page === "privacy" && <PrivacyPolicy />}
        {page === "terms" && <Terms />}
        {page === "feedback" && <FeedbackPage user={user} />}
      </main>
      <SiteFooter className="border-t border-white/5" />
    </Screen>
  );
}

/* ─── shared typography ─── */

function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <header className="mb-8">
      <h1 style={{ fontFamily: "Fraunces,serif" }} className="text-3xl text-[#f0ece4] font-light">{children}</h1>
      {sub && <p className="text-[#5e5a70] text-xs mt-2">{sub}</p>}
    </header>
  );
}

function H({ children }: { children: ReactNode }) {
  return <h2 className="text-[#f0ece4] text-base font-medium mt-8 mb-2">{children}</h2>;
}

function P({ children }: { children: ReactNode }) {
  return <p className="text-[#b4afc0] text-sm leading-relaxed mb-3">{children}</p>;
}

function List({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc pl-5 space-y-1.5 mb-3 text-[#b4afc0] text-sm leading-relaxed marker:text-[#5e5a70]">
      {items.map((it, i) => <li key={i}>{it}</li>)}
    </ul>
  );
}

const B = ({ children }: { children: ReactNode }) => <strong className="text-[#e6e1ea] font-medium">{children}</strong>;

function ContactLine() {
  return SITE.contactEmail ? (
    <>email <a className="text-[#f0c040] hover:underline" href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a> or use the <a className="text-[#f0c040] hover:underline" href={hrefFor("feedback")}>feedback form</a></>
  ) : (
    <>use the <a className="text-[#f0c040] hover:underline" href={hrefFor("feedback")}>feedback form</a></>
  );
}

/* ─── PRIVACY POLICY ─── */

function PrivacyPolicy() {
  return (
    <article>
      <Title sub={`Last updated ${SITE.policyUpdated}`}>Privacy Policy</Title>
      <P>
        {SITE.name} turns recordings of you playing into sheet music and tablature. This page explains what
        information that involves, where it goes, and the control you have over it. {SITE.name} is run
        by {SITE.operator}.
      </P>
      <P><B>The short version:</B> we keep only what's needed for your account and your saved transcriptions.
        Recordings are processed and then thrown away. There are no ads, no analytics trackers, and we
        don't sell or share your information for marketing.</P>

      <H>What we collect</H>
      <List items={[
        <><B>Account details.</B> Your email address, the display name you choose, and your password. Passwords are
          handled by Firebase Authentication (a Google service) and are never visible to us.</>,
        <><B>Your profile record.</B> Your user ID, email, display name, when the account was created and when you
          last signed in.</>,
        <><B>Recordings.</B> When you record or upload audio, it's sent to our transcription server so it can be
          turned into notes. It's stored there temporarily (see "How long we keep things") and is never added
          to your saved work.</>,
        <><B>Saved transcriptions.</B> When you save, we store the result: the notes and their timing, tempo,
          dynamics markings, chord choices and key, the instrument and format you picked, the name you gave it,
          and how long the recording was. The audio itself is not saved.</>,
        <><B>Feedback.</B> If you send feedback, we store your message, its category and your user ID — plus your
          email only if you ask for a reply, and your browser/device description only if you choose to include it.</>,
        <><B>Server logs.</B> Like almost every website, our hosting provider records basic request information
          (such as IP address, time and the page or endpoint requested) to run and protect the service.</>,
      ]} />

      <H>What stays on your device</H>
      <P>
        {SITE.name} remembers which microphone you chose in your browser's local storage, so you don't have to pick
        it again. Firebase also keeps you signed in using browser storage. Nothing here is used for tracking,
        and you can clear it at any time from your browser settings.
      </P>

      <H>How we use it</H>
      <List items={[
        "To create and secure your account and keep you signed in.",
        "To transcribe your recordings and show, play back and export the result.",
        "To save your transcriptions so you can open them again from any device.",
        "To answer feedback and fix the problems you report.",
        "To keep the service running, and to prevent abuse.",
      ]} />
      <P>We don't use your recordings or transcriptions to train machine-learning models, and we don't sell
        your information.</P>

      <H>Services we rely on</H>
      <P>These providers process data on our behalf, under their own privacy and security terms:</P>
      <List items={[
        <><B>Google Firebase</B> (Authentication and Cloud Firestore) — your account, profile, saved transcriptions
          and feedback.</>,
        <><B>Render</B> — hosts the website and the transcription server, which receives your recordings.</>,
        <><B>Google Fonts</B> — supplies the typefaces. Your browser requests them from Google's servers, which
          sees your IP address.</>,
      ]} />
      <P>We may also disclose information if the law requires it, or to protect the rights and safety of our
        users or the service.</P>

      <H>How long we keep things</H>
      <List items={[
        <>Recordings are deleted as soon as you save or discard the take, and in any case within about one hour
          of upload.</>,
        <>Your account and saved transcriptions are kept until you delete them. Deleting a transcription removes it
          right away.</>,
        <>Feedback is kept for as long as it's useful for improving {SITE.name}. Ask us and we'll delete yours.</>,
      ]} />

      <H>Your choices and rights</H>
      <List items={[
        <><B>Edit</B> your display name, email and password on your Profile page.</>,
        <><B>Delete your account</B> from the Profile page. This permanently removes your account, your profile
          record and every saved transcription.</>,
        <><B>Export</B> any transcription as a PDF or MIDI file from the app.</>,
        <><B>Ask us</B> to access, correct or delete any other information we hold about you (such as feedback).
          Depending on where you live, you may have further rights under laws like the GDPR or CCPA, and you can
          complain to your local data protection authority.</>,
      ]} />

      <H>Security</H>
      <P>Traffic to {SITE.name} is encrypted (HTTPS). Database rules allow each signed-in user to read and change
        only their own data. No system is perfectly secure, so please use a password you don't use elsewhere.</P>

      <H>Children</H>
      <P>{SITE.name} isn't directed at children under 13, and they shouldn't create an account (or under the
        minimum age that applies where they live). If you believe a child has given us personal information,
        contact us and we'll delete it.</P>

      <H>Changes</H>
      <P>If this policy changes, we'll update the date at the top. For significant changes we'll also let you
        know in the app.</P>

      <H>Contact</H>
      <P>Questions about privacy? <ContactLine />.</P>
    </article>
  );
}

/* ─── TERMS OF SERVICE ─── */

function Terms() {
  return (
    <article>
      <Title sub={`Last updated ${SITE.policyUpdated}`}>Terms of Service</Title>
      <P>
        These terms are an agreement between you and {SITE.operator} about your use of {SITE.name}. By creating an
        account or using the app, you agree to them and to the <a className="text-[#f0c040] hover:underline"
          href={hrefFor("privacy")}>Privacy Policy</a>. If you don't agree, please don't use {SITE.name}.
      </P>

      <H>Who can use {SITE.name}</H>
      <P>You must be at least 13 years old (or the minimum age required where you live). If you're under the
        age of majority, you need a parent or guardian's permission. You're responsible for keeping your
        password safe and for what happens under your account.</P>

      <H>Your recordings and music</H>
      <P>You keep all rights to what you record and the transcriptions you make. You give us only the limited
        permission needed to run the service: to receive, process, store and display your content for you.
        That permission ends when you delete the content or your account.</P>
      <P>Only upload recordings you have the right to use. Transcribing someone else's copyrighted song for
        personal practice is common, but sharing or selling that notation may require the copyright owner's
        permission — that's your responsibility.</P>

      <H>Acceptable use</H>
      <P>Please don't:</P>
      <List items={[
        "break the law or infringe anyone's rights using the service;",
        "try to access other people's accounts or data, or get around security or usage limits;",
        "overload, disrupt, scrape or reverse-engineer the service, or use automated tools to send it large volumes of audio;",
        "upload malware or content that is unlawful or abusive.",
      ]} />
      <P>We may suspend or close accounts that break these rules.</P>

      <H>Transcriptions are best-effort</H>
      <P>{SITE.name} uses automatic transcription. Notes, rhythms, tempo, techniques, tablature fingerings, key
        and chord suggestions are educated guesses and will sometimes be wrong. Always check the result
        before relying on it, for example in a performance, lesson or publication.</P>

      <H>The service</H>
      <P>{SITE.name} is provided free of charge, "as is" and "as available". We may change, pause or discontinue
        features at any time. We work to keep your saved transcriptions safe, but we can't guarantee the
        service will be uninterrupted or that data will never be lost — export anything important.</P>

      <H>Our content</H>
      <P>The {SITE.name} name, design and software belong to {SITE.operator} and its licensors. Open-source
        components are used under their own licences.</P>

      <H>Limitation of liability</H>
      <P>To the fullest extent the law allows, {SITE.operator} is not liable for any indirect, incidental,
        special or consequential damages, or for lost data, arising from your use of {SITE.name}. Because the
        service is free, our total liability for any claim is limited to US$50. Some places don't allow these
        limits, so they may not all apply to you; nothing here limits rights you have that can't be waived.</P>

      <H>Ending your use</H>
      <P>You can stop using {SITE.name} and delete your account at any time from your Profile page.</P>

      <H>Changes to these terms</H>
      <P>We may update these terms. We'll change the date at the top, and for significant changes we'll tell you
        in the app. Continuing to use {SITE.name} after a change means you accept the new terms.</P>

      {SITE.jurisdiction && (
        <>
          <H>Governing law</H>
          <P>These terms are governed by the laws of {SITE.jurisdiction}, except where the law where you live
            says otherwise.</P>
        </>
      )}

      <H>Contact</H>
      <P>Questions about these terms? <ContactLine />.</P>
    </article>
  );
}

/* ─── FEEDBACK & CONTACT ─── */

const KINDS: { id: FeedbackKind; label: string; icon: ReactNode; hint: string }[] = [
  { id: "bug", label: "Bug", icon: <Bug size={14} />, hint: "What did you do, what did you expect, and what happened instead?" },
  { id: "idea", label: "Idea", icon: <Lightbulb size={14} />, hint: "What would make Tabify better for you?" },
  { id: "question", label: "Question", icon: <HelpCircle size={14} />, hint: "Ask away — tick the box below if you'd like a reply." },
  { id: "other", label: "Other", icon: <MessageSquare size={14} />, hint: "Anything else on your mind." },
];

function FeedbackPage({ user }: { user: User | null }) {
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [message, setMessage] = useState("");
  const [replyOk, setReplyOk] = useState(false);
  const [includeDevice, setIncludeDevice] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const hint = KINDS.find(k => k.id === kind)!.hint;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      await submitFeedback(user, { kind, message, replyOk, includeDevice });
      setSent(true);
      setMessage("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(/permission|insufficient/i.test(msg)
        ? "Feedback couldn't be saved: the database rules haven't been updated yet. Please try again later" + (SITE.contactEmail ? ` or email ${SITE.contactEmail}.` : ".")
        : `Couldn't send that: ${msg}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Title>Feedback &amp; contact</Title>
      <P>Found a bug, got an idea, or a transcription that came out wrong? Tell us — every message is read.</P>

      {SITE.contactEmail && (
        <a href={`mailto:${SITE.contactEmail}`}
          className="flex items-center gap-3 rounded-2xl bg-[#0e0e14] border border-white/6 px-4 py-3 mb-6 hover:border-white/12 transition-colors">
          <Mail size={16} className="text-[#f0c040] shrink-0" />
          <span className="text-sm text-[#b4afc0]">Email us at <span className="text-[#f0ece4]">{SITE.contactEmail}</span></span>
        </a>
      )}

      {!user ? (
        <Notice kind="info">
          <a href="#" onClick={e => { e.preventDefault(); closeInfoPage(); }} className="underline">Sign in</a> to send
          feedback from here{SITE.contactEmail ? ", or email us using the address above" : ""}.
        </Notice>
      ) : sent ? (
        <div className="rounded-2xl bg-[#0e0e14] border border-white/6 p-6 text-center">
          <p style={{ fontFamily: "Fraunces,serif" }} className="text-xl text-[#f0ece4] mb-1">Thank you!</p>
          <p className="text-sm text-[#9490a0] mb-4">
            Your feedback was sent{replyOk ? " — we'll reply by email if there's anything to follow up on" : ""}.
          </p>
          <div className="flex justify-center gap-3">
            <Btn variant="secondary" onClick={() => setSent(false)}>Send more</Btn>
            <Btn variant="ghost" onClick={closeInfoPage}>Back to Tabify</Btn>
          </div>
        </div>
      ) : (
        <form onSubmit={send} className="rounded-2xl bg-[#0e0e14] border border-white/6 p-5 flex flex-col gap-4">
          <div role="radiogroup" aria-label="Type of feedback" className="grid grid-cols-4 gap-2">
            {KINDS.map(k => (
              <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} onClick={() => setKind(k.id)}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs transition-colors ${
                  kind === k.id ? "border-[#f0c040]/60 bg-[#f0c040]/10 text-[#f0ece4]" : "border-white/8 text-[#9490a0] hover:text-[#f0ece4]"}`}>
                {k.icon}{k.label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="sr-only">Message</span>
            <textarea value={message} onChange={e => setMessage(e.target.value.slice(0, FEEDBACK_MAX))}
              rows={7} placeholder={hint} aria-label="Message" required
              className="w-full bg-white/5 border border-white/8 rounded-xl px-4 py-3 text-sm text-[#f0ece4] placeholder:text-[#3c3850] outline-none focus:border-[#f0c040]/45 transition-colors resize-y" />
            <span className="block text-right text-[10px] text-[#5e5a70] mt-1">{message.length}/{FEEDBACK_MAX}</span>
          </label>
          <label className="flex items-start gap-2.5 text-xs text-[#9490a0]">
            <input type="checkbox" checked={replyOk} onChange={e => setReplyOk(e.target.checked)} className="mt-0.5 accent-[#f0c040]" />
            <span>You can reply to me at {user.email ? <span className="text-[#f0ece4]">{user.email}</span> : "my account email"}</span>
          </label>
          <label className="flex items-start gap-2.5 text-xs text-[#9490a0]">
            <input type="checkbox" checked={includeDevice} onChange={e => setIncludeDevice(e.target.checked)} className="mt-0.5 accent-[#f0c040]" />
            <span>Include my browser and device type (helps with bugs)</span>
          </label>
          {error && <Notice kind="error">{error}</Notice>}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[10px] text-[#5e5a70]">
              See the <a href={hrefFor("privacy")} className="underline hover:text-[#9490a0]">Privacy Policy</a> for how feedback is handled.
            </span>
            <Btn type="submit" variant="primary" disabled={busy || !message.trim()}>
              {busy ? <><Spinner />Sending…</> : "Send feedback"}
            </Btn>
          </div>
        </form>
      )}
    </div>
  );
}
