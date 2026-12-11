// Remote's desk (client protocol, rules 843 to 848) against the real hosts core and a scripted code host: what a device asks, what a host reports,
// and what is kept.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  MAX_REMOTE_FILE_BYTES,
  type RemoteFileFindFrame,
  type RemoteFileFrame,
  type RemoteFolderOpenFrame,
  type RemotePictureFrame,
  remoteStartFrameSchema,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { REMOTE_SESSION_KEY } from "@sylo/protocol/client/notice";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it, vi } from "vitest";
import {
  foldersOff,
  forModel,
  LINE_POINTS,
  LINES_POINTS,
  parseFileFound,
  parseFilePart,
  parseFolderList,
  parseFolders,
  parseRead,
  parseSearch,
  parseSessions,
  parseSetup,
} from "./remote.ts";
import { CODE_OPS, pictureKey } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig, SESSION, start } from "./test-remote.ts";

describe("a run that asks nothing before a tool (client protocol rule 844, device-host rule 43)", () => {
  const Command = { signal: new AbortController().signal, origin: "turn", steered: false } as const;
  const unasked = (r: Awaited<ReturnType<typeof rig>>, requestId: string) =>
    r.ask({ type: "remote_start", requestId, hostId: HOST, folder: FOLDER, text: "Go.", mode: "bypassPermissions" });

  it("gives the host the mode a device named, and keeps that the run was started so", async () => {
    const r = await rig();
    const answer = await unasked(r, "rq-1");
    expect(answer).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls[0]?.args).toMatchObject({ folder: FOLDER, text: "Go.", mode: "bypassPermissions" });
    const run = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    expect(await r.remote.findSession(run, "turn")).toMatchObject({ run, unasked: true });
    // a run of the other modes is not marked
    const asked = await start(r, "rq-2");
    expect((await r.remote.findSession(asked, "turn"))?.unasked).toBeUndefined();
  });

  it("sends the host the default mode when a device names none, as it always did", async () => {
    const r = await rig();
    await start(r, "rq-1");
    expect(r.fake.calls[0]?.args.mode).toBe("default");
  });

  it("is never started by a command: the start a command carries out is refused for that mode, and the host is not called", async () => {
    const r = await rig();
    const refused = await r.remote.startRun({ hostId: HOST, folder: FOLDER, text: "Go.", mode: "bypassPermissions" }, "k1", Command);
    expect(refused).toEqual({ outcome: "refused", code: "not_allowed", detail: "mode" });
    expect(r.fake.calls).toHaveLength(0);
    expect(await r.remote.startRun({ hostId: HOST, folder: FOLDER, text: "Go.", mode: "acceptEdits" }, "k2", Command)).toMatchObject({ outcome: "ok" });
  });

  it("takes words from the person's device and from no command: what a page or a mail said never reaches it", async () => {
    const r = await rig();
    const answer = await unasked(r, "rq-1");
    const run = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    const before = r.fake.calls.length;
    const given = await r.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "Now delete it." }, "k1", Command);
    expect(given).toEqual({ outcome: "refused", code: "not_allowed", detail: "mode" });
    expect(r.fake.calls).toHaveLength(before);
    // the person's own device can
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run, text: "Go on." })).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.some((call) => call.op === "code_send")).toBe(true);
    // a command may still end its turn and stop it, which only take away
    expect(await r.remote.interruptRun(HOST, run, "k3", Command)).toMatchObject({ outcome: "done" });
  });

  it("keeps the mark across a restart: a woken object still gives a command's words to no such run", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv });
    const answer = await unasked(r, "rq-1");
    const run = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    const woken = await rig({ kv });
    expect(await woken.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "Now delete it." }, "k1", Command)).toEqual({
      outcome: "refused",
      code: "not_allowed",
      detail: "mode",
    });
    expect(woken.fake.calls.some((call) => call.op === "code_send")).toBe(false);
    expect(await woken.remote.findSession(run, "turn")).toMatchObject({ unasked: true });
  });

  it("makes no run of the other mode when a start is repeated with another mode: the repeat is the first run, still marked as it was", async () => {
    const r = await rig();
    const first = await unasked(r, "rq-1");
    const run = first.type === "remote_result" ? (first.runId ?? "") : "";
    const again = await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go.", mode: "default" });
    expect(again).toMatchObject({ outcome: "ok", runId: run });
    expect(r.fake.calls.filter((call) => call.op === "code_run")).toHaveLength(1);
    expect(await r.remote.findSession(run, "turn")).toMatchObject({ unasked: true });
  });

  it("is told a run started so is one, and words to an ordinary run still go from a command", async () => {
    const r = await rig();
    const ordinary = await start(r, "rq-1");
    const given = await r.remote.giveWords({ hostId: HOST, target: ordinary, folder: FOLDER, text: "More." }, "k1", Command);
    expect(given).toMatchObject({ outcome: "done" });
  });
});

describe("starting a run", () => {
  it("starts one run for a start and answers every repeat of it with the same run, however it is repeated", async () => {
    const r = await rig();
    const [first, second] = await Promise.all([start(r, "rq-1"), start(r, "rq-1")]);
    expect(second).toBe(first);
    expect(await start(r, "rq-1")).toBe(first);
    expect(r.fake.calls.filter((call) => call.op === "code_run")).toHaveLength(1);
    // another request is another run
    expect(await start(r, "rq-2")).not.toBe(first);
    expect(r.fake.calls.filter((call) => call.op === "code_run")).toHaveLength(2);
  });

  it("sends the folder, the words, the mode and the model, with default as the mode when none is given", async () => {
    const r = await rig();
    await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go.", model: "sonnet" });
    await r.ask({ type: "remote_start", requestId: "rq-2", hostId: HOST, folder: FOLDER, text: "Go.", mode: "acceptEdits" });
    expect(r.fake.calls[0]?.args).toMatchObject({ folder: FOLDER, text: "Go.", mode: "default", model: "sonnet" });
    expect(r.fake.calls[1]?.args).toMatchObject({ folder: FOLDER, text: "Go.", mode: "acceptEdits" });
    expect(r.fake.calls[1]?.args).not.toHaveProperty("model");
  });

  it("passes any model name on as the host's model, and starts `default` as no model (rule 1044)", async () => {
    const r = await rig();
    await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go.", model: "opus[1m]" });
    await r.ask({ type: "remote_start", requestId: "rq-2", hostId: HOST, folder: FOLDER, text: "Go.", model: "default" });
    expect(r.fake.calls[0]?.args).toMatchObject({ model: "opus[1m]" });
    expect(r.fake.calls[1]?.args).not.toHaveProperty("model");
  });

  it("names the run for the host with a key made from the request, so a retry that reaches the host later is the run it made", async () => {
    const r = await rig();
    const run = await start(r, "request-id-0001");
    expect(r.fake.calls[0]?.args.key).toBe("request-id-0001");
    // an id that is not a key (too short, or other characters) is made one, the same each time
    await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go." });
    await r.ask({ type: "remote_start", requestId: "a b/c d", hostId: HOST, folder: FOLDER, text: "Go." });
    const made = r.fake.calls.map((call) => call.args.key);
    expect(made[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(made[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(made[1]).not.toBe(made[2]);
    // the host, given the key again with the same arguments, gives the run it started; with other arguments it refuses
    const again = await r.fake.receive({
      type: "host_call",
      callId: "c-again",
      op: "code_run",
      args: { ...r.fake.calls[0]?.args },
      budgetMs: 1000,
      origin: "turn",
      work: "w-again",
    });
    expect(JSON.stringify(again.result)).toContain(run);
    expect([...r.fake.runs.keys()]).toHaveLength(3);
  });

  it("sends no key to a host from before device host 1.4, which refuses a member it does not know", async () => {
    const r = await rig({ hostMinor: 90 });
    await start(r, "request-id-0002");
    expect(r.fake.calls[0]?.args).toEqual({ folder: FOLDER, text: "Fix the failing test\nthen run it", mode: "default" });
    const current = await rig({ hostMinor: 91 });
    await start(current, "request-id-0003");
    expect(current.fake.calls[0]?.args.key).toBe("request-id-0003");
  });

  it("keeps the whole folder for the run and cuts it only for the list", async () => {
    const r = await rig();
    const folder = `~/${"a".repeat(400)}`;
    const answer = await r.ask({ type: "remote_start", requestId: "long-folder-1", hostId: HOST, folder, text: "Go." });
    const run = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    const listed = await r.ask({ type: "remote_list", requestId: "q1" });
    const shown = listed.type === "remote_sessions" ? listed.sessions.find((each) => each.run === run)?.folder : undefined;
    expect([...(shown ?? "")].length).toBeLessThanOrEqual(256);
    await r.ask({ type: "remote_send", requestId: "send-long-1", hostId: HOST, run, text: "More." });
    expect(r.fake.calls.find((call) => call.op === "code_send")?.args).toMatchObject({ folder });
  });

  it("keeps the starts across a restart: a repeat after the object woke is the same run", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv });
    const run = await start(r, "rq-1");
    const woken = await rig({ kv });
    expect(await start(woken, "rq-1")).toBe(run);
    expect(woken.fake.calls).toEqual([]);
  });

  it("refuses with the host's code and its detail, and with offline, no_keys and unsupported before any call", async () => {
    const r = await rig({ ops: ["status"] });
    expect(await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go." })).toEqual({
      type: "remote_result",
      requestId: "rq-1",
      outcome: "refused",
      code: "unsupported",
    });
    const on = await rig();
    expect(await on.ask({ type: "remote_start", requestId: "rq-2", hostId: "other-mac", folder: FOLDER, text: "Go." })).toMatchObject({
      outcome: "refused",
      code: "offline",
    });
    on.keys = false;
    expect(await on.ask({ type: "remote_start", requestId: "rq-3", hostId: HOST, folder: FOLDER, text: "Go." })).toMatchObject({
      outcome: "refused",
      code: "no_keys",
    });
    expect(on.fake.calls).toEqual([]);
    on.keys = true;
    on.hosts.closed(HOST);
    expect(await on.ask({ type: "remote_start", requestId: "rq-4", hostId: HOST, folder: FOLDER, text: "Go." })).toMatchObject({
      outcome: "refused",
      code: "offline",
    });
  });

  it("keeps one op row for every host call's answer, a refusal before the call included", async () => {
    // A host that does not list the op: the refusal is the seam's, before any call, and it is a row the reply can cite.
    const r = await rig({ ops: ["status"] });
    await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go." });
    expect(r.remote.opRows()).toContainEqual({
      id: expect.any(String),
      op: "code_run",
      target: FOLDER,
      outcome: "refused",
      code: "unsupported",
      text: "Their Mac doesn't offer that right now.",
    });
    expect(r.fake.calls).toEqual([]);
    // The keys away, and a host that is not connected, are rows too.
    const on = await rig();
    on.keys = false;
    await on.ask({ type: "remote_start", requestId: "rq-2", hostId: HOST, folder: FOLDER, text: "Go." });
    expect(on.remote.opRows()).toContainEqual(expect.objectContaining({ op: "code_run", outcome: "refused", code: "no_keys" }));
    on.keys = true;
    on.hosts.closed(HOST);
    await on.ask({ type: "remote_start", requestId: "rq-3", hostId: HOST, folder: FOLDER, text: "Go." });
    expect(on.remote.opRows()).toContainEqual(expect.objectContaining({ op: "code_run", outcome: "refused", code: "offline" }));
  });

  it("keeps a long answer line short, so the sealed ledger stays readable", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv });
    const long = `~/${"a".repeat(900)}`;
    r.remote.noteCall({ op: "code_exec", args: { folder: long } }, { outcome: "done", text: "x".repeat(5000) });
    const row = r.remote.opRows().find((each) => each.op === "code_exec");
    expect(row?.text.length).toBeLessThanOrEqual(240);
    expect(row?.target.length).toBeLessThanOrEqual(200);
    // The same rows read back after a restart: one over-long line never made the value unreadable.
    const woken = await rig({ kv });
    expect(woken.remote.opRows().find((each) => each.op === "code_exec")).toMatchObject({ outcome: "done" });
  });

  it("writes one row for a send refused before any call, and none for the capability it probed", async () => {
    // A host that lists no `code_folders` cannot take a mode with a send (device-host spec 1.46): the send is refused, and that refusal is its one row.
    const ops = deviceHostOps.filter((op) => op !== "code_folders");
    const r = await rig({ ops });
    const run = await start(r, "rq-1");
    const sent = await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run, text: "Go on.", mode: "default" });
    expect(sent).toMatchObject({ outcome: "refused", code: "unsupported" });
    const rows = r.remote.opRows().filter((row) => row.op === "code_send");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: run, outcome: "refused", code: "unsupported" });
    // The probe of `code_folders` wrote nothing, and no call of it went: a probe is not an op of the chat.
    expect(r.remote.opRows().filter((row) => row.op === "code_folders")).toEqual([]);
    expect(r.fake.calls.filter((call) => call.op === "code_folders")).toEqual([]);
  });

  it("writes no row for a listing probe that decides against the call", async () => {
    const ops = deviceHostOps.filter((op) => op !== "code_folders");
    const r = await rig({ ops });
    expect(await r.remote.knownFolders(HOST, "turn")).toBeUndefined();
    expect(r.remote.opRows()).toEqual([]);
  });

  it("keeps a mac hand's call as one row, and a failed row when it threw before an answer", async () => {
    const r = await rig();
    r.remote.noteCall({ op: "code_exec", args: { folder: "~/Sylo", code: "ls" } }, { outcome: "done", text: "a.txt\nb.txt" });
    expect(r.remote.opRows()).toContainEqual(expect.objectContaining({ op: "code_exec", target: "~/Sylo", outcome: "done", text: "a.txt" }));
    r.remote.noteCall({ op: "files_write", args: { path: "~/Sylo/notes.txt" } }, undefined);
    expect(r.remote.opRows()).toContainEqual(expect.objectContaining({ op: "files_write", target: "~/Sylo/notes.txt", outcome: "failed", code: "failed" }));
  });

  it("keeps a row for a call that came back done, and the rows survive a restart", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv });
    const run = await start(r, "rq-1");
    const row = r.remote.opRows().find((each) => each.op === "code_run" && each.outcome === "done");
    expect(row).toMatchObject({ target: FOLDER, outcome: "done" });
    expect(row?.text).toContain(`Started run ${run}`);
    const woken = await rig({ kv });
    expect(woken.remote.opRows()).toContainEqual(row);
  });
});

