// A running session of another Sylo program moves to the host under its own id (client protocol, capability `remote_move`; device-host change `host-session-move`):
// the release, then the resume, against the real hosts core and a scripted code host.
import { describe, expect, it, vi } from "vitest";
import { MOVE_WAIT_MS } from "./remote.ts";
import { CODE_OPS, CODE_RELEASE_OP, CODE_RESUME_OP, type FakeSession } from "./remote-fake-host.ts";
import { HOST, rig, SESSION } from "./test-remote.ts";

const owned: FakeSession = {
  session: SESSION,
  folder: "~/Developer/site",
  first: "Fix the footer",
  state: "working",
  minutes: 2,
  elsewhere: "rs",
  tasks: [{ id: "t1", kind: "shell", state: "running", text: "sleep 120" }],
};
const ops = [...CODE_OPS, CODE_RESUME_OP, CODE_RELEASE_OP];
const move = (mode: "now" | "when_idle" | "cancel", requestId = "rq-m1") => ({ type: "remote_move", requestId, hostId: HOST, session: SESSION, mode }) as const;
const calls = (r: Awaited<ReturnType<typeof rig>>, op: string) => r.fake.calls.filter((call) => call.op === op).map((call) => call.args);

describe("remote_move now", () => {
  it("releases with force, then resumes with the takeover and answers the run that began", async () => {
    const r = await rig({ sessions: [owned], ops });
    expect(await r.ask(move("now"))).toMatchObject({ type: "remote_result", outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    expect(calls(r, CODE_RELEASE_OP)).toEqual([{ session: SESSION, folder: "~/Developer/site", force: true }]);
    expect(calls(r, CODE_RESUME_OP)).toMatchObject([{ session: SESSION, folder: "~/Developer/site", text: "Moved here.", takeover: true }]);
    const order = r.fake.calls.map((call) => call.op).filter((op) => op === CODE_RELEASE_OP || op === CODE_RESUME_OP);
    expect(order).toEqual([CODE_RELEASE_OP, CODE_RESUME_OP]);
  });

  it("answers the same run when the request is asked again, and releases nothing a second time", async () => {
    const r = await rig({ sessions: [owned], ops });
    const first = await r.ask(move("now"));
    expect(await r.ask(move("now"))).toEqual(first);
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(1);
  });

  it("finishes a move whose release worked and whose resume failed: the retry goes straight on to the resume", async () => {
    const r = await rig({ sessions: [owned], ops, refuseRun: { code: "failed" } });
    expect(await r.ask(move("now", "rq-m1"))).toMatchObject({ outcome: "refused" });
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(1);
    // the computer can start it now
    (r.fake.options as { refuseRun?: unknown }).refuseRun = undefined;
    expect(await r.ask(move("now", "rq-m2"))).toMatchObject({ type: "remote_result", outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/u) });
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(2);
    expect(calls(r, CODE_RESUME_OP).at(-1)).toMatchObject({ session: SESSION, takeover: true });
  });

  it("lists a session whose owner takes a release with `release`, and one that does not without it", async () => {
    const other = "0a1b2c3d-0000-4000-8000-000000000002";
    const r = await rig({
      sessions: [
        { ...owned, deliver: true, release: true },
        { ...owned, session: other, deliver: true },
      ],
      ops,
    });
    const listed = (await r.ask({ type: "remote_list", requestId: "rq-l1" })) as { sessions: { session: string; release?: true }[] };
    expect(listed.sessions.find((each) => each.session === SESSION)?.release).toBe(true);
    expect(listed.sessions.find((each) => each.session === other)?.release).toBeUndefined();
  });

  it("passes the host's refusal on and resumes nothing: a program Sylo did not start is not_ours", async () => {
    const r = await rig({ sessions: [{ ...owned, elsewhere: "terminal" }], ops });
    expect(await r.ask(move("now"))).toMatchObject({ outcome: "refused", code: "not_allowed", detail: "not_ours" });
    expect(calls(r, CODE_RESUME_OP)).toHaveLength(0);
  });

  it("is unsupported before anything is called when the computer lists no release or no resume", async () => {
    for (const missing of [CODE_RELEASE_OP, CODE_RESUME_OP]) {
      const r = await rig({ sessions: [owned], ops: ops.filter((op) => op !== missing) });
      expect(await r.ask(move("now"))).toMatchObject({ outcome: "refused", code: "unsupported" });
      expect(calls(r, CODE_RELEASE_OP)).toHaveLength(0);
    }
  });

  it("refuses a session the computer does not list", async () => {
    const r = await rig({ sessions: [], ops });
    expect(await r.ask(move("now"))).toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("remote_move when_idle", () => {
  const list = async (r: Awaited<ReturnType<typeof rig>>) => {
    r.now += 60_000;
    await r.ask({ type: "remote_list", requestId: `rq-l${r.now}` });
  };

  it("is queued with no call, waits while the session works, and goes with no force and no takeover once it lists idle", async () => {
    const sessions: FakeSession[] = [owned];
    const r = await rig({ sessions, ops });
    expect(await r.ask(move("when_idle"))).toEqual({ type: "remote_result", requestId: "rq-m1", outcome: "ok" });
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(0);
    await list(r);
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(0);
    sessions[0] = { ...owned, state: "waiting", tasks: [] };
    await list(r);
    await vi.waitFor(() => expect(calls(r, CODE_RESUME_OP)).toHaveLength(1));
    expect(calls(r, CODE_RELEASE_OP)).toEqual([{ session: SESSION, folder: "~/Developer/site" }]);
    expect(calls(r, CODE_RESUME_OP)).toHaveLength(1);
    expect(calls(r, CODE_RESUME_OP)[0]).toMatchObject({ text: "Moved here." });
    expect(calls(r, CODE_RESUME_OP)[0]).not.toHaveProperty("takeover");
  });

  it("is let go by a cancel, and goes by no listing after it", async () => {
    const sessions: FakeSession[] = [owned];
    const r = await rig({ sessions, ops });
    await r.ask(move("when_idle"));
    expect(await r.ask(move("cancel", "rq-m2"))).toMatchObject({ outcome: "ok" });
    sessions[0] = { ...owned, state: "waiting", tasks: [] };
    await list(r);
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(0);
  });

  it("expires after two hours", async () => {
    const sessions: FakeSession[] = [owned];
    const r = await rig({ sessions, ops });
    await r.ask(move("when_idle"));
    r.now += MOVE_WAIT_MS + 1;
    sessions[0] = { ...owned, state: "waiting", tasks: [] };
    await list(r);
    expect(calls(r, CODE_RELEASE_OP)).toHaveLength(0);
  });
});
