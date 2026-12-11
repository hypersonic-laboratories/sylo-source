/**
 * The person's own number of tasks at once (the client protocol's rule 1000, the commands spec's rule 82), as Settings' Advanced section reads and sets it: kept
 * on the account by your Sylo and read live there, the same on every plan and every kind of server. Ten until the person picks another. From the chat in a signed-in
 * build; the sample story keeps its own.
 *
 *   const tasks = useTasksAtOnceControl();
 *   tasks.count · tasks.available · tasks.set(16)
 */
import { TASKS_AT_ONCE_DEFAULT } from "@sylo/protocol/client/prefs";
import { create } from "zustand";

import { MOCK } from "@/api";
import { usePrefsView } from "@/core/chat/use-chat";
import { useSession } from "@/session/session";

/** The sample story's number, in memory. */
const useSampleCount = create<{ count: number }>()(() => ({ count: TASKS_AT_ONCE_DEFAULT }));

export type TasksAtOnceControl = {
  /** The number as this device shows it: the person's own, or the default where they never chose one. */
  count: number;
  /** Whether it can be changed now: a Sylo that knows the setting, and a full device (a browser's companion never raises what the work may spend). */
  available: boolean;
  set: (count: number) => void;
};

export function useTasksAtOnceControl(): TasksAtOnceControl {
  const chat = useSession((s) => s.chat);
  const prefs = usePrefsView(chat);
  const sample = useSampleCount((s) => s.count);
  if (MOCK) return { count: sample, available: true, set: (count) => useSampleCount.setState({ count }) };
  if (!chat) return { count: TASKS_AT_ONCE_DEFAULT, available: false, set: () => {} };
  const full = chat.getSnapshot().isCompanion !== true;
  return {
    count: prefs.shown?.tasksAtOnce ?? TASKS_AT_ONCE_DEFAULT,
    available: full && chat.takesTasksAtOnce,
    set: (count) => chat.setPrefs({ tasksAtOnce: count }),
  };
}