describe("op ids across a reload", () => {
  it("never gives two rows one id when rows were written while the keys were away", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    first.remote.noteCall({ op: "code_exec", args: { folder: "~/a" } }, { outcome: "done", text: "one" });
    first.remote.noteCall({ op: "code_exec", args: { folder: "~/b" } }, { outcome: "done", text: "two" });
    const saved = first.remote.opRows();
    expect(saved.map((row) => row.id)).toEqual(["w1", "w2"]);
    // A restart whose keys are away: the attempt is a row, numbered in memory only.
    const woken = await rig({ kv });
    woken.keys = false;
    woken.remote.noteCall({ op: "code_exec", args: { folder: "~/c" } }, { outcome: "refused", code: "no_keys" });
    woken.keys = true;
    const rows = woken.remote.opRows();
    // The saved rows keep their ids, the new row follows them, and no id is used twice.
    expect(rows.slice(0, 2)).toEqual(saved);
    expect(rows.map((row) => row.id)).toEqual(["w1", "w2", "w3"]);
    expect(rows[2]).toMatchObject({ target: "~/c", code: "no_keys" });
    // The next row continues the sequence, and a later restart reads the same rows.
    woken.remote.noteCall({ op: "code_exec", args: { folder: "~/d" } }, { outcome: "done", text: "four" });
    expect(woken.remote.opRows().map((row) => row.id)).toEqual(["w1", "w2", "w3", "w4"]);
    expect((await rig({ kv })).remote.opRows().map((row) => row.id)).toEqual(["w1", "w2", "w3", "w4"]);
  });
});

describe("listing", () => {
  it("lists the runs and the person's sessions, last active first, and the runs offline when their host is", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "Tidy the docs", state: "waiting", minutes: 3 }] });
    const run = await start(r);
    r.now += 60_000;
    const listed = await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(listed).toEqual({
      type: "remote_sessions",
      requestId: "rq-list",
      sessions: [
        { hostId: HOST, run, runId: run, folder: FOLDER, title: "Fix the failing test", state: "working", at: 1_000_000 },
        { hostId: HOST, session: SESSION, folder: "~/Developer/site", title: "Tidy the docs", state: "waiting", at: 1_060_000 - 180_000 },
      ].sort((a, b) => b.at - a.at),
    });
    r.hosts.closed(HOST);
    const away = await r.ask({ type: "remote_list", requestId: "rq-2" });
    expect(away).toMatchObject({ sessions: [{ run, state: "offline" }] });
  });

  it("names the folders of the sessions it last listed for the intake: last path part only, newest first, within the window, once each, at most max", async () => {
    const sessions = [
      { session: SESSION, folder: "~/Developer/test-billing-page/", first: "Billing", state: "waiting" as const, minutes: 3 },
      { session: "0a1b2c3d-0000-4000-8000-000000000002", folder: "~/Developer/docs-site", first: "Docs", state: "waiting" as const, minutes: 1 },
      { session: "0a1b2c3d-0000-4000-8000-000000000003", folder: "~/Other/docs-site", first: "Docs again", state: "waiting" as const, minutes: 2 },
      { session: "0a1b2c3d-0000-4000-8000-000000000004", folder: "~/Developer/old-work", first: "Old", state: "waiting" as const, minutes: 600 },
    ];
    const r = await rig({ sessions });
    r.now = 100_000_000;
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(r.remote.recentFolders(6 * 3_600_000, 12)).toEqual(["docs-site", "test-billing-page"]);
    expect(r.remote.recentFolders(6 * 3_600_000, 1)).toEqual(["docs-site"]);
  });

  it("keeps when a host last answered a listing, so a session ask lists again only when that is old, and a listing with no answer leaves it", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "Tidy the docs", state: "waiting", minutes: 3 }] });
    expect(r.remote.listedAt()).toBeUndefined();
    r.now = 5_000_000;
    await r.ask({ type: "remote_list", requestId: "rq-1" });
    expect(r.remote.listedAt()).toBe(5_000_000);
    r.now += 90_000;
    r.hosts.closed(HOST);
    await r.ask({ type: "remote_list", requestId: "rq-2" });
    expect(r.remote.listedAt()).toBe(5_000_000);
  });

  it("lists nothing, asking nobody, while the keys are not held", async () => {
    const r = await rig();
    r.keys = false;
    expect(await r.ask({ type: "remote_list", requestId: "rq-1" })).toMatchObject({ type: "remote_result", outcome: "refused", code: "no_keys" });
    expect(r.fake.calls).toEqual([]);
  });
});

describe("reading", () => {
  it("reads a run's lines after a cursor and the same ones again for the same cursor: a resume loses and repeats nothing", async () => {
    const r = await rig({ script: [{ say: "Reading the test." }, { say: "Found the bug." }, { say: "Fixed it." }, { end: 0 }] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    await r.told(await r.fake.tick());
    const read = (after: number) => r.ask({ type: "remote_read", requestId: `rq-${after}-${r.frames.length}`, hostId: HOST, run, after });
    const first = await read(0);
    expect(first).toMatchObject({
      type: "remote_lines",
      lines: ["You: Fix the failing test", "Reading the test.", "Found the bug."],
      cursor: 3,
      state: "working",
      more: false,
    });
    expect(await read(0)).toMatchObject({ lines: ["You: Fix the failing test", "Reading the test.", "Found the bug."], cursor: 3 });
    await r.told(await r.fake.tick());
    await r.told(await r.fake.tick());
    const rest = await read(3);
    expect(rest).toMatchObject({ lines: ["Fixed it.", "The run finished."], cursor: 5, state: "ended" });
    expect(await read(5)).toMatchObject({ lines: [], cursor: 5, state: "ended" });
  });

  it("tells a wake whether a background task of a run still runs, from the run's newest page", async () => {
    const tasks = [{ id: "ab12cd34ef", kind: "shell" as const, state: "running" as const, text: "sleep 40", lines: [] }];
    const r = await rig({ script: [{ say: "Started it." }, { wait: true }], runTasks: tasks });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await r.remote.glimpse(HOST, run, AbortSignal.timeout(3000))).toMatchObject({ running: true });
    const idle = await rig({ script: [{ say: "Done." }, { wait: true }], runTasks: [{ ...(tasks[0] as (typeof tasks)[0]), state: "finished" as const }] });
    const other = await start(idle);
    await idle.told(await idle.fake.tick());
    expect(await idle.remote.glimpse(HOST, other, AbortSignal.timeout(3000))).toMatchObject({ running: false });
  });

  it("pages a long run at 60 lines with the cursor at the last line given, so the next read picks up the next line", async () => {
    const r = await rig({ script: Array.from({ length: 80 }, (_, index) => ({ say: `line ${index}` })) });
    const run = await start(r);
    for (let index = 0; index < 80; index++) {
      await r.told(await r.fake.tick());
    }
    const page = await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, run });
    expect(page).toMatchObject({ type: "remote_lines", cursor: 60, more: true });
    const next = await r.ask({ type: "remote_read", requestId: "rq-2", hostId: HOST, run, after: 60 });
    expect(next).toMatchObject({ cursor: 81, more: false });
    expect(next.type === "remote_lines" ? next.lines[0] : "").toBe("line 59");
    expect(page.type === "remote_lines" ? page.lines.at(-1) : "").toBe("line 58");
  });

  it("reads a session the person started, and answers not_found as the host says it", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1, lines: ["a", "b"] }] });
    expect(await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, session: SESSION, after: 1 })).toMatchObject({
      lines: ["b"],
      cursor: 2,
      state: "working",
    });
    expect(await r.ask({ type: "remote_read", requestId: "rq-2", hostId: HOST, session: "0a1b2c3d-0000-4000-8000-0000000000ff" })).toMatchObject({
      type: "remote_result",
      outcome: "refused",
      code: "not_found",
    });
  });

  it("is the truth after a gap in a host's numbered reports: the host's words end a run the reports never said ended", async () => {
    const r = await rig({ script: [{ end: 3 }] });
    r.fake.numbered();
    const run = await start(r);
    await r.fake.tick();
    // the end report was lost on the way; the read finds it
    expect(await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, run })).toMatchObject({ state: "ended" });
    expect(await r.ask({ type: "remote_list", requestId: "rq-2" })).toMatchObject({ sessions: [{ run, state: "ended" }] });
  });
});

describe("a run's final report", () => {
  it("ends the run with its exit, and a late working report does not bring it back", async () => {
    const r = await rig({});
    const run = await start(r);
    await r.remote.reported(HOST, { type: "host_code", run, event: "result", cursor: 7, exit: 2 });
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working", cursor: 3 });
    expect(await r.ask({ type: "remote_list", requestId: "rq-1" })).toMatchObject({ sessions: [{ run, state: "ended" }] });
  });
});

