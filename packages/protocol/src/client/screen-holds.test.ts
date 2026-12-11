// Capability `screen_holds`: a view names the screen that opens it, and a run names the screen that holds its browser. Each only on a connection that speaks it, in
// its exact shape, and a client's `Run.heldBy` follows the run's last update.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, runUpdateFrameSchema, type ServerFrame, serverFrameSchema, viewOpenFrameSchema } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const SCREEN = "1".repeat(22);
const OTHER = "2".repeat(22);
const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["screen_holds"]) };
const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const AT = Date.UTC(2026, 10, 7, 12, 0, 0);
const held = (extra: object = {}): ServerFrame =>
  ({ type: "run_update", runId: "run-1", state: "waiting", label: "You're in control", control: "person", heldBy: SCREEN, ...extra }) as ServerFrame;
const unnamed = (): ServerFrame => {
  const { heldBy: _, ...rest } = held() as ServerFrame & { heldBy?: string };
  return rest as ServerFrame;
};
const open = { type: "view_open", requestId: "req-1", runId: "run-1" };
const taken = (frame: object, caps: ReadonlySet<string>) =>
  receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role: "client", minor: PROTOCOL_MINOR, caps });

describe("screen_holds: the wire", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.screen_holds).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "screen_holds")).toBe(true);
  });

  it("takes a view_open screen of exactly 22 base64url characters, and no other", () => {
    expect(viewOpenFrameSchema.safeParse({ ...open, screen: SCREEN }).success).toBe(true);
    expect(viewOpenFrameSchema.safeParse(open).success).toBe(true);
    for (const screen of ["", "short", `${SCREEN}x`, `${"1".repeat(21)}=`, `${"1".repeat(21)}+`, 7, null]) {
      expect(viewOpenFrameSchema.safeParse({ ...open, screen }).success, JSON.stringify(screen)).toBe(false);
    }
  });

  it("refuses a view_open screen from a connection that did not say screen_holds, and takes it from one that did", () => {
    expect(taken({ ...open, screen: SCREEN }, Speaks.caps).ok).toBe(true);
    expect(taken({ ...open, screen: SCREEN }, Not.caps)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(taken(open, Not.caps).ok).toBe(true);
  });

  it("carries heldBy on a run_update only with control person", () => {
    expect(runUpdateFrameSchema.safeParse(held()).success).toBe(true);
    expect(runUpdateFrameSchema.safeParse(unnamed()).success).toBe(true);
    expect(serverFrameSchema.safeParse(held({ control: undefined })).success).toBe(false);
    expect(serverFrameSchema.safeParse({ type: "run_update", runId: "run-1", state: "running", heldBy: SCREEN }).success).toBe(false);
    expect(serverFrameSchema.safeParse(held({ heldBy: "not-a-screen" })).success).toBe(false);
  });

  it("lowers heldBy away for a connection without the capability, and keeps it for one with", () => {
    expect(JSON.parse(encodeServerFrame(held(), Speaks))).toMatchObject({ control: "person", heldBy: SCREEN });
    const lowered = JSON.parse(encodeServerFrame(held(), Not));
    expect(lowered).toMatchObject({ control: "person" });
    expect(lowered).not.toHaveProperty("heldBy");
    expect(forCaps(held(), new Set(["screen_holds"]))).toEqual(held());
    const without = unnamed();
    expect(forCaps(without, new Set())).toBe(without);
  });
});

describe("screen_holds: the client", () => {
  const opened = (caps: readonly string[]): ChatSession => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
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
  const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Filling the cart", at: AT, kind: "browser" };

  it("sets Run.heldBy from an update with control and clears it on any update without", () => {
    const chat = opened(["screen_holds"]);
    const [, took, moved, back] = feed(chat, start, held(), held({ heldBy: OTHER }), { type: "run_update", runId: "run-1", state: "running" });
    expect(took).toMatchObject({ kind: "run_update", run: { control: "person", heldBy: SCREEN } });
    expect(moved).toMatchObject({ kind: "run_update", run: { control: "person", heldBy: OTHER } });
    expect(back?.kind).toBe("run_update");
    expect(back && "run" in back ? back.run : undefined).not.toHaveProperty("heldBy");
    expect(back && "run" in back ? back.run : undefined).not.toHaveProperty("control");
  });

  it("clears heldBy when the hold goes on with no name, as a hold from before does", () => {
    const chat = opened(["screen_holds"]);
    const [, , nameless] = feed(chat, start, held(), unnamed());
    expect(nameless && "run" in nameless ? nameless.run : undefined).toMatchObject({ control: "person" });
    expect(nameless && "run" in nameless ? nameless.run : undefined).not.toHaveProperty("heldBy");
  });

  it("says the screen on view_open only to a server that speaks screen_holds, and only in its shape", () => {
    const sentBy = (chat: ChatSession, screen: string) =>
      chat.openView("req-1", "run-1", undefined, screen).frames.map((wire) => {
        const decoded = decodeClientFrame(wire);
        return decoded.ok ? decoded.frame : decoded.code;
      });
    const withIt = sentBy(opened(["screen_holds"]), SCREEN);
    expect(withIt).toEqual([expect.objectContaining({ type: "view_open", screen: SCREEN })]);
    expect(sentBy(opened([]), SCREEN)[0]).not.toHaveProperty("screen");
    expect(sentBy(opened(["screen_holds"]), "not-a-screen")[0]).not.toHaveProperty("screen");
  });
});
