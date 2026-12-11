import { t } from "@lingui/core/macro";
/**
 * Reporting a person (App Store guideline 1.2, Google Play's user-content policy; people spec, rules 5 to 7): what a person can be reported for,
 * the words the sheet says, and the one report it sends. Pure: the sheet (ReportPersonSheet.tsx) sends it through the session's report sender
 * (src/core/feedback).
 *
 *   POST /v1/feedback { kind: 'person', target: 'person', reason, account, note? }   → { id, at }   (backend API spec, rule 179)
 *
 * No evidence goes in this version (the member is reserved, rule 5), so the sheet asks no okay for it (rule 6) and says that nothing from the
 * person's chats goes. The reported person is never told. The day's 20 reports are shared with every other report (rule 7). The same in lab
 * and in the default mode.
 */
import type { PersonReason, PersonReport } from "@/core/feedback/feedback";

export const personReasons = (): readonly { id: PersonReason; title: string; line: string }[] => [
  { id: "spam", title: t`Spam`, line: t`Unwanted ads, links or the same message again and again` },
  { id: "harassment", title: t`Harassment or bullying`, line: t`Insults, pressure or contact you don’t want` },
  { id: "hate", title: t`Hate`, line: t`Attacks people for who they are` },
  { id: "sexual", title: t`Sexual content`, line: t`Nudity or sexual messages` },
  { id: "violence", title: t`Violence or threats`, line: t`Threatens or encourages harm` },
  { id: "self_harm", title: t`Self-harm`, line: t`Suicide, self-injury or eating disorders` },
  { id: "impersonation", title: t`Pretending to be someone`, line: t`Posing as you, someone you know or someone well known` },
  { id: "other", title: t`Something else`, line: t`Anything not covered above` },
];

/** The most a note can be: the backend takes 1000 code points, and a note is a sentence or two. */
export const PERSON_NOTE_MAX = 1000;

/** The report of one person: their account, why, and the reporter's note when they wrote one. Always about the person (`target` `person`). */
export function personReport(input: { account: string; reason: PersonReason; note: string }): PersonReport {
  const note = input.note.trim();
  return { account: input.account, target: "person", reason: input.reason, ...(note ? { note } : null) };
}

export const REPORT_PERSON_WORDS = {
  title: (): string => t`Report this person`,
  /** What the sheet says before Send: what goes, and that they aren't told. */
  sends: (): string => t`Your report includes their account and what you choose here, and nothing from your chats. They’re not told you reported them.`,
  reasons: (): string => t`Why are you reporting them?`,
  needsReason: (): string => t`Choose why you’re reporting them.`,
  note: (): string => t`Add a note (optional)`,
  send: (): string => t`Send report`,
  sendHint: (): string => t`Sends this report to the people who review reports`,
  cancel: (): string => t`Cancel`,
  done: (): string => t`Done`,
  thanks: (): string => t`Thanks, we’ll review your report.`,
  thanksLine: (): string => t`Thank you for helping keep Sylo safe.`,
  failed: (): string => t`That didn’t send. Try again in a moment.`,
  offline: (): string => t`Can’t reach Sylo. Check your connection and try again.`,
  /** The backend takes 20 reports a day from one person, of every kind. */
  limited: (): string => t`You’ve sent a lot of reports today. Try again tomorrow.`,
};

/** What the sheet says when a report didn't arrive. */
export function reportPersonProblem(reason: "network" | "limited" | "failed"): string {
  if (reason === "network") return REPORT_PERSON_WORDS.offline();
  return reason === "limited" ? REPORT_PERSON_WORDS.limited() : REPORT_PERSON_WORDS.failed();
}
