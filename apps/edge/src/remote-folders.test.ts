// The folders a new coding session can start in, and the mode and model that go with words (client protocol, rules 1051 and 844; device-host spec,
// rules 117 and 57), against the real hosts core and a scripted code host.
import { MAX_REMOTE_FOLDERS } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { parseFolders } from "./remote.ts";
import { CODE_FORK_OP, CODE_OPS, CODE_RESUME_OP } from "./remote-fake-host.ts";
import { HOST, rig, SESSION, start } from "./test-remote.ts";

const withoutFolders = CODE_OPS.filter((op) => op !== "code_folders");
const folderCalls = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === "code_folders");

describe("the folders a new session can start in", () => {
  it("asks the host once and answers its folders as the wire has them: the folders with a session newest first, then the projects in the host's order", async () => {
    const r = await rig({
      folders: [
        "- project, in ~/Developer/zeta",
        "- session, last active 90 minutes ago, in ~/Developer/old",
        "- project, in ~/Developer/alpha",
        "- session, last active 3 minutes ago, in ~/Developer/app",
      ],
    });
    r.now = 10_000_000_000;
    const answer = await r.ask({ type: "remote_folders", requestId: "rq-f1", hostId: HOST });
    expect(answer).toEqual({
      type: "remote_folder_list",
      requestId: "rq-f1",
      hostId: HOST,
      folders: [
        { path: "~/Developer/app", name: "app", at: r.now - 3 * 60_000, kind: "session" },
        { path: "~/Developer/old", name: "old", at: r.now - 90 * 60_000, kind: "session" },
        { path: "~/Developer/zeta", name: "zeta", kind: "project" },
        { path: "~/Developer/alpha", name: "alpha", kind: "project" },
      ],
    });
    expect(folderCalls(r)).toHaveLength(1);
    expect(folderCalls(r)[0]?.args).toEqual({});
  });

  it("answers none as an empty list, and names no folder of the host's in what it logs", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged, folders: ["- project, in ~/Developer/secret-client-name"] });
    expect(await r.ask({ type: "remote_folders", requestId: "rq-f1", hostId: HOST })).toMatchObject({ folders: [{ name: "secret-client-name" }] });
    expect(JSON.stringify(logged)).not.toContain("secret-client-name");
    expect(logged.filter(([event]) => event === "remote.folders")).toEqual([["remote.folders", { count: 1 }]]);
    const none = await rig();
    expect(await none.ask({ type: "remote_folders", requestId: "rq-f2", hostId: HOST })).toEqual({
      type: "remote_folder_list",
      requestId: "rq-f2",
      hostId: HOST,
      folders: [],
    });
  });

  it("does not trust the host's order, its paths or its count: a path outside the home folder, a repeat and a line it cannot read are left out, and 80 is the most", async () => {
    const lines = [
      "- project, in /etc",
      "- project, in ~/../escape",
      "- project, in ~/a/../b",
      "- project, in relative/path",
      "- project, in ~/dup",
      "- project, in ~/dup",
      "- session, last active 5 minutes ago, in ~/dup",
      "- session, last active soon, in ~/x",
      "- folder, in ~/y",
      "Folders:",
      "- project, in ~/tab\there",
      ...Array.from({ length: 120 }, (_, number) => `- project, in ~/p${String(number).padStart(3, "0")}`),
      ...Array.from({ length: 10 }, (_, number) => `- session, last active ${number} minutes ago, in ~/s${number}`),
    ];
    const r = await rig({ folders: lines });
    const answer = await r.ask({ type: "remote_folders", requestId: "rq-f1", hostId: HOST });
    const folders = answer.type === "remote_folder_list" ? answer.folders : [];
    expect(folders).toHaveLength(MAX_REMOTE_FOLDERS);
    expect(folders.slice(0, 10).map((folder) => folder.kind)).toEqual(Array.from({ length: 10 }, () => "session"));
    expect(folders.slice(0, 10).map((folder) => folder.path)).toEqual(Array.from({ length: 10 }, (_, number) => `~/s${number}`));
    const paths = folders.map((folder) => folder.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path).toMatch(/^~(?:\/[^/]+)*$/u);
      expect(path).not.toContain("..");
    }
    expect(paths).not.toContain("/etc");
    expect(paths).not.toContain("~/x");
    expect(paths).not.toContain("~/y");
    expect(paths).not.toContain("~/tab\there");
    expect(folders.find((folder) => folder.path === "~/dup")).toMatchObject({ kind: "project" });
  });

  it("refuses a host that is not connected, one that does not list the op, and the lack of keys, with no call made", async () => {
    const older = await rig({ ops: withoutFolders });
    expect(await older.ask({ type: "remote_folders", requestId: "rq-f1", hostId: HOST })).toMatchObject({
      type: "remote_result",
      outcome: "refused",
      code: "unsupported",
    });
    expect(folderCalls(older)).toHaveLength(0);
    const r = await rig({ folders: ["- project, in ~/a"] });
    expect(await r.ask({ type: "remote_folders", requestId: "rq-f2", hostId: "mac-nowhere" })).toMatchObject({
      type: "remote_result",
      outcome: "refused",
      code: "offline",
    });
    r.keys = false;
    expect(await r.ask({ type: "remote_folders", requestId: "rq-f3", hostId: HOST })).toMatchObject({ type: "remote_result", outcome: "refused" });
    expect(folderCalls(r)).toHaveLength(0);
  });
});

