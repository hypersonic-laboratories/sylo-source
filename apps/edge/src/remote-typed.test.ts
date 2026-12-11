// The person's own typed words reach any session they pick (device-host spec, rule 64, change `host-person-typed-words`): a device's `remote_send` to a
// session is placed as `code_session_type` for work marked `person`, which a session that does not ask before it acts hears; your Sylo's own words into a session of theirs go
// the same way, tagged as its words, and `Hosts` refuses `code_session_type` to work that is not a device's frame.
import type { HostCall, RemoteSessions } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { remoteSessions } from "./remote-commands.ts";
import { CODE_OPS } from "./remote-fake-host.ts";
import { FOLDER, HOST, type Rig, rig, SESSION } from "./test-remote.ts";

const WORDS = "also run the linter";
// What a lab Sylo's own words go as: the tag says who sent them (`senderTag`).
const TAGGED = `[From your Sylo] ${WORDS}`;
const bypass = { session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1, unguarded: true as const };
const withoutType = CODE_OPS.filter((op) => op !== "code_session_type");

const typedOf = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_session_type");
const sentOf = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_session_send");
const remoteSend = (r: Rig, requestId = "rq-1") => r.ask({ type: "remote_send", requestId, hostId: HOST, session: SESSION, text: WORDS });

const signal = (): AbortSignal => new AbortController().signal;

describe("a device's own words to a session that does not ask before it acts", () => {
  it("are placed as code_session_type and reach it, where code_session_send is refused unguarded", async () => {
    const r = await rig({ sessions: [bypass] });
    expect(await remoteSend(r)).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "ok" });
    expect(typedOf(r).map((call) => [call.args, call.origin])).toEqual([
      [{ session: SESSION, folder: FOLDER, text: WORDS, key: expect.any(String), person: true }, "turn"],
    ]);
    expect(sentOf(r)).toEqual([]);
    expect(r.fake.said).toEqual([{ to: SESSION, text: WORDS }]);
  });

  it("go as code_session_send to a host that does not list code_session_type, which still holds the guard", async () => {
    const r = await rig({ sessions: [bypass], ops: withoutType });
    expect(await remoteSend(r)).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_allowed", detail: "unguarded" });
    expect(typedOf(r)).toEqual([]);
    expect(sentOf(r)).toHaveLength(1);
    expect(r.fake.said).toEqual([]);
  });

  it("keep the other refusals of a send: a session the host does not read is not found", async () => {
    const r = await rig({ sessions: [{ ...bypass, session: "0a1b2c3d-0000-4000-8000-000000000002", readable: false }] });
    expect(await r.ask({ type: "remote_send", requestId: "rq-2", hostId: HOST, session: "0a1b2c3d-0000-4000-8000-000000000002", text: WORDS })).toMatchObject({
      outcome: "refused",
      code: "not_found",
    });
    expect(r.fake.said).toEqual([]);
  });
});

// Whose words are whose (device-host change `host-words-by-person`): only a device's own frame names the words the person's, and the edge sets it from that fact alone.
describe("the member that says the words are the person's own", () => {
  const asked = { hostId: HOST, target: SESSION, folder: FOLDER, text: WORDS };
  const lab = (r: Rig): RemoteSessions => remoteSessions(r.remote, { persons: () => true, origin: "turn", source: () => undefined });

  it("goes with a device's own remote_send, and with no send of your Sylo's own words in the lab mode", async () => {
    const r = await rig({ sessions: [bypass], remembers: true });
    expect(await remoteSend(r)).toMatchObject({ outcome: "ok" });
    expect(await lab(r).send(asked, "k-sylo", signal())).toMatchObject({ outcome: "done" });
    const typed = typedOf(r).map((call) => [call.args.text, call.args.person]);
    expect(typed).toEqual([
      [WORDS, true],
      [TAGGED, undefined],
    ]);
    expect(typedOf(r)[1]?.args).not.toHaveProperty("person");
  });

  it("is dropped from the call args of any other caller, so a send that names it as an argument never carries it", async () => {
    const r = await rig({ sessions: [bypass] });
    const answer = await r.remote.giveWords({ ...asked, person: true } as typeof asked, "k-arg", {
      signal: signal(),
      origin: "turn",
      steered: false,
      typesWords: true,
    });
    expect(answer).toMatchObject({ outcome: "done" });
    expect(typedOf(r).map((call) => call.args)).not.toContainEqual(expect.objectContaining({ person: true }));
  });

  it("is sent again without it to a host from before the change, once, which then keeps the words as it always did", async () => {
    const r = await rig({ sessions: [bypass], noPerson: true });
    expect(await remoteSend(r, "rq-a")).toMatchObject({ outcome: "ok" });
    expect(await remoteSend(r, "rq-b")).toMatchObject({ outcome: "ok" });
    expect(typedOf(r).map((call) => call.args.person)).toEqual([true, undefined, undefined]);
    expect(r.fake.said).toHaveLength(2);
  });
});

