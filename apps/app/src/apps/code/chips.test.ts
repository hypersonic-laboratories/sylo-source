// What a session's model chip says, and what its words carry, over the scripted host: the host is the one that says how a session runs, a switch
// the program turned down says so, and a try again sends what was picked (the device-host spec, rules 45 and 57).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { settingsFor, usePicks } from "./choices";
import { createFixture, FIXTURE_DECLINED_MODEL } from "./fixture";
import type { Session } from "./model";
import { forgetStartKey, resetCode, useCode } from "./store";

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `id-${++counter}` }));

const RUN = "r0000000000000001";
const ENDED = "00000000-0000-4000-8000-000000000006";
const PRS = "r0000000000000004";
const LIVE_OWN = "00000000-0000-4000-8000-000000000003";

beforeEach(() => {
  vi.useFakeTimers();
  usePicks.setState({ by: {} });
});
afterEach(() => {
  resetCode();
  forgetStartKey();
  vi.useRealTimers();
});

async function opened(key: string, options: Parameters<typeof createFixture>[1] = {}) {
  const host = createFixture("chips", { hold: true, ...options });
  useCode.getState().attach(host);
  useCode.getState().open(key);
  await vi.advanceTimersByTimeAsync(20);
  return host;
}

const settings = (key: string, forks?: boolean) => {
  const { snapshot, threads } = useCode.getState();
  const session = snapshot.sessions.find((s) => s.key === key) as Session;
  return settingsFor(session, threads[key]?.lines ?? [], usePicks.getState().by[key], undefined, forks);
};

