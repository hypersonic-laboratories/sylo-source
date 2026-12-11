// The sensitivity table: the one place that says which reach needs a person's review before a version is listed.
// Pure. The signer recomputes it from the archive's bytes, so a bot that lands a sensitive version without review is refused there; keep this the single table.

import type { Reach } from "./reach.ts";
import type { AuditVerdict } from "./types.ts";

/** Why a version is sensitive: one stable code and the plain sentence the report prints for it. */
export interface Reason {
  readonly code: string;
  readonly says: string;
}

export interface Sensitivity {
  readonly sensitive: boolean;
  readonly reasons: readonly Reason[];
}

/** The rows. Each is `[code, sentence, does the reach match]`. A row removed here is a test that fails. */
const ROWS: readonly (readonly [string, string, (reach: Reach, audit: AuditVerdict | undefined) => boolean])[] = [
  ["host.files", "It can read and change files on the computer it runs on.", (reach) => reach.hostOps.includes("host.files")],
  [
    "host.fetch",
    "It can make requests from the computer it runs on, including to addresses only that computer reaches.",
    (reach) => reach.hostOps.includes("host.fetch"),
  ],
  ["host.exec", "It can run programs on the computer it runs on.", (reach) => reach.hostOps.includes("host.exec")],
  ["keys", "It asks for keys the person types in.", (reach) => reach.secrets.length > 0],
  ["vault", "It uses the person's saved logins and cards.", (reach) => reach.commands.some((each) => each.category === "keys")],
  ["money", "It can pay for things.", (reach) => reach.commands.some((each) => each.category === "money")],
  ["sends", "It can send messages or act toward other people.", (reach) => reach.commands.some((each) => each.category === "sends")],
  ["chat.post", "It can post into the person's chat on its own.", (reach) => reach.chatPost],
  [
    "unknown-command",
    "It uses a command this check does not know, so what it reaches is unknown.",
    (reach) => reach.commands.some((each) => each.category === "acts-unknown"),
  ],
  [
    "code",
    "Its code holds something the code check flags (hidden, disguised or undeclared network reach, or run-time code).",
    (reach) => reach.tripwires.length > 0,
  ],
  ["audit", "The automatic reader asked for a person to look.", (_reach, audit) => audit?.verdict === "needs_human"],
];

/** Every code the table can return, for tests and the report. */
export const SENSITIVITY_CODES: readonly string[] = ROWS.map(([code]) => code);

/**
 * Whether a version is sensitive, and every reason. A soul is sensitive only when the audit flags it (by rule): it has no reach of its own, so the
 * rows over its (empty) reach never fire. `audit` is absent only when no model read the version, and then only the reach decides: the caller must treat a
 * missing audit as not yet audited, never as a pass.
 */
export function sensitivityOf(reach: Reach, audit?: AuditVerdict): Sensitivity {
  const reasons = ROWS.filter(([, , matches]) => matches(reach, audit)).map(([code, says]): Reason => ({ code, says }));
  return { sensitive: reasons.length > 0, reasons };
}

/** Who may skip review on an unlisted sensitive version : Sylo itself and a short trusted list. */
export interface ReviewPolicy {
  readonly listed: boolean;
  /** The owner is Sylo or on the trusted list. */
  readonly trusted: boolean;
}

/**
 * Whether a person must approve the exact head before this lands: a sensitive version needs review when it is listed, and when it is unlisted unless its
 * owner is trusted (Sylo itself and a short trusted list; every other owner is reviewed).
 */
export function needsReview(sensitivity: Sensitivity, policy: ReviewPolicy): boolean {
  return sensitivity.sensitive && (policy.listed || !policy.trusted);
}
