// The window of the alert for another person's item (./peers-alert.ts; the people spec, rule 46): once for what two seconds stored, and never twice.
import { describe, expect, it } from "vitest";
import { ALERT_WINDOW_MS, PeopleAlert } from "./peers-alert.ts";

/** The alert over a clock the test moves: each wait ends when `pass` says so. */
function rigged(answer: () => Promise<{ readonly ok: boolean; readonly code?: string }> = async () => ({ ok: true })) {
  const waits: { readonly ms: number; readonly end: () => void }[] = [];
  const logs: unknown[] = [];
  const kept: Promise<unknown>[] = [];
  const rig = { asked: 0, waits, logs, kept };
  const alert = new PeopleAlert({
    ask: () => {
      rig.asked += 1;
      return answer();
    },
    keepAlive: (work) => void kept.push(work),
    log: (event, fields) => void logs.push([event, fields]),
    wait: (ms) => new Promise((resolve) => void waits.push({ ms, end: resolve })),
  });
  const pass = async (n: number): Promise<void> => {
    waits[n]?.end();
    await kept[n];
  };
  return Object.assign(rig, { alert, pass });
}

describe("the alert for another person's item", () => {
  it("is asked for once for all that came within two seconds of the first, and again for what comes after", async () => {
    const rig = rigged();
    for (let n = 0; n < 3; n += 1) {
      rig.alert.taken(true);
    }
    expect(rig.asked).toBe(0);
    expect(rig.waits.map(({ ms }) => ms)).toEqual([ALERT_WINDOW_MS]);
    await rig.pass(0);
    expect(rig.asked).toBe(1);
    rig.alert.taken(true);
    await rig.pass(1);
    expect(rig.asked).toBe(2);
    expect(rig.logs).toEqual([
      ["peers.alert", { ok: true }],
      ["peers.alert", { ok: true }],
    ]);
  });

  it("does the same work up to its window's end for an item that asks for none, and holds nothing of one that does", async () => {
    const rig = rigged();
    rig.alert.taken(false);
    rig.alert.taken(true);
    rig.alert.taken(false);
    expect(rig.waits).toHaveLength(2);
    await rig.pass(0);
    expect(rig.asked).toBe(0);
    await rig.pass(1);
    expect(rig.asked).toBe(1);
  });

  it("is not made again when the backend didn't take it, and says only that in the log", async () => {
    const answers = [async () => ({ ok: false, code: "invalid_request" }), async () => Promise.reject(new TypeError("words of a failure"))];
    const rig = rigged(() => (answers.shift() as () => Promise<{ readonly ok: boolean }>)());
    rig.alert.taken(true);
    await rig.pass(0);
    rig.alert.taken(true);
    await rig.pass(1);
    expect(rig.asked).toBe(2);
    expect(rig.waits).toHaveLength(2);
    expect(rig.logs).toEqual([
      ["peers.alert", { ok: false, code: "invalid_request" }],
      ["peers.alert", { ok: false, code: "TypeError" }],
    ]);
  });
});