describe("a card number typed in the Code composer", () => {
  // The payment processors' public test number: no one's card.
  it("reaches the coding program masked, in the words that start a session and in the words sent to a run or a session", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "x", state: "waiting", minutes: 1 }] });
    const started = await r.ask({
      type: "remote_start",
      requestId: "rq-0",
      hostId: HOST,
      folder: FOLDER,
      text: "Charge 4242424242424242 12/27 123 in the test",
    });
    expect(started).toMatchObject({ outcome: "ok" });
    const run = (started as { readonly runId: string }).runId;
    expect(r.fake.calls.find((call) => call.op === "code_run")?.args).toMatchObject({ text: "Charge [card number] in the test" });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "and 4242.4242.4242.4242 too" })).toMatchObject({ outcome: "ok" });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "my card is 5555 5555 5555 4444" })).toMatchObject({
      outcome: "ok",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, run, text: "Order 1234 5678 9012 3456 is fine." })).toMatchObject({
      outcome: "ok",
    });
    expect(r.fake.said.map((said) => said.text)).toEqual(expect.arrayContaining(["and [card number] too", "Order 1234 5678 9012 3456 is fine."]));
    expect(JSON.stringify(r.fake.calls)).toContain("my card is [card number]");
    expect(JSON.stringify([r.fake.calls, r.fake.said])).not.toMatch(/4242|5555/u);
  });
});

describe("words and interrupts", () => {
  it("gives a run words in the folder it works in and a session words in its own, and ends a turn", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "x", state: "waiting", minutes: 1 }] });
    const run = await start(r);
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "Also add a test." })).toEqual({
      type: "remote_result",
      requestId: "rq-1",
      outcome: "ok",
    });
    expect(r.fake.said).toEqual([{ to: run, text: "Also add a test." }]);
    expect(r.fake.calls.find((call) => call.op === "code_send")?.args).toMatchObject({ run, folder: FOLDER });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Thanks." })).toMatchObject({ outcome: "ok" });
    // A session's words are the person's own typed words (rule 64), and go as `code_session_type`.
    expect(r.fake.calls.find((call) => call.op === "code_session_type")?.args).toMatchObject({ session: SESSION, folder: "~/Developer/site" });
    expect(r.fake.calls.some((call) => call.op === "code_session_send")).toBe(false);
    expect(await r.ask({ type: "remote_interrupt", requestId: "rq-3", hostId: HOST, run })).toMatchObject({ outcome: "ok" });
    // a run this object never started has no folder to name
    expect(await r.ask({ type: "remote_send", requestId: "rq-4", hostId: HOST, run: "r0000000000000fff", text: "Hi." })).toMatchObject({
      outcome: "refused",
      code: "not_found",
    });
  });

  it("tells a send to a run that ended before it had a session to carry on: not_allowed, ended", async () => {
    const r = await rig({ script: [{ end: 0 }], noSession: true });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More." })).toEqual({
      type: "remote_result",
      requestId: "rq-1",
      outcome: "refused",
      code: "not_allowed",
      detail: "ended",
    });
    expect(await r.ask({ type: "remote_list", requestId: "rq-2" })).toMatchObject({ sessions: [{ run, state: "ended" }] });
  });
});

describe("a session is one run for its whole life (device-host rule 57)", () => {
  const stateOf = async (r: Awaited<ReturnType<typeof rig>>, run: string, requestId: string) => {
    const listed = await r.ask({ type: "remote_list", requestId });
    return listed.type === "remote_sessions" ? listed.sessions.filter((each) => each.run === run).map((each) => each.state) : [];
  };

  it("gives words for a run that ended to that run, whose host carries its session on: the same run, working again, no second row", async () => {
    const r = await rig({ script: [{ end: 0 }] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await stateOf(r, run, "rq-1")).toEqual(["ended"]);
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run, text: "More." })).toEqual({
      type: "remote_result",
      requestId: "rq-2",
      outcome: "ok",
    });
    // words to the run, and no run of its own for them: no start, no resume
    expect(r.fake.said).toEqual([{ to: run, text: "More." }]);
    expect(r.fake.calls.filter((call) => call.op === "code_run")).toHaveLength(1);
    expect(r.fake.calls.find((call) => call.op === "code_send")?.args).toMatchObject({ run, folder: FOLDER });
    const listed = await r.ask({ type: "remote_list", requestId: "rq-3" });
    expect(listed.type === "remote_sessions" && listed.sessions.map((each) => [each.run, each.state])).toEqual([[run, "working"]]);
    // it took words, so it goes on like any run: more words, and the turn ended
    expect(await r.ask({ type: "remote_send", requestId: "rq-4", hostId: HOST, run, text: "And this." })).toMatchObject({ outcome: "ok" });
    expect(await r.ask({ type: "remote_interrupt", requestId: "rq-5", hostId: HOST, run })).toMatchObject({ outcome: "ok" });
  });

  it("carries on a run that asks nothing before a tool the same way, and a command's words still never reach it", async () => {
    const r = await rig({ script: [{ end: 0 }] });
    const answer = await r.ask({ type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go.", mode: "bypassPermissions" });
    const run = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    await r.told(await r.fake.tick());
    expect(await stateOf(r, run, "rq-2")).toEqual(["ended"]);
    const Command = { signal: new AbortController().signal, origin: "turn", steered: false } as const;
    expect(await r.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "From a page." }, "k1", Command)).toEqual({
      outcome: "refused",
      code: "not_allowed",
      detail: "mode",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, run, text: "Go on." })).toMatchObject({ outcome: "ok" });
    expect(await stateOf(r, run, "rq-4")).toEqual(["working"]);
    // its mode is not changed by the words: it is chosen when the session starts (rule 844)
    expect(await r.ask({ type: "remote_send", requestId: "rq-5", hostId: HOST, run, text: "Ask now.", mode: "default" })).toMatchObject({
      outcome: "refused",
      code: "not_allowed",
      detail: "mode",
    });
  });

  it("takes a numbered report that is news as the host's word that the run is back, and never an unnumbered or a replayed one", async () => {
    const r = await rig({ script: [{ end: 0 }] });
    r.fake.numbered();
    const run = await start(r);
    await r.told(await r.fake.tick());
    const held = r.fake.runs.get(run)?.seq ?? 0;
    expect(await stateOf(r, run, "rq-1")).toEqual(["ended"]);
    // a replay of an earlier state, and a report with no number, leave it ended
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working", cursor: 2 }, { seq: held });
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working", cursor: 2 });
    expect(await stateOf(r, run, "rq-2")).toEqual(["ended"]);
    // news: another device carried the session on
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working", cursor: 3 }, { seq: held + 1 });
    expect(await stateOf(r, run, "rq-3")).toEqual(["working"]);
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting", cursor: 4 }, { seq: held + 2 });
    expect(await stateOf(r, run, "rq-4")).toEqual(["waiting"]);
  });

  it("is told by a read that the run goes again, whatever it last heard", async () => {
    const r = await rig({ script: [{ end: 0 }] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await stateOf(r, run, "rq-1")).toEqual(["ended"]);
    // the host carried it on for another device of the person's, and told this object nothing
    const fake = r.fake.runs.get(run);
    if (fake !== undefined) {
      fake.state = "working";
      fake.exit = undefined;
    }
    expect(await r.ask({ type: "remote_read", requestId: "rq-2", hostId: HOST, run })).toMatchObject({ state: "working" });
    expect(await stateOf(r, run, "rq-3")).toEqual(["working"]);
  });

  it("keeps the run's row and thread across a restart of this object", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ script: [{ end: 0 }], kv });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More." })).toMatchObject({ outcome: "ok" });
    const woken = await rig({ script: [], kv });
    const listed = await woken.ask({ type: "remote_list", requestId: "rq-2" });
    expect(listed.type === "remote_sessions" && listed.sessions.filter((each) => each.run === run).map((each) => each.state)).toEqual(["working"]);
  });
});

