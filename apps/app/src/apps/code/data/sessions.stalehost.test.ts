// A Mac linked again keeps its old host record: the list pushed under that record must not stay as rows of a computer that is never back (dim, refused as offline).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import type { Host } from "../model";
import { staleHostsOf } from "../staleHost";
import { resetSessions, sessionList, useSessions } from "./sessions";

const host = (id: string, label: string, online: boolean, machine: string): Host => ({ id, label, online, machine, harnesses: [] });
const hosts = [
  host("ekz15sDzoM0YxB0nAOOEyQ", "Your Mac", false, "PgFxoRWL77oHEJLLN6fzMg"),
  host("H625bhHBdGyLTQihQORbwA", "Beast", false, "sX8XlkMJGIYqWCXjdnPJFA"),
  host("adLHecWxoUDmMheqfjqZlQ", "Beast", true, "sX8XlkMJGIYqWCXjdnPJFA"),
];
const row = (session: string) => ({ session, folder: "~/x", title: "Air Traffic Control", state: "idle" as const, lastActivityAt: 2_000 });
const S = "11111111-2222-4333-8444-555555555555";

describe("rows under a stale host record", () => {
  beforeEach(() => resetSessions());

  it("names the Beast record that is off as the live Beast's", () => {
    expect([...staleHostsOf(hosts)].map(([id, to]) => [id, to.id])).toEqual([["H625bhHBdGyLTQihQORbwA", "adLHecWxoUDmMheqfjqZlQ"]]);
  });

  it("go when the host list names the live record: the pushed list of the old one no longer draws a dim row", () => {
    useSessions.getState().applyDelta({ type: "data_sessions", chan: 3, full: true, upserts: [row(S)], removes: [] }, "H625bhHBdGyLTQihQORbwA");
    expect(sessionList().map((s) => s.hostId)).toEqual(["H625bhHBdGyLTQihQORbwA"]);
    useSessions.getState().dropHosts(new Set(staleHostsOf(hosts).keys()));
    expect(sessionList()).toEqual([]);
    // the live record's own list brings it back under the online host
    useSessions.getState().applyDelta({ type: "data_sessions", chan: 4, full: true, upserts: [row(S)], removes: [] }, "adLHecWxoUDmMheqfjqZlQ");
    expect(sessionList().map((s) => s.hostId)).toEqual(["adLHecWxoUDmMheqfjqZlQ"]);
  });
});
