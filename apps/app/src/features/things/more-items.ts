/**
 * What a task's "..." offers (TaskMenu.tsx), the same menu on every row. Pure, so what each kind of task is offered is tested without a screen.
 *
 *   a to-do      Rename (Reset name), Mark done / Mark not done
 *   a reminder   Cancel reminder
 *   a task Sylo is on     Reply to it, Open chat, Stop
 *   a task that ended     Open chat
 *
 * A task with nothing of its own to offer (an ended task whose chat isn't in your list) is offered "Open", so a row's "..." always opens something.
 */

import { t } from "@lingui/core/macro";
import type { ThingAct, TodoActs } from "./shape";
import { notByHand } from "./starter-targets";
import type { Thing } from "./types";

export type MoreKey = "rename" | "reset" | "tick" | "reply" | "chat" | "stop" | "cancel" | "open";

export type MoreItem = { readonly key: MoreKey; readonly label: string; readonly run: () => void };

export type MoreInput = {
  readonly thing: Thing;
  /** The row's own press: the task's page. */
  readonly open: () => void;
  /** The task's own chat put on screen, if it can be. */
  readonly chat?: ThingAct | null;
  /** What the task's page offers (Reply, Stop). */
  readonly acts?: readonly ThingAct[];
  /** What can be done with a to-do; absent where this build has none. */
  readonly todo?: TodoActs | null;
  /** Asks for a new name (the menu's own dialog). */
  readonly rename: () => void;
  /** Closes the menu after a press that does its work at once. */
  readonly close: () => void;
};

export function moreItems({ thing, open, chat = null, acts = [], todo = null, rename, close }: MoreInput): MoreItem[] {
  const items: MoreItem[] = [];
  if (thing.todo && todo) {
    const done = thing.state === "done";
    if (todo.canRename()) {
      items.push({ key: "rename", label: t`Rename`, run: rename });
      if (thing.todo.renamed === true) items.push({ key: "reset", label: t`Reset name`, run: () => (todo.rename(thing, undefined), close()) });
    }
    // the Emergency Kit is done by saved words alone: no hand marks it
    if (!notByHand(thing)) items.push({ key: "tick", label: done ? t`Mark not done` : t`Mark done`, run: () => (todo.tick(thing, !done), close()) });
  } else {
    const live = acts.filter((act) => !act.busy);
    const reply = live.find((act) => act.id === "reply");
    const stop = live.find((act) => act.id === "stop");
    const cancel = live.find((act) => act.id === "cancel");
    if (reply) items.push({ key: "reply", label: reply.label, run: () => (reply.run(), close()) });
    if (chat) items.push({ key: "chat", label: chat.label, run: () => (chat.run(), close()) });
    if (stop) items.push({ key: "stop", label: stop.label, run: () => (stop.run(), close()) });
    if (cancel) items.push({ key: "cancel", label: cancel.label, run: () => (cancel.run(), close()) });
  }
  return items.length > 0 ? items : [{ key: "open", label: t`Open`, run: () => (open(), close()) }];
}