describe("the model chip follows the host", () => {
  it("say how a run is set from its started line, and a switch from the line its program's answer leaves", async () => {
    const host = await opened(RUN);
    expect(settings(RUN)).toMatchObject({ kind: "live", model: "claude-opus-5-5" });
    expect(settings(RUN)).not.toHaveProperty("mode");
    usePicks.getState().pick(RUN, { model: "haiku" });
    // picked, not yet applied: the chip says what the host said, with the pick as the next change
    expect(settings(RUN)).toMatchObject({ model: "claude-opus-5-5", nextModel: "haiku", change: { model: "haiku" } });
    const send = vi.spyOn(host, "send");
    expect((await useCode.getState().send("now only review"))?.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(send).toHaveBeenCalledWith(expect.anything(), "now only review", { model: "haiku" }, undefined, expect.any(String));
    // the host's word is in the run's lines, and the chip reads it, with nothing pending
    expect(useCode.getState().threads[RUN]?.lines).toContain("now: model haiku");
    usePicks.getState().settle(RUN, { model: "haiku" });
    expect(settings(RUN)).toMatchObject({ model: "haiku", nextModel: undefined, change: undefined });
    // ... and it stays so: the next words carry no change
    await useCode.getState().send("and the tests");
    expect(send).toHaveBeenLastCalledWith(expect.anything(), "and the tests", undefined, undefined, expect.any(String));
  });

  it("send a model pick with that session's words and no other session's", async () => {
    const host = await opened(RUN);
    usePicks.getState().pick(RUN, { model: "haiku" });
    const send = vi.spyOn(host, "send");
    // another session open: its words carry nothing of the pick made for the run
    useCode.getState().open(PRS);
    await vi.advanceTimersByTimeAsync(20);
    await useCode.getState().send("for the other one");
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ key: PRS }), "for the other one", undefined, undefined, expect.any(String));
    expect(usePicks.getState().by[PRS]).toBeUndefined();
    // the run's own words carry it, and name the run
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(20);
    await useCode.getState().send("for the run");
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ key: RUN }), "for the run", { model: "haiku" }, undefined, expect.any(String));
  });

  it("report a switch the program turned down as refused, keep the pick and say why, and send nothing", async () => {
    const host = await opened(RUN);
    usePicks.getState().pick(RUN, { model: FIXTURE_DECLINED_MODEL });
    const out = await useCode.getState().send("use the big one");
    expect(out).toMatchObject({ ok: false, code: "not_allowed", detail: "model_declined" });
    const thread = useCode.getState().threads[RUN];
    expect(thread?.problem).toEqual({ code: "not_allowed", detail: "model_declined" });
    expect(thread?.sent.at(-1)?.state.kind).toBe("not_sent");
    // the run is as it was, and the pick is still the person's
    expect(thread?.lines.some((l) => l.includes(FIXTURE_DECLINED_MODEL))).toBe(false);
    expect(settings(RUN)).toMatchObject({ model: "claude-opus-5-5", nextModel: FIXTURE_DECLINED_MODEL });
    expect(host.changes).toEqual([]);
  });

  it("say no model of a live run before the host has spoken, and show a live session of the person's own its model, fixed", async () => {
    const host = createFixture("chips", { hold: true });
    useCode.getState().attach(host);
    // no read yet: the started line has not come, so the run is on the program's own pick (which the sheet marks)
    expect(settings(RUN)).toMatchObject({ kind: "live", model: "" });
    expect(settings(LIVE_OWN)).toMatchObject({ kind: "fixed", change: undefined });
  });

  it("send a fixed session's words with no model, whatever was picked", async () => {
    const host = await opened(LIVE_OWN);
    usePicks.getState().pick(LIVE_OWN, { model: "haiku" });
    expect(settings(LIVE_OWN)).toMatchObject({ kind: "fixed", nextModel: undefined, change: undefined });
    const send = vi.spyOn(host, "send");
    await useCode.getState().send("keep going");
    await vi.advanceTimersByTimeAsync(20);
    expect(send).toHaveBeenCalledWith(expect.anything(), "keep going", undefined, undefined, expect.any(String));
  });

  // capability `remote_fork_live`: a model picked on a live session started at the computer carries it on as a new session on that model
  it("make a fixed session's model pickable only where the connection can carry it on, and send the model alone with the words", async () => {
    const host = await opened(LIVE_OWN, { forks: true });
    expect(host.takesFork?.()).toBe(true);
    const was = settings(LIVE_OWN, true).model;
    usePicks.getState().pick(LIVE_OWN, { model: "haiku" });
    // read-only without the capability, whatever was picked: the words go to its inbox alone
    expect(settings(LIVE_OWN, false)).toMatchObject({ kind: "fixed", nextModel: undefined, change: undefined });
    expect(settings(LIVE_OWN, false).forks).toBeUndefined();
    // with it, the model is the change
    expect(settings(LIVE_OWN, true)).toMatchObject({ kind: "fixed", forks: true, model: was, nextModel: "haiku", change: { model: "haiku" } });
    const send = vi.spyOn(host, "send");
    const out = await useCode.getState().send("keep going on the small one");
    await vi.advanceTimersByTimeAsync(20);
    expect(send).toHaveBeenCalledWith(expect.anything(), "keep going on the small one", { model: "haiku" }, undefined, expect.any(String));
    // the conversation goes on as a new session the screen moves to, and the one on the computer is not written to
    expect(out).toMatchObject({ ok: true, runId: expect.stringMatching(/^r/u) });
    expect(useCode.getState().threads[LIVE_OWN]?.lines.some((l) => l.includes("keep going on the small one"))).toBe(false);
    expect(host.changes).toEqual([{ key: LIVE_OWN, model: "haiku" }]);
  });

  it("drop a pick that is the model the session is on, so the words go to it as they always did", async () => {
    await opened(LIVE_OWN, { forks: true });
    const was = settings(LIVE_OWN, true).model;
    usePicks.getState().pick(LIVE_OWN, { model: was as string });
    expect(settings(LIVE_OWN, true)).toMatchObject({ kind: "fixed", nextModel: undefined, change: undefined });
  });

  it("show an ended session the model it will run on and carry it on with the plain words", async () => {
    const host = await opened(ENDED);
    expect(settings(ENDED)).toMatchObject({ kind: "carry-on", model: "" });
    expect(settings(ENDED)).not.toHaveProperty("mode");
    const send = vi.spyOn(host, "send");
    // no pick: nothing goes with the words, and never a mode
    const out = await useCode.getState().send("pick it up again");
    expect(out?.ok).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.anything(), "pick it up again", undefined, undefined, expect.any(String));
    expect(out?.ok && out.runId).toBeTruthy();
    const carried = useCode.getState().snapshot.sessions.find((s) => s.resumes === ENDED);
    expect(host.snapshot().sessions.find((s) => s.key === carried?.key)).toBeDefined();
  });

  it("carry an ended session on with the model that was picked, and no mode", async () => {
    const host = await opened(ENDED);
    usePicks.getState().pick(ENDED, { model: "haiku" });
    const send = vi.spyOn(host, "send");
    await useCode.getState().send("go");
    expect(send).toHaveBeenCalledWith(expect.anything(), "go", { model: "haiku" }, undefined, expect.any(String));
    expect(usePicks.getState().by[ENDED]).toBeUndefined();
  });
});

