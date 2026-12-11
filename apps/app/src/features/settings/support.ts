/**
 * Help & support's drafts and what becomes of them: Submit feedback and Report an issue. A draft lives
 * here, not in a screen, so it survives going back, a window resized across the web's breakpoint, or
 * the report opened again (drafts live in a store).
 *
 *   useSupport.getState().setFeedback({ email: 'yoon@…' })
 *   const errors = useSupport.getState().submitFeedback()   // null when it went (in this preview: kept here)
 *
 * Both go to the backend's POST /v1/feedback as an issue (src/core/feedback; backend API spec, rule 113), with
 * what the app is: Report an issue under its category, Submit feedback under `feedback-<topic>`, so the team
 * tells them apart. `sentFeedback` / `sentReport` are set only once the backend has taken it, so the thanks is
 * never said over a message that did not arrive; `sending` and `sendError` cover the time in between.
 * (EXPO_PUBLIC_SYLO_MOCK=1, dev only: nothing is sent, and the submission is kept here as the prototype did.)
 */
import { t } from "@lingui/core/macro";
import { Platform } from "react-native";
import { create } from "zustand";

import { MOCK } from "@/api";
import { type FeedbackSent, type IssueReport as IssueToSend, screenshotProblem } from "@/core/feedback/feedback";
import { imageBytes } from "@/core/feedback/use-feedback";
import { announce, haptic } from "@/design";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { CAN_CAPTURE, captureApp } from "./report-capture";

import type { FeedbackSubmission, FeedbackTopic, IssueCategory, IssueReport } from "./types";
import { VERSION } from "./words";

/** Getters, so a title reads the language when a screen draws it. */
export const TOPICS: readonly { id: FeedbackTopic; title: string }[] = [
  {
    id: "account",
    get title() {
      return t`Account and sign-in`;
    },
  },
  {
    id: "not-working",
    get title() {
      return t`Something’s not working`;
    },
  },
  {
    id: "safety",
    get title() {
      return t`Safety and privacy`;
    },
  },
  {
    id: "idea",
    get title() {
      return t`An idea`;
    },
  },
  {
    id: "other",
    get title() {
      return t`Something else`;
    },
  },
];

export const CATEGORIES: readonly { id: IssueCategory; title: string }[] = [
  {
    id: "chat",
    get title() {
      return t`Chat`;
    },
  },
  {
    id: "errands",
    get title() {
      return t`Errands`;
    },
  },
  {
    id: "today-things",
    get title() {
      return t`Tasks`;
    },
  },
  {
    id: "mepedia",
    get title() {
      return t`Mepedia`;
    },
  },
  {
    id: "vault",
    get title() {
      return t`Vault and payments`;
    },
  },
  {
    id: "connectors",
    get title() {
      return t`Connectors`;
    },
  },
  {
    id: "settings",
    get title() {
      return t`Settings`;
    },
  },
  {
    id: "other",
    get title() {
      return t`Something else`;
    },
  },
];

/** `captured`: Report an issue's own screenshot of the app (./report-capture.web.ts), at most one, its picture a blob URL this store lets go of. */
export type Attachment = { id: string; uri: string; name: string; kind: "image" | "video"; width?: number; height?: number; bytes?: number; captured?: true };

/** A fresh report's category, from where you were when you opened it ("/today" → Today and Things). */
export function categoryFor(route: string): IssueCategory {
  if (route.startsWith("/settings")) return "settings";
  if (route.startsWith("/chat")) return "chat";
  if (route.startsWith("/today") || route.startsWith("/things")) return "today-things";
  if (route.startsWith("/mepedia")) return "mepedia";
  return "other";
}

type FeedbackDraft = { name: string; email: string; topic: FeedbackTopic | null; text: string };
type ReportDraft = { text: string; category: IssueCategory; diagnostics: boolean; attachments: Attachment[] };

export type FeedbackErrors = Partial<Record<"email" | "topic" | "text", string>>;

const EMPTY_FEEDBACK: FeedbackDraft = { name: "", email: "", topic: null, text: "" };
// the diagnostics toggle is off until the backend takes logs (release.ts), so nothing claims to send them
const EMPTY_REPORT: ReportDraft = { text: "", category: "other", diagnostics: RELEASE.settings.reportDiagnostics, attachments: [] };

