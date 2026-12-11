// The words your Sylo gives a Remote session are its own, and a read says so (client protocol, rule 844, capability `remote_by_sylo`; the commands spec, rule 174):
// the desk keeps, sealed, what `sylo remote send`, `start` and `resume` gave, and claims the matching `you said:` line the first time any read shows it. These are the
// guards of that: the person's own words are never marked, one send marks one line, a line before the send is never taken, nothing is kept in the clear, and a
// connection that does not speak the capability is sent none.
import type { RemoteSessions } from "@sylo/cli/context";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { senderTag } from "@sylo/protocol/client/remote-said";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { NEWEST_MS } from "./remote.ts";
import { remoteSessions } from "./remote-commands.ts";
import { MAX_SAID, MAX_SAID_BYTES, SaidLedger } from "./remote-said.ts";
import type { Sealer } from "./sealed-store.ts";
import { FOLDER, HOST, type Rig, rig, SESSION } from "./test-remote.ts";

const ASKED: WorkSource = { app: "chat", by: "person", seq: 7 };
const WORDS = "run the tests again";
// Every word your Sylo gives a session goes under the line that says it sent them; the person's own do not.
const GIVEN = `${senderTag("")}${WORDS}`;
const SAID = `you said: ${GIVEN}`;
const PERSONS = `you said: ${WORDS}`;
const ENDED = "0a1b2c3d-0000-4000-8000-000000000009";

/** A sealer whose envelopes show nothing of the words: a byte-wise xor, so a test can tell sealed bytes from the words themselves. */
const xor = (): Sealer =>
  ({
    unlocked: true,
    seal: (_ctx: unknown, plaintext: Uint8Array) => plaintext.map((byte) => byte ^ 0x5a),
    open: (_ctx: unknown, envelope: Uint8Array) => envelope.map((byte) => byte ^ 0x5a),
  }) as unknown as Sealer;

const waiting = (lines: readonly string[] = ["you said: first thing", "says: done"]) => ({
  session: SESSION,
  folder: FOLDER,
  first: "x",
  state: "waiting" as const,
  minutes: 1,
  lines,
});

/** Your Sylo's view of the desk, for a turn of the person's own that came from `seq` 7 of the main chat. */
function loop(r: Rig, source: WorkSource | null = ASKED): RemoteSessions {
  return remoteSessions(r.remote, { persons: () => true, origin: "turn", source: () => source ?? undefined });
}
const signal = (): AbortSignal => new AbortController().signal;
let asked = 0;
const send = (r: Rig, text: string, key = `k-${asked++}`, source: WorkSource | null = ASKED, target = SESSION) =>
  loop(r, source).send({ hostId: HOST, target, folder: FOLDER, text }, key, signal());

/** A device's `remote_read` of the session (the lines' marks as the frame carries them, before any lowering). */
async function read(r: Rig, device?: string, extra: object = {}): Promise<{ lines: string[]; bySylo?: { at: number; from?: WorkSource }[] }> {
  const frame = await r.ask({ type: "remote_read", requestId: `rq-read-${asked++}`, hostId: HOST, session: SESSION, ...extra } as never, device);
  expect(frame).toMatchObject({ type: "remote_lines" });
  return frame as unknown as { lines: string[]; bySylo?: { at: number; from?: WorkSource }[] };
}

/** The host writes the transcript line of words some turn took. */
const wrote = (r: Rig, ...lines: string[]): void => void r.fake.grow(SESSION, ...lines);

