// A session is started and written by its own id (capability `code_session_first`, change `changes/code_session_first.md`; `remote_peer_allow`, change `changes/remote_peer_allow.md`).
// A device's `remote_start` that names its session is `code_run` with that id as `session` and keeps no run; the person's words reach any session of a computer that
// speaks first by its id, with no listing, no run and no fork; the passkey-confirmed allow reaches the one computer as the person's own call. A model's start keeps its own path.
import { describe, expect, it } from "vitest";
import wordsKeyVectors from "../../../packages/protocol/vectors/words-key.json" with { type: "json" };
import { CODE_OPS } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const FIRST = [...CODE_OPS, "code_session_first", "code_peer_allow"];
const NEW = "6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7";
const startsOf = <T extends { op: string; args: { session?: unknown } }>(calls: readonly T[]) =>
  calls.filter((call) => call.op === "code_run" && call.args.session !== undefined);

describe("remote_start with the session the device made", () => {
  it("starts under that id with `code_run`'s `session`, keeps no run, and answers with none", async () => {
    const r = await rig({ ops: FIRST, first: {}, speaks: ["code_session_first"] });
    const answer = await r.ask({ type: "remote_start", requestId: "rq-new-1", hostId: HOST, folder: FOLDER, text: "Fix the build", session: NEW });
    expect(answer).toEqual({ type: "remote_result", requestId: "rq-new-1", outcome: "ok" });
    expect(r.fake.startedSessions).toEqual([{ session: NEW, key: expect.any(String), folder: FOLDER, text: "Fix the build" }]);
    // the one call is the start, with the id as `session`; none is kept or listed
    expect(r.fake.calls.map((call) => [call.op, call.args.session])).toEqual([["code_run", NEW]]);
    const listed = await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(listed).toMatchObject({ type: "remote_sessions", sessions: [] });
  });

  it("is made once for its request, however often it is asked", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    const ask = () => r.ask({ type: "remote_start", requestId: "rq-new-2", hostId: HOST, folder: FOLDER, text: "Go", session: NEW });
    const [one, two] = await Promise.all([ask(), ask()]);
    expect(one).toEqual(two);
    expect(await ask()).toEqual(one);
    expect(r.fake.startedSessions).toHaveLength(1);
    expect(startsOf(r.fake.calls).every((call) => call.args.key === r.fake.startedSessions[0]?.key)).toBe(true);
  });

  it("is told to update a computer that does not list code_session_first, before any call", async () => {
    const r = await rig({ ops: CODE_OPS });
    const answer = await r.ask({ type: "remote_start", requestId: "rq-old", hostId: HOST, folder: FOLDER, text: "Go", session: NEW });
    expect(answer).toEqual({ type: "remote_result", requestId: "rq-old", outcome: "refused", code: "host_old" });
    expect(r.fake.calls).toHaveLength(0);
  });

  it("leaves a start with no session as the run it always was, on a computer that speaks first too", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    const answer = await r.ask({ type: "remote_start", requestId: "rq-run", hostId: HOST, folder: FOLDER, text: "Go" });
    expect(answer).toMatchObject({ type: "remote_result", outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/) });
    expect(startsOf(r.fake.calls)).toHaveLength(0);
  });
});

describe("the person's first words are written under the words key of their request", () => {
  const wordsOf = <T extends { op: string; args: Record<string, unknown> }>(calls: readonly T[]) =>
    calls.filter((call) => call.op === "code_run").map((call) => call.args["words-key"]);

  it("sends `words-key` equal to the shared vector for the request, and the host's own start key stays the call's", async () => {
    for (const { requestId, digest } of wordsKeyVectors.vectors) {
      const r = await rig({ ops: FIRST, first: {} });
      const session = "6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7";
      expect(await r.ask({ type: "remote_start", requestId, hostId: HOST, folder: FOLDER, text: "Fix the build", session })).toMatchObject({ outcome: "ok" });
      expect(wordsOf(r.fake.calls)).toEqual([digest]);
      expect(r.fake.startedSessions[0]?.key).not.toBe(digest);
    }
  });

  it("is never on a start that names no session (the model's path, a run), and a forged one in a frame is not carried", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    expect(await r.ask({ type: "remote_start", requestId: "rq-run", hostId: HOST, folder: FOLDER, text: "Go" })).toMatchObject({ outcome: "ok" });
    expect(
      await r.ask({
        type: "remote_start",
        requestId: "rq-forged",
        hostId: HOST,
        folder: FOLDER,
        text: "Go",
        session: NEW,
        "words-key": "f".repeat(64),
      } as never),
    ).toMatchObject({
      outcome: "ok",
    });
    const sent = r.fake.calls.filter((call) => call.op === "code_run");
    expect(sent[0]?.args["words-key"]).toBeUndefined();
    expect(sent[1]?.args["words-key"]).toMatch(/^[0-9a-f]{64}$/);
    expect(sent[1]?.args["words-key"]).not.toBe("f".repeat(64));
  });

  it("goes once more without it to a computer from before it, which started nothing the first time", async () => {
    const r = await rig({ ops: FIRST, first: {}, noWordsKey: true });
    expect(await r.ask({ type: "remote_start", requestId: "rq-old-host", hostId: HOST, folder: FOLDER, text: "Go", session: NEW })).toMatchObject({
      outcome: "ok",
    });
    expect(wordsOf(r.fake.calls)).toEqual([expect.any(String), undefined]);
    expect(r.fake.startedSessions).toHaveLength(1);
  });
});

