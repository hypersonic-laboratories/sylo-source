// A name the person gave a session on this device stands in only until the computer has it: once a list the computer answered names the session by that name, the
// mark's name goes and the computer's name is shown from then on; a list that is not the computer's word (a kept one, one not loaded, a computer away) leaves it.
import { afterEach, describe, expect, it, vi } from "vitest";

import { namesTaken, onMarkChanged, setName, settleNames, useMarks } from "./marks";
import type { Host, Session } from "./model";
import type { Snapshot } from "./source";
import { listNames, shownSnapshot } from "./store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const KEY = "0a1b2c3d-0000-4000-8000-000000000001";
const host = { id: "h1", label: "Test Mac", online: true, harnesses: [] } as unknown as Host;
const session = (title: string): Session =>
  ({ key: KEY, hostId: "h1", session: KEY, folder: "~/p", title, state: "waiting", at: 1, harness: "claude" }) as Session;
const snapshot = (title: string, over: Partial<Snapshot> = {}): Snapshot => ({
  hosts: [host],
  sessions: [session(title)],
  asks: [],
  loaded: true,
  unavailable: false,
  ...over,
});
const answered = (snap: Snapshot) => snap.sessions.filter((s) => listNames(snap, s));

afterEach(() => useMarks.getState().clear());

describe("a name the computer took", () => {
  it("is the computer's once its own list names the session so: the mark's name goes, and the change is told once", () => {
    const told = vi.fn();
    const off = onMarkChanged(told);
    setName(KEY, "Drive 2");
    expect(told).toHaveBeenCalledTimes(1);
    // the computer has not said it yet
    settleNames(answered(snapshot("sylo-cloud-11")));
    expect(useMarks.getState().marks[KEY]?.name).toBe("Drive 2");
    settleNames(answered(snapshot("Drive 2")));
    expect(useMarks.getState().marks[KEY]).toBeUndefined();
    expect(told).toHaveBeenCalledTimes(2);
    expect(told.mock.calls[1]?.[2]).toBeUndefined();
    off();
  });

  it("stays while the list is not the computer's word: not loaded, unavailable, the computer away, or a kept picture", () => {
    setName(KEY, "Drive 2");
    // a kept picture of the list, drawn before the computer has answered: its sessions say the name, and it is not the computer's word
    const kept = shownSnapshot(snapshot("Drive 2", { loaded: false, sessions: [] }), { v: 2, at: Date.now(), hosts: [host], sessions: [session("Drive 2")] });
    expect(kept.sessions.map((s) => s.title)).toEqual(["Drive 2"]);
    for (const snap of [
      snapshot("Drive 2", { loaded: false }),
      snapshot("Drive 2", { unavailable: true }),
      snapshot("Drive 2", { hosts: [{ ...host, online: false }] }),
      kept,
    ]) {
      settleNames(answered(snap));
    }
    expect(useMarks.getState().marks[KEY]?.name).toBe("Drive 2");
  });

  it("is only a name equal to the title, and keeps the rest of the mark", () => {
    useMarks.setState({ marks: { [KEY]: { name: "Drive 2", archived: 5, at: 5 }, other: { name: "Mine", at: 5 } } });
    expect(namesTaken(useMarks.getState().marks, [session("Drive 2"), { key: "other", title: "Not mine" }])).toEqual([KEY]);
    settleNames([session("Drive 2")]);
    expect(useMarks.getState().marks[KEY]).toMatchObject({ archived: 5 });
    expect(useMarks.getState().marks[KEY]?.name).toBeUndefined();
    expect(useMarks.getState().marks.other?.name).toBe("Mine");
  });
});
