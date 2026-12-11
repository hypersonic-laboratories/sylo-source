/**
 * The reminders joined to whichever source the Tasks list has (the runs and routines of a signed-in build, or the sample build's samples, with
 * the to-dos among them): each reminder is added as a thing (./reminders.ts) with one act, Cancel reminder. A build with no list is returned as
 * it came. Pure.
 */

import { t } from "@lingui/core/macro";
import type { ListedReminder } from "@sylo/protocol/client/reminders";
import { cancelReminder, isReminder, reminderThings } from "./reminders";
import type { ThingAct, ThingsSource } from "./shape";
import type { Thing } from "./types";

export type ReminderDoes = {
  /** Cancels the reminder. */
  readonly cancel: (id: string) => void;
  /** Whether a cancel sent now would reach your Sylo (the connection is open and takes reminders). */
  readonly canCancel: boolean;
};

/** The act on a reminder's page and in its "...": one tap, no question (nothing is lost but a line the person can ask their Sylo for again). */
export function cancelAct(thing: Thing, does: ReminderDoes): ThingAct {
  return {
    id: "cancel",
    label: cancelReminder(),
    hint: t`Takes it off your list. It won’t go off.`,
    final: true,
    quiet: true,
    run: () => does.cancel(thing.id),
  };
}

export function withReminders(
  base: ThingsSource,
  list: readonly ListedReminder[] | null,
  gone: ReadonlySet<string>,
  now: number,
  home: string | undefined,
  does: ReminderDoes,
): ThingsSource {
  if (list === null || list.length === 0) return base;
  const reminders = reminderThings(list, gone, now, home);
  if (reminders.length === 0) return base;
  return {
    ...base,
    things: [...base.things, ...reminders],
    // a reminder has no run to stop, no chat and nothing to answer: its one act is Cancel reminder, while a cancel can be sent
    acts: (thing) => (isReminder(thing) ? (does.canCancel ? [cancelAct(thing, does)] : []) : base.acts(thing)),
    openChat: (thing) => (isReminder(thing) ? null : base.openChat(thing)),
    answer: (thing) => (isReminder(thing) ? null : base.answer(thing)),
    said: (thing) => (isReminder(thing) ? null : base.said(thing)),
  };
}
