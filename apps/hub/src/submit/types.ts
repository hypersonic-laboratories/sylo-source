// The shapes the submission checks pass between them and to the audit step . Types only: nothing here runs.

/** One thing a check found. Never carries more than a short excerpt of a file (120 characters). */
export interface CheckFinding {
  /** The check that found it, e.g. `reach`, `secrets`, `limits`. */
  readonly check: string;
  /** The rule's short name, e.g. `network`, `a token or API key`. */
  readonly rule: string;
  readonly path: string;
  /** 1 is the first line; 0 when the finding is about the file or the bundle as a whole. */
  readonly line: number;
  /** At most 120 characters of the text matched, or empty when the finding names a secret (never copied). */
  readonly excerpt: string;
}

export const FINDING_EXCERPT_MAX = 120;

export type Verdict = "ok" | "needs_human";

/** What the audit settled on, as the report and the sensitivity table read it. `audit.ts` produces it (`AuditReport` adds the status and the cost). */
export interface AuditVerdict {
  /** The final call: `needs_human` when the checks' floor, an unreadable file, a size limit, an unreadable answer or the model says so. */
  readonly verdict: Verdict;
  /** The model's words, sanitised to plain text; empty when the model was not read. */
  readonly summary: string;
  readonly reaches: readonly string[];
  readonly concerns: readonly string[];
  /** The model that answered, or null when none was asked. */
  readonly model?: string | null;
}

/** Who submits: a GitHub account by its numeric id (a login can change hands). */
export interface Submitter {
  readonly github: number;
}

/** `owners.json` of an entry: who may publish new versions of it. */
export type OwnerRecord = readonly Submitter[];

export type Category = "keys" | "money" | "sends" | "acts-unknown" | "reads";
