// A tap on a notification that names no chat and no card (an iOS notification is one fixed alert) while a sign-in waits: the chat that holds the newest sign-in.
import { describe, expect, it } from "vitest";
import { askFacts } from "@/core/chat/asks.fixtures";
import { signinHomeOf } from "./signin-tap";

describe("where a tap that names no chat lands while a sign-in waits", () => {
  it("is the chat that holds the newest sign-in waiting on the person, with the request to find there", () => {
    const facts = askFacts({
      approvals: [{ cardId: "a1" }],
      signinAsks: [
        { runId: "run-1", requestId: "r1" },
        { runId: "run-2", requestId: "r2", thread: "side-1" },
      ],
      chats: ["side-1"],
    });
    expect(signinHomeOf(facts, null)).toEqual({ thread: "side-1", id: "r2" });
    expect(signinHomeOf(askFacts({ signinAsks: [{ runId: "run-1", requestId: "r1" }] }), null)).toEqual({ thread: null, id: "r1" });
  });

  it("is none when no sign-in waits, so the tap goes where it always did", () => {
    expect(signinHomeOf(askFacts({ approvals: [{ cardId: "a1", thread: "side-1" }], chats: ["side-1"] }), null)).toBeUndefined();
    expect(signinHomeOf(askFacts(), null)).toBeUndefined();
  });

  it("is the chat on screen when the chat its task is in can't be opened here", () => {
    const facts = askFacts({ signinAsks: [{ runId: "run-3", requestId: "r3", thread: "side-9" }], chats: ["side-1"] });
    expect(signinHomeOf(facts, "side-1")).toEqual({ thread: "side-1", id: "r3" });
  });
});
