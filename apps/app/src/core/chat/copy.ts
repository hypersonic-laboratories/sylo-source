// What the thread says about your Sylo and the connection, in the person's words. Nothing here names a tool, a command or a code.
import { t } from "@lingui/core/macro";
import type { PresenceFrame } from "@sylo/protocol/client/frames";
import { unnamedSylo } from "../../i18n/words.ts";
import { setupLine } from "../auth/setup-words.ts";
import type { ConnectionStatus } from "./connection.ts";
import type { ApprovalAnswer, ApprovalReceipt, Notice } from "./store.ts";

/** The line under your Sylo's name: what it's doing, when that's worth saying. */
export function presenceLine(presence: PresenceFrame | undefined, isOpen: boolean): string | undefined {
  if (!isOpen) {
    return t`Away`;
  }
  switch (presence?.state) {
    case undefined:
    case "idle":
      return presence?.label;
    case "thinking":
      return presence.label ?? t`Thinking`;
    case "working":
      return presence.label ?? t`Working on it`;
    case "making":
      return presence.label ?? t`Making something`;
    case "needs-you":
      return presence.label ?? t`Needs you`;
    case "sleeping":
      return t`Asleep`;
  }
}

/** A banner about the connection, or none when all is well (or about to be). */
export function statusLine(status: ConnectionStatus, isOpen: boolean, isOutdated: boolean): string | undefined {
  const sylo = unnamedSylo();
  if (isOutdated) {
    return t`Update the app to keep texting ${sylo}.`;
  }
  if (isOpen) {
    return undefined;
  }
  switch (status.kind) {
    case "connecting":
      return status.attempt > 2 ? t`Reaching ${sylo}...` : undefined;
    case "retrying":
      return status.attempt > 1 ? t`Can't reach ${sylo} right now. Trying again.` : undefined;
    case "no_credentials":
      return setupLine(status.reason);
    case "wrong_protocol":
      return t`That address isn't ${sylo}'s.`;
    case "stopped":
      return undefined;
  }
}

export function noticeLine(notice: Notice): string {
  switch (notice.kind) {
    case "not_sent":
      return notice.problem === "too_long" ? t`That message is too long to send. Try splitting it.` : t`That message couldn't be sent.`;
    case "stop_not_sent":
      return t`Not connected, so nothing was stopped.`;
    case "steered_as_message":
      return t`That had already finished, so it went as a new message.`;
    case "host_not_sent":
      return notice.action === "pause" ? t`Not connected, so your Mac wasn't paused.` : t`Not connected, so your Mac wasn't removed.`;
    case "approval_not_signed":
      return t`This device can't approve that one.`;
  }
}

/** What an approval card says under its buttons about this device's answer, if anything. Codes stay out of it. */
export function approvalAnswerLine(answer: ApprovalAnswer): string | undefined {
  switch (answer.kind) {
    case "none":
      return undefined;
    case "sending":
      if (answer.confirming === true) {
        return t`Confirming it's you…`;
      }
      return answer.decision === "approve" ? t`Approving…` : t`Saying no…`;
    case "refused":
      return answer.code === "expired" || answer.code === "not_yet_valid"
        ? t`That didn't go through: check this device's clock, then approve again.`
        : t`That didn't go through. Approve again in a moment.`;
    case "unconfirmed":
      switch (answer.reason) {
        case "cancelled":
          return t`Not confirmed, so nothing was done.`;
        case "unavailable":
          return t`Set up Face ID, a fingerprint or a passcode on this device to approve here.`;
        case "keys_moving":
          return t`This device is still setting up its keys for approvals. Try again in a moment.`;
        case "not_signed":
          return noticeLine({ kind: "approval_not_signed" });
      }
  }
}

function approvedLine(outcome: ApprovalReceipt["outcome"]): string {
  switch (outcome) {
    case undefined:
      return t`Approved. On it.`;
    case "done":
      return t`Approved and done.`;
    case "failed":
      return t`Approved, but it didn't work.`;
    case "interrupted":
      return t`Approved; it may not have gone through.`;
  }
}

/** One line about what became of an approval card. */
export function approvalReceiptLine(receipt: ApprovalReceipt): string {
  switch (receipt.state) {
    case "approved":
      return approvedLine(receipt.outcome);
    case "declined":
      return t`You said no. Nothing was done.`;
    case "expired":
      return t`That waited too long, so nothing was done.`;
    case "closed":
      return t`No longer needed.`;
  }
}
