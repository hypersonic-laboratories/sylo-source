// Capability `run_app`: the app a task is making rides its run frames, only to a connection that speaks it, and a client's `Run.app` holds it (rule 172).
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, runEndFrameSchema, runStartFrameSchema, runUpdateFrameSchema, type ServerFrame } from "./frames.ts";
import { type ChatEvent, ChatSession, type Run, SESSION_MINOR } from "./session.ts";

const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["run_app"]) };
const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const AT = Date.UTC(2026, 10, 13, 12, 0, 0);
const building = { id: "a-habits", state: "building" } as const;
const update = (app: unknown = building): ServerFrame => ({ type: "run_update", runId: "run-1", state: "running", app }) as ServerFrame;

describe("run_app: the wire", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.run_app).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "run_app")).toBe(true);
  });

  it("takes an app id and a state on a start, an update and an end, and nothing else", () => {
    const start = { type: "run_start", runId: "run-1", title: "Habits", at: AT };
    expect(runStartFrameSchema.safeParse({ ...start, app: building }).success).toBe(true);
    expect(runUpdateFrameSchema.safeParse(update({ id: "a-habits", state: "installed" })).success).toBe(true);
    expect(
      runEndFrameSchema.safeParse({ type: "run_end", runId: "run-1", outcome: "done", at: AT, app: { state: "failed", why: "It was never installed" } })
        .success,
    ).toBe(true);
    for (const app of [
      { id: "habits", state: "building" },
      { id: "a-habits", state: "done" },
      { state: "installed" },
      { id: "a-habits", state: "installed", why: "x" },
      { state: "building", extra: 1 },
    ]) {
      expect(runStartFrameSchema.safeParse({ ...start, app }).success).toBe(false);
    }
  });

  it("lowers the app away for a connection without the capability, and keeps it for one with", () => {
    expect(JSON.parse(encodeServerFrame(update(), Speaks))).toMatchObject({ app: building });
    const old = JSON.parse(encodeServerFrame(update(), Not));
    expect(old).not.toHaveProperty("app");
    expect(old).toMatchObject({ type: "run_update", runId: "run-1", state: "running" });
    const end: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: AT, app: { id: "a-habits", state: "installed" } };
    expect(forCaps(end, new Set())).not.toHaveProperty("app");
    expect(forCaps(end, new Set(["run_app"]))).toEqual(end);
    const plain: ServerFrame = { type: "run_update", runId: "run-1", state: "running" };
    expect(forCaps(plain, new Set())).toBe(plain);
  });
});

describe("run_app: the client", () => {
  const chat = (): ChatSession => {
    const session = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    session.connected();
    const caps = ["run_app"];
    for (const frame of [
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      session.received(encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(caps) }));
    }
    return session;
  };
  const run = (event: ChatEvent | undefined): Run | undefined => (event !== undefined && "run" in event ? event.run : undefined);

  it("holds the app from a start, takes each update's, and keeps it to the end", () => {
    const session = chat();
    const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Habits", at: AT };
    expect(run(session.received(encodeServerFrame(start, Speaks)).events.at(-1))?.app).toBeUndefined();
    expect(run(session.received(encodeServerFrame(update(), Speaks)).events.at(-1))?.app).toEqual(building);
    const installed = { id: "a-habits", state: "installed" };
    expect(run(session.received(encodeServerFrame(update(installed), Speaks)).events.at(-1))?.app).toEqual(installed);
    // a later update that names none leaves the app as held
    const quiet: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", label: "Waiting" };
    expect(run(session.received(encodeServerFrame(quiet, Speaks)).events.at(-1))?.app).toEqual(installed);
    const ended = session.received(encodeServerFrame({ type: "run_end", runId: "run-1", outcome: "done", at: AT }, Speaks)).events.at(-1);
    expect(run(ended)?.app).toEqual(installed);
  });

  it("takes an end that says the app failed", () => {
    const session = chat();
    session.received(encodeServerFrame({ type: "run_start", runId: "run-1", title: "Habits", at: AT }, Speaks));
    session.received(encodeServerFrame(update(), Speaks));
    const failed = { id: "a-habits", state: "failed", why: "It was never installed" };
    const ended = session
      .received(encodeServerFrame({ type: "run_end", runId: "run-1", outcome: "done", at: AT, app: failed } as ServerFrame, Speaks))
      .events.at(-1);
    expect(run(ended)?.app).toEqual(failed);
  });
});