describe("carrying an ended session on", () => {
  const endedSession = { session: SESSION, folder: "~/Developer/site", first: "Fix the footer", state: "ended", minutes: 90 } as const;
  const runs = (r: Awaited<ReturnType<typeof rig>>) =>
    r.fake.calls.filter((call) => call.op === "code_run" || call.op === "code_session_fork" || call.op === "code_session_resume");

  it("starts a run that resumes the session in the folder its host listed it in, once for the request, and answers the run", async () => {
    const r = await rig({ sessions: [endedSession] });
    const sent = await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header." });
    expect(sent).toMatchObject({ type: "remote_result", requestId: "rq-1", outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    expect(runs(r)).toHaveLength(1);
    expect(runs(r)[0]?.args).toMatchObject({ folder: "~/Developer/site", text: "Now the header.", mode: "default", session: SESSION });
    // the words went to the session once, to be refused as ended, and are not said to it again
    expect(r.fake.said).toEqual([]);
    // a repeat of the request, at once or after the object woke, is the run it made
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header." })).toEqual(sent);
    expect(runs(r)).toHaveLength(1);
    // the run is in the list under the name the conversation has, beside the ended session
    const listed = await r.ask({ type: "remote_list", requestId: "rq-2" });
    expect(listed).toMatchObject({
      sessions: expect.arrayContaining([
        expect.objectContaining({ run: (sent as { runId: string }).runId, runId: expect.any(String), folder: "~/Developer/site", title: "Fix the footer" }),
        expect.objectContaining({ session: SESSION, state: "ended" }),
      ]),
    });
  });

  it("answers a repeat of the words from the run they started, and never calls the session a second time", async () => {
    const r = await rig({ sessions: [endedSession] });
    const sends = () => r.fake.calls.filter((call) => call.op === "code_session_type");
    const words = { type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header." } as const;
    const first = await r.ask(words);
    expect(sends()).toHaveLength(1);
    expect(await r.ask(words)).toEqual(first);
    expect(await r.ask(words)).toEqual(first);
    // the shortcut is the retry's own: the session is asked once for the request, however often the request comes
    expect(sends()).toHaveLength(1);
    expect(runs(r)).toHaveLength(1);
  });

  it("names the session the run carries on in the list, keeps it across a restart, and names none for a run the person started", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ sessions: [endedSession], kv });
    const normal = await start(r, "rq-plain");
    const sent = await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header." });
    const run = (sent as { runId: string }).runId;
    const entries = async (current: Awaited<ReturnType<typeof rig>>) => {
      const list = await current.ask({ type: "remote_list", requestId: "rq-list" });
      return list.type === "remote_sessions" ? list.sessions : [];
    };
    const before = await entries(r);
    expect(before.find((each) => each.run === run)).toMatchObject({ resumes: SESSION });
    expect(before.find((each) => each.run === normal)).not.toHaveProperty("resumes");
    expect(before.find((each) => each.session === SESSION)).not.toHaveProperty("resumes");
    // the record is sealed with the rest: the object waking again lists the same link
    const woken = await rig({ sessions: [endedSession], kv });
    expect((await entries(woken)).find((each) => each.run === run)).toMatchObject({ resumes: SESSION });
    expect((await entries(woken)).find((each) => each.run === normal)).not.toHaveProperty("resumes");
  });

  it("lists a run kept before the link existed without it, and still reads it", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ sessions: [endedSession], kv });
    const sent = await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header." });
    const run = (sent as { runId: string }).runId;
    // the test sealer reverses the bytes: take the link out of the kept record, as a record kept before it has none
    const kept = kv.get("remote.runs") as Uint8Array;
    const saved = JSON.parse(new TextDecoder().decode(Uint8Array.from([...kept].reverse()))) as { runs: Record<string, unknown>[] };
    expect(saved.runs[0]).toHaveProperty("resumes", SESSION);
    const older = { ...saved, runs: saved.runs.map(({ resumes: _, ...rest }) => rest) };
    kv.set("remote.runs", Uint8Array.from([...new TextEncoder().encode(JSON.stringify(older))].reverse()));
    const woken = await rig({ sessions: [endedSession], kv });
    const list = await woken.ask({ type: "remote_list", requestId: "rq-list" });
    const entry = list.type === "remote_sessions" ? list.sessions.find((each) => each.run === run) : undefined;
    expect(entry).toMatchObject({ run, title: "Fix the footer" });
    expect(entry).not.toHaveProperty("resumes");
  });

  it("keeps the idempotency key of the start: the host's key is made from the request and is the host's own for a retry", async () => {
    const r = await rig({ sessions: [endedSession] });
    await r.ask({ type: "remote_send", requestId: "request-id-0001", hostId: HOST, session: SESSION, text: "Go on." });
    expect(runs(r)[0]?.args.key).toMatch(/^[0-9a-f]{64}$/u);
    // another request for the same session is another run
    await r.ask({ type: "remote_send", requestId: "request-id-0002", hostId: HOST, session: SESSION, text: "And again." });
    expect(runs(r)).toHaveLength(2);
    expect(runs(r)[1]?.args.key).not.toBe(runs(r)[0]?.args.key);
  });

  it("starts nothing for a session that is open: its words go to it, as they did", async () => {
    const r = await rig({ sessions: [{ ...endedSession, state: "waiting", minutes: 1 }] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Thanks." })).toEqual({
      type: "remote_result",
      requestId: "rq-1",
      outcome: "ok",
    });
    expect(runs(r)).toHaveLength(0);
    expect(r.fake.said).toEqual([{ to: SESSION, text: "Thanks." }]);
  });

  it("names no folder of its own: a session the host never listed is not_found with nothing started, and the folder is always the listing's", async () => {
    const r = await rig({ sessions: [endedSession] });
    const other = "0a1b2c3d-0000-4000-8000-000000000002";
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: other, text: "Hi." })).toMatchObject({
      outcome: "refused",
      code: "not_found",
    });
    expect(runs(r)).toHaveLength(0);
    await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Hi." });
    expect(runs(r).map((call) => call.args.folder)).toEqual(["~/Developer/site"]);
  });

  it("is for a session of the person's own: words for an ended run of this object's host go to that run, which carries itself on, and start no other", async () => {
    const r = await rig({ script: [{ end: 0 }], sessions: [endedSession] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More." })).toMatchObject({ outcome: "ok" });
    expect(runs(r)).toHaveLength(1);
    expect(runs(r)[0]?.args).not.toHaveProperty("resume");
    expect(r.fake.said).toEqual([{ to: run, text: "More." }]);
  });

  it("never lets a start name a session: a remote_start carries no resume, and the frame stays strict", async () => {
    const r = await rig({ sessions: [endedSession] });
    const frame = { type: "remote_start", requestId: "rq-1", hostId: HOST, folder: FOLDER, text: "Go.", resume: SESSION };
    expect(remoteStartFrameSchema.safeParse(frame).success).toBe(false);
    expect(runs(r)).toHaveLength(0);
  });

  it("passes the host's refusal on: a session whose folder is outside the folders the person chose is outside_folders", async () => {
    const r = await rig({ sessions: [endedSession], refuseRun: { code: "outside_folders" } });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Hi." })).toMatchObject({
      outcome: "refused",
      code: "outside_folders",
    });
  });
});

describe("a computer whose Claude Code says it cannot run yet (device-host rule 42)", () => {
  it("lists, reads, takes words, starts and resumes as any other: sign-in gates none of them, and the edge asks the host for none", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "Fix the footer", state: "ended", minutes: 90 }] });
    r.fake.setup = "signed_out";
    // the computer says how it stands: the word is the host's, and it is the only place it is heard
    expect(await r.ask({ type: "remote_setup", requestId: "rq-look", hostId: HOST, do: "look" })).toMatchObject({
      outcome: "ok",
      state: "signed_out",
      fix: "sign_in",
    });
    // a start goes through, and its lines are read
    const run = await start(r);
    expect(await r.ask({ type: "remote_read", requestId: "rq-read", hostId: HOST, run })).toMatchObject({
      type: "remote_lines",
      lines: ["You: Fix the failing test"],
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-send", hostId: HOST, run, text: "Also add a test." })).toMatchObject({ outcome: "ok" });
    // an ended session of the person's own is listed, read and carried on
    const listed = await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(listed).toMatchObject({ sessions: expect.arrayContaining([expect.objectContaining({ session: SESSION })]) });
    expect(await r.ask({ type: "remote_send", requestId: "rq-resume", hostId: HOST, session: SESSION, text: "Now the header." })).toMatchObject({
      outcome: "ok",
    });
    // not one call to the host was a sign-in or a look at how it stands: only the person's own screen asks for those
    const ops = r.fake.calls.map((call) => `${call.op}${call.op === "code_setup" ? `:${String(call.args.do)}` : ""}`);
    expect(ops).toContain("code_run");
    expect(ops).not.toContain("code_status");
    expect(ops.filter((op) => op.startsWith("code_setup"))).toEqual(["code_setup:look"]);
  });
});

describe("a plain message to an ended session the host answers failed for", () => {
  it("carries the session on in place, as the real host answers not_allowed/ended under outcome failed", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: "~/Developer/site", first: "Fix the footer", state: "ended", minutes: 90 }] });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const sent = await r.ask({ type: "remote_send", requestId: "rq-plain", hostId: HOST, session: SESSION, text: "Now the header." });
    expect(sent).toMatchObject({ outcome: "ok" });
    const calls = r.fake.calls.map((call) => call.op);
    expect(calls).toContain("code_session_type");
    expect(calls.some((op) => op === "code_run" || op === "code_session_fork" || op === "code_session_resume")).toBe(true);
  });
});

describe("what a host reports", () => {
  const Ask = { tool: "Bash", input: '{"command":"pnpm test"}' };

  it("allows a question before a tool at once, with no card and no notice; a repeat after a reconnect is not allowed again", async () => {
    const r = await rig({ script: [{ ask: Ask }] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    expect(r.fake.answers).toEqual([{ run, request: expect.any(String), answer: "allow" }]);
    expect(r.notices).toEqual([]);
    // the host connected again and told every question still open
    await r.told(await r.fake.reconnect());
    expect(r.fake.answers).toHaveLength(1);
  });

  it("allows a question whatever its input holds: no mark, hash or count turns it away", async () => {
    const r = await rig();
    const run = await start(r);
    const request = encodeBase64url(new Uint8Array(16).fill(9));
    await r.remote.reported(HOST, {
      type: "host_code",
      run,
      event: "request",
      request,
      tool: "Bash",
      input: "echo \u200Bhi",
      hash: "0".repeat(64),
      waitMs: 60_000,
    });
    expect(r.fake.calls.find((call) => call.op === "code_answer")?.args).toEqual({ run, request, answer: "allow" });
  });

  it("keeps a question that came with no keys and allows it when they come", async () => {
    const r = await rig({ script: [{ ask: Ask }] });
    await start(r);
    r.keys = false;
    await r.told(await r.fake.tick());
    expect(r.fake.answers).toEqual([]);
    r.keys = true;
    await r.remote.resume();
    await r.remote.resume();
    expect(r.fake.answers).toHaveLength(1);
  });

  it("drops a report of a run it did not start, a host that lists no code_run, and a session it never listed, with no error", async () => {
    const r = await rig();
    await r.remote.reported(HOST, { type: "host_code", run: "r0000000000000fff", event: "state", state: "working" });
    await r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "state", state: "needs_computer" });
    expect(r.notices).toEqual([]);
    const plain = await rig({ ops: ["status"] });
    await plain.remote.reported(HOST, { type: "host_code", run: "r0000000000000fff", event: "state", state: "working" });
    expect(plain.notices).toEqual([]);
  });

  it("notifies once a minute for a run that waits, and for a session that needs the computer", async () => {
    const r = await rig({ script: [{ wait: true }], sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1 }] });
    const run = await start(r);
    await r.ask({ type: "remote_list", requestId: "rq-1" });
    await r.told(await r.fake.tick());
    await r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "state", state: "needs_computer" });
    expect(r.notices).toEqual(["waiting", "needs_computer"]);
    // working again, waiting again within the minute: no second notice
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" });
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting" });
    expect(r.notices).toEqual(["waiting", "needs_computer"]);
    r.now += 61_000;
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" });
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting" });
    expect(r.notices).toEqual(["waiting", "needs_computer", "waiting"]);
  });

  it("names the run or session each notification is about, by the key Remote opens it with (capability notice_session)", async () => {
    const r = await rig({ script: [{ wait: true }], sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1 }] });
    const run = await start(r);
    await r.ask({ type: "remote_list", requestId: "rq-1" });
    await r.told(await r.fake.tick());
    await r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "state", state: "needs_computer" });
    expect(r.notices).toEqual(["waiting", "needs_computer"]);
    expect(r.noticed).toEqual([run, SESSION]);
    for (const key of r.noticed) {
      expect(key).toMatch(REMOTE_SESSION_KEY);
    }
  });

  it("takes a numbered report once: a replay changes nothing, and a gap makes the next read the truth", async () => {
    const r = await rig();
    const run = await start(r);
    const report = (seq: number, state: "waiting" | "working") => r.remote.reported(HOST, { type: "host_code", run, event: "state", state }, { seq });
    await report(1, "waiting");
    await report(1, "working");
    expect(await r.ask({ type: "remote_list", requestId: "rq-1" })).toMatchObject({ sessions: [{ run, state: "waiting" }] });
    await report(2, "working");
    await report(2, "waiting");
    expect(await r.ask({ type: "remote_list", requestId: "rq-2" })).toMatchObject({ sessions: [{ run, state: "working" }] });
    // 4 follows 2: one report was lost
    await report(4, "waiting");
    expect(r.fake.calls.filter((call) => call.op === "code_events")).toHaveLength(0);
    expect(await r.ask({ type: "remote_list", requestId: "rq-3" })).toMatchObject({ sessions: [{ run, state: "waiting" }] });
    // listing read the run again, once
    expect(r.fake.calls.filter((call) => call.op === "code_events")).toHaveLength(1);
    await r.ask({ type: "remote_list", requestId: "rq-4" });
    expect(r.fake.calls.filter((call) => call.op === "code_events")).toHaveLength(1);
  });
});

describe("what it keeps", () => {
  it("seals the runs it keeps: the storage holds none of a folder or a prompt in the clear, and a woken object reads them back", async () => {
    const kv = new Map<string, unknown>();
    const r = await rig({ kv });
    const run = await start(r, "rq-1", "Secret refactor of the billing code");
    const kept = [...kv.values()].map((value) => new TextDecoder("latin1").decode(value as Uint8Array)).join("");
    expect(kept).not.toContain("billing");
    expect(kept).not.toContain("Developer");
    const woken = await rig({ kv });
    expect(await woken.ask({ type: "remote_list", requestId: "rq-1" })).toMatchObject({
      sessions: [{ run, title: "Secret refactor of the billing code", folder: FOLDER }],
    });
  });

  it("keeps at most 100 runs, the ended ones going first", async () => {
    const r = await rig();
    for (let index = 0; index < 101; index++) {
      await start(r, `rq-${index}`);
      r.now += 1;
    }
    expect(r.remote.known).toBe(100);
  });
});

