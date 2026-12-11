import { describe, expect, it } from "vitest";

import { ATTACHED, FAST_REFUSAL_TRIES, type ReadEvent, type ReadHealth, readHealth, retriesRefusal } from "./readHealth";

const mid = () => 0.5;
const run = (events: ReadEvent[], from: ReadHealth = ATTACHED) => {
  let health = from;
  return events.map((e) => {
    const s = readHealth(health, e, mid);
    health = s.health;
    return s;
  });
};
const refused = (code: string, n: number): ReadEvent[] => Array.from({ length: n }, () => ({ type: "refused", code }));

describe("readHealth", () => {
  it("never leaves a retriable refusal without a scheduled reopen, however many in a row", () => {
    for (const s of run(refused("busy", 50))) expect(s.reopenIn).not.toBeNull();
  });

  it("waits 1, 2, 4, 8, 30, 30 s, and a good frame starts it over", () => {
    expect(run(refused("unavailable", 6)).map((s) => s.reopenIn)).toEqual([1000, 2000, 4000, 8000, 30_000, 30_000]);
    expect(run([...refused("busy", 5), { type: "frame" }, ...refused("busy", 2)]).map((s) => s.reopenIn)).toEqual([
      1000,
      2000,
      4000,
      8000,
      30_000,
      null,
      1000,
      2000,
    ]);
  });

  it("jitters the wait between 0.75 and 1.25 of its base", () => {
    expect(readHealth(ATTACHED, { type: "refused", code: "busy" }, () => 0).reopenIn).toBe(750);
    expect(readHealth(ATTACHED, { type: "refused", code: "busy" }, () => 1).reopenIn).toBe(1250);
  });

  it("does not spend refusal tries on unanswered opens", () => {
    const steps = run([{ type: "refused", code: "busy" }, { type: "unanswered" }, { type: "unanswered" }, { type: "refused", code: "busy" }]);
    expect(steps[3]?.health).toEqual({ kind: "retrying", code: "busy", tries: 2 });
    expect(steps[3]?.reopenIn).toBe(2000);
  });

  it("draws no note for the first tries and the code after them", () => {
    const notes = run(refused("failed", FAST_REFUSAL_TRIES + 2)).map((s) => s.note);
    expect(notes).toEqual([undefined, undefined, undefined, "failed", "failed"]);
    expect(run([...refused("failed", 5), { type: "frame" }]).at(-1)?.note).toBeUndefined();
  });

  it("schedules nothing for offline, and reopens once on the computer's return, a reconnect or the foreground", () => {
    const [first] = run([{ type: "refused", code: "offline" }]);
    expect(first?.reopenIn).toBeNull();
    expect(first?.note).toBe("offline");
    for (const type of ["computerBack", "reconnected", "foreground"] as const) expect(readHealth(first?.health ?? ATTACHED, { type }, mid).reopenIn).toBe(0);
  });

  it("never schedules a timer for a refusal that waits on the person, and reopens it on a reconnect or the foreground only", () => {
    for (const code of ["not_found", "unsupported", "outside_folders", "folder_access", "denied", "invalid_args"]) {
      expect(retriesRefusal(code)).toBe(false);
      const s = readHealth(ATTACHED, { type: "refused", code }, mid);
      expect(s.reopenIn).toBeNull();
      expect(s.note).toBe(code);
      expect(readHealth(s.health, { type: "foreground" }, mid).reopenIn).toBe(0);
      expect(readHealth(s.health, { type: "reconnected" }, mid).reopenIn).toBe(0);
      expect(readHealth(s.health, { type: "computerBack" }, mid).reopenIn).toBeNull();
    }
  });

  it("keeps a reopen scheduled after a reopen nothing answers", () => {
    const [, timer] = run([{ type: "refused", code: "busy" }, { type: "timer" }]);
    expect(timer?.reopenIn).toBe(30_000);
  });

  it("asks for nothing while attached", () => {
    for (const type of ["foreground", "reconnected", "computerBack", "timer", "unanswered"] as const)
      expect(readHealth(ATTACHED, { type }, mid).reopenIn).toBeNull();
  });
});
