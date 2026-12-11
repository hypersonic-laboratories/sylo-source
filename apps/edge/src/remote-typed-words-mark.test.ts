// The marker of a session line that takes only the words the person types (device-host change `code-sessions-typed-words`) is still read from a host's list, but the commands
// never ask for it (change `lab-remote-quiet-words`): the send alone decides, so nothing the model reads says a session takes only typed words.
import { describe, expect, it } from "vitest";
import { parseSessions } from "./remote.ts";
import { remoteSessions } from "./remote-commands.ts";
import { FOLDER, HOST, type Rig, rig, SESSION } from "./test-remote.ts";

const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
const guarded = { session: SESSION, folder: FOLDER, first: "guarded one", state: "waiting" as const, minutes: 1 };
const bypass = { session: OTHER, folder: FOLDER, first: "bypass one", state: "waiting" as const, minutes: 2, unguarded: true as const };

const listings = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_sessions");
const signal = (): AbortSignal => new AbortController().signal;

describe("the typed-words marker of a session line", () => {
  it("is read from the line, before the folder, and a line without it reads as it did", () => {
    const found = parseSessions(
      `Sessions:\n- ${OTHER} waiting, last active 2 minutes ago, typed words only, in ~/a b: “Fix: the thing”\n- ${SESSION} waiting, last active 1 minutes ago, in ~/c: “Go”\n- ${SESSION.replace("1", "3")} ended, last active 9 minutes ago, not readable, in ~/d: (no first words)\n`,
    );
    expect(found[0]).toEqual({ session: OTHER, state: "waiting", minutes: 2, readable: true, unasked: true, folder: "~/a b", title: "Fix: the thing" });
    expect(found[1]).toEqual({ session: SESSION, state: "waiting", minutes: 1, readable: true, folder: "~/c", title: "Go" });
    expect(found[1]).not.toHaveProperty("unasked");
    expect(found[2]).toMatchObject({ readable: false });
    expect(found[2]).not.toHaveProperty("unasked");
  });
});

describe("E1 (change lab-remote-quiet-words): a list or a find never asks the host for the marker and never shows one of a session of theirs", () => {
  const cases: [string, { lab: boolean; origin?: "turn" | "task"; verdict?: "send" | "no" }][] = [
    ["an own untainted turn judged a send ask", { lab: true, verdict: "send" }],
    ["a turn the judge read no send ask in", { lab: true, verdict: "no" }],
    ["a task", { lab: true, verdict: "send", origin: "task" }],
    ["no loop mode", { lab: false }],
  ];
  for (const [name, over] of cases) {
    it(`sends no words: true and shows no session of theirs as unasked, in ${name}, even from a desk that remembers one`, async () => {
      const r = await rig({ sessions: [guarded, bypass] });
      // an earlier listing that asked for the marker (the plumbing stays in the desk): the desk now remembers the bypass session as `unasked`
      await r.remote.codingSessions(HOST, "turn", true);
      const before = listings(r).length;
      const at = remoteSessions(r.remote, {
        persons: () => true,
        origin: over.origin ?? "turn",
        source: () => undefined,
        ...(over.lab ? { askedOfSessions: async () => over.verdict !== "no", sendAsked: async () => over.verdict === "send" } : {}),
      });
      r.now += 60_000;
      const listed = await at.sessions(undefined, signal());
      expect(
        listings(r)
          .slice(before)
          .map((call) => call.args),
      ).toEqual([{ limit: 50 }]);
      expect(listed.sessions.map((each) => each.id).sort()).toEqual([SESSION, OTHER].sort());
      expect(listed.sessions.every((each) => each.unasked === undefined)).toBe(true);
      expect((await at.find(OTHER, signal()))?.unasked).toBeUndefined();
      expect((await at.find(SESSION, signal()))?.unasked).toBeUndefined();
    });
  }

  it("still shows a run of Sylo's that was started to ask nothing as unasked", async () => {
    const r = await rig({ sessions: [guarded] });
    const started = await r.ask({ type: "remote_start", requestId: "rq-u", hostId: HOST, folder: FOLDER, text: "Go.", mode: "bypassPermissions" });
    const run = started.type === "remote_result" ? (started.runId ?? "") : "";
    expect(run).not.toBe("");
    const at = remoteSessions(r.remote, {
      persons: () => true,
      origin: "turn",
      source: () => undefined,
      askedOfSessions: async () => true,
    });
    expect((await at.find(run, signal()))?.unasked).toBe(true);
  });
});
