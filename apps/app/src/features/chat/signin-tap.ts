/**
 * Where a tap on a notification that names no chat and no card lands while a sign-in waits (pure). An iOS notification is one fixed alert (the push carries no
 * thread), so the tap cannot say which chat holds the card: the chat is found from what this device holds, after its sync, as the chat that holds the newest
 * sign-in waiting on the person (core/chat/asks-by-chat.ts). Only a sign-in is found this way: a sign-in is the ask a person is waiting on the clock for (a
 * code expires), and any other ask is found by "Needs you" as before.
 *
 *   signinHomeOf(snapshot, shown)   // { thread: "side-1", id } | { thread: null, id } (the main chat) | undefined (no sign-in waits)
 */
import { type AskFacts, asksOf, type ReachFacts } from "@/core/chat/asks-by-chat";

export function signinHomeOf(facts: AskFacts & ReachFacts, shown: string | null): { readonly thread: string | null; readonly id: string } | undefined {
  const newest = asksOf(facts, shown)
    .filter((ask) => ask.kind === "signin")
    .at(-1);
  return newest === undefined ? undefined : { thread: newest.thread, id: newest.id };
}
