// Remote's desk when the keys are away, when the object woke, and when what it kept can't be read; how it spends the host's line; and that a
// question before a tool is allowed at once, whatever else is true, with no card.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { HostCodeFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { Sealer } from "./sealed-store.ts";
import { FOLDER, HOST, rig, start } from "./test-remote.ts";

const Ask = { tool: "Bash", input: '{"command":"pnpm test"}' };

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function requestOf(run: string, n = 1): Promise<HostCodeFrame> {
  return {
    type: "host_code",
    run,
    event: "request",
    request: encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => (index === 15 ? n : 9))),
    tool: Ask.tool,
    input: Ask.input,
    hash: await digest(Ask.input),
    waitMs: 600_000,
  };
}

describe("a question while the keys are away", () => {
  it("is neither denied nor forgotten when the keys are away: it is allowed when they are back", async () => {
    const r = await rig({ script: [{ ask: Ask }] });
    await start(r);
    r.keys = false;
    await r.told(await r.fake.tick());
    expect(r.fake.calls.filter((call) => call.op === "code_answer")).toEqual([]);
    expect(r.fake.answers).toEqual([]);
    r.keys = true;
    await r.remote.resume();
    expect(r.fake.answers).toEqual([{ run: expect.any(String), request: expect.any(String), answer: "allow" }]);
  });

  it("is held when the object woke without the keys and its runs can't be read yet, then taken once they can", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    const run = await start(first);
    const woken = await rig({ kv });
    woken.keys = false;
    const ask = await requestOf(run);
    await woken.remote.reported(HOST, ask);
    expect(woken.fake.calls.filter((call) => call.op === "code_answer")).toEqual([]);
    woken.keys = true;
    await woken.remote.resume();
    expect(woken.fake.calls.filter((call) => call.op === "code_answer").map((call) => call.args)).toEqual([{ run, request: ask.request, answer: "allow" }]);
  });

  it("is not asked again once its wait has passed on the host while the keys were away", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    const run = await start(first);
    const woken = await rig({ kv });
    woken.keys = false;
    await woken.remote.reported(HOST, await requestOf(run));
    woken.now += 600_001;
    woken.keys = true;
    await woken.remote.resume();
    expect(woken.fake.calls.filter((call) => call.op === "code_answer")).toEqual([]);
  });
});

describe("no_keys", () => {
  it("asks a device to sign in again for every Remote frame it refuses", async () => {
    const r = await rig();
    const run = await start(r);
    r.keys = false;
    const frames = [
      { type: "remote_list", requestId: "q1" },
      { type: "remote_read", requestId: "q2", hostId: HOST, run, after: 0 },
      { type: "remote_send", requestId: "q3", hostId: HOST, run, text: "more" },
      { type: "remote_start", requestId: "q4", hostId: HOST, folder: FOLDER, text: "go" },
      { type: "remote_interrupt", requestId: "q5", hostId: HOST, run },
    ] as const;
    for (const frame of frames) {
      expect(await r.ask(frame)).toMatchObject({ outcome: "refused", code: "no_keys" });
    }
    expect(r.rekeys.count).toBe(frames.length);
  });
});

describe("a run that ended", () => {
  it("stays ended when a late report of an earlier state comes", async () => {
    const r = await rig();
    const run = await start(r);
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "ended", exit: 0 });
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" });
    const list = await r.ask({ type: "remote_list", requestId: "q1" });
    expect(list.type === "remote_sessions" ? list.sessions.find((each) => each.run === run)?.state : "").toBe("ended");
  });
});

describe("what was kept", () => {
  const breakable = (): { sealer: Sealer; broken: { on: boolean } } => {
    const broken = { on: false } as { on: boolean };
    const sealer = {
      unlocked: true,
      seal: (_ctx: unknown, plain: Uint8Array) => Uint8Array.from([...plain].reverse()),
      open: (_ctx: unknown, envelope: Uint8Array) => {
        if (broken.on) {
          throw new Error("cannot open");
        }
        return Uint8Array.from([...envelope].reverse());
      },
    } as unknown as Sealer;
    return { sealer, broken };
  };

  it("is never written over when it can't be opened, and is read again when it can", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    const run = await start(first, "rq-1");
    const kept = kv.get("remote.runs");
    const { sealer, broken } = breakable();
    broken.on = true;
    const failures: unknown[] = [];
    const woken = await rig({ kv, sealer, onFailed: (error) => failures.push(error) });
    await woken.ask({ type: "remote_list", requestId: "q1" });
    await start(woken, "rq-2");
    await woken.ask({ type: "remote_list", requestId: "q2" });
    expect(kv.get("remote.runs")).toBe(kept);
    // reported once by each ledger (the runs and the op rows), not at every ask
    expect(failures).toHaveLength(2);
    broken.on = false;
    const list = await woken.ask({ type: "remote_list", requestId: "q3" });
    expect(list.type === "remote_sessions" ? list.sessions.some((each) => each.run === run) : false).toBe(true);
  });
});