describe("the computer's own refusal of the id", () => {
  it("is the answer as it came: invalid_args, detail session, for an id a transcript or a run already names, and nothing more is started", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    const ask = (requestId: string) => r.ask({ type: "remote_start", requestId, hostId: HOST, folder: FOLDER, text: "Go", session: NEW });
    expect(await ask("rq-a")).toMatchObject({ outcome: "ok" });
    expect(await ask("rq-b")).toEqual({ type: "remote_result", requestId: "rq-b", outcome: "refused", code: "invalid_args", detail: "session" });
    expect(r.fake.startedSessions).toHaveLength(1);
  });
});

describe("a model or command cannot reach the person-only paths", () => {
  it("startRun carrying a session is refused not_allowed before any call, with a session or with none named by a device", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    const command = { signal: new AbortController().signal, origin: "turn", steered: false } as const;
    const carried = { hostId: HOST, folder: FOLDER, text: "Go.", mode: "default", session: NEW } as never;
    expect(await r.remote.startRun(carried, "k-session", command)).toEqual({ outcome: "refused", code: "not_allowed" });
    expect(r.fake.calls).toHaveLength(0);
    expect(r.fake.startedSessions).toHaveLength(0);
  });
});

describe("remote_send to a session of a computer that speaks first", () => {
  const send = (r: Awaited<ReturnType<typeof rig>>, session = SESSION, requestId = "rq-send-1") =>
    r.ask({ type: "remote_send", requestId, hostId: HOST, session, text: "Also run the linter" });

  it("goes by the id alone: no listing, no run, no fork and no resume, whatever the session is", async () => {
    const r = await rig({ ops: FIRST, first: {}, sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "ended" as const, minutes: 90 }] });
    // an ended session, and one the computer never listed to this object
    expect(await send(r)).toEqual({ type: "remote_result", requestId: "rq-send-1", outcome: "ok", delivery: "taken" });
    expect(await send(r, NEW, "rq-send-2")).toEqual({ type: "remote_result", requestId: "rq-send-2", outcome: "ok", delivery: "taken" });
    const ops = r.fake.calls.map((call) => call.op);
    expect(ops).toEqual(["code_session_type", "code_session_type"]);
    expect(r.fake.said.map((each) => each.to)).toEqual([SESSION, NEW]);
  });

  it("tells the person when the program holds the words, and never as sent", async () => {
    const r = await rig({ ops: FIRST, first: { peerHeld: true } });
    expect(await send(r)).toEqual({ type: "remote_result", requestId: "rq-send-1", outcome: "ok", delivery: "held" });
  });

  it("refuses a mode or a model on it, which only a run could take", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    const answer = await r.ask({ type: "remote_send", requestId: "rq-m", hostId: HOST, session: SESSION, text: "Go", model: "sonnet" });
    expect(answer).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(r.fake.calls).toHaveLength(0);
  });
});

describe("remote_peer_allow", () => {
  const allow = { type: "remote_peer_allow", requestId: "rq-allow", hostId: HOST, confirm: "passkey" } as const;

  it("reaches the computer once as the person's own call, carrying the passkey confirmation", async () => {
    const r = await rig({ ops: FIRST, first: {} });
    expect(await r.ask(allow)).toEqual({ type: "remote_result", requestId: "rq-allow", outcome: "ok" });
    expect(r.fake.allowed).toEqual([{ confirmed: "passkey" }]);
    expect(r.fake.calls.map((call) => [call.op, call.origin])).toEqual([["code_peer_allow", "turn"]]);
  });

  it("is refused unsupported by a computer that does not list it, before any call", async () => {
    const r = await rig({ ops: CODE_OPS });
    expect(await r.ask(allow)).toEqual({ type: "remote_result", requestId: "rq-allow", outcome: "refused", code: "unsupported" });
    expect(r.fake.calls).toHaveLength(0);
  });
});