describe("a session of Sylo's own goes on as itself once its run has ended (device-host spec, rule 57)", () => {
  it("shows the chips of the one thread, and takes words into the same row with nothing changed", async () => {
    const host = await opened(PRS);
    const before = useCode.getState().snapshot.sessions.length;
    expect(useCode.getState().snapshot.sessions.find((s) => s.key === PRS)?.state).toBe("ended");
    // the host remembers how it ran: the chips say what its thread said, and nothing is a carry-on that starts afresh
    expect(settings(PRS)).toMatchObject({ kind: "live", model: "claude-haiku-4-5", change: undefined });
    const send = vi.spyOn(host, "send");
    const out = await useCode.getState().send("and the draft ones?");
    expect(out?.ok).toBe(true);
    // no second run, no jump to a new thread: the words went to the run and it works again
    expect(out?.ok && out.runId).toBeFalsy();
    expect(send).toHaveBeenCalledWith(expect.anything(), "and the draft ones?", undefined, undefined, expect.any(String));
    await vi.advanceTimersByTimeAsync(20);
    const after = useCode.getState().snapshot.sessions;
    expect(after.length).toBe(before);
    expect(after.find((s) => s.key === PRS)?.state).not.toBe("ended");
    expect(useCode.getState().openKey).toBe(PRS);
  });

  it("goes on for a run of Claude Code only, and a session you started at the computer is still carried on as a copy", () => {
    const base: Session = {
      key: PRS,
      hostId: "mac",
      run: PRS,
      session: undefined,
      resumes: undefined,
      folder: "~/x",
      title: "t",
      state: "ended",
      at: 0,
      harness: "claude",
    };
    expect(settingsFor({ ...base, harness: "codex" }, [], undefined).kind).toBe("closed");
    expect(settingsFor({ ...base, run: undefined, session: ENDED, key: ENDED }, [], undefined).kind).toBe("carry-on");
  });
});

describe("the model chip of a session started at the computer", () => {
  const own: Session = {
    key: LIVE_OWN,
    hostId: "mac",
    run: undefined,
    session: LIVE_OWN,
    resumes: undefined,
    folder: "~/x",
    title: "t",
    state: "working",
    at: 0,
    harness: "claude",
  };

  it("says the model the computer reports when the session's lines name none, and the lines still win when they do", () => {
    expect(settingsFor(own, ["says: hi"], undefined).model).toBeUndefined();
    expect(settingsFor(own, ["says: hi"], undefined, "claude-opus-5-5").model).toBe("claude-opus-5-5");
    expect(settingsFor(own, ["says: hi"], undefined, "claude-sonnet-5-5[1m]").model).toBe("claude-sonnet-5-5[1m]");
    // a word that is no model name at all is none
    expect(settingsFor(own, ["says: hi"], undefined, "<synthetic>").model).toBeUndefined();
    const lines = ["started: model claude-haiku-4-5, session 7c1b2a90-4d5e-4f60-8a71-0b9c3d2e1f40, permissions default"];
    expect(settingsFor(own, lines, undefined, "claude-opus-5-5").model).toBe("claude-haiku-4-5");
  });

  it("is kept on the thread from the read's model, and carried to the chip", async () => {
    await opened(LIVE_OWN);
    expect(useCode.getState().threads[LIVE_OWN]?.model).toBe("claude-opus-5-5");
  });
});

describe("trying words again", () => {
  it("sends them with the model they were sent with, and not with less", async () => {
    const host = await opened(RUN, { failSends: 1 });
    usePicks.getState().pick(RUN, { model: "haiku" });
    const send = vi.spyOn(host, "send");
    const out = await useCode.getState().send("stop editing, just review");
    expect(out?.ok).toBe(false);
    const failed = useCode.getState().threads[RUN]?.sent[0];
    expect(failed).toMatchObject({ state: { kind: "not_sent" }, change: { model: "haiku" } });
    await useCode.getState().retry(failed?.id ?? "");
    expect(send.mock.calls.filter(([, , , , , again]) => again !== "check").map(([, text, change]) => [text, change])).toEqual([
      ["stop editing, just review", { model: "haiku" }],
      ["stop editing, just review", { model: "haiku" }],
    ]);
    expect(useCode.getState().threads[RUN]?.sent[0]?.state.kind).toBe("delivered");
    expect(useCode.getState().threads[RUN]?.problem).toBeUndefined();
  });

  it("sends the words that answer a question with the pick too", async () => {
    const host = createFixture("question", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(20);
    const key = host.focus ?? "";
    usePicks.getState().pick(key, { model: "haiku" });
    const ask = useCode.getState().snapshot.asks[0];
    if (!ask) throw new Error("no ask");
    const send = vi.spyOn(host, "send");
    await useCode.getState().answer(ask, "deny", "Option A");
    expect(send).toHaveBeenCalledWith(expect.anything(), "Option A", { model: "haiku" });
  });
});