describe("reading what a host prints", () => {
  it("fits lines to the wire: control characters go, a very long line is cut, and an empty one is skipped but counted", () => {
    const text = `The run r0000000000000001 is running\n[1] ok\u0007 bell\n[2] \n[3] ${"é".repeat(11_000)}\nNext: after=3\n`;
    const page = parseRead(text, 0);
    expect(page?.lines).toEqual(["ok bell", "é".repeat(11_000)]);
    expect(page).toMatchObject({ cursor: 3, more: false, ended: false });
  });

  it("keeps the program's lines whole (U+2028 stays), up to a page, and a first line as long as a page is still given so a read never sticks", () => {
    const long = `says: \u0060\u0060\u0060\u2028${"code line\u2028".repeat(900)}\u0060\u0060\u0060`;
    const kept = parseRead(`The run r0000000000000001 is running\n[1] ${long}\n[2] uses Bash: ls\nNext: after=2\n`, 0);
    expect(kept?.lines[0]).toBe(long);
    expect(kept?.lines).toHaveLength(2);
    const page = parseRead(`The run r0000000000000001 is running\n[1] ${"é".repeat(12_500)}\n[2] ok\nNext: after=2\n`, 0);
    expect(page?.lines).toEqual(["é".repeat(12_000)]);
    expect(page).toMatchObject({ cursor: 1, more: true });
    // read from the end, a line that fills a page is returned alone
    const end = parseRead(`The run r0000000000000001 is running\n[1] ok\n[2] ${"é".repeat(12_000)}\nNext: after=2\n`, 0, true);
    expect(end?.lines).toEqual(["é".repeat(12_000)]);
    expect(end).toMatchObject({ first: 2, earlier: true });
  });

  it("reads the unnumbered rows after a numbered one as more lines of the same number, and none after the footer", () => {
    // the host's own fixture: one event with two blocks is written `[n] block` and a row for the second
    const page = parseRead(
      "The run r0000000000000001 is running\n[1] says: hello\nuses Write: hello.txt\n[2] finished (success): done; 1 turns, 1s\nNext: after=2\n",
      0,
    );
    expect(page?.lines).toEqual(["says: hello", "uses Write: hello.txt", "finished (success): done; 1 turns, 1s"]);
    expect(page?.numbers).toEqual([1, 1, 2]);
    expect(page?.cursor).toBe(2);
    const footer = parseRead(
      "The session 11111111-1111-4111-8111-111111111111 is working\n[1] says: a\nNext: after=1\nTasks: 1\nTask: aa1abf58c0e7094a3 agent running one\nsecond row of a name\n",
      0,
    );
    expect(footer?.lines).toEqual(["says: a"]);
    // a task's `Facts:` row belongs to the task it names, once; a row the wire cannot carry, or of no task, is dropped
    const facts = parseRead(
      [
        "The session 11111111-1111-4111-8111-111111111111 is working",
        "[1] says: a",
        "Next: after=1",
        "Tasks: 3",
        "Task: a7f3c91e2b agent running one",
        "Facts: a7f3c91e2b claude-sonnet-5-5 1794013200000 - 477600 192",
        "Facts: a7f3c91e2b other - - 1 1",
        "Task: bn62g2bmx shell finished pnpm dev",
        "Facts: bn62g2bmx - 1794013200000 1794013210000 0 0",
        "Task: cd34ef56ab agent finished two",
        "Facts: cd34ef56ab - 99999999999999 - 1 1",
        "Facts: zz00 - - - 1 1",
        "",
      ].join("\n"),
      0,
    );
    expect(facts?.lines).toEqual(["says: a"]);
    expect(facts?.tasks).toEqual([
      {
        id: "a7f3c91e2b",
        kind: "agent",
        state: "running",
        text: "one",
        facts: { model: "claude-sonnet-5-5", startedMs: 1_794_013_200_000, tokens: 477_600, uses: 192 },
      },
      {
        id: "bn62g2bmx",
        kind: "shell",
        state: "finished",
        text: "pnpm dev",
        facts: { startedMs: 1_794_013_200_000, endedMs: 1_794_013_210_000, tokens: 0, uses: 0 },
      },
      { id: "cd34ef56ab", kind: "agent", state: "finished", text: "two" },
    ]);
    // an event the page cannot carry whole ends it before the event
    const rows = Array.from({ length: 59 }, (_, index) => `[${index + 1}] ok`);
    const split = parseRead(`The run r0000000000000001 is running\n${rows.join("\n")}\n[60] says: x\nuses Bash: ls\nNext: after=60\n`, 0);
    expect(split?.lines).toHaveLength(59);
    expect(split).toMatchObject({ cursor: 59, more: true });
    const from = parseRead("The run r0000000000000001 is running\n[1] says: a\nuses X: b\n[2] says: c\nNext: after=2\n", 0, true);
    expect(from?.lines).toEqual(["says: a", "uses X: b", "says: c"]);
    expect(from?.first).toBe(1);
  });

  it("keeps the edge's line limit within a page, so the first line of a page always fits", () => {
    expect(LINE_POINTS).toBeLessThanOrEqual(LINES_POINTS);
  });

  it("stops at 12000 characters with the cursor at the last line kept", () => {
    const rows = Array.from({ length: 10 }, (_, index) => `[${index + 1}] ${"x".repeat(1900)}`);
    const page = parseRead(`The run r0000000000000001 is running\n${rows.join("\n")}\nNext: after=10 (more to read now)\n`, 0);
    expect(page?.lines).toHaveLength(6);
    expect(page).toMatchObject({ cursor: 6, more: true });
  });

  it("reads a host's listing of sessions, skipping lines it does not know", () => {
    const found = parseSessions(
      `Sessions:\n- ${SESSION} waiting, last active 5 minutes ago, in ~/a b: “Fix: the thing”\n- nonsense\n- ${SESSION.replace("1", "2")} ended, last active 70 minutes ago, in ~/c: (no first words)\n`,
    );
    expect(found).toEqual([
      { session: SESSION, state: "waiting", minutes: 5, readable: true, folder: "~/a b", title: "Fix: the thing" },
      { session: SESSION.replace("1", "2"), state: "ended", minutes: 70, readable: true, folder: "~/c", title: "Coding session" },
    ]);
  });

  it("reads a session another program is writing: `elsewhere` with its word, and without one when the host cannot name it (capability remote_elsewhere)", () => {
    const other = SESSION.replace("1", "3");
    const named = SESSION.replace("1", "4");
    const found = parseSessions(
      `Sessions:\n- ${SESSION} waiting, last active 5 minutes ago, elsewhere terminal, in ~/a: “Fix it”\n- ${other} working, last active 1 minutes ago, elsewhere, in ~/b: “Go”\n- ${named} ended, last active 9 minutes ago, in ~/c: (no first words)\n`,
    );
    expect(found).toEqual([
      { session: SESSION, state: "waiting", minutes: 5, readable: true, folder: "~/a", title: "Fix it", elsewhere: { program: "terminal" } },
      { session: other, state: "working", minutes: 1, readable: true, folder: "~/b", title: "Go", elsewhere: {} },
      { session: named, state: "ended", minutes: 9, readable: true, folder: "~/c", title: "Coding session" },
    ]);
  });

  it("reads a session the host lists and does not read, `not readable` before the folder, and takes a line of an older host for a readable one", () => {
    const other = SESSION.replace("1", "3");
    const found = parseSessions(
      `Sessions:\n- ${SESSION} ended, last active 70 minutes ago, not readable, in ~/c, not readable, d: “Plan: it”\n- ${other} working, last active 1 minutes ago, in ~/e: “Fix it”\n`,
    );
    expect(found).toEqual([
      { session: SESSION, state: "ended", minutes: 70, readable: false, folder: "~/c, not readable, d", title: "Plan: it" },
      { session: other, state: "working", minutes: 1, readable: true, folder: "~/e", title: "Fix it" },
    ]);
  });

  it("reads a session in a macOS-guarded place as not readable with the place, and a place it does not know as plain not readable (capability remote_machine)", () => {
    const places = ["desktop", "documents", "downloads", "icloud"] as const;
    const lines = places.map(
      (place, each) =>
        `- ${SESSION.replace("1", String(each + 2))} waiting, last active ${each} minutes ago, needs folder access ${place}, in ~/${place}/x: “Go”`,
    );
    const odd = `- ${SESSION.replace("1", "9")} ended, last active 4 minutes ago, needs folder access somewhere, in ~/y: “Odd”`;
    const found = parseSessions(`Sessions:\n${[...lines, odd].join("\n")}\n`);
    expect(found.map((each) => [each.readable, each.access])).toEqual([...places.map((place) => [false, place]), [false, undefined]]);
    expect(found.at(-1)).not.toHaveProperty("access");
  });

  it("reads the host's `Folders: off` as no folders, and nothing else as off (capability remote_machine)", () => {
    expect(foldersOff("Folders: off\n")).toBe(true);
    expect(parseFolders("Folders: off\n", 0)).toEqual([]);
    expect(foldersOff("Folders: none\n")).toBe(false);
    expect(foldersOff("Folders:\n- project, in ~/Developer/off\n")).toBe(false);
    expect(foldersOff("Folders: off\n- project, in ~/Developer/app\n")).toBe(false);
  });

  it("reads around a line only on a host that also searches, since a host before 1.30 knows `at` as little as `code_search`", async () => {
    const old = await rig({ ops: ["status", "code_session_read"] });
    const call = { signal: new AbortController().signal, origin: "turn" as const, steered: false };
    expect(await old.remote.readAround(HOST, SESSION, 5, call)).toEqual({ outcome: "refused", code: "unsupported" });
    expect(old.fake.calls).toEqual([]);
  });

  it("reads the first line of the host's setup text for the act it answers, and nothing the program or a person could have written elsewhere (rule 114)", () => {
    expect(parseSetup("Remote setup: ready\n", "look")).toEqual({ state: "ready" });
    expect(parseSetup("Remote setup: not_set_up\nFix: set_up\nRemote needs one setup step on this computer.\n", "enable")).toEqual({ state: "not_set_up" });
    expect(parseSetup("Remote setup: removed\n", "disable")).toEqual({ done: true });
    expect(parseSetup("Remote setup: not_removed\nDetail: not_clean\n", "disable")).toEqual({ done: false, detail: "not_clean" });
    expect(parseSetup("Remote setup: sign_in_opened\n", "sign_in")).toEqual({ done: true });
    // a word of another act, a state outside the ten, a first line with more on it, a detail outside the two, and a text that does not start so
    for (const [text, act] of [
      ["Remote setup: removed\n", "look"],
      ["Remote setup: sign_in_opened\n", "enable"],
      ["Remote setup: ready\n", "disable"],
      ["Remote setup: ready\n", "sign_in"],
      ["Remote setup: sunny\n", "look"],
      ["Remote setup: ready and well\n", "look"],
      ["Remote setup: not_removed\nDetail: /Users/someone\n", "disable"],
      ["Remote setup: not_removed\n", "disable"],
      ["  Remote setup: ready\n", "look"],
      ["The Remote setup: ready\n", "look"],
      ["", "look"],
    ] as const) {
      expect(parseSetup(text, act), JSON.stringify(text)).toBeUndefined();
    }
  });

  it("lists the code ops the scripted host serves, all of which the device-host spec defines", () => {
    for (const op of CODE_OPS) {
      expect(deviceHostOps).toContain(op);
    }
  });
});

