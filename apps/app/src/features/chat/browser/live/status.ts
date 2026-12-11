// relative: the app's tests run this without the bundler's `@/` paths
import { t } from "@lingui/core/macro";
import { heldElsewhereWord, holderOfHold } from "../../../../core/browser/holder";
import { type WaitFacts, waitingForBrowser, waitingForRoom } from "../../../../core/browser/tasks";
import { plainLine } from "../../../../fx/markdown";
import type { AssistantItem } from "../../store";

/**
 * What the full view's header says while a real task is open, from the task's own state: a follow-up, or a second task on the same browser,
 * is never "Completed" because the chat's turn that began it is over (an ended task has no live view: its record stands in its place).
 */
export function openStatus(turn: AssistantItem | undefined, asked: boolean): string {
  // the person holds it, as your Sylo says, and the run names the screen: this one says it is theirs here, another says so (core/browser/holder.ts)
  if (turn?.browser?.control && !turn.browser.closedAt) return holderOfHold(turn.browser.control) === "other" ? heldElsewhereWord() : t`You have control`;
  if (asked) return t`Waiting for you`;
  // waiting, and not in line for a browser: it waits on the person (a question, an approval), as its card says "Needs you"
  if (turn?.browser?.runState === "waiting") return turn.browser.queued === true ? t`Waiting` : t`Waiting for you`;
  return t`Working`;
}

/**
 * Whether the task waits in line for a browser, so its view is turned down until it has one. Only the task's own explicit signal says so: the wait
 * for a browser its updates carry (`waitingForBrowser`, which its chat row holds as `queued`, or the run book's run for a screen whose chat row is not
 * there after a reload). A task that waits on the person (a question, an approval, a hand-over) is never queued, whether or not they were asked on
 * this screen, and a task they hold waits for them.
 */
export function waitsForBrowser(turn: AssistantItem | undefined, asked: boolean, going: WaitFacts | undefined): boolean {
  if (asked) return false;
  if (turn !== undefined) return turn.browser?.runState === "waiting" && turn.browser.queued === true && !turn.browser.control;
  return waitingForBrowser(going) || waitingForRoom(going);
}

/**
 * Whether the task waits on the person: waiting, and not in line for a browser (their answer, their approval, a hand-over, the browser in their
 * hands). Its stage says "{name} needs you" instead of a spinner for a browser that is not coming.
 */
export function waitsForPerson(turn: AssistantItem | undefined, asked: boolean, going: WaitFacts | undefined): boolean {
  if (turn !== undefined) {
    const b = turn.browser;
    return (asked || b?.runState === "waiting") && b?.queued !== true && !b?.control && !b?.closedAt;
  }
  return asked || (going !== undefined && going.state === "waiting" && !waitingForBrowser(going) && !waitingForRoom(going));
}

/**
 * What a task that waits on the person needs of them, in a sentence the stage can put under "{name} needs you": the hand-over's own reason ("united.com needs you to
 * sign in."), a sign-in's purpose, the question it asked, or the label the task carries while it waits. None when it says nothing more than that it waits.
 */
export function needsWhat(
  asks: { readonly handoff?: object | undefined; readonly signin?: object | undefined },
  going: (WaitFacts & { readonly question?: string | undefined }) | undefined,
): string | undefined {
  const reason = asks.handoff && "reason" in asks.handoff && typeof asks.handoff.reason === "string" ? asks.handoff.reason.trim() : undefined;
  if (reason) return reason;
  const purpose = asks.signin && "purpose" in asks.signin && typeof asks.signin.purpose === "string" ? asks.signin.purpose.trim() : undefined;
  if (purpose) return t`Sign in to ${purpose}.`;
  // the question the task asked, in the words it asked it (a task that waits at a question has it here, never only "needs you")
  const question = going?.question === undefined ? "" : plainLine(going.question).trim();
  if (question) return question;
  const label = going?.label?.trim();
  return label ? label : undefined;
}
