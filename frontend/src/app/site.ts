/* Who runs Tabify and how to reach them. These come from the build environment
   (frontend/.env.local locally, the Render dashboard in production) so no
   personal address is ever hard-coded in the source. Each one is optional: the
   pages read sensibly without them. */

const env = import.meta.env;
const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const SITE = {
  name: "Tabify",
  /** Public contact address shown on the Contact, Privacy and Terms pages. */
  contactEmail: clean(env.VITE_CONTACT_EMAIL),
  /** The person or organisation that runs the app, e.g. "Jane Doe". */
  operator: clean(env.VITE_OPERATOR_NAME) || "the Tabify team",
  /** Whose laws govern the Terms, e.g. "the State of California, USA". */
  jurisdiction: clean(env.VITE_LEGAL_JURISDICTION),
  /** Shown at the top of the Privacy Policy and Terms. Update when either changes. */
  policyUpdated: "November 15, 2026",
};

export type InfoPage = "privacy" | "terms" | "feedback";

/** The info pages live at #/privacy, #/terms and #/feedback so they open from a
    link (or a new tab) whether or not anyone is signed in. */
export function pageFromHash(hash: string): InfoPage | null {
  const m = /^#\/(privacy|terms|feedback|contact)\/?$/.exec(hash);
  if (!m) return null;
  return m[1] === "contact" ? "feedback" : (m[1] as InfoPage);
}

export const hrefFor = (page: InfoPage) => `#/${page}`;

/** Leave an info page: back to wherever the user was, or the app's start. */
export function closeInfoPage() {
  window.location.hash = "";
  if (window.location.hash === "" || window.location.hash === "#") {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}
