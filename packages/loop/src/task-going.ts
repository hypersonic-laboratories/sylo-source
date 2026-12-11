// The refusal of a task start that another task of the same chat already does (lab's `apps/edge/src/start-guard.ts`): our own fixed words
// naming the going task, and the one reading of it back, so the plan runner steers that task instead of starting a second. Nothing of the person's words is read.
import type { ModelError } from "@sylo/cli/output";

export const TASK_GOING = "task_going";

/** The id of a task the host picked from its own list (`StartGuard`), checked there by membership; the wording around it is fixed. */
const GOING_ERROR = /^error task_going: Task ([A-Za-z0-9_-]{1,40}) is already working on this\./u;

/** What a start answers when the task `id` is already on this job: it says where the words go, which is the task, and when a second task is right. */
export function taskGoingError(id: string): ModelError {
  return {
    code: TASK_GOING,
    message: `Task ${id} is already working on this.`,
    hint: `Pass it on: sylo task steer --id ${id} --text ... . Start a second task only for separate work, after the steer.`,
  };
}

/** The going task a refused start names, from the first line of the refusal as the command line prints it; undefined for any other answer. */
export function goingTaskOf(first: string): string | undefined {
  const match = GOING_ERROR.exec(first.trim());
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text does not match
  return match === null ? undefined : match[1];
}