/** What a person would recognise as an email address (the server checks it for real). */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What's missing from feedback, said under each field (null: nothing). */
export function feedbackErrors(f: { email: string; topic: FeedbackTopic | null; text: string }): FeedbackErrors | null {
  const errors: FeedbackErrors = {};
  // the server takes no email, so the form asks for none outside the sample build
  if (MOCK && !EMAIL.test(f.email.trim()))
    errors.email = f.email.trim() ? t`That doesn’t look like an email address.` : t`Add your email, so we can answer you.`;
  if (!f.topic) errors.topic = t`Choose the closest topic.`;
  if (!f.text.trim()) errors.text = t`Say what happened, or what’s on your mind.`;
  return Object.keys(errors).length ? errors : null;
}

/** What a report without words says under its field. */
export const reportNeedsWords = (): string => t`Say what happened, so we can find it.`;

const platform = (): "ios" | "android" | "web" => (Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web");

type SupportStore = {
  feedback: FeedbackDraft;
  report: ReportDraft;
  /** The last submission of each, as it would have been sent (kept here: nothing is sent yet). */
  sentFeedback: FeedbackSubmission | null;
  sentReport: IssueReport | null;
  /** A submission is on its way to the server. */
  sending: boolean;
  /** Why the last one did not arrive, in words (null once a new one starts). */
  sendError: string | null;
  setFeedback: (patch: Partial<FeedbackDraft>) => void;
  setReport: (patch: Partial<ReportDraft>) => void;
  addAttachments: (files: Attachment[]) => void;
  removeAttachment: (id: string) => void;
  /** The report's own screenshot of the app is being drawn (./report-capture.web.ts). */
  capturing: boolean;
  /** Puts the report's own screenshot first, in place of the one before (null: none). */
  setShot: (shot: Attachment | null) => void;
  /** Validates; returns what's missing (said under each field), or null when it went. */
  submitFeedback: () => FeedbackErrors | null;
  /** Validates (it needs words); returns false when it can't go yet. `route`: where you were. */
  submitReport: (route: string) => boolean;
  /** After the thanks: a fresh form. */
  resetFeedback: () => void;
  resetReport: () => void;
};

export const useSupport = create<SupportStore>()((set, get) => ({
  feedback: EMPTY_FEEDBACK,
  report: EMPTY_REPORT,
  sentFeedback: null,
  sentReport: null,
  sending: false,
  sendError: null,
  setFeedback: (patch) => set({ feedback: { ...get().feedback, ...patch } }),
  setReport: (patch) => set({ report: { ...get().report, ...patch } }),
  addAttachments: (files) => set({ report: { ...get().report, attachments: [...get().report.attachments, ...files].slice(0, 4) } }),
  removeAttachment: (id) => {
    for (const a of get().report.attachments) if (a.id === id) letGo(a);
    set({ report: { ...get().report, attachments: get().report.attachments.filter((a) => a.id !== id) } });
  },
  capturing: false,
  setShot: (shot) => {
    const before = get().report.attachments;
    for (const a of before) if (a.captured && a.id !== shot?.id) letGo(a);
    const rest = before.filter((a) => !a.captured);
    set({ report: { ...get().report, attachments: shot ? [shot, ...rest].slice(0, 4) : rest } });
  },
  submitFeedback: () => {
    const f = get().feedback;
    const errors = feedbackErrors(f);
    if (errors) return errors;
    const sent: FeedbackSubmission = {
      name: f.name.trim(),
      email: f.email.trim(),
      topic: f.topic!,
      text: f.text.trim(),
      app: { version: VERSION, platform: platform() },
      at: Date.now(),
    };
    if (MOCK) {
      set({ sentFeedback: sent });
      return null;
    }
    if (get().sending) return null;
    // the contract has no name or email field: what they wrote it for (an answer) goes with the words
    const who = [sent.name, sent.email && `<${sent.email}>`].filter(Boolean).join(" ");
    deliver(
      "feedback",
      async () => ({ text: who ? `${sent.text}\n\n- ${who}` : sent.text, category: `feedback-${sent.topic}` }),
      () => set({ sentFeedback: sent }),
    );
    return null;
  },
  submitReport: (route) => {
    const r = get().report;
    if (!r.text.trim()) return false;
    const sent: IssueReport = {
      text: r.text.trim(),
      category: r.category,
      attachments: r.attachments.map((a) => ({ name: a.name, kind: a.kind, bytes: a.bytes })),
      diagnostics: r.diagnostics,
      route,
      app: { version: VERSION, platform: platform() },
      at: Date.now(),
    };
    if (MOCK) {
      set({ sentReport: sent });
      return true;
    }
    if (get().sending) return true;
    const shots = r.attachments;
    deliver(
      "report",
      async () => {
        // the backend takes one screenshot with a report, a PNG or a JPEG: anything else is said, never dropped unseen
        if (shots.length > 1 || shots.some((a) => a.kind !== "image")) return oneScreenshot();
        const shot = shots[0];
        const screenshot = shot ? await imageBytes(shot.uri) : undefined;
        const problem = screenshot ? screenshotProblem(screenshot) : undefined;
        if (problem) return problem === "too_big" ? screenshotTooBig() : screenshotNotImage();
        return { text: sent.text, category: sent.category, ...(screenshot ? { screenshot } : null) };
      },
      () => set({ sentReport: sent }),
    );
    return true;
  },
  resetFeedback: () => set({ feedback: EMPTY_FEEDBACK, sentFeedback: null, sendError: null }),
  resetReport: () => {
    for (const a of get().report.attachments) letGo(a);
    set({ report: EMPTY_REPORT, sentReport: null, sendError: null });
  },
}));

/** A screenshot the report drew itself holds its picture in memory (a blob URL) until it is let go. */
function letGo(a: Attachment) {
  if (a.captured && Platform.OS === "web" && a.uri.startsWith("blob:")) URL.revokeObjectURL(a.uri);
}

/**
 * Report an issue's screenshot of the app as it is now (the web and the desktop window), in place of the one before. `background`: the
 * canvas colour, under anything see-through. Where it can't be taken (a phone), or the page can't be drawn, the report keeps what it had.
 */
export async function takeShot(background: string): Promise<void> {
  if (!CAN_CAPTURE || useSupport.getState().capturing) return;
  useSupport.setState({ capturing: true });
  const shot = await captureApp(background);
  useSupport.setState({ capturing: false });
  if (shot) useSupport.getState().setShot(shot);
}

/** What a report says when its attachments can't all go. */
export const oneScreenshot = (): string => t`A report takes one screenshot for now. Remove the others.`;
export const screenshotTooBig = (): string => t`That screenshot is too large to send. Pick a smaller one.`;
export const screenshotNotImage = (): string => t`That screenshot can’t be sent. Pick a PNG or JPEG picture.`;
const offline = (): string => t`Can’t reach Sylo. Check your connection and try again.`;
const failed = (): string => t`That didn’t send. Try again in a moment.`;
const limited = (): string => t`You’ve sent a lot of reports today. Try again tomorrow.`;

/**
 * Send one submission as an issue, through the session's report sender; `arrived` runs only once the backend has taken it. `issue` makes
 * what goes, or says in words why it can't.
 */
function deliver(kind: "feedback" | "report", issue: () => Promise<IssueToSend | string>, arrived: () => void) {
  useSupport.setState({ sending: true, sendError: null });
  const send = async (): Promise<FeedbackSent | string> => {
    const sender = useSession.getState().feedback;
    if (!sender) return { ok: false, reason: "failed" };
    const made = await issue().catch(() => screenshotNotImage());
    return typeof made === "string" ? made : sender.reportIssue(made);
  };
  void send().then((outcome) => {
    if (typeof outcome !== "string" && outcome.ok) {
      useSupport.setState({ sending: false });
      arrived();
      // it may land seconds after Submit, where the button was: the arrival is felt and said
      haptic("success");
      announce(kind === "feedback" ? t`Your feedback was sent.` : t`Your report was sent.`);
      return;
    }
    const msg = typeof outcome === "string" ? outcome : outcome.reason === "network" ? offline() : outcome.reason === "limited" ? limited() : failed();
    useSupport.setState({ sending: false, sendError: msg });
    haptic("error");
    // a report shows it in the form field (live region); feedback in an alert line
    announce(msg, { assertive: true, shownIn: kind === "feedback" ? "alert" : "live-region" });
  });
}