describe("the desk's own list for a connection that speaks data_list_whole", () => {
  it("holds no run the desk kept for a computer that speaks first, which the same desk still lists for a connection that does not", async () => {
    const speaks: string[] = [];
    const r = await rig({ ops: FIRST, first: {}, speaks });
    expect(await r.ask({ type: "remote_start", requestId: "rq-r", hostId: HOST, folder: FOLDER, text: "Go" })).toMatchObject({ outcome: "ok" });
    const older = await r.ask({ type: "remote_list", requestId: "rq-l1" });
    expect(older).toMatchObject({ type: "remote_sessions", sessions: [expect.objectContaining({ run: expect.stringMatching(/^r/) })] });
    speaks.push("data_list_whole");
    expect(await r.ask({ type: "remote_list", requestId: "rq-l2" })).toMatchObject({ type: "remote_sessions", sessions: [] });
  });

  it("keeps a run the desk kept for a computer that does not speak first, as that computer's own list has no row for it", async () => {
    const speaks: string[] = ["data_list_whole"];
    const r = await rig({ ops: CODE_OPS, speaks });
    expect(await r.ask({ type: "remote_start", requestId: "rq-r", hostId: HOST, folder: FOLDER, text: "Go" })).toMatchObject({ outcome: "ok" });
    expect(await r.ask({ type: "remote_list", requestId: "rq-l" })).toMatchObject({
      type: "remote_sessions",
      sessions: [expect.objectContaining({ run: expect.stringMatching(/^r/) })],
    });
  });
});

// A computer that lists `code_session_first` and not `code_session_runs` (the installed host) refuses by id a session its own run writes: the edge goes by the run it holds
// for that exact session, and says "update" for any other, never `not_found`.
describe("a computer that lists no code_session_runs", () => {
  const old = { ops: FIRST, first: { ownRunsExcluded: true as const } };
  const sendTo = (r: Awaited<ReturnType<typeof rig>>, session: string, requestId: string) =>
    r.ask({ type: "remote_send", requestId, hostId: HOST, session, text: "ping" });
  const start = (r: Awaited<ReturnType<typeof rig>>) =>
    r.ask({ type: "remote_start", requestId: "rq-s", hostId: HOST, folder: FOLDER, text: "Go", session: NEW });

  it("sends to a session its first start made as `code_send` to that run, under one key, and reads it by `code_events`", async () => {
    const r = await rig(old);
    expect(await start(r)).toMatchObject({ outcome: "ok" });
    const answer = await sendTo(r, NEW, "rq-1");
    expect(answer).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "ok" });
    const sends = r.fake.calls.filter((call) => call.op === "code_send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.args.run).toMatch(/^r[0-9a-f]{16}$/);
    expect(r.fake.calls.some((call) => call.op === "code_session_type")).toBe(false);
    const read = await r.ask({ type: "remote_read", requestId: "rq-read", hostId: HOST, session: NEW });
    expect(read).toMatchObject({ type: "remote_lines" });
    expect(r.fake.calls.at(-1)?.op).toBe("code_events");
    // the kept run is no row
    expect(await r.ask({ type: "remote_list", requestId: "rq-l" })).toMatchObject({ sessions: [] });
  });

  it("answers host_old, not not_found, for a session no run is held for that the computer refuses", async () => {
    const r = await rig({ ...old, first: { ownRunsExcluded: [SESSION] } });
    expect(await sendTo(r, SESSION, "rq-2")).toEqual({ type: "remote_result", requestId: "rq-2", outcome: "refused", code: "host_old" });
    expect(r.fake.said).toHaveLength(0);
    expect(await r.ask({ type: "remote_read", requestId: "rq-r2", hostId: HOST, session: SESSION })).toMatchObject({ outcome: "refused", code: "host_old" });
  });

  it("still gives a session the computer takes by id to code_session_type", async () => {
    const r = await rig(old);
    expect(await sendTo(r, SESSION, "rq-3")).toMatchObject({ outcome: "ok", delivery: "taken" });
    expect(r.fake.said.map((each) => each.to)).toEqual([SESSION]);
  });

  it("goes as before when the computer lists code_session_runs", async () => {
    const r = await rig({ ops: [...FIRST, "code_session_runs"], first: {} });
    expect(await start(r)).toMatchObject({ outcome: "ok" });
    const answer = await sendTo(r, NEW, "rq-4");
    expect(answer).toMatchObject({ outcome: "ok", delivery: "taken" });
    expect(r.fake.calls.map((call) => call.op)).toEqual(["code_run", "code_session_type"]);
  });
});
