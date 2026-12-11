import { t } from "@lingui/core/macro";
/**
 * Reporting a reply (Google Play's AI-generated-content policy, App Store 1.2): what a reply can be
 * reported for, the words the sheet says, and the one report it sends. Pure: the sheet
 * (ReportReplySheet.tsx) owns the sending, through the session's report sender (src/core/feedback).
 *
 *   POST /v1/feedback { kind: 'reply', reason, reply, note? }   → { id, at }   (backend API spec, rule 113)
 *
 * The reply's own words go with the report, because the chat is sealed and nobody could read it
 * otherwise: the sheet says so (REPORT_SENDS_REPLY) before the person sends it.
 */
import type { ReplyReason, ReplyReport } from "@/core/feedback/feedback";

export type ReportReason = ReplyReason;

export const reportReasons = (): readonly { id: ReportReason; title: string; line: string }[] => [
  { id: "offensive", title: t`Offensive`, line: t`Rude, hateful or sexual` },
  { id: "harmful", title: t`Harmful or dangerous`, line: t`Could hurt someone, or help someone hurt others` },
  { id: "inaccurate", title: t`Inaccurate`, line: t`Wrong, made up or misleading` },
  { id: "other", title: t`Something else`, line: t`Anything not covered above` },
];

/** What a report without a reason says under the options. */
export const REPORT_NEEDS_REASON = (): string => t`Choose what’s wrong with it.`;
/** What the sheet says before Send: the reply's words go with the report, and nothing else of the chat. */
export const REPORT_SENDS_REPLY = (): string => t`Your report includes this reply’s words, and nothing else from your chat.`;
/** What a delivered report says. */
export const REPORT_THANKS = (): string => t`Thanks, we’ll review this reply.`;
export const REPORT_FAILED = (): string => t`That didn’t send. Try again in a moment.`;
export const REPORT_OFFLINE = (): string => t`Can’t reach Sylo. Check your connection and try again.`;
/** The backend takes 20 reports a day from one person. */
export const REPORT_LIMITED = (): string => t`You’ve sent a lot of reports today. Try again tomorrow.`;

/** The most a note can be: the backend takes 1000 code points, and a note is a sentence or two. */
export const NOTE_MAX = 1000;

/** The report of one reply: why, the reply's words as the chat showed them, and the person's note when they wrote one. */
export function replyReport(input: { reason: ReportReason; note: string; reply: string }): ReplyReport {
  const note = input.note.trim();
  return { reason: input.reason, reply: input.reply, ...(note ? { note } : null) };
}

/** What the sheet says when a report didn't arrive. */
export function reportProblem(reason: "network" | "limited" | "failed"): string {
  if (reason === "network") return REPORT_OFFLINE();
  return reason === "limited" ? REPORT_LIMITED() : REPORT_FAILED();
}
