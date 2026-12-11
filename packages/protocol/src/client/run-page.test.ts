// Capability `run_page`: a lab page job's `run_start` names the page the job owns, only to a connection that speaks it, and a client's `Run.page` holds it (rule 172).
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, runStartFrameSchema, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["run_page"]) };
const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const PAGE = "p".repeat(22);
const started = (): ServerFrame => ({ type: "run_start", runId: "run-1", title: "Writing the Lisbon plan", at: AT, brief: "Write a plan.", page: PAGE });

describe("run_page: the wire", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.run_page).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "run_page")).toBe(true);
  });

  it("takes a document id as a start's page, and nothing else", () => {
    expect(runStartFrameSchema.safeParse(started()).success).toBe(true);
    expect(runStartFrameSchema.safeParse({ ...started(), page: "short" }).success).toBe(false);
    expect(runStartFrameSchema.safeParse({ ...started(), page: 7 }).success).toBe(false);
  });

  it("lowers the page away for a connection without the capability, and keeps it for one with", () => {
    expect(JSON.parse(encodeServerFrame(started(), Speaks))).toMatchObject({ page: PAGE });
    const old = JSON.parse(encodeServerFrame(started(), Not));
    expect(old).not.toHaveProperty("page");
    expect(old).toMatchObject({ type: "run_start", runId: "run-1", brief: "Write a plan." });
    expect(forCaps(started(), new Set(["run_page"]))).toEqual(started());
    const plain: ServerFrame = { type: "run_start", runId: "run-1", title: "Looking", at: AT };
    expect(forCaps(plain, new Set())).toBe(plain);
  });
});

describe("run_page: the client", () => {
  it("holds the page a start names on the run, and a run without one has none", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const caps = ["run_page"];
    for (const frame of [
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      chat.received(encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(caps) }));
    }
    const event = chat.received(encodeServerFrame(started(), Speaks)).events.at(-1);
    expect(event && "run" in event ? event.run : undefined).toMatchObject({ runId: "run-1", page: PAGE });
    const other = chat.received(encodeServerFrame({ type: "run_start", runId: "run-2", title: "Looking", at: AT }, Speaks)).events.at(-1);
    expect(other && "run" in other ? other.run : undefined).not.toHaveProperty("page");
  });
});