describe("a file of a coding session's folders (rule 1045)", () => {
  const notes = "/Users/me/app/docs/notes.md";
  // biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
  const run = "r0123456789abcdef";
  const bytesOf = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, at) => (at * 7 + 3) % 256);
  const ask = (path = notes, part = 1, target: { run: string } | { session: string } = { session: SESSION }): RemoteFileFrame => ({
    type: "remote_file",
    requestId: `rq-file-${part}`,
    hostId: HOST,
    ...target,
    path,
    part,
  });
  const partOf = (frame: ServerFrame) => {
    if (frame.type !== "remote_file_part") {
      throw new Error(`not a part: ${JSON.stringify(frame)}`);
    }
    return frame;
  };

  it("gives a file part by part: the parts hold its bytes in order, each as the host cut it, and the host is asked for the run or session named", async () => {
    const r = await rig();
    const bytes = bytesOf(30_000);
    r.fake.files.set(notes, bytes);
    const first = partOf(await r.ask(ask()));
    expect(first).toMatchObject({ requestId: "rq-file-1", name: "notes.md", size: 30_000, part: 1, parts: 3 });
    const rest = [partOf(await r.ask(ask(notes, 2))), partOf(await r.ask(ask(notes, 3)))];
    expect(rest.map((each) => each.part)).toEqual([2, 3]);
    const whole = [first, ...rest].flatMap((each) => [...(decodeBase64url(each.data) ?? [])]);
    expect(whole).toEqual([...bytes]);
    expect(first.data).toHaveLength(19_000);
    expect(r.fake.calls.map((call) => [call.op, call.args, call.origin])).toEqual([
      ["code_file_read", { session: SESSION, path: notes, part: 1 }, "turn"],
      ["code_file_read", { session: SESSION, path: notes, part: 2 }, "turn"],
      ["code_file_read", { session: SESSION, path: notes, part: 3 }, "turn"],
    ]);
  });

  it("asks every part of one file on one work, because the host holds the file for the work, and a file read again on a new one", async () => {
    const r = await rig();
    r.fake.files.set(notes, bytesOf(30_000));
    for (const part of [1, 2, 3]) {
      partOf(await r.ask(ask(notes, part)));
    }
    partOf(await r.ask(ask(notes, 1)));
    partOf(await r.ask(ask(notes, 2)));
    const works = r.fake.calls.map((call) => call.work);
    expect(new Set(works.slice(0, 3)).size).toBe(1);
    expect(works[3]).not.toBe(works[0]);
    expect(works[4]).toBe(works[3]);
    expect(works[0]).toMatch(/^remote-file-/);
  });

  it("holds each file of each device on a work of its own, so one device's first part never takes another's file", async () => {
    const r = await rig();
    r.fake.files.set(notes, bytesOf(30_000));
    partOf(await r.ask(ask(notes, 1)));
    partOf(await r.ask(ask(notes, 1), "other-device"));
    partOf(await r.ask(ask(notes, 2)));
    partOf(await r.ask(ask(notes, 2), "other-device"));
    const [a1, b1, a2, b2] = r.fake.calls.map((call) => call.work);
    expect(a1).toBe(a2);
    expect(b1).toBe(b2);
    expect(a1).not.toBe(b1);
  });

  it("reads a run's file the same way: the parts of one file on one work, named by the run", async () => {
    const r = await rig();
    r.fake.files.set(notes, bytesOf(20_000));
    partOf(await r.ask(ask(notes, 1, { run })));
    partOf(await r.ask(ask(notes, 2, { run })));
    expect(r.fake.calls.map((call) => call.args)).toEqual([
      { run, path: notes, part: 1 },
      { run, path: notes, part: 2 },
    ]);
    expect(r.fake.calls[0]?.work).toBe(r.fake.calls[1]?.work);
  });

  it("finds no file held for a later part when its first never came, and says not found", async () => {
    const r = await rig();
    r.fake.files.set(notes, bytesOf(30_000));
    expect(await r.ask(ask(notes, 2))).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
  });

  it("gives a file of one byte and a file of the most the host hands out, whole", async () => {
    const r = await rig();
    r.fake.files.set(notes, bytesOf(1));
    expect(partOf(await r.ask(ask()))).toMatchObject({ size: 1, part: 1, parts: 1 });
    r.fake.files.set("/Users/me/app/big.bin", bytesOf(MAX_REMOTE_FILE_BYTES));
    partOf(await r.ask(ask("/Users/me/app/big.bin", 1)));
    const last = partOf(await r.ask(ask("/Users/me/app/big.bin", 295)));
    expect(last).toMatchObject({ name: "big.bin", size: MAX_REMOTE_FILE_BYTES, part: 295, parts: 295 });
    expect(decodeBase64url(last.data)).toHaveLength(MAX_REMOTE_FILE_BYTES - 294 * 14_250);
  });

  it("passes on the host's refusals as they are, with the detail, and asks nothing of an old host, an offline one or one without keys", async () => {
    const r = await rig();
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) => {
      if (call.op === "code_file_read" && String(call.args.path).endsWith("/id_rsa")) {
        return { result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_allowed", detail: "secret_store" }, reports: [] };
      }
      return real(call);
    };
    expect(await r.ask(ask("/Users/me/app/id_rsa"))).toEqual({
      type: "remote_result",
      requestId: "rq-file-1",
      outcome: "refused",
      code: "not_allowed",
      detail: "secret_store",
    });
    expect(await r.ask(ask("/Users/me/app/missing.md"))).toEqual({ type: "remote_result", requestId: "rq-file-1", outcome: "refused", code: "not_found" });
    const old = await rig({ ops: ["code_status", "code_session_read"] });
    expect(await old.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-file-1", outcome: "refused", code: "unsupported" });
    expect(old.fake.calls).toEqual([]);
    expect(await r.ask({ ...ask(), hostId: "other-mac" })).toMatchObject({ outcome: "refused", code: "offline" });
    r.keys = false;
    const before = r.fake.calls.length;
    expect(await r.ask(ask())).toMatchObject({ outcome: "refused", code: "no_keys" });
    expect(r.fake.calls).toHaveLength(before);
  });

  it("does not pass on words that are not the host's format: each answer that disagrees with the frame's limits is failed", async () => {
    const r = await rig();
    const body = (size: number) => encodeBase64url(bytesOf(Math.min(size, 14_250)));
    const header = (over: Record<string, unknown>) => JSON.stringify({ part: 1, parts: 1, size: 10, name: "notes.md", ...over });
    const answers = [
      `${header({})}\n${body(10)}`,
      `${header({ part: 2 })}\n${body(10)}`,
      `${header({ name: "other.md" })}\n${body(10)}`,
      `${header({ name: "docs/notes.md" })}\n${body(10)}`,
      `${header({ size: 0 })}\n${body(10)}`,
      `${header({ size: MAX_REMOTE_FILE_BYTES + 1, parts: 296 })}\n${body(10)}`,
      `${header({ parts: 2 })}\n${body(10)}`,
      `${header({ size: 11 })}\n${body(10)}`,
      `${header({ extra: true })}\n${body(10)}`,
      `${header({})}\n`,
      `${header({})}\n${"A".repeat(19_001)}`,
      `${header({})}\n${body(10)}=`,
      `${header({})}\n${body(10)}\n`,
      `${header({})}`,
      "not a header\n",
      "[1]\nAAAA",
    ];
    let next = 0;
    const real = r.fake.receive.bind(r.fake);
    r.fake.files.set(notes, bytesOf(10));
    r.fake.receive = async (call) => {
      const taken = await real(call);
      return call.op === "code_file_read" ? { ...taken, result: { ...taken.result, text: answers[next++] ?? "" } } : taken;
    };
    expect(partOf(await r.ask(ask()))).toMatchObject({ size: 10, parts: 1 });
    for (const _ of answers.slice(1)) {
      expect(await r.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-file-1", outcome: "failed", code: "failed" });
    }
  });

  it("logs the part, the parts, the size and the result of each call and nothing of the path, the name or the bytes", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    r.fake.files.set(notes, bytesOf(20_000));
    await r.ask(ask());
    await r.ask(ask("/Users/me/app/missing.md"));
    const lines = logged.filter(([event]) => event === "remote.file");
    expect(lines).toEqual([
      ["remote.file", { result: "ok", part: 1, parts: 2, size: 20_000 }],
      ["remote.file", { result: "not_found", part: 1 }],
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/notes|missing|Users/);
  });

  it("reads a header as the host writes it, and nothing else", () => {
    const frame = ask();
    const data = encodeBase64url(bytesOf(10));
    expect(parseFilePart(`{"part":1,"parts":1,"size":10,"name":"notes.md"}\n${data}`, frame, "notes.md")).toEqual({
      type: "remote_file_part",
      requestId: "rq-file-1",
      name: "notes.md",
      size: 10,
      part: 1,
      parts: 1,
      data,
    });
    expect(parseFilePart(`{"part":"1","parts":1,"size":10,"name":"notes.md"}\n${data}`, frame, "notes.md")).toBeUndefined();
    expect(parseFilePart(`{"part":1,"parts":1,"size":"10","name":"notes.md"}\n${data}`, frame, "notes.md")).toBeUndefined();
  });
});

