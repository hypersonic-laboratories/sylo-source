import { describe, expect, it } from "vitest";

import { ALL, inMachine, machinesOf, showsPicker } from "./machine";
import type { Host, Session } from "./model";

let n = 0;
const host = (id: string, online = true, extra: Partial<Host> = {}): Host => ({ id, label: id, online, harnesses: [], ...extra });
const session = (hostId: string, extra: Partial<Session> = {}): Session => ({ key: `${hostId}-${(n += 1)}`, hostId, state: "waiting", ...extra }) as Session;

describe("machine picker entries", () => {
  const hosts = [host("bison"), host("pro"), host("studio", false), host("mini")];
  const sessions = [session("bison"), session("bison", { state: "asking" }), session("pro", { readable: false, access: "documents" }), session("studio")];

  it("counts sessions and says how each computer stands", () => {
    const [bison, pro, studio, mini] = machinesOf(hosts, sessions, { mini: "signed_out" });
    expect(bison).toMatchObject({ count: 2, readiness: { kind: "ready" } });
    expect(pro?.readiness.kind).toBe("needs_access");
    expect(studio?.readiness.kind).toBe("offline");
    expect(mini?.readiness.kind).toBe("signed_out");
  });

  it("reads Remote off from the computer's own folder list when the computer says nothing", () => {
    expect(machinesOf([host("a")], [], {}, new Set(["a"]))[0]?.readiness.kind).toBe("remote_off");
  });

  it("filters by computer, and a computer that is gone shows all", () => {
    expect(inMachine(sessions, "bison", hosts)).toHaveLength(2);
    expect(inMachine(sessions, ALL, hosts)).toHaveLength(4);
    expect(inMachine(sessions, "gone", hosts)).toHaveLength(4);
  });
});

describe("showsPicker", () => {
  it("draws the picker only when more than one computer is linked", () => {
    expect([0, 1, 2, 5].map(showsPicker)).toEqual([false, false, true, true]);
  });
});
