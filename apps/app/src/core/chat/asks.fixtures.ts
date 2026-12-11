// A snapshot's facts of what waits and which chats exist, for the tests of what waits where (asks-by-chat, the badge, the rows, the dock).
import type { AskFacts, ReachFacts } from "./asks-by-chat.ts";
import type { ThreadItem } from "./thread.ts";

/** What a test says: the asks, and the side chats the conversation holds (`chats`), less any being erased or erased. */
export type FactsSpec = {
  approvals?: AskFacts["approvals"];
  cards?: AskFacts["cards"];
  routineCards?: AskFacts["routineCards"];
  confirmCards?: AskFacts["confirmCards"];
  signinAsks?: AskFacts["signinAsks"];
  settled?: readonly string[];
  chats?: readonly string[];
  erasing?: readonly string[];
  erased?: readonly string[];
};

/** A snapshot's worth of facts: a message of the person's in each of `chats`, which is what makes a side chat one the conversation holds. */
export function askFacts(spec: FactsSpec = {}): AskFacts & ReachFacts {
  return {
    approvals: spec.approvals ?? [],
    cards: spec.cards ?? [],
    routineCards: spec.routineCards ?? [],
    confirmCards: spec.confirmCards ?? [],
    signinAsks: spec.signinAsks ?? [],
    settledCards: new Set(spec.settled ?? []),
    items: (spec.chats ?? []).map((thread) => ({ kind: "person", key: `m-${thread}`, thread, text: "hi" }) as unknown as ThreadItem),
    threads: new Map(),
    threadChanges: new Map(),
    erasing: spec.erasing ?? [],
    erased: spec.erased ?? [],
  };
}