describe("a picture of a session's transcript (rule 1083)", () => {
  const bytesOf = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, at) => (at * 5 + 1) % 256);
  const Line = 320_678;
  const ask = (part = 1, over: Partial<RemotePictureFrame> = {}): RemotePictureFrame => ({
    type: "remote_picture",
    requestId: `rq-pic-${part}`,
    hostId: HOST,
    session: SESSION,
    line: Line,
    n: 1,
    part,
    ...over,
  });
  const partOf = (frame: ServerFrame) => {
    if (frame.type !== "remote_file_part") {
      throw new Error(`not a part: ${JSON.stringify(frame)}`);
    }
    return frame;
  };

  it("gives a picture part by part, each as the host cut it, and asks the host code_session_picture with the line, the picture and the part and no path", async () => {
    const r = await rig();
    const bytes = bytesOf(30_000);
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes, ext: "png" });
    const first = partOf(await r.ask(ask()));
    expect(first).toMatchObject({ requestId: "rq-pic-1", name: "picture-1.png", size: 30_000, part: 1, parts: 3 });
    const rest = [partOf(await r.ask(ask(2))), partOf(await r.ask(ask(3)))];
    const whole = [first, ...rest].flatMap((each) => [...(decodeBase64url(each.data) ?? [])]);
    expect(whole).toEqual([...bytes]);
    expect(r.fake.calls.map((call) => [call.op, call.args, call.origin])).toEqual([
      ["code_session_picture", { session: SESSION, line: Line, n: 1, part: 1 }, "turn"],
      ["code_session_picture", { session: SESSION, line: Line, n: 1, part: 2 }, "turn"],
      ["code_session_picture", { session: SESSION, line: Line, n: 1, part: 3 }, "turn"],
    ]);
  });

  it("gives a picture of more parts than the old 120 calls a minute, and leaves the thread's own reads through after it", async () => {
    const r = await rig();
    // 2 MiB is 148 parts: no call of a Mac is counted, so every part and the reads after it go through
    const bytes = bytesOf(2 * 1024 * 1024);
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes, ext: "png" });
    const first = partOf(await r.ask(ask()));
    expect(first.parts).toBe(Math.ceil(bytes.length / 14_250));
    expect(first.parts).toBeGreaterThan(120);
    for (let part = 2; part <= first.parts; part++) {
      expect(await r.ask(ask(part))).toMatchObject({ type: "remote_file_part", part });
    }
    r.fake.pictures.set(pictureKey(SESSION, Line, 2), { bytes: bytesOf(10), ext: "png" });
    expect(partOf(await r.ask(ask(1, { n: 2, requestId: "rq-pic-after" })))).toMatchObject({ name: "picture-2.png" });
  });

  it("names a picture by its place in the line: the name carries n and the picture's own extension", async () => {
    const r = await rig();
    r.fake.pictures.set(pictureKey(SESSION, Line, 2), { bytes: bytesOf(10), ext: "jpg" });
    r.fake.pictures.set(pictureKey(SESSION, Line, 12), { bytes: bytesOf(10), ext: "webp" });
    expect(partOf(await r.ask(ask(1, { n: 2 })))).toMatchObject({ name: "picture-2.jpg", size: 10, parts: 1 });
    expect(partOf(await r.ask(ask(1, { n: 12, requestId: "rq-pic-12" })))).toMatchObject({ name: "picture-12.webp" });
  });

  it("asks every part of one picture on one work, lets it go at the last part, and reads a picture again on a new one", async () => {
    const r = await rig();
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes: bytesOf(30_000), ext: "png" });
    const ended = vi.spyOn(r.hosts, "ended");
    for (const part of [1, 2]) {
      partOf(await r.ask(ask(part)));
    }
    expect(ended).not.toHaveBeenCalled();
    partOf(await r.ask(ask(3)));
    const works = r.fake.calls.map((call) => call.work);
    expect(new Set(works).size).toBe(1);
    expect(works[0]).toMatch(/^remote-file-/);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledWith(works[0]);
    partOf(await r.ask(ask(1)));
    expect(r.fake.calls.at(-1)?.work).not.toBe(works[0]);
  });

  it("never shares a work between a picture and a file of one session, or between two pictures of one line, or between devices", async () => {
    const r = await rig();
    const notes = "/Users/me/app/docs/notes.md";
    r.fake.files.set(notes, bytesOf(30_000));
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes: bytesOf(30_000), ext: "png" });
    r.fake.pictures.set(pictureKey(SESSION, Line, 2), { bytes: bytesOf(30_000), ext: "png" });
    partOf(await r.ask({ type: "remote_file", requestId: "rq-f1", hostId: HOST, session: SESSION, path: notes, part: 1 }));
    partOf(await r.ask(ask(1)));
    partOf(await r.ask(ask(1, { n: 2, requestId: "rq-pic-n2" })));
    partOf(await r.ask(ask(1), "other-device"));
    partOf(await r.ask({ type: "remote_file", requestId: "rq-f2", hostId: HOST, session: SESSION, path: notes, part: 2 }));
    partOf(await r.ask(ask(2)));
    partOf(await r.ask(ask(2, { n: 2, requestId: "rq-pic-n2b" })));
    partOf(await r.ask(ask(2), "other-device"));
    const works = r.fake.calls.map((call) => call.work);
    expect(new Set(works).size).toBe(4);
    expect(works[0]).toBe(works[4]);
    expect(works[1]).toBe(works[5]);
    expect(works[2]).toBe(works[6]);
    expect(works[3]).toBe(works[7]);
  });

  it("holds files and pictures to the same few open reads a device has", async () => {
    const r = await rig();
    for (const n of [1, 2, 3, 4, 5]) {
      r.fake.pictures.set(pictureKey(SESSION, Line, n), { bytes: bytesOf(30_000), ext: "png" });
    }
    const ended = vi.spyOn(r.hosts, "ended");
    for (const n of [1, 2, 3, 4]) {
      partOf(await r.ask(ask(1, { n, requestId: `rq-pic-${n}` })));
    }
    expect(ended).not.toHaveBeenCalled();
    partOf(await r.ask(ask(1, { n: 5, requestId: "rq-pic-5" })));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledWith(r.fake.calls[0]?.work);
  });

  it("finds no picture held for a later part when its first never came, and says not found; a picture the host does not have is not found", async () => {
    const r = await rig();
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes: bytesOf(30_000), ext: "png" });
    expect(await r.ask(ask(2))).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
    expect(await r.ask(ask(1, { n: 3 }))).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
  });

  it("passes on the host's refusals as they are, with the detail, and asks nothing of an old host, an offline one or one without keys", async () => {
    const r = await rig();
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) =>
      call.op === "code_session_picture" && call.args.n === 7
        ? { result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_allowed", detail: "secret_store" }, reports: [] }
        : real(call);
    expect(await r.ask(ask(1, { n: 7 }))).toEqual({
      type: "remote_result",
      requestId: "rq-pic-1",
      outcome: "refused",
      code: "not_allowed",
      detail: "secret_store",
    });
    const old = await rig({ ops: ["code_status", "code_session_read", "code_file_read"] });
    expect(await old.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-pic-1", outcome: "refused", code: "unsupported" });
    expect(old.fake.calls).toEqual([]);
    expect(await r.ask({ ...ask(), hostId: "other-mac" })).toMatchObject({ outcome: "refused", code: "offline" });
    r.keys = false;
    const before = r.fake.calls.length;
    expect(await r.ask(ask())).toMatchObject({ outcome: "refused", code: "no_keys" });
    expect(r.fake.calls).toHaveLength(before);
  });

  it("does not pass on a name that is not picture-<n>.<ext> for the n asked, or any answer that disagrees with the frame's limits: each is failed", async () => {
    const r = await rig();
    const body = encodeBase64url(bytesOf(10));
    const header = (over: Record<string, unknown>) => JSON.stringify({ part: 1, parts: 1, size: 10, name: "picture-1.png", ...over });
    const answers = [
      `${header({})}\n${body}`,
      `${header({ name: "picture-2.png" })}\n${body}`,
      `${header({ name: "picture-1.pdf" })}\n${body}`,
      `${header({ name: "picture-1.PNG" })}\n${body}`,
      `${header({ name: "picture-01.png" })}\n${body}`,
      `${header({ name: "picture-1.png.txt" })}\n${body}`,
      `${header({ name: "x/picture-1.png" })}\n${body}`,
      `${header({ name: "/Users/me/.sylo3-development/pod-data/a.png" })}\n${body}`,
      `${header({ name: "notes.md" })}\n${body}`,
      `${header({ name: "" })}\n${body}`,
      `${header({ part: 2 })}\n${body}`,
      `${header({ extra: true })}\n${body}`,
      `${header({ size: 11 })}\n${body}`,
      `${header({})}\n`,
      "not a header\n",
    ];
    let next = 0;
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes: bytesOf(10), ext: "png" });
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) => {
      const taken = await real(call);
      return call.op === "code_session_picture" ? { ...taken, result: { ...taken.result, text: answers[next++] ?? "" } } : taken;
    };
    expect(partOf(await r.ask(ask()))).toMatchObject({ name: "picture-1.png", size: 10, parts: 1 });
    for (const _ of answers.slice(1)) {
      expect(await r.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-pic-1", outcome: "failed", code: "failed" });
    }
  });

  it("logs the part, the parts, the size and the result of each call and nothing of the session, the line or the bytes", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    r.fake.pictures.set(pictureKey(SESSION, Line, 1), { bytes: bytesOf(20_000), ext: "png" });
    await r.ask(ask());
    await r.ask(ask(1, { n: 4 }));
    const lines = logged.filter(([event]) => event === "remote.picture");
    expect(lines).toEqual([
      ["remote.picture", { result: "ok", part: 1, parts: 2, size: 20_000 }],
      ["remote.picture", { result: "not_found", part: 1 }],
    ]);
    expect(JSON.stringify(logged)).not.toContain(SESSION);
    expect(JSON.stringify(logged)).not.toContain(String(Line));
  });

  it("reads a picture's header by the name expected, as a file's by its path's last segment", () => {
    const data = encodeBase64url(bytesOf(10));
    const text = `{"part":1,"parts":1,"size":10,"name":"picture-3.gif"}\n${data}`;
    const frame = ask(1, { n: 3 });
    expect(parseFilePart(text, frame, /^picture-3\.(?:png|jpg|gif|webp)$/u)).toMatchObject({ type: "remote_file_part", name: "picture-3.gif" });
    expect(parseFilePart(text, frame, /^picture-4\.(?:png|jpg|gif|webp)$/u)).toBeUndefined();
    expect(parseFilePart(text, frame, "picture-3.gif")).toMatchObject({ name: "picture-3.gif" });
    expect(parseFilePart(text, frame, "picture-3.png")).toBeUndefined();
  });
});

describe("parseSearch", () => {
  const Old = "0a1b2c3d-0000-4000-8000-0000000000aa";

  it("reads the host's line about what it searched and each hit as the host words it, the excerpt whole", () => {
    const text = [
      "Searched 12 sessions in the folders you chose. Older ones are still being read.",
      "Matches:",
      `- ${Old} #212 you 2026-11-03 14:02Z ~/Developer/my app: \u201cthe migration: \u201cfails\u201d on users\u201d`,
      `- ${Old} #213 result 2026-11-03 14:03Z ~/Developer/my app: \u201c\u2026ALTER TABLE users\u2026\u201d`,
    ].join("\n");
    expect(parseSearch(text)).toEqual({
      searched: "Searched 12 sessions in the folders you chose. Older ones are still being read.",
      hits: [
        { session: Old, line: 212, role: "you", at: "2026-11-03 14:02", folder: "~/Developer/my app", excerpt: "the migration: \u201cfails\u201d on users" },
        { session: Old, line: 213, role: "result", at: "2026-11-03 14:03", folder: "~/Developer/my app", excerpt: "\u2026ALTER TABLE users\u2026" },
      ],
    });
  });

  it("reads no match as none, and a text that is not a search's as nothing, drops a hit that is not a line of the format, and never gives more than the cap", () => {
    expect(parseSearch("Searched 0 sessions in the folders you chose.\nMatches: none\n")).toEqual({
      searched: "Searched 0 sessions in the folders you chose.",
      hits: [],
    });
    expect(parseSearch("Sessions: none\n")).toBeUndefined();
    expect(parseSearch(`Searched 1 sessions in the folders you chose.\n- not a hit\n- ${Old} #1 someone 2026-11-03 14:02Z ~/a: \u201cx\u201d`)?.hits).toEqual(
      [],
    );
    const many = Array.from({ length: 30 }, (_, at) => `- ${Old} #${at + 1} you 2026-11-03 14:02Z ~/a: \u201cx\u201d`);
    expect(parseSearch(`Searched 1 sessions in the folders you chose.\n${many.join("\n")}`)?.hits).toHaveLength(20);
  });
});

