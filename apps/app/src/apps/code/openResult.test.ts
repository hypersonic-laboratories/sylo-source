/** A tap in Remote's search opens that session, and puts the search away. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as string[]);
vi.mock("./CodeSidebarColumn", () => ({ openSession: (key: string) => opened.push(key) }));

import { useSearchOpen } from "@/features/chat/search/open-search";
import type { Session } from "./model";
import { openRemoteResult } from "./openResult";

const session = { key: "s1" } as Session;

beforeEach(() => {
  opened.length = 0;
  useSearchOpen.getState().show("sync", "remote");
});

describe("openRemoteResult", () => {
  it("opens the session of a session result and closes the search", () => {
    openRemoteResult({ kind: "session", key: "s:s1", session, name: "n", computer: "c" });
    expect(opened).toEqual(["s1"]);
    expect(useSearchOpen.getState()).toMatchObject({ open: false, scope: null, query: "" });
  });

  it("opens the session a message is in", () => {
    openRemoteResult({ kind: "message", key: "m:s1:r0", session, name: "n", computer: "c", from: "you", text: "t", at: 1 });
    expect(opened).toEqual(["s1"]);
  });
});
