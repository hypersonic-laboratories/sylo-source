// The chat as a numbered transcript: the made-up world's messages with the posts of its tasks and routines among them.
import type { Said } from "./memory.ts";
import type { World } from "./world.ts";

/** Every message of the chat in order, the posts of the tasks and routines among them, numbered from 1. */
export function transcript(world: World): Said[] {
  const posts = [
    ...world.runs.flatMap((run) =>
      run.posted === undefined ? [] : [{ at: run.endedAt ?? run.startedAt + 2 * 60_000, from: "sylo" as const, text: run.posted, runId: run.id }],
    ),
    ...world.routines.flatMap((routine) =>
      routine.fired.map((fired) => ({ at: fired.at, from: "sylo" as const, text: fired.text, runId: `${routine.id}-${fired.at}` })),
    ),
  ];
  return [...world.messages, ...posts].toSorted((a, b) => a.at - b.at).map((message, index) => ({ ...message, seq: index + 1 }));
}