describe("parseFolders", () => {
  it("names a folder by its last segment, on one line, and keeps what the host said of its age", () => {
    const [folder] = parseFolders("Folders:\n- session, last active 2 minutes ago, in ~/a/b c/d  e", 600_000);
    expect(folder).toEqual({ path: "~/a/b c/d  e", name: "d e", at: 600_000 - 120_000, kind: "session" });
    expect(parseFolders("Folders: none", 1)).toEqual([]);
    expect(parseFolders("", 1)).toEqual([]);
  });

  it("keeps the host's recency order: sessions by their time (ties as the host gave them), then projects as the host gave them, never by name", () => {
    const text = [
      "Folders:",
      "- session, last active 1 minutes ago, in ~/zz/newest",
      "- session, last active 1 minutes ago, in ~/aa/tie",
      "- session, last active 12960 minutes ago, in ~/mm/nine-days",
      "- project, in ~/zz/changed-latest",
      "- project, in ~/aa/changed-earlier",
    ].join("\n");
    expect(parseFolders(text, 100_000_000).map((folder) => folder.path)).toEqual([
      "~/zz/newest",
      "~/aa/tie",
      "~/mm/nine-days",
      "~/zz/changed-latest",
      "~/aa/changed-earlier",
    ]);
  });

  it("never gives a time before the start of the clock", () => {
    expect(parseFolders("- session, last active 999999999 minutes ago, in ~/a", 1_000)[0]).toMatchObject({ at: 0 });
  });

  it("leaves out a path with a control character, one past 1024 code points and one that is a segment of dots", () => {
    const long = `~/${"x".repeat(1100)}`;
    expect(parseFolders(`- project, in ~/a\u0007b\n- project, in ${long}\n- project, in ~/.\n- project, in ~/ok`, 1)).toEqual([
      { path: "~/ok", name: "ok", kind: "project" },
    ]);
  });
});