describe("words that are not a device's frame", () => {
  it("cannot ask for code_session_type through the hosts core: work that is not a device's frame is refused before any host is called", async () => {
    const r = await rig({ sessions: [bypass] });
    const call: HostCall = { op: "code_session_type", args: { session: SESSION, folder: FOLDER, text: WORDS } };
    for (const origin of ["turn", "task", "routine", "outside"] as const) {
      const work = { id: `forged-${origin}`, origin, sliceEndsAt: () => undefined, asking: () => {} };
      expect(await r.hosts.callOn(HOST, work, call, { signal: signal() }), origin).toEqual({ outcome: "refused", code: "not_allowed" });
    }
    expect(r.fake.calls.filter((each) => each.op === "code_session_type")).toEqual([]);
    expect(r.fake.said).toEqual([]);
  });
});

// Change `lab-sylo-types-words`: a command's words into a session of theirs go as `code_session_type`, whoever wrote them and whatever the work read.
describe("your Sylo's words to a session of theirs", () => {
  const asked = { hostId: HOST, target: SESSION, folder: FOLDER, text: WORDS };
  const lab = (r: Rig, origin: "turn" | "task" = "turn", carriesAsk?: boolean): RemoteSessions =>
    remoteSessions(r.remote, {
      persons: () => true,
      origin,
      source: () => undefined,
      ...(carriesAsk === undefined ? {} : { carriesAsk: () => carriesAsk }),
    });

  it("go from a task, whether or not it carries the person's own ask, as typed words the host takes from a turn", async () => {
    const r = await rig({ sessions: [bypass] });
    expect(await lab(r, "task", true).send(asked, "k-carried", signal())).toMatchObject({ outcome: "done" });
    expect(typedOf(r).map((call) => call.origin)).toEqual(["turn"]);
    // the session was not known yet: the desk listed the host first, and that listing, like every call but the typed one, kept the task's origin
    expect(r.fake.calls.some((call) => call.op === "code_sessions")).toBe(true);
    expect(r.fake.calls.filter((call) => call.op !== "code_session_type").map((call) => call.origin)).not.toContain("turn");
    expect(r.fake.said).toEqual([{ to: SESSION, text: TAGGED }]);
    expect(await lab(r, "task", false).send({ ...asked, text: "and the formatter" }, "k-uncarried", signal())).toMatchObject({ outcome: "done" });
    expect(typedOf(r).map((call) => call.origin)).toEqual(["turn", "turn"]);
    expect(sentOf(r)).toEqual([]);
  });

  it("are refused by a host to a task's own origin, which is why a carried task's go as its turn's", async () => {
    const r = await rig({ sessions: [bypass] });
    const answer = await r.remote.giveWords({ ...asked }, "k-raw", { signal: signal(), origin: "task", steered: false, typesWords: true });
    expect(answer).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(r.fake.said).toEqual([]);
  });

  it("reach a session that does not ask before it acts as code_session_type, once, and the same send asked again writes nothing more", async () => {
    // the Mac keeps each call's answer by its id, which the send's key makes: the same send asked again is answered from it
    const r = await rig({ sessions: [bypass], remembers: true });
    expect(await lab(r).send(asked, "k-1", signal())).toMatchObject({ outcome: "done" });
    expect(await lab(r).send(asked, "k-1", signal())).toMatchObject({ outcome: "done" });
    expect(sentOf(r)).toEqual([]);
    expect(typedOf(r).map((call) => call.args)).toContainEqual({ session: SESSION, folder: FOLDER, text: TAGGED });
    expect(r.fake.said).toEqual([{ to: SESSION, text: TAGGED }]);
  });

  it("go from a turn, and from a task that carries no ask of theirs", async () => {
    const r = await rig({ sessions: [bypass] });
    expect(await lab(r).send(asked, "k-turn", signal())).toMatchObject({ outcome: "done" });
    expect(await lab(r, "task").send({ ...asked, text: "and the formatter" }, "k-task", signal())).toMatchObject({ outcome: "done" });
    expect(r.fake.said).toHaveLength(2);
    expect(sentOf(r)).toEqual([]);
  });

  it("start as many sessions from one task as it likes, with the first still going", async () => {
    const r = await rig({ hostWords: true, sessions: [bypass] });
    const task = remoteSessions(r.remote, {
      persons: () => true,
      origin: "task",
      source: () => ({ run: "task-1" }) as never,
    });
    for (const key of ["k-a", "k-b", "k-c"]) {
      const started = await task.start({ hostId: HOST, folder: FOLDER, text: "Write hello.txt", mode: "default" }, key, signal());
      expect(started, key).toMatchObject({ outcome: "started" });
    }
  });

  it("keep the line they become marked as your Sylo's", async () => {
    const r = await rig({ sessions: [{ ...bypass, lines: ["you said: first thing", "says: done"] }] });
    expect(await lab(r).send(asked, "k-mark", signal())).toMatchObject({ outcome: "done" });
    r.fake.grow(SESSION, `you said: ${TAGGED}`);
    const page = await r.ask({ type: "remote_read", requestId: "rq-read", hostId: HOST, session: SESSION } as never);
    expect(page).toMatchObject({ type: "remote_lines", bySylo: [{ at: 2 }] });
  });

  it("still go as code_session_send to a host that does not list code_session_type, which holds the guard", async () => {
    const r = await rig({ sessions: [bypass], ops: withoutType });
    expect(await lab(r).send(asked, "k-old", signal())).toMatchObject({ outcome: "refused", detail: "unguarded" });
    expect(typedOf(r)).toEqual([]);
    expect(r.fake.said).toEqual([]);
  });
});
