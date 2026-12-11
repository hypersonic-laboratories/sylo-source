/**
 * What a change makes of a setting, and whether a topic can join the list: worked out with the protocol's own checks
 * (`@sylo/protocol/client/keeping`), the ones your Sylo runs on what it is sent, so the screen and your Sylo can't disagree about a
 * topic. Nothing here knows a limit as a number.
 *
 *   settingAfter(setting, { kind: "leave", topic: "  My  Health " })   // { setting: { …, leaveOut: [..., "My Health"] } }
 *   addProblem(setting.leaveOut, typed)                                // why `typed` can't be added, if it can't
 *   isFull(setting.leaveOut)                                           // no topic at all would fit
 *   isAlreadySo(setting, change)                                       // what `change` asks for is how `setting` reads
 */
import { type KeepingProblem, type KeepingSetting, keptTopic, leaveOutProblem, sameKeeping } from "@sylo/protocol/client/keeping";

import type { KeepingChange } from "./source";

/** Why `typed` can't be added to `topics`, if it can't: empty, too long, of characters a topic can't hold, there already, or no room. */
export function addProblem(topics: readonly string[], typed: string): KeepingProblem | undefined {
  const kept = keptTopic(typed);
  if (kept === "") return "topic_empty";
  return leaveOutProblem([...topics, kept]);
}

/**
 * Whether the list is full: not even the shortest topic could join it. The list holds a set number of topics and a set length of
 * text in all, so it can be full before it holds its number: only the protocol's check says.
 */
export function isFull(topics: readonly string[]): boolean {
  // the shortest topic there is: one letter, and one the list doesn't hold yet, so the check speaks of room and of nothing else
  for (const letter of PROBES) {
    const problem = leaveOutProblem([...topics, letter]);
    if (problem !== "topic_twice") return problem === "too_many" || problem === "too_long_together";
  }
  return false;
}

/** More single letters than the list can hold topics, so one of them is always new to it. */
const PROBES = Array.from("abcdefghijklmnopqrstuvwxyz");

/**
 * The whole setting `change` makes of `before`, why it can't be made, or nothing where it would change nothing (a switch already
 * there, a topic that isn't on the list). Setting it again changes nothing in the setting: it is written as it is.
 */
export function settingAfter(
  before: KeepingSetting,
  change: KeepingChange,
): { readonly setting: KeepingSetting } | { readonly problem: KeepingProblem } | undefined {
  let after: KeepingSetting;
  switch (change.kind) {
    case "remember":
      after = { ...before, remember: change.on };
      break;
    case "say":
      after = { ...before, say: change.on };
      break;
    case "leave": {
      const problem = addProblem(before.leaveOut, change.topic);
      if (problem !== undefined) return { problem };
      after = { ...before, leaveOut: [...before.leaveOut, keptTopic(change.topic)] };
      break;
    }
    case "allow":
      after = { ...before, leaveOut: before.leaveOut.filter((topic) => topic !== change.topic) };
      break;
    case "again":
      return { setting: before };
  }
  return sameKeeping(after, before) ? undefined : { setting: after };
}

/**
 * Whether what `change` asks for is already how `setting` reads, whoever made it so: the switch is there, the topic is on the list as
 * it would be kept (or no longer on it), and for setting it again, that there is a setting to read at all. A change your Sylo turns
 * down while this holds was not "not made": the setting is as the person asked.
 */
export function isAlreadySo(setting: KeepingSetting, change: KeepingChange): boolean {
  switch (change.kind) {
    case "remember":
      return setting.remember === change.on;
    case "say":
      return setting.say === change.on;
    case "leave":
      return setting.leaveOut.includes(keptTopic(change.topic));
    case "allow":
      return !setting.leaveOut.includes(change.topic);
    case "again":
      return true;
  }
}