describe("the words your Sylo gives a session, and the line a read marks", () => {
  it("marks the line the loop's send became, with the work that asked, for a device's read (guard 2a)", async () => {
    const r = await rig({ sessions: [waiting()] });
    await loop(r).read(
      { hostId: HOST, id: SESSION, whose: "theirs", folder: FOLDER, title: "x", state: "waiting", online: true, at: 0, asking: [] },
      0,
      signal(),
    );
    expect(await send(r, WORDS)).toMatchObject({ outcome: "done" });
    wrote(r, SAID);
    const page = await read(r);
    expect(page.lines).toEqual(["you said: first thing", "says: done", SAID]);
    expect(page.bySylo).toEqual([{ at: 2, from: ASKED }]);
    // another device, and a later read, see the same mark: it is kept, not found once
    expect((await read(r, "phone")).bySylo).toEqual([{ at: 2, from: ASKED }]);
    expect((await read(r, undefined, { after: 2 })).bySylo).toEqual([{ at: 0, from: ASKED }]);
    expect((await read(r, undefined, { after: 3 })).bySylo).toBeUndefined();
    expect((await read(r, undefined, { last: true })).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("marks the line without a source when the work is not known, and never marks before the host wrote it", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS, "k-a", null);
    // the loop is told the host took the words, but the line is not there yet: nothing to mark
    expect((await read(r)).bySylo).toBeUndefined();
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2 }]);
  });

  it("is marked for the loop's own read of the session too, the one place every read goes through", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    wrote(r, SAID);
    // the loop reads first: the claim is made there, and a device's read afterwards shows it
    const page = await loop(r).read(
      { hostId: HOST, id: SESSION, whose: "theirs", folder: FOLDER, title: "x", state: "waiting", online: true, at: 0, asking: [] },
      0,
      signal(),
    );
    expect(page).toMatchObject({ state: "waiting" });
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("does not mark the person's own words sent from a device (guard 3a)", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    const own = await r.ask({ type: "remote_send", requestId: "rq-send-1", hostId: HOST, session: SESSION, text: WORDS });
    expect(own).toMatchObject({ type: "remote_result", outcome: "ok" });
    wrote(r, PERSONS);
    const page = await read(r);
    expect(page.lines.at(-1)).toBe(PERSONS);
    expect(page.bySylo).toBeUndefined();
    // nothing was kept for it, so nothing can be claimed by anything later
    expect(r.kv.get("remote.said")).toBeUndefined();
    await send(r, "something else");
    wrote(r, PERSONS);
    expect((await read(r)).bySylo).toBeUndefined();
  });

  it("never takes a line at or before the newest the desk knew when the words went (guard 3b)", async () => {
    const r = await rig({ sessions: [waiting([SAID, "says: ok"])] });
    // the loop reads the session first, as it does: the newest line known is 2
    expect((await read(r)).lines).toEqual([SAID, "says: ok"]);
    await send(r, WORDS);
    expect((await read(r)).bySylo).toBeUndefined();
    wrote(r, SAID);
    const page = await read(r);
    expect(page.lines).toEqual([SAID, "says: ok", SAID]);
    expect(page.bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("asks the host where the session ends when nothing was read of it, so the person's earlier same words are not taken (guard 3b)", async () => {
    const r = await rig({ sessions: [waiting([SAID, "says: ok"])] });
    await send(r, WORDS);
    expect(r.fake.calls.map((call) => call.op)).toContain("code_session_read");
    wrote(r, SAID);
    const page = await read(r);
    expect(page.lines).toEqual([SAID, "says: ok", SAID]);
    expect(page.bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("marks one line for one send: the person's same words after it are theirs (guard 3c)", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    wrote(r, SAID, "says: running", SAID);
    const page = await read(r);
    expect(page.lines).toEqual(["you said: first thing", "says: done", SAID, "says: running", SAID]);
    expect(page.bySylo).toEqual([{ at: 2, from: ASKED }]);
    // and a read again, whole or from its end, marks the same one
    expect((await read(r, "phone", { last: true })).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("marks the line that carries the host's note about the files the words went with, and no line of other words that carries the same note", async () => {
    const note =
      // biome-ignore lint/security/noSecrets: the host's note about files, with a path.
      "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /Users/p/work/.sylo-attachments/0c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f/a.webp (picture)";
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    wrote(r, `you said: other words${note}`, `${SAID}${note}`, SAID);
    const page = await read(r);
    expect(page.lines).toHaveLength(5);
    expect(page.bySylo).toEqual([{ at: 3, from: ASKED }]);
  });

  it("marks two sends of the same words on two lines, one each, in order", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    const first: WorkSource = { app: "chat", by: "person", seq: 7 };
    const second: WorkSource = { app: "chat", by: "person", seq: 9 };
    await send(r, WORDS, "k-1", first);
    await send(r, WORDS, "k-2", second);
    wrote(r, SAID, SAID);
    expect((await read(r)).bySylo).toEqual([
      { at: 2, from: first },
      { at: 3, from: second },
    ]);
  });

  it("keeps one entry for a send repeated under its key, so the repeat does not claim a line of the person's", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS, "same-key");
    await send(r, WORDS, "same-key");
    wrote(r, SAID, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("keeps nothing for words a host refused", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    const unknown = await send(r, WORDS, "k-x", ASKED, "0a1b2c3d-0000-4000-8000-0000000000ff");
    expect(unknown).toMatchObject({ outcome: "refused" });
    expect(r.kv.get("remote.said")).toBeUndefined();
  });

  it("does not match a task's own lines, which are numbered apart from the session's", async () => {
    const tasks = [{ id: "a7f3c91e2b", kind: "agent" as const, state: "finished" as const, text: "Audit", lines: ["says: a", "says: b", "says: c", SAID] }];
    const r = await rig({ sessions: [{ ...waiting(), tasks }] });
    await read(r);
    await send(r, WORDS);
    const task = await read(r, undefined, { task: "a7f3c91e2b" });
    expect(task.lines).toEqual(["says: a", "says: b", "says: c", SAID]);
    expect(task.bySylo).toBeUndefined();
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("reads one task's lines for the loop, and a task read first leaves the session's newest line as it was", async () => {
    const tasks = [
      { id: "a7f3c91e2b", kind: "agent" as const, state: "finished" as const, text: "Audit", lines: ["says: a", "says: b", "says: c", "says: d"] },
    ];
    const r = await rig({ sessions: [{ ...waiting(), tasks }] });
    const session = {
      hostId: HOST,
      id: SESSION,
      whose: "theirs" as const,
      folder: FOLDER,
      title: "x",
      state: "waiting" as const,
      online: true,
      at: 0,
      asking: [],
    };
    expect((await loop(r).sessions(undefined, signal())).sessions.map((each) => each.id)).toContain(SESSION);
    await loop(r).read(session, undefined, signal());
    const task = await loop(r).read(session, undefined, signal(), "a7f3c91e2b");
    expect(task).toMatchObject({ lines: [{ text: "says: a" }, { text: "says: b" }, { text: "says: c" }, { text: "says: d" }] });
    expect(r.fake.calls.filter((call) => call.op === "code_session_read").at(-1)?.args).toEqual({ session: SESSION, task: "a7f3c91e2b", last: true });
    // the task's line 4 is not the session's: words sent now become the session's line 3, and that line is marked
    await send(r, WORDS);
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("reads one task of a run your Sylo started by `code_events` with the task, its newest page with no line named", async () => {
    const runTasks = [{ id: "bn62g2bmx", kind: "agent" as const, state: "finished" as const, text: "Serve", lines: ["output: ready on :4000"] }];
    const r = await rig({ hostWords: true, sessions: [waiting()], runTasks });
    const started = await loop(r).start({ hostId: HOST, folder: FOLDER, text: "Write hello.txt", mode: "default" }, "k-start", signal());
    const run = (started as { run: string }).run;
    const target = { hostId: HOST, id: run, whose: "run" as const, folder: FOLDER, title: "x", state: "working" as const, online: true, at: 0, asking: [] };
    expect(await loop(r).read(target, undefined, signal(), "bn62g2bmx")).toMatchObject({ lines: [{ text: "output: ready on :4000" }] });
    expect(await loop(r).read(target, 0, signal(), "bn62g2bmx")).toMatchObject({ lines: [{ number: 1, text: "output: ready on :4000" }] });
    expect(r.fake.calls.filter((call) => call.op === "code_events").map((call) => call.args)).toEqual([
      { run, task: "bn62g2bmx" },
      { run, task: "bn62g2bmx", after: 0 },
    ]);
  });

  it("marks the first words of a run your Sylo started, in the run's own lines", async () => {
    const r = await rig({ hostWords: true, sessions: [waiting()] });
    const started = await loop(r).start({ hostId: HOST, folder: FOLDER, text: "Write hello.txt", mode: "default" }, "k-start", signal());
    expect(started).toMatchObject({ outcome: "started" });
    const run = (started as { run: string }).run;
    r.fake.runs.get(run)?.lines.push(`you said: ${senderTag("")}Write hello.txt`, "says: on it");
    const frame = await r.ask({ type: "remote_read", requestId: "rq-run-1", hostId: HOST, run });
    expect(frame).toMatchObject({
      type: "remote_lines",
      lines: [`you said: ${senderTag("")}Write hello.txt`, "says: on it"],
      bySylo: [{ at: 0, from: ASKED }],
    });
    // a run the person started from a device is not marked
    const own = await r.ask({ type: "remote_start", requestId: "rq-start-2", hostId: HOST, folder: FOLDER, text: "Write hello.txt" });
    const mine = own.type === "remote_result" ? (own.runId as string) : "";
    r.fake.runs.get(mine)?.lines.push("you said: Write hello.txt");
    expect(await r.ask({ type: "remote_read", requestId: "rq-run-2", hostId: HOST, run: mine })).not.toHaveProperty("bySylo");
  });

  it("marks the first words of a run in the session's own transcript, which a device that lists by session reads, once the host names the run's session", async () => {
    const session = "0a1b2c3d-0000-4000-8000-00000000000a";
    const row: { hostRun?: string } & ReturnType<typeof waiting> = {
      ...waiting(["you said: earlier", "says: ok", `you said: ${senderTag("")}Write hello.txt`, "says: on it"]),
      session,
    };
    const r = await rig({ hostWords: true, sessions: [row] });
    const started = await loop(r).start({ hostId: HOST, folder: FOLDER, text: "Write hello.txt", mode: "default" }, "k-start", signal());
    const run = (started as { run: string }).run;
    r.fake.runs.get(run)?.lines.push(`you said: ${senderTag("")}Write hello.txt`);
    // the run's own lines are read first (a live view), which claims the line there
    expect(await r.ask({ type: "remote_read", requestId: "rq-run-4", hostId: HOST, run })).toMatchObject({ bySylo: [{ at: 0, from: ASKED }] });
    // before the listing names the run, the session's lines are the person's; after it, the first words are your Sylo's
    expect(await r.ask({ type: "remote_read", requestId: "rq-sess-3b", hostId: HOST, session })).not.toHaveProperty("bySylo");
    row.hostRun = run;
    await r.ask({ type: "remote_list", requestId: "rq-list-4" });
    const frame = await r.ask({ type: "remote_read", requestId: "rq-sess-4", hostId: HOST, session });
    expect(frame).toMatchObject({
      lines: ["you said: earlier", "says: ok", `you said: ${senderTag("")}Write hello.txt`, "says: on it"],
      bySylo: [{ at: 2, from: ASKED }],
    });
  });

  it("marks the words that carry an ended session on, in the run and in the session's own transcript", async () => {
    const r = await rig({ hostWords: true, sessions: [{ ...waiting(["you said: begin", "says: done"]), session: ENDED, state: "ended" as const }] });
    await r.ask({ type: "remote_list", requestId: "rq-list-1" });
    const resumed = await loop(r).resume({ hostId: HOST, session: ENDED, folder: FOLDER, text: "carry on" }, "k-resume", signal());
    expect(resumed).toMatchObject({ outcome: "started" });
    const run = (resumed as { run: string }).run;
    r.fake.runs.get(run)?.lines.push(`you said: ${senderTag("")}carry on`);
    expect(await r.ask({ type: "remote_read", requestId: "rq-run-3", hostId: HOST, run })).toMatchObject({ bySylo: [{ at: 0, from: ASKED }] });
    r.fake.grow(ENDED, `you said: ${senderTag("")}carry on`);
    const frame = await r.ask({ type: "remote_read", requestId: "rq-sess-3", hostId: HOST, session: ENDED });
    expect(frame).toMatchObject({ lines: ["you said: begin", "says: done", `you said: ${senderTag("")}carry on`], bySylo: [{ at: 2, from: ASKED }] });
  });

  it("holds the marks across a restart of the object", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv, sealer: xor(), sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
    // a woken object: a new desk on the same storage, the host's transcript as it was
    const woken = await rig({ kv, sealer: xor(), sessions: [waiting(["you said: first thing", "says: done", SAID])] });
    expect((await read(woken)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("forgets an unclaimed entry after a week", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, "old words", "k-old");
    r.now += 7 * 24 * 60 * 60_000 + 1;
    await send(r, "new words", "k-new");
    wrote(r, `you said: ${senderTag("")}old words`, `you said: ${senderTag("")}new words`);
    // the week-old entry is gone: only the newer words are the Sylo's
    expect((await read(r)).bySylo).toEqual([{ at: 3, from: ASKED }]);
  });

  it("keeps at most MAX_SAID entries, the oldest going first", () => {
    const kv = new Map<string, unknown>();
    const ledger = new SaidLedger({
      sealer: () => ({ seal: (_ctx, plaintext) => plaintext, open: (_ctx, kept) => kept }),
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      now: () => 1_000,
      log: () => undefined,
      failed: (error) => {
        throw error;
      },
    });
    for (let each = 0; each < MAX_SAID + 5; each++) {
      ledger.keep({ id: `k-${each}`, hostId: HOST, target: SESSION, text: `words ${each}`, after: 0, at: 1_000 });
    }
    expect(ledger.size).toBe(MAX_SAID);
    // the first five went: the sixth is the oldest, so it is the one a line of its words claims
    expect(ledger.marksOf(HOST, SESSION, ["you said: words 0", "you said: words 5"], [1, 2])).toEqual([{ at: 1 }]);
  });

  it("does not let a session's twin of a run's words claim a line from before the run", () => {
    const kv = new Map<string, unknown>();
    const ledger = new SaidLedger({
      sealer: () => ({ seal: (_ctx, plaintext) => plaintext, open: (_ctx, kept) => kept }),
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      now: () => 1_000,
      log: () => undefined,
      failed: (error) => {
        throw error;
      },
    });
    ledger.keep({ id: "k-run", hostId: HOST, target: "r0123", text: "same words", after: 5, at: 1_000, keep: true });
    ledger.link(HOST, "r0123", SESSION);
    expect(ledger.marksOf(HOST, SESSION, ["you said: same words", "you said: same words"], [3, 7])).toEqual([{ at: 1 }]);
  });
});

/** A host that takes the call and never answers: the call's own signal is the only end it has. */
function silent(r: Rig, op: string): () => void {
  const real = r.fake.receive.bind(r.fake);
  const spy = vi.spyOn(r.fake, "receive").mockImplementation((call) => (call.op === op ? new Promise(() => undefined) : real(call)));
  return () => spy.mockRestore();
}

describe("what a send costs, and what cannot fail it", () => {
  it("waits only a moment for the look at where the session ends, and a host that does not answer it still gets the send", async () => {
    const r = await rig({ sessions: [waiting()] });
    const restore = silent(r, "code_session_read");
    const started = Date.now();
    expect(await send(r, WORDS)).toMatchObject({ outcome: "done" });
    expect(Date.now() - started).toBeLessThan(NEWEST_MS + 1500);
    expect(r.fake.said).toEqual([{ to: SESSION, text: GIVEN }]);
    restore();
    // the words are kept all the same: the desk read nothing of the session, so they are after line 0
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  }, 15_000);

  it("looks where the session ends once for a session, not for each send", async () => {
    const r = await rig({ sessions: [waiting()] });
    await send(r, "first words", "k-1");
    await send(r, "second words", "k-2");
    expect(r.fake.calls.filter((call) => call.op === "code_session_read")).toHaveLength(1);
  });

  it("does not look at a session before the send's own refusals", async () => {
    const r = await rig({ sessions: [waiting()] });
    const stranger = await send(r, WORDS, "k-s", ASKED, "0a1b2c3d-0000-4000-8000-0000000000ee");
    expect(stranger).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(r.fake.calls.filter((call) => call.op === "code_session_read")).toEqual([]);
  });

  it("keeps the words of a call that dropped mid-call, which may or may not have gone", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    const restore = silent(r, "code_session_type");
    const dropped = await loop(r).send({ hostId: HOST, target: SESSION, folder: FOLDER, text: WORDS }, "k-drop", AbortSignal.timeout(150));
    expect(dropped.outcome).not.toBe("done");
    restore();
    // the host wrote the line after all
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
  });

  it("keeps nothing for a call that threw before it left: the person's same words afterwards are theirs", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    // the host dropped between the check and the call
    const real = r.hosts.callOn.bind(r.hosts);
    const spy = vi.spyOn(r.hosts, "callOn").mockImplementation((hostId, work, call, options, first) => {
      if (call.op === "code_session_type") {
        throw new Error("unreachable");
      }
      return real(hostId, work, call, options, first);
    });
    const dropped = await send(r, WORDS);
    expect(dropped.outcome).not.toBe("done");
    spy.mockRestore();
    expect(r.kv.get("remote.said")).toBeUndefined();
    wrote(r, SAID);
    expect((await read(r)).bySylo).toBeUndefined();
  });

  it("does not wait for a host that was slow to say where the session ends on every send", async () => {
    const r = await rig({ sessions: [waiting()] });
    const restore = silent(r, "code_session_read");
    const looks = vi.spyOn(r.hosts, "callOn");
    await send(r, "first words", "k-1");
    const started = Date.now();
    expect(await send(r, "second words", "k-2")).toMatchObject({ outcome: "done" });
    expect(Date.now() - started).toBeLessThan(NEWEST_MS / 2);
    restore();
    expect(looks.mock.calls.filter(([, , call]) => call.op === "code_session_read")).toHaveLength(1);
  }, 15_000);

  it("is not failed by storage that refuses the entries: the words went, and the caller is told so", async () => {
    const failures: unknown[] = [];
    const kv = new Map<string, unknown>();
    const set = kv.set.bind(kv);
    kv.set = (key, value) => {
      if (key === "remote.said") {
        throw new Error("value too large");
      }
      return set(key, value);
    };
    const r = await rig({ kv, sessions: [waiting()], onFailed: (error) => void failures.push(error) });
    await read(r);
    expect(await send(r, WORDS)).toMatchObject({ outcome: "done" });
    expect(failures).toHaveLength(1);
    // the entry is held in memory, so the read still marks the line; a second failing save is not reported again
    wrote(r, SAID);
    expect((await read(r)).bySylo).toEqual([{ at: 2, from: ASKED }]);
    expect(failures).toHaveLength(1);
  });
});

describe("a resume and a device's carry-on", () => {
  it("looks at the session's end only once the start's own refusals are behind it", async () => {
    const other = "0a1b2c3d-0000-4000-8000-00000000000a";
    const r = await rig({
      hostWords: true,
      sessions: [
        { ...waiting(["you said: begin"]), session: ENDED, state: "ended" as const },
        { ...waiting(["you said: begin"]), session: other, state: "ended" as const },
      ],
    });
    await r.ask({ type: "remote_list", requestId: "rq-list-9" });
    const first = await loop(r).resume({ hostId: HOST, session: ENDED, folder: FOLDER, text: "carry on" }, "k-same", signal());
    expect(first).toMatchObject({ outcome: "started" });
    expect(r.fake.calls.filter((call) => call.op === "code_session_read")).toHaveLength(1);
    // the same approval again, for a session nothing was read of: the repeat is the run already made, and the host is not asked anything
    const again = await loop(r).resume({ hostId: HOST, session: other, folder: FOLDER, text: "carry on" }, "k-same", signal());
    expect(again).toMatchObject({ outcome: "started", run: (first as { run: string }).run });
    expect(r.fake.calls.filter((call) => call.op === "code_session_read")).toHaveLength(1);
  });

  it("does not mark the words a device carries an ended session on with", async () => {
    const r = await rig({ hostWords: true, sessions: [{ ...waiting(["you said: begin"]), session: ENDED, state: "ended" as const }] });
    await r.ask({ type: "remote_list", requestId: "rq-list-10" });
    const answer = await r.ask({ type: "remote_send", requestId: "rq-carry-1", hostId: HOST, session: ENDED, text: "carry on" });
    expect(answer).toMatchObject({ type: "remote_result", outcome: "ok" });
    const run = answer.type === "remote_result" ? (answer.runId as string) : "";
    r.fake.runs.get(run)?.lines.push(`you said: ${senderTag("")}carry on`);
    r.fake.grow(ENDED, `you said: ${senderTag("")}carry on`);
    expect(await r.ask({ type: "remote_read", requestId: "rq-carry-run", hostId: HOST, run })).not.toHaveProperty("bySylo");
    expect(await r.ask({ type: "remote_read", requestId: "rq-carry-sess", hostId: HOST, session: ENDED })).not.toHaveProperty("bySylo");
    expect(r.kv.get("remote.said")).toBeUndefined();
  });
});

describe("the size of what is kept", () => {
  const ledger = (kv: Map<string, unknown>) =>
    new SaidLedger({
      sealer: () => ({ seal: (_ctx, plaintext) => plaintext, open: (_ctx, kept) => kept }),
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      now: () => 1_000,
      log: () => undefined,
      failed: (error) => {
        throw error;
      },
    });

  it("holds the sealed value to a byte budget, the oldest unclaimed words going first and a claimed entry staying", () => {
    const kv = new Map<string, unknown>();
    const kept = ledger(kv);
    kept.keep({ id: "claimed", hostId: HOST, target: SESSION, text: "short words", after: 0, at: 1_000 });
    expect(kept.marksOf(HOST, SESSION, ["you said: short words"], [1])).toEqual([{ at: 0 }]);
    const long = "word ".repeat(2_400).trim();
    for (let each = 0; each < 80; each++) {
      kept.keep({ id: `long-${each}`, hostId: HOST, target: SESSION, text: `${long} ${each}`, after: 1, at: 1_000 + each });
    }
    expect((kv.get("remote.said") as Uint8Array).length).toBeLessThanOrEqual(MAX_SAID_BYTES);
    expect(kept.size).toBeLessThan(80);
    // the claimed entry's mark outlives the unclaimed words that were dropped
    expect(kept.marksOf(HOST, SESSION, ["you said: short words"], [1])).toEqual([{ at: 0 }]);
    // and the newest words are still waiting for their line
    expect(kept.marksOf(HOST, SESSION, [`you said: ${long} 79`], [5])).toEqual([{ at: 0 }]);
  });
});

describe("what is kept (guard 4)", () => {
  it("holds the words and the source only as sealed bytes, and drops the words once a line has claimed them", async () => {
    const kv = new Map<string, unknown>();
    const logged: [string, unknown][] = [];
    const sealer = xor();
    const r = await rig({ kv, sealer, logged, sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    const kept = kv.get("remote.said") as Uint8Array;
    expect(kept).toBeInstanceOf(Uint8Array);
    const raw = new TextDecoder("latin1").decode(kept);
    expect(raw).not.toContain(WORDS);
    expect(raw).not.toContain("seq");
    expect(raw).not.toContain("chat");
    // sealed, not lost: opened, the words and the source are there until a line claims them
    const kept2 = (): Uint8Array => kv.get("remote.said") as Uint8Array;
    const opened = (): string => new TextDecoder().decode(sealer.open({ use: "record", scope: "core", kind: "remote-runs", id: "said", version: 1 }, kept2()));
    expect(opened()).toContain(WORDS);
    expect(opened()).toContain('"seq":7');
    wrote(r, SAID);
    await read(r);
    expect(opened()).not.toContain(WORDS);
    expect(opened()).toContain('"seq":7');
    expect(new TextDecoder("latin1").decode(kept2())).not.toContain("seq");
    // and no log line of it holds the words or the source: counts only
    const lines = JSON.stringify(logged);
    expect(lines).not.toContain(WORDS);
    expect(lines).not.toContain('"seq":7');
    expect(logged.filter(([event, fields]) => event === "remote.load" && (fields as { what?: string }).what === "said")).toEqual([
      ["remote.load", { what: "said", claimed: 1 }],
    ]);
  });
});

describe("what a connection that does not speak the capability is sent (guard 5)", () => {
  it("is the same read without bySylo, which its schema takes, and one that speaks it is sent the marks", async () => {
    const r = await rig({ sessions: [waiting()] });
    await read(r);
    await send(r, WORDS);
    wrote(r, SAID);
    const frame = await r.ask({ type: "remote_read", requestId: "rq-read-x", hostId: HOST, session: SESSION });
    const speaks = JSON.parse(encodeServerFrame(frame as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set(["remote_by_sylo"]) }));
    expect(speaks.bySylo).toEqual([{ at: 2, from: ASKED }]);
    const lacks = JSON.parse(encodeServerFrame(frame as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set<string>() }));
    expect(lacks).not.toHaveProperty("bySylo");
    expect(lacks.lines).toEqual(speaks.lines);
  });
});

describe("what a send can reach (guard 1)", () => {
  it("reaches no session that no host of the person's lists, and no computer that is not theirs", async () => {
    const r = await rig({ sessions: [waiting()] });
    const stranger = "0a1b2c3d-0000-4000-8000-0000000000ee";
    const unlisted = await send(r, WORDS, "k-1", ASKED, stranger);
    expect(unlisted).toMatchObject({ outcome: "refused", code: "not_found" });
    // a computer that is not one of the person's
    const elsewhere = await loop(r).send({ hostId: "mac-9", target: SESSION, folder: FOLDER, text: WORDS }, "k-2", signal());
    expect(elsewhere.outcome).not.toBe("done");
    expect(r.fake.calls.filter((call) => call.op === "code_session_send" || call.op === "code_session_type")).toEqual([]);
    expect(r.fake.said).toEqual([]);
    expect(r.kv.get("remote.said")).toBeUndefined();
  });
});
