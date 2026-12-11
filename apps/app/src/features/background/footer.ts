/**
 * What a task's footer holds: the pure of it, so it is tested without a screen. The footer itself (features/background/TaskBody.tsx
 * `TaskFooter`) is the sheet's pinned foot, under the scrolling steps.
 */

import { t } from "@lingui/core/macro";
import type { Task } from "./task";

/** What the buttons under a task do; one that is absent is not drawn. */
export type TaskActs = {
  readonly stop?: () => void;
  /** Puts its chat on screen with the composer aimed at it (a waiting task: the way to answer). */
  readonly reply?: () => void;
  readonly open?: () => void;
  /** Opens the task's live browser, taking control (a task waiting on the person's hand in a browser: the way to answer). */
  readonly takeover?: () => void;
};

/** One button of the footer: what it says, how loud it is, whether it is mid-press, and the id a test finds it by. */
export type FooterAct = {
  readonly key: "takeover" | "reply" | "open" | "stop";
  readonly label: string;
  readonly variant: "ink" | "secondary";
  readonly dimmed: boolean;
  readonly testID: string;
};

/**
 * What the footer holds for a task, in order (pure, so it is tested without a screen): a task at work (or waiting on an answer) offers the
 * reply, and a Stop beside it; one that is over offers its chat. A task waiting on the person's hand in a browser (`task.hand`) offers
 * "Take control" in the reply's place, since its answer is in the browser, not the chat. An act the host cannot do (no `acts.stop`) is not offered.
 */
export function footerActs(task: Task, acts: TaskActs): { readonly acts: readonly FooterAct[]; readonly note: string | null } {
  const list: FooterAct[] = [];
  const takeover = task.live && task.hand === true && acts.takeover !== undefined;
  if (takeover) {
    list.push({ key: "takeover", label: t`Take control`, variant: "ink", dimmed: false, testID: "task-takeover" });
  } else if (task.live && acts.reply) {
    const answer = task.question !== undefined;
    list.push({
      key: "reply",
      label: answer ? t`Answer in chat` : t`Reply in chat`,
      variant: "ink",
      dimmed: false,
      testID: answer ? "task-answer" : "task-reply",
    });
  }
  if (!task.live && acts.open && task.chat?.listed) {
    list.push({ key: "open", label: t`Open chat`, variant: "ink", dimmed: false, testID: "task-open" });
  }
  if (task.live && acts.stop) {
    const asked = task.stop === "asked";
    list.push({ key: "stop", label: asked ? t`Stopping…` : t`Stop`, variant: "secondary", dimmed: asked, testID: "task-stop" });
  }
  const note =
    task.stop === "unsent"
      ? t`Not stopped: this device is offline. Try again once it’s connected.`
      : task.stop === "unconfirmed"
        ? t`Your Sylo hasn’t confirmed the stop yet. You can press Stop again.`
        : null;
  return { acts: list, note };
}

/** Whether the task has a footer at all: the host reserves its room (and draws it) only then. */
export function hasFooter(task: Task, acts: TaskActs): boolean {
  const f = footerActs(task, acts);
  return f.acts.length > 0 || f.note !== null;
}
