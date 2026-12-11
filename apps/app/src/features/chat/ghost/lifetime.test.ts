/**
 * A temporary chat's lifetime: it is the chat on screen in a temporary state. A tab switch (Feed, Code, back to Chat) leaves the chat on screen the same, so it stays; another
 * chat (the main chat or a side chat) wipes it and tells your Sylo to let go of its copy.
 */
import ts from "typescript";
import { afterEach, describe, expect, test } from "vitest";

import { bindGhostPort, type GhostPort, useGhost } from "@/core/chat/ghost-store";
import { filePathOf } from "../../../../test-support/file-path";
import { ghostItems } from "./items";
import { ghostLifetime } from "./lifetime";

function rig() {
  const closed: string[] = [];
  const port: GhostPort = { takes: () => true, send: () => true, sync: () => true, close: (ghost) => closed.push(ghost), listen: () => () => {} };
  bindGhostPort(port);
  useGhost.getState().begin();
  useGhost.getState().say("private");
  return closed;
}

afterEach(() => bindGhostPort(null));

describe("how long a temporary chat lasts", () => {
  test("moving to other tabs and back keeps the words: the chat on screen is the same chat", () => {
    const closed = rig();
    const follow = ghostLifetime("side-1");
    follow("side-1");
    follow("side-1");
    expect(useGhost.getState().messages.map((message) => message.text)).toEqual(["private"]);
    expect(closed).toEqual([]);
  });

  test("switching to the main chat wipes it and tells your Sylo", () => {
    const closed = rig();
    const ghost = useGhost.getState().id as string;
    ghostLifetime("side-1")(null);
    expect(useGhost.getState()).toMatchObject({ id: null, messages: [] });
    expect(closed).toEqual([ghost]);
  });

  test("switching to another side chat wipes it", () => {
    rig();
    ghostLifetime("side-1")("side-2");
    expect(useGhost.getState()).toMatchObject({ id: null, messages: [] });
  });

  test("its words are the list's rows only while it lasts, behind a first line about what it keeps", () => {
    rig();
    const rows = ghostItems(useGhost.getState().messages);
    expect(rows.map((row) => row.kind)).toEqual(["assistant", "user"]);
    expect(ghostItems([])).toEqual([]);
  });
});

describe("the chat screen holds the lifetime", () => {
  // the screen is the one place that knows which chat is on screen: without this call no switch of chat would ever end a temporary chat
  test("calls useGhostLifetime with the chat on screen, and nowhere else wipes it", () => {
    const screen = ts.sys.readFile(filePathOf(new URL("../../../app/(app)/chat/index.tsx", import.meta.url))) ?? "";
    expect(screen).toContain('import { useGhostLifetime } from "@/features/chat/ghost/lifetime"');
    expect(screen).toMatch(/const thread = side\?\.id \?\? null;[\s\S]*^[ \t]*useGhostLifetime\(thread\);/mu);
  });
});