describe("the mode and model that go with words", () => {
  const sent = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === "code_send");
  const runs = (r: Awaited<ReturnType<typeof rig>>) =>
    r.fake.calls.filter((call) => call.op === "code_run" || call.op === "code_session_fork" || call.op === "code_session_resume");
  const codeRuns = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === "code_run");
  const ended = { session: SESSION, folder: "~/Developer/site", first: "Fix the footer", state: "ended", minutes: 90 } as const;
  const live = { session: SESSION, folder: "~/Developer/site", first: "Fix the footer", state: "waiting", minutes: 2 } as const;

  it("gives a run the mode and the model with the words, and nothing it was not given", async () => {
    const r = await rig();
    const run = await start(r);
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More.", mode: "acceptEdits", model: "haiku" })).toMatchObject({
      outcome: "ok",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run, text: "Again.", model: "opus" })).toMatchObject({ outcome: "ok" });
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, run, text: "Plainly." })).toMatchObject({ outcome: "ok" });
    expect(sent(r).map((call) => call.args)).toEqual([
      { run, folder: expect.any(String), key: expect.any(String), text: "More.", mode: "acceptEdits", model: "haiku" },
      { run, folder: expect.any(String), key: expect.any(String), text: "Again.", model: "opus" },
      { run, folder: expect.any(String), key: expect.any(String), text: "Plainly." },
    ]);
    expect(r.fake.said.map((said) => said.text)).toEqual(["More.", "Again.", "Plainly."]);
  });

  it("refuses to a host that does not list code_folders, which would not know the members, before any call, and the words alone still go", async () => {
    const r = await rig({ ops: withoutFolders });
    const run = await start(r);
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More.", mode: "acceptEdits" })).toMatchObject({
      outcome: "refused",
      code: "unsupported",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run, text: "More.", model: "sonnet" })).toMatchObject({
      outcome: "refused",
      code: "unsupported",
    });
    expect(sent(r)).toHaveLength(0);
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, run, text: "More." })).toMatchObject({ outcome: "ok" });
    expect(sent(r)).toHaveLength(1);
  });

  it("answers the host's refusal when its program takes neither, and said nothing to the run", async () => {
    const r = await rig({ controlless: true });
    const run = await start(r);
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More.", mode: "default" })).toMatchObject({
      outcome: "refused",
      code: "unsupported",
      detail: "control",
    });
    expect(r.fake.said).toEqual([]);
  });

  it("starts the run that carries an ended session on with the chosen mode and model, once for the request, and gives the session no words", async () => {
    const r = await rig({ sessions: [ended] });
    const words = {
      type: "remote_send",
      requestId: "rq-1",
      hostId: HOST,
      session: SESSION,
      text: "Now the header.",
      mode: "acceptEdits",
      model: "haiku",
    } as const;
    const answer = await r.ask(words);
    expect(answer).toMatchObject({ outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    expect(runs(r)).toHaveLength(1);
    expect(runs(r)[0]?.args).toMatchObject({ folder: "~/Developer/site", text: "Now the header.", mode: "acceptEdits", model: "haiku", session: SESSION });
    expect(r.fake.calls.filter((call) => call.op === "code_session_send" || call.op === "code_session_type")).toHaveLength(0);
    expect(await r.ask(words)).toEqual(answer);
    expect(await r.ask(words)).toEqual(answer);
    expect(runs(r)).toHaveLength(1);
  });

  it("carries on with the default mode when only a model is chosen, and with the program's own model when only a mode is", async () => {
    const r = await rig({ sessions: [ended] });
    await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "One.", model: "sonnet" });
    await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Two.", mode: "acceptEdits" });
    await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, session: SESSION, text: "Three." });
    const [model, mode, plain] = runs(r).map((call) => call.args);
    expect(model).toMatchObject({ mode: "default", model: "sonnet" });
    expect(mode).toMatchObject({ mode: "acceptEdits" });
    expect(mode).not.toHaveProperty("model");
    expect(plain).toMatchObject({ mode: "default" });
    expect(plain).not.toHaveProperty("model");
  });

  it("gives no words to a session that is not ended when a mode or model is asked of a computer that cannot make a copy, since the person's own program takes neither", async () => {
    const r = await rig({ sessions: [live], ops: CODE_OPS });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", mode: "acceptEdits" })).toMatchObject({
      outcome: "refused",
      code: "unsupported",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Now.", model: "opus" })).toMatchObject({
      code: "unsupported",
    });
    expect(r.fake.calls.filter((call) => call.op === "code_session_send" || call.op === "code_session_type")).toHaveLength(0);
    expect(runs(r)).toHaveLength(0);
    expect(r.fake.said).toEqual([]);
    // the words alone go to it, as they always did
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, session: SESSION, text: "Now." })).toMatchObject({ outcome: "ok" });
    expect(r.fake.said).toEqual([{ to: SESSION, text: "Now." }]);
  });

  // A model chosen on a session still going carries the conversation on as a copy (client protocol 1.273 `remote_fork_live`, device-host change
  // `host-fork-session`), only when the computer lists `code_session_fork`.
  it("carries a session that is going on as a copy on the chosen model when the computer lists code_session_fork, once for the request", async () => {
    const r = await rig({ sessions: [live], ops: [...CODE_OPS, CODE_FORK_OP] });
    const words = { type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header.", model: "opus" } as const;
    const answer = await r.ask(words);
    expect(answer).toMatchObject({ outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    const forks = r.fake.calls.filter((call) => call.op === CODE_FORK_OP);
    expect(forks).toHaveLength(1);
    expect(forks[0]?.args).toMatchObject({ folder: "~/Developer/site", text: "Now the header.", mode: "default", model: "opus", session: SESSION });
    expect(forks[0]?.args).not.toHaveProperty("resume");
    // never as words to the session's inbox, and never a run of `code_run`
    expect(r.fake.calls.filter((call) => call.op === "code_session_send")).toHaveLength(0);
    expect(codeRuns(r)).toHaveLength(0);
    expect(r.fake.said).toEqual([]);
    expect(await r.ask(words)).toEqual(answer);
    expect(r.fake.calls.filter((call) => call.op === CODE_FORK_OP)).toHaveLength(1);
  });

  it("still refuses a mode on a session that is going, and sends its words alone to its inbox, whatever the computer lists", async () => {
    const r = await rig({ sessions: [live], ops: [...CODE_OPS, CODE_FORK_OP] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", mode: "acceptEdits" })).toMatchObject({
      outcome: "refused",
      code: "unsupported",
    });
    expect(
      await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Now.", mode: "acceptEdits", model: "opus" }),
    ).toMatchObject({
      code: "unsupported",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, session: SESSION, text: "Plain." })).toMatchObject({ outcome: "ok" });
    expect(r.fake.said).toEqual([{ to: SESSION, text: "Plain." }]);
    expect(r.fake.calls.filter((call) => call.op === CODE_FORK_OP)).toHaveLength(0);
  });

  it("answers the host's refusal when it will not make the copy", async () => {
    const r = await rig({ sessions: [live], ops: [...CODE_OPS, CODE_FORK_OP], refuseRun: { code: "not_allowed", detail: "unguarded" } });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "opus" })).toMatchObject({
      outcome: "refused",
      code: "not_allowed",
      detail: "unguarded",
    });
    expect(r.fake.said).toEqual([]);
  });

  // The host's `code_run` takes `resume` of a run of its own alone: a session of the person's, ended or not, is found by `code_session_fork` only.
  it("carries an ended session on as a copy whenever the computer lists code_session_fork, in the mode and on the model chosen, and never with code_run", async () => {
    const r = await rig({ sessions: [ended], ops: [...CODE_OPS, CODE_FORK_OP] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "opus" })).toMatchObject({
      outcome: "ok",
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: SESSION, text: "Now.", mode: "acceptEdits" })).toMatchObject({
      outcome: "ok",
    });
    expect(
      await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, session: SESSION, text: "Now.", mode: "acceptEdits", model: "haiku" }),
    ).toMatchObject({
      outcome: "ok",
    });
    const forks = r.fake.calls.filter((call) => call.op === CODE_FORK_OP);
    expect(forks.map((call) => call.args)).toMatchObject([
      { session: SESSION, mode: "default", model: "opus" },
      { session: SESSION, mode: "acceptEdits" },
      { session: SESSION, mode: "acceptEdits", model: "haiku" },
    ]);
    expect(codeRuns(r)).toHaveLength(0);
  });

  // An ended session goes on as itself where the computer lists `code_session_resume` (device-host change `host-continue-here`): never a second copy.
  it("carries an ended session on in place when the computer lists code_session_resume, and a pending copy's first send finds it ended the same way", async () => {
    const r = await rig({ sessions: [ended], ops: [...CODE_OPS, CODE_FORK_OP, CODE_RESUME_OP] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "default" })).toMatchObject({
      outcome: "ok",
      runId: expect.stringMatching(/^r[0-9a-f]{16}$/u),
    });
    expect(r.fake.calls.filter((call) => call.op === CODE_FORK_OP)).toHaveLength(0);
    expect(r.fake.calls.filter((call) => call.op === CODE_RESUME_OP).map((call) => call.args)).toMatchObject([
      { session: SESSION, folder: "~/Developer/site", text: "Now.", mode: "default" },
    ]);
    expect(r.fake.calls.filter((call) => call.op === CODE_RESUME_OP)[0]?.args).not.toHaveProperty("model");
    expect(codeRuns(r)).toHaveLength(0);
  });

  it("copies a running session with code_session_fork, never resumes it in place, and sends no pending copy's words to its inbox", async () => {
    const r = await rig({ sessions: [live], ops: [...CODE_OPS, CODE_FORK_OP, CODE_RESUME_OP] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "default" })).toMatchObject({
      outcome: "ok",
    });
    expect(r.fake.calls.filter((call) => call.op === CODE_RESUME_OP)).toHaveLength(0);
    expect(r.fake.calls.filter((call) => call.op === CODE_FORK_OP).map((call) => call.args)).toMatchObject([{ session: SESSION, mode: "default" }]);
    expect(r.fake.calls.filter((call) => call.op === "code_session_send" || call.op === "code_session_type")).toHaveLength(0);
    expect(r.fake.said).toEqual([]);
  });

  it("answers the host's refusal when the session began to run again before it was resumed", async () => {
    const r = await rig({
      sessions: [ended],
      ops: [...CODE_OPS, CODE_FORK_OP, CODE_RESUME_OP],
      refuseRun: { code: "not_allowed", detail: "running_elsewhere" },
    });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "default" })).toMatchObject({
      outcome: "refused",
      code: "not_allowed",
      detail: "running_elsewhere",
    });
  });

  it("falls back to code_run with resume for a computer that does not list code_session_fork, and that host finds only its own runs", async () => {
    const r = await rig({ sessions: [ended], ops: CODE_OPS });
    expect(await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", model: "opus" })).toMatchObject({
      outcome: "refused",
      code: "not_found",
    });
    expect(codeRuns(r).map((call) => call.args)).toMatchObject([{ resume: SESSION }]);
  });

  it("never copies a session that is going in a mode, though the words carry both: the mode is refused and nothing is started", async () => {
    const r = await rig({ sessions: [live], ops: [...CODE_OPS, CODE_FORK_OP] });
    expect(
      await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now.", mode: "bypassPermissions", model: "opus" }),
    ).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(runs(r)).toHaveLength(0);
  });

  it("never switches a running program to the mode that asks nothing, nor out of it, and gives no words with such a mode", async () => {
    const r = await rig();
    const run = await start(r);
    const asked = await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, run, text: "More.", mode: "bypassPermissions" });
    expect(asked).toMatchObject({ outcome: "refused", code: "not_allowed", detail: "mode" });
    // a run started to ask nothing takes no mode, whichever it names, and still takes its model and the words alone
    const unasked = await r.ask({ type: "remote_start", requestId: "rq-2", hostId: HOST, folder: "~/Developer/site", text: "Go.", mode: "bypassPermissions" });
    const id = unasked.type === "remote_result" ? (unasked.runId ?? "") : "";
    expect(id).toMatch(/^r[0-9a-f]{16}$/u);
    for (const mode of ["default", "acceptEdits"] as const) {
      expect(await r.ask({ type: "remote_send", requestId: `rq-${mode}`, hostId: HOST, run: id, text: "Now.", mode })).toMatchObject({
        outcome: "refused",
        code: "not_allowed",
        detail: "mode",
      });
    }
    expect(sent(r)).toHaveLength(0);
    expect(r.fake.said).toEqual([]);
    expect(await r.ask({ type: "remote_send", requestId: "rq-model", hostId: HOST, run: id, text: "Now.", model: "opus" })).toMatchObject({ outcome: "ok" });
    expect(await r.ask({ type: "remote_send", requestId: "rq-plain", hostId: HOST, run: id, text: "Plainly." })).toMatchObject({ outcome: "ok" });
    expect(sent(r).map((call) => call.args)).toEqual([
      { run: id, folder: expect.any(String), key: expect.any(String), text: "Now.", model: "opus" },
      { run: id, folder: expect.any(String), key: expect.any(String), text: "Plainly." },
    ]);
  });

  it("carries an ended session on in the mode that asks nothing as a start in it is made: kept as a run started so, and the box refuses it", async () => {
    const r = await rig({ sessions: [ended] });
    const words = { type: "remote_send", requestId: "rq-1", hostId: HOST, session: SESSION, text: "Now the header.", mode: "bypassPermissions" } as const;
    const answer = await r.ask(words);
    expect(answer).toMatchObject({ outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    expect(runs(r)).toHaveLength(1);
    expect(runs(r)[0]?.args).toMatchObject({ folder: "~/Developer/site", mode: "bypassPermissions", session: SESSION });
    const id = answer.type === "remote_result" ? (answer.runId ?? "") : "";
    expect(await r.remote.findSession(id, "turn")).toMatchObject({ run: id, unasked: true });
    // once for the request
    expect(await r.ask(words)).toEqual(answer);
    expect(runs(r)).toHaveLength(1);
    // and it takes no mode afterwards, as any run started so
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, run: id, text: "More.", mode: "acceptEdits" })).toMatchObject({
      code: "not_allowed",
      detail: "mode",
    });
    // the other modes carry on a session as they did, and mark nothing
    const plain = await r.ask({ type: "remote_send", requestId: "rq-3", hostId: HOST, session: SESSION, text: "Again.", mode: "acceptEdits" });
    expect(plain).toMatchObject({ outcome: "ok" });
    expect((await r.remote.findSession(plain.type === "remote_result" ? (plain.runId ?? "") : "", "turn"))?.unasked).toBeUndefined();
  });

  it("answers a session it does not know as not found, whatever it carries", async () => {
    const r = await rig({ sessions: [ended] });
    expect(
      await r.ask({ type: "remote_send", requestId: "rq-1", hostId: HOST, session: "0a1b2c3d-0000-4000-8000-0000000000ff", text: "Now.", mode: "default" }),
    ).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(runs(r)).toHaveLength(0);
  });
});
