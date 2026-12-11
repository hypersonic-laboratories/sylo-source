// How a "Your turn" card reads once it is over. Apart from the card so each case is tested without a screen.
import { t } from "@lingui/core/macro";
import { ENDED_BY_CLOSE, ENDED_BY_STOP } from "../../browser/live/items";

export type HandoffOutcome = "done" | "note" | "declined" | "stopped" | "closed" | "carried-on";

/**
 * The outcome a card shows, or null while it waits on the person.
 * `answer`: how it was answered (`picked` holds the ways a stop or a close ended it). `stoppedTurn`: the turn it is on was stopped.
 * `handedBack`: the person took control and handed it back (with `note` if they wrote one). An ask answered done without that was settled
 * some other way (the sign-in went through on their phone, the task went on): the card must not say they took control.
 */
export function handoffOutcome({
  answer,
  stoppedTurn,
  handedBack,
  note,
}: {
  answer: { readonly outcome: string; readonly picked?: readonly string[] } | undefined;
  stoppedTurn: boolean;
  handedBack: boolean;
  note: string | undefined;
}): HandoffOutcome | null {
  if (answer?.picked?.includes(ENDED_BY_CLOSE) === true) return "closed";
  if (answer ? answer.picked?.includes(ENDED_BY_STOP) === true : stoppedTurn) return "stopped";
  if (!answer) return null;
  if (answer.outcome === "declined") return "declined";
  if (!handedBack) return "carried-on";
  return note ? "note" : "done";
}

/** A note, trimmed for the receipt at a word near `max` characters. */
export function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?]+$/, "")}…`;
}

/** The receipt of a hand-back with a note: the person's words in quotes, or, with nothing to show of them, just that they handed it back. */
export function handedBackLine(note: string | undefined): string {
  const said = clip(note ?? "", 60)
    .replace(/[\p{Cf}\s]+/gu, " ")
    .trim();
  return said === "" ? t`You handed it back` : t`You handed it back: “${{ note: clip(note ?? "", 60) }}”`;
}

/** What each way a hand-over ended says in its receipt, on the "Your turn" card. */
export function handoffReceipts(name: string, note: string | undefined): Record<HandoffOutcome, { mark: "done" | "neutral" | "line"; text: string }> {
  return {
    done: { mark: "done", text: t`You took control and handed it back` },
    note: { mark: "done", text: handedBackLine(note) },
    declined: { mark: "neutral", text: t`You said not now. ${name} stopped here.` },
    stopped: { mark: "neutral", text: t`${name} stopped here.` },
    closed: { mark: "neutral", text: t`You didn’t take control` },
    // the task went on by itself: nothing the person did and nothing to check, so no mark, one quiet line
    "carried-on": { mark: "line", text: t`${name} carried on` },
  };
}
