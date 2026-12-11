/**
 * The document reader beside the chat reads the chat's documents from the chat's store, which changes on every draw of a reply that streams. A draw
 * that rebuilds the reply's row with the same documents hands the reader the list it already had, so the open reader is not drawn again.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../../../fx/test-hook-root";
import type { ChatItem } from "../../store";
import { useChat } from "../../store";
import { useChatDocuments } from "./documents";

vi.mock("./source", () => ({ artifactSource: { listed: () => [], library: () => Promise.resolve([]), onOpen: () => () => undefined } }));
vi.mock("../props", () => ({ undoWindowMs: () => 5000 }));
// the real store drags react-native in; a real zustand store of the items is the same contract
vi.mock("../../store", async () => {
  const { create } = await import("zustand");
  return { useChat: create(() => ({ items: [] })) };
});

const store = useChat as unknown as { setState(next: { items: ChatItem[] }): void };

const doc = (version: number) => ({
  artifact: { id: "doc-1", kind: "document", title: "Trip plan", format: "Markdown", pages: 1, excerpt: "Day one", version },
  at: 1000,
});
/** A reply being written that carries a document: each draw builds the row and its cards again, as the thread's mirror does. */
const reply = (text: string, version = 1) =>
  ({
    kind: "assistant",
    id: "t1",
    trigger: "message",
    startedAt: 1,
    firstEventAt: 1,
    steps: [],
    text,
    textAt: text.length,
    textDone: false,
    phase: "writing",
    completedAt: null,
    artifacts: [doc(version)],
  }) as unknown as ChatItem;

let root: HookRoot;
let draws = 0;

beforeEach(() => {
  draws = 0;
  root = hookRoot();
  store.setState({ items: [reply("Here is the plan")] });
  const Probe = () => {
    useChatDocuments();
    draws += 1;
    return null;
  };
  root.render(createElement(Probe));
});
afterEach(() => root.unmount());

describe("the chat's documents as the reader reads them", () => {
  // breaks when the reader's list is made again on every write of the chat, so the docked reader draws 12.5 times a second while a reply streams
  test("a streamed word that changes no document does not draw the reader", () => {
    const before = draws;
    for (const words of ["Here is the plan for", "Here is the plan for your", "Here is the plan for your trip"]) {
      store.setState({ items: [reply(words)] });
      root.flush();
    }
    expect(draws).toBe(before);
  });
});
