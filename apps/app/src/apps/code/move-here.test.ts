// Move here on a session another program of Sylo runs and that takes no words: the move now or when it is idle, the one row the session stays, and the one line the thread
// draws for the takeover prompt (client protocol, capability `remote_move`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveHere, resetMoves, useMoves } from "./data/moves";
import { sessionAct } from "./existing";
import { createFixture, FIXTURE_MOVABLE } from "./fixture";
import { movedTasks, movedWords } from "./items";
import { folded } from "./model";
import { moveWords } from "./readiness";
import { resetCode, useCode } from "./store";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  resetMoves();
  vi.useRealTimers();
});

async function opened(options: Parameters<typeof createFixture>[1]) {
  const host = createFixture("states", { hold: true, ...options });
  useCode.getState().attach(host);
  useCode.getState().open(FIXTURE_MOVABLE);
  await vi.advanceTimersByTimeAsync(20);
  return host;
}
const sessionRow = (key: string) => {
  const s = useCode.getState().snapshot.sessions.find((each) => each.key === key);
  if (!s) throw new Error(`no row ${key}`);
  return s;
};
const listed = () => useCode.getState().snapshot.sessions;

describe("the session the real host lists as movable", () => {
  it("takes words and releases together, and is a move, not a copy", async () => {
    await opened({ moves: { tasks: 1 } });
    const session = listed().find((s) => s.key === FIXTURE_MOVABLE);
    expect(session).toMatchObject({ deliver: true, release: true });
    expect(sessionAct(session as NonNullable<typeof session>, { moves: true })).toBe("move");
  });
  it("moves without making a copy row", async () => {
    await opened({ moves: { tasks: 1 }, forks: true });
    await moveHere(sessionRow(FIXTURE_MOVABLE), "now");
    expect(listed().filter((s) => s.key.startsWith("copy:"))).toHaveLength(0);
  });
});

describe("moving a session here", () => {
  it("moves now: the computer is asked once, and the session is one row, the run that resumes it", async () => {
    const host = await opened({ moves: { tasks: 2 } });
    const out = await moveHere(sessionRow(FIXTURE_MOVABLE), "now");
    expect(out).toMatchObject({ ok: true, runId: expect.any(String) });
    expect(host.movesAsked).toEqual([{ key: FIXTURE_MOVABLE, mode: "now" }]);
    await vi.advanceTimersByTimeAsync(50);
    const rows = folded(listed()).filter((s) => s.title === "Wire up the export");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ run: out?.ok ? out.runId : undefined, resumes: FIXTURE_MOVABLE });
  });

  it("queues a move for when it is idle, shows it queued, and lets it go on cancel", async () => {
    const host = await opened({ moves: { tasks: 1 } });
    expect(await moveHere(sessionRow(FIXTURE_MOVABLE), "when_idle")).toEqual({ ok: true });
    expect(useMoves.getState().queued[FIXTURE_MOVABLE]).toBe(true);
    await moveHere(sessionRow(FIXTURE_MOVABLE), "cancel");
    expect(useMoves.getState().queued[FIXTURE_MOVABLE]).toBeUndefined();
    expect(host.movesAsked.map((m) => m.mode)).toEqual(["when_idle", "cancel"]);
  });

  it("tells the computer's refusal in the session's thread and moves nothing", async () => {
    await opened({ moves: { tasks: 1, refuse: "not_ours" } });
    expect(await moveHere(sessionRow(FIXTURE_MOVABLE), "now")).toMatchObject({ ok: false, code: "not_allowed", detail: "not_ours" });
    expect(useMoves.getState().problem[FIXTURE_MOVABLE]).toMatchObject({ code: "not_allowed", detail: "not_ours" });
    expect(listed().find((s) => s.key === FIXTURE_MOVABLE)?.elsewhere).toBeDefined();
  });

  it("asks nothing of a computer that cannot move", async () => {
    await opened({});
    expect(await moveHere({ key: FIXTURE_MOVABLE, session: FIXTURE_MOVABLE, hostId: "h", run: undefined }, "now")).toBeUndefined();
  });
});

describe("what the thread and the sheet say", () => {
  const prompt =
    "You were moved from Sylo RS at 10:00. These were running and were stopped by the move:\n1. a shell: sleep 120\n2. a shell: sleep 30\nRestart each exactly as it was.";

  it("reads the takeover prompt as the number of tasks it restarts, and nothing else as one", () => {
    expect(movedTasks(prompt)).toBe(2);
    expect(movedTasks("You were moved from Sylo RS at 10:00. Nothing was running; continue where you left off.")).toBe(0);
    expect(movedWords(2)).toBe("Moved here; restarting 2 tasks");
    expect(movedWords(1)).toBe("Moved here; restarting 1 task");
    expect(movedWords(0)).toBe("Moved here");
  });

  it("counts the tasks still running there and offers Move now first, then when they finish", () => {
    expect(moveWords(3, false)).toMatchObject({ title: "3 tasks still running there", now: "Move now", later: "Move when they finish" });
    expect(moveWords(1, false).title).toBe("1 task still running there");
    expect(moveWords(2, true).later).toBe("Waiting for them to finish");
  });
});