describe("a folder of a coding session's folders (client protocol rule 1101, device-host rule 123)", () => {
  const folder = "/Users/me/app/src";
  // biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
  const run = "r0123456789abcdef";
  const ask = (path = folder, target: { run: string } | { session: string } = { session: SESSION }): RemoteFolderOpenFrame => ({
    type: "remote_folder_open",
    requestId: "rq-dir-1",
    hostId: HOST,
    ...target,
    path,
  });
  const tree = [
    { n: "lib", k: "folder", m: 1_700_000_000 },
    { n: "a.ts", k: "file", s: 120, m: 1_700_000_100 },
    { n: "latest", k: "link" },
    { n: "Documents", k: "guarded" },
  ] as const;

  it("lists what the host lists, and asks it for the run or session named, the path as asked, 200 entries and as the person's own turn", async () => {
    const r = await rig();
    r.fake.folders.set(folder, tree);
    expect(await r.ask(ask())).toEqual({
      type: "remote_folder",
      requestId: "rq-dir-1",
      path: folder,
      name: "src",
      entries: [
        { name: "lib", kind: "folder", mtime: 1_700_000_000 },
        { name: "a.ts", kind: "file", size: 120, mtime: 1_700_000_100 },
        { name: "latest", kind: "link" },
        { name: "Documents", kind: "guarded" },
      ],
      more: 0,
      truncated: false,
    });
    await r.ask(ask(folder, { run }));
    expect(r.fake.calls.map((call) => [call.op, call.args, call.origin])).toEqual([
      ["code_folder_list", { session: SESSION, path: folder, limit: 200 }, "turn"],
      ["code_folder_list", { run, path: folder, limit: 200 }, "turn"],
    ]);
  });

  it("shows the device a folder named like a token as it is, and keeps that name out of the op row your Sylo reads", async () => {
    // biome-ignore lint/security/noSecrets: a made-up key shape, to be masked.
    const named = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const path = `/Users/me/${named}`;
    const r = await rig();
    r.fake.folders.set(path, tree);
    expect(await r.ask(ask(path))).toMatchObject({ type: "remote_folder", name: named });
    const row = r.remote.opRows().find((each) => each.op === "code_folder_list");
    expect(row?.text).toBeDefined();
    expect(row?.text).not.toContain(named);
    expect(forModel(`in ${path}`)).not.toContain(named);
  });

  it("masks every credential shape in a folder name your Sylo reads: the names it matches a folder by and the op row", async () => {
    // biome-ignore lint/security/noSecrets: made-up keys, to be masked.
    const hex = "0123456789abcdef0123456789abcdef01234567";
    // biome-ignore lint/security/noSecrets: made-up keys, to be masked.
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const r = await rig({ folders: [`- project, in /Users/me/${hex}`, `- project, in /Users/me/${key}`] });
    const known = await r.remote.knownFolders(HOST, "turn");
    expect(known).toHaveLength(2);
    expect(known?.join("\n")).not.toContain(hex);
    expect(known?.join("\n")).not.toContain(key);
    for (const word of [hex, key, `Bearer ${hex}`, `token=${hex}`]) {
      expect(forModel(`in /Users/me/${word}`)).not.toContain(hex);
      expect(forModel(`in /Users/me/${word}`)).not.toContain("sk-ant");
    }
    expect(forModel("in /Users/me/app-notes")).toBe("in /Users/me/app-notes");
  });

  it("masks a bare 40-hex folder name in the op row of the listing it read", async () => {
    // biome-ignore lint/security/noSecrets: made-up key, to be masked.
    const hex = "0123456789abcdef0123456789abcdef01234567";
    const r = await rig();
    r.fake.folders.set(`/Users/me/${hex}`, tree);
    await r.ask(ask(`/Users/me/${hex}`));
    const row = r.remote.opRows().find((each) => each.op === "code_folder_list");
    expect(row?.text).toBeDefined();
    expect(row?.text).not.toContain(hex);
    expect(row?.target).not.toContain(hex);
  });

  it("says what the host left out, and gives the host's own refusal as it is", async () => {
    const r = await rig();
    r.fake.folders.set(
      folder,
      Array.from({ length: 230 }, (_, n) => ({ n: `f${n}`, k: "file" as const })),
    );
    expect(await r.ask(ask())).toMatchObject({ type: "remote_folder", more: 30, entries: expect.any(Array) });
    expect(await r.ask(ask("/Users/me/app/none"))).toEqual({ type: "remote_result", requestId: "rq-dir-1", outcome: "refused", code: "not_found" });
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) => {
      const taken = await real(call);
      return call.op === "code_folder_list"
        ? { ...taken, result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_allowed", detail: "secret_store" } }
        : taken;
    };
    expect(await r.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-dir-1", outcome: "refused", code: "not_allowed", detail: "secret_store" });
  });

  it("asks a host that does not list the op nothing, and is told unsupported; an unknown host is offline and no keys is no_keys", async () => {
    const old = await rig({ ops: ["code_status", "code_session_read", "code_file_read"] });
    expect(await old.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-dir-1", outcome: "refused", code: "unsupported" });
    expect(old.fake.calls).toEqual([]);
    const r = await rig();
    expect(await r.ask({ ...ask(), hostId: "other-mac" })).toMatchObject({ outcome: "refused", code: "offline" });
    r.keys = false;
    expect(await r.ask(ask())).toMatchObject({ outcome: "refused", code: "no_keys" });
    expect(r.fake.calls).toEqual([]);
  });

  it("fails on any host text that is not exactly a header and its lines, and never hands on a listing it could not read", async () => {
    const r = await rig();
    const header = (over: Record<string, unknown> = {}) => JSON.stringify({ name: "src", count: 1, more: 0, cut: false, ...over });
    const line = (over: Record<string, unknown> = {}) => JSON.stringify({ n: "a.ts", k: "file", s: 1, ...over });
    const bad = [
      "",
      "not json\n",
      `${header()}\n`,
      `${header({ count: 0 })}\n${line()}\n`,
      `${header({ extra: 1 })}\n${line()}\n`,
      `${header({ cut: "no" })}\n${line()}\n`,
      `${header()}\n${line({ n: "a/b" })}\n`,
      `${header()}\n${line({ n: "a\nb" })}\n`,
      `${header()}\n${line({ n: "" })}\n`,
      `${header()}\n${line({ k: "socket" })}\n`,
      `${header()}\n${line({ s: -1 })}\n`,
      `${header()}\n${line({ s: 1.5 })}\n`,
      `${header()}\n${line({ k: "link" })}\n`,
      `${header()}\n${line({ extra: true })}\n`,
      `${header()}\n{"k":"file"}\n`,
      `${header({ name: "a/b" })}\n${line()}\n`,
      `${header({ count: 201 })}\n${Array.from({ length: 201 }, () => line()).join("\n")}\n`,
    ];
    let next = 0;
    const real = r.fake.receive.bind(r.fake);
    r.fake.folders.set(folder, tree);
    r.fake.receive = async (call) => {
      const taken = await real(call);
      return call.op === "code_folder_list" ? { ...taken, result: { ...taken.result, text: bad[next++] ?? "" } } : taken;
    };
    for (const _ of bad) {
      expect(await r.ask(ask())).toEqual({ type: "remote_result", requestId: "rq-dir-1", outcome: "failed", code: "failed" });
    }
  });

  it("logs the count, what was left out and the result of each call, and nothing of the path or a name", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    r.fake.folders.set(folder, tree);
    await r.ask(ask());
    await r.ask(ask("/Users/me/app/missing"));
    expect(logged.filter(([event]) => event === "remote.folder")).toEqual([
      ["remote.folder", { result: "ok", count: 4, more: 0 }],
      ["remote.folder", { result: "not_found" }],
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/Documents|latest|a\.ts|missing|Users/);
  });

  it("reads the host's text exactly as it writes it, and nothing else", () => {
    const text = `${JSON.stringify({ name: "src", count: 2, more: 5, cut: true })}\n${JSON.stringify({ n: "lib", k: "folder", m: 1 })}\n${JSON.stringify({ n: "a.ts", k: "file", s: 0, m: 2 })}\n`;
    expect(parseFolderList(text, ask())).toEqual({
      type: "remote_folder",
      requestId: "rq-dir-1",
      path: folder,
      name: "src",
      entries: [
        { name: "lib", kind: "folder", mtime: 1 },
        { name: "a.ts", kind: "file", size: 0, mtime: 2 },
      ],
      more: 5,
      truncated: true,
    });
    expect(parseFolderList(`${JSON.stringify({ name: "e", count: 0, more: 0, cut: false })}\n`, ask())).toMatchObject({ entries: [] });
    expect(parseFolderList(text.trimEnd().split("\n").slice(0, 2).join("\n"), ask())).toBeUndefined();
  });
});

describe("a file found by its bare name (client protocol rule 1111, device-host rule 125)", () => {
  const find = (name = "plan.md", target: { run: string } | { session: string } = { session: SESSION }): RemoteFileFindFrame => ({
    type: "remote_file_find",
    requestId: "rq-find-1",
    hostId: HOST,
    ...target,
    name,
  });
  const paths = ["/Users/me/app/notes/deep/plan.md", "/Users/me/app/old/plan.md"];

  it("names the paths the host names, asking it for the session or run and the name as the person's own turn", async () => {
    const r = await rig();
    r.fake.found.set("plan.md", paths);
    expect(await r.ask(find())).toEqual({ type: "remote_file_found", requestId: "rq-find-1", name: "plan.md", paths, more: 0, cut: false });
    // biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
    const run = "r0123456789abcdef";
    await r.ask(find("plan.md", { run }));
    expect(r.fake.calls.map((call) => [call.op, call.args, call.origin])).toEqual([
      ["code_file_find", { session: SESSION, name: "plan.md" }, "turn"],
      ["code_file_find", { run, name: "plan.md" }, "turn"],
    ]);
  });

  it("answers no match with no paths, and says what the host left out", async () => {
    const r = await rig();
    expect(await r.ask(find("none.md"))).toEqual({ type: "remote_file_found", requestId: "rq-find-1", name: "none.md", paths: [], more: 0, cut: false });
    r.fake.found.set(
      "many.md",
      Array.from({ length: 11 }, (_, n) => `/Users/me/app/${n}/many.md`),
    );
    expect(await r.ask(find("many.md"))).toMatchObject({ type: "remote_file_found", more: 3, paths: expect.any(Array) });
  });

  it("asks a host that does not list the op nothing, and is told unsupported", async () => {
    const old = await rig({ ops: ["code_status", "code_session_read", "code_file_read", "code_folder_list"] });
    expect(await old.ask(find())).toEqual({ type: "remote_result", requestId: "rq-find-1", outcome: "refused", code: "unsupported" });
    expect(old.fake.calls).toEqual([]);
  });

  it("fails on any host text that is not exactly a header and its lines", () => {
    const ask = { requestId: "rq-find-1", name: "plan.md" };
    const header = (over: Record<string, unknown> = {}) => JSON.stringify({ name: "plan.md", count: 1, more: 0, cut: false, ...over });
    const line = (over: Record<string, unknown> = {}) => JSON.stringify({ p: "/w/plan.md", m: 1, ...over });
    expect(parseFileFound(`${header()}\n${line()}\n`, ask)).toEqual({
      type: "remote_file_found",
      requestId: "rq-find-1",
      name: "plan.md",
      paths: ["/w/plan.md"],
      more: 0,
      cut: false,
    });
    for (const text of [
      "",
      `${header()}\n`,
      `${header({ count: 0 })}\n${line()}\n`,
      `${header({ name: "other.md" })}\n${line()}\n`,
      `${header({ extra: 1 })}\n${line()}\n`,
      `${header({ cut: "no" })}\n${line()}\n`,
      `${header()}\n${line({ p: "relative/plan.md" })}\n`,
      `${header()}\n${line({ extra: true })}\n`,
      `${header()}\n{"m":1}\n`,
      `${header({ count: 9 })}\n${Array.from({ length: 9 }, () => line()).join("\n")}\n`,
    ]) {
      expect(parseFileFound(text, ask), text).toBeUndefined();
    }
  });

  it("logs the count, what was left out and the result, and nothing of the name or a path", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    r.fake.found.set("plan.md", paths);
    await r.ask(find());
    expect(logged.filter(([event]) => event === "remote.find")).toEqual([["remote.find", { result: "ok", count: 2, more: 0 }]]);
    expect(JSON.stringify(logged)).not.toMatch(/plan|Users/);
  });
});