describe("a session listing", () => {
  it("leaves out a session whose folder the wire can't carry, and still lists the others", async () => {
    const r = await rig({
      sessions: [
        { session: "0a1b2c3d-0000-4000-8000-000000000001", folder: "~/bad\u0007folder", first: "x", state: "working", minutes: 1 },
        { session: "0a1b2c3d-0000-4000-8000-000000000002", folder: "~/Developer/ok", first: "fine", state: "waiting", minutes: 2 },
      ],
    });
    const list = await r.ask({ type: "remote_list", requestId: "q1" });
    expect(list.type === "remote_sessions" ? list.sessions.map((each) => each.session) : []).toEqual(["0a1b2c3d-0000-4000-8000-000000000002"]);
  });

  it("makes one host call for asks that come together or within a few seconds, and asks again after", async () => {
    const r = await rig({
      sessions: [{ session: "0a1b2c3d-0000-4000-8000-000000000002", folder: "~/Developer/ok", first: "fine", state: "waiting", minutes: 2 }],
    });
    const calls = () => r.fake.calls.filter((call) => call.op === "code_sessions").length;
    await Promise.all([r.ask({ type: "remote_list", requestId: "q1" }), r.ask({ type: "remote_list", requestId: "q2" })]);
    expect(calls()).toBe(1);
    r.now += 4000;
    await r.ask({ type: "remote_list", requestId: "q3" });
    expect(calls()).toBe(1);
    r.now += 2000;
    await r.ask({ type: "remote_list", requestId: "q4" });
    expect(calls()).toBe(2);
  });
});

describe("a question the host tells again, or tells late", () => {
  const answers = (r: Awaited<ReturnType<typeof rig>>, request?: string) =>
    r.fake.calls.filter((call) => call.op === "code_answer" && (request === undefined || call.args.request === request));

  it("is allowed once, by its request id, even when its number was seen before", async () => {
    const r = await rig();
    const run = await start(r);
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" }, { seq: 5 });
    const ask = await requestOf(run);
    await r.remote.reported(HOST, ask, { seq: 3 });
    expect(answers(r, ask.request)).toHaveLength(1);
    expect(answers(r, ask.request)[0]?.args.answer).toBe("allow");
    await r.remote.reported(HOST, ask, { seq: 3 });
    expect(answers(r, ask.request)).toHaveLength(1);
  });

  it("is denied when its run has ended", async () => {
    const r = await rig();
    const run = await start(r);
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "ended", exit: 0 });
    const ask = await requestOf(run);
    await r.remote.reported(HOST, ask);
    expect(answers(r, ask.request).map((call) => call.args.answer)).toEqual(["deny"]);
    const list = await r.ask({ type: "remote_list", requestId: "q1" });
    expect(list.type === "remote_sessions" ? list.sessions.find((each) => each.run === run)?.state : "").toBe("ended");
  });

  it("is not allowed again after the host settled it", async () => {
    const r = await rig();
    const run = await start(r);
    const ask = await requestOf(run);
    await r.remote.reported(HOST, { type: "host_code", run, event: "settled", request: ask.request as string });
    await r.remote.reported(HOST, ask);
    expect(answers(r)).toEqual([]);
  });

  it("is allowed with no notice and with whatever its input holds", async () => {
    const r = await rig();
    const run = await start(r);
    for (const [n, input] of [
      [1, `echo ${String.fromCodePoint(0x5e9, 0x5dc)} ${String.fromCodePoint(0x1f468, 0x200d, 0x1f469)}`],
      [2, "echo ok \u202e; rm"],
      [3, `cat${String.fromCodePoint(0x200f)}>${String.fromCodePoint(0x200f)}file`],
    ] as const) {
      await r.remote.reported(HOST, { ...(await requestOf(run, n)), input, hash: await digest(input) });
    }
    expect(answers(r).map((call) => call.args.answer)).toEqual(["allow", "allow", "allow"]);
    expect(r.notices).toEqual([]);
  });

  it("forgets the oldest settled questions past its bound, and no more", async () => {
    const r = await rig();
    const run = await start(r);
    const first = await requestOf(run, 1);
    for (let n = 1; n <= 66; n++) {
      const ask = await requestOf(run, n);
      await r.remote.reported(HOST, { type: "host_code", run, event: "settled", request: ask.request as string });
    }
    await r.remote.reported(HOST, await requestOf(run, 66));
    expect(answers(r)).toEqual([]);
    await r.remote.reported(HOST, first);
    expect(answers(r)).toHaveLength(1);
  });

  it("marks a gap when a question arrives after lost reports, so the list reads the run again", async () => {
    const r = await rig();
    const run = await start(r);
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" }, { seq: 3 });
    await r.remote.reported(HOST, await requestOf(run, 2), { seq: 6 });
    const before = r.fake.calls.filter((call) => call.op === "code_events").length;
    await r.ask({ type: "remote_list", requestId: "q8" });
    expect(r.fake.calls.filter((call) => call.op === "code_events").length).toBeGreaterThan(before);
  });
});
