import { decodeHostFrame, encodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { ASK_MS, ECHO_LABEL, EchoHost, EchoHostError, echoIdentity } from "./echo-host.ts";
import type { Files } from "./sign-in.ts";

const IDENTITY = { hostId: "echo-test", secret: "e".repeat(43) };

/** The echo host with a clock and timers a test moves, recording every frame it sends as your Sylo would read it. */
function echo(): { readonly host: EchoHost; readonly sent: HostFrame[]; tick(ms: number): void; hear(frame: ToHostFrame): void } {
  const sent: HostFrame[] = [];
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const host = new EchoHost(IDENTITY, {
    send: (text) => {
      const decoded = decodeHostFrame(text);
      if (!decoded.ok) {
        throw new Error(`your Sylo would refuse it: ${decoded.code}`);
      }
      sent.push(decoded.frame);
    },
    print: () => undefined,
    now: () => now,
    later: (ms, run) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
  });
  return {
    host,
    sent,
    tick: (ms) => {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now);
      timers = timers.filter((timer) => timer.at > now);
      for (const timer of due) {
        timer.run();
      }
    },
    hear: (frame) => host.received(encodeToHostFrame(frame)),
  };
}

function call(callId: string, op: string, args: Record<string, string | number>): ToHostFrame {
  return { type: "host_call", callId, op, args, budgetMs: 150_000, origin: "turn", work: "turn-1" };
}

describe("the echo host", () => {
  it("says hello as a host, offering every op of the device-host spec", () => {
    const { host, sent } = echo();
    host.opened();
    expect(sent).toEqual([
      { type: "hello", minor: 1, afterSeq: 0, client: "sylo-chat/0.1.0" },
      { type: "host_hello", ...IDENTITY, platform: "macos", label: ECHO_LABEL, app: "sylo-chat/0.1.0", ops: [...deviceHostOps], state: "ready" },
    ]);
  });

  it("answers a call that only sees at once, and a repeated call from what it kept", () => {
    const { sent, hear } = echo();
    hear(call("call-1", "notes_search", { query: "milk", limit: 5 }));
    hear(call("call-1", "notes_search", { query: "milk", limit: 5 }));
    expect(sent).toEqual([
      { type: "host_result", callId: "call-1", outcome: "done", text: expect.stringContaining("notes_search") },
      { type: "host_result", callId: "call-1", outcome: "done", text: expect.stringContaining("notes_search") },
    ]);
  });

  it("pretends to ask for a second before a call that changes something, and answers it asked", () => {
    const { sent, hear, tick } = echo();
    hear(call("call-1", "notes_add", { title: "Groceries", text: "eggs" }));
    expect(sent).toEqual([{ type: "host_event", callId: "call-1", event: "asking" }]);
    tick(ASK_MS);
    expect(sent.slice(1)).toEqual([
      { type: "host_event", callId: "call-1", event: "answered" },
      { type: "host_result", callId: "call-1", outcome: "done", text: expect.stringContaining("nothing changed"), grant: "asked" },
    ]);
  });

  it("withdraws its Ask when your Sylo cancels the call, and answers cancelled", () => {
    const { sent, hear, tick } = echo();
    hear(call("call-1", "mail_send", { subject: "Lunch" }));
    hear(call("call-2", "calendar_delete", { id: "event-1" }));
    hear({ type: "host_cancel", callId: "call-2", reason: "stopped" });
    tick(ASK_MS);
    expect(sent.filter((frame) => frame.type === "host_result")).toEqual([
      { type: "host_result", callId: "call-1", outcome: "refused", code: "invalid_args" },
      { type: "host_result", callId: "call-2", outcome: "cancelled" },
    ]);
  });

  it("pauses when told to: its Ask goes, it says so, and it refuses every call after", () => {
    const { sent, hear } = echo();
    hear(call("call-1", "notes_add", { title: "Groceries", text: "eggs" }));
    hear({ type: "host_pause" });
    hear(call("call-2", "notes_search", { query: "milk", limit: 5 }));
    expect(sent.slice(1)).toEqual([
      { type: "host_event", callId: "call-1", event: "answered" },
      { type: "host_result", callId: "call-1", outcome: "refused", code: "paused" },
      { type: "host_status", state: "paused", ops: [...deviceHostOps], label: ECHO_LABEL },
      { type: "host_result", callId: "call-2", outcome: "refused", code: "paused" },
    ]);
  });
});

describe("the echo host's identity", () => {
  function memoryFiles(start: Record<string, string> = {}): Files & { readonly kept: Map<string, string> } {
    const kept = new Map(Object.entries(start));
    return {
      kept,
      readText: (path) => {
        const text = kept.get(path);
        if (text === undefined) {
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        }
        return text;
      },
      writeText: (path, text) => void kept.set(path, text),
    };
  }

  it("is made once, at random, and kept", () => {
    const files = memoryFiles();
    const made = echoIdentity("/home/echo.json", files);
    expect(made.hostId).toMatch(/^echo-[A-Za-z0-9_-]{12}$/);
    expect(made.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(echoIdentity("/home/echo.json", files)).toEqual(made);
    expect(echoIdentity("/home/other.json", memoryFiles()).hostId).not.toBe(made.hostId);
  });

  it("refuses a file that holds something else, and leaves it as it was", () => {
    const files = memoryFiles({ "/home/echo.json": '{"hostId":"not an id"}' });
    expect(() => echoIdentity("/home/echo.json", files)).toThrow(EchoHostError);
    expect(files.kept.get("/home/echo.json")).toBe('{"hostId":"not an id"}');
  });
});
