// Capability `run_title`: a task's update may carry its new title, only to a connection that speaks it, and a client's `Run.title` follows it and nothing else changes.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, runUpdateFrameSchema, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["run_title"]) };
const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const renamed = (): ServerFrame => ({ type: "run_update", runId: "run-1", state: "running", title: "Invite Hyper-Kali to the org" });

describe("run_title: the wire", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.run_title).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "run_title")).toBe(true);
  });

  it("takes a title as a start's own, and no other", () => {
    expect(runUpdateFrameSchema.safeParse(renamed()).success).toBe(true);
    expect(runUpdateFrameSchema.safeParse({ ...renamed(), title: "" }).success).toBe(false);
    expect(runUpdateFrameSchema.safeParse({ ...renamed(), title: "x".repeat(201) }).success).toBe(false);
    expect(runUpdateFrameSchema.safeParse({ ...renamed(), title: 7 }).success).toBe(false);
  });

  it("lowers the title away for a connection without the capability, and keeps it for one with", () => {
    expect(JSON.parse(encodeServerFrame(renamed(), Speaks))).toMatchObject({ title: "Invite Hyper-Kali to the org" });
    expect(JSON.parse(encodeServerFrame(renamed(), Not))).not.toHaveProperty("title");
    expect(forCaps(renamed(), new Set(["run_title"]))).toEqual(renamed());
    const plain: ServerFrame = { type: "run_update", runId: "run-1", state: "running" };
    expect(forCaps(plain, new Set())).toBe(plain);
  });
});

describe("run_title: the client", () => {
  const opened = (): ChatSession => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const caps = ["run_title"];
    for (const frame of [
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      chat.received(encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(caps) }));
    }
    return chat;
  };
  const feed = (chat: ChatSession, ...frames: ServerFrame[]) => frames.map((frame) => chat.received(encodeServerFrame(frame, Speaks)).events.at(-1));
  const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Invite HyperCoda to the org", at: AT, kind: "browser" };
  const runOf = (event: ReturnType<typeof feed>[number]) => (event && "run" in event ? event.run : undefined);

  it("sets the run's title from an update that carries one, and an update without one leaves it", () => {
    const [, named, later] = feed(opened(), start, renamed(), { type: "run_update", runId: "run-1", state: "running", label: "Pressing Invite" });
    expect(runOf(named)).toMatchObject({ title: "Invite Hyper-Kali to the org", state: "running" });
    expect(runOf(later)).toMatchObject({ title: "Invite Hyper-Kali to the org", label: "Pressing Invite" });
  });

  it("takes the title a sync tells of a run it already holds, and keeps the start it restores from saying the same", () => {
    const chat = opened();
    const [, , later] = feed(chat, start, renamed(), { type: "run_update", runId: "run-1", state: "running", label: "Pressing Invite" });
    expect(runOf(later)).toMatchObject({ title: "Invite Hyper-Kali to the org" });
    // what a launch with no connection restores: the start and the latest update, the start saying the title as it is now
    expect(chat.keepableOpen[0]).toMatchObject({ type: "run_start", title: "Invite Hyper-Kali to the org" });
    // a reconnect's sync announces the run again with the title it has by then
    const resynced = chat.received(encodeServerFrame({ ...start, title: "Invite Hyper-Kali, then confirm" } as ServerFrame, Speaks)).events.at(-1);
    expect(runOf(resynced)).toMatchObject({ title: "Invite Hyper-Kali, then confirm" });
    expect(chat.keepableOpen[0]).toMatchObject({ type: "run_start", title: "Invite Hyper-Kali, then confirm" });
    // a launch with no connection restores both kept frames, in order: the run draws the title the person last saw
    const relaunched = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-2" });
    relaunched.restoreOpen(JSON.parse(JSON.stringify(chat.keepableOpen)));
    expect(relaunched.keepableOpen[0]).toMatchObject({ type: "run_start", title: "Invite Hyper-Kali, then confirm" });
    expect(JSON.stringify(relaunched.keepableOpen)).not.toContain("Invite Hyper-Kali to the org");
    // and one that says the same changes nothing
    expect(chat.received(encodeServerFrame({ ...start, title: "Invite Hyper-Kali, then confirm" } as ServerFrame, Speaks)).events).toEqual([]);
  });

  it("keeps no older title in the update it replays after a sync changed the title", () => {
    const chat = opened();
    feed(chat, start, renamed());
    chat.received(encodeServerFrame({ ...start, title: "Invite Hyper-Kali, then confirm" } as ServerFrame, Speaks));
    const relaunched = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-2" });
    relaunched.restoreOpen(JSON.parse(JSON.stringify(chat.keepableOpen)));
    expect(JSON.stringify(relaunched.keepableOpen)).not.toContain("Invite Hyper-Kali to the org");
    expect(relaunched.keepableOpen).toEqual(chat.keepableOpen);
  });
});
