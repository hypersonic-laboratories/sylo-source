// Whether a computer is there, and what that does to the sessions the person already has (./presence.ts).
import { describe, expect, it } from "vitest";

import type { Host, Session } from "./model";
import { awayHostsOf, awayOf, awayWords, hereOf, linkOf, mergeSessions, unlistedOf } from "./presence";
import { readinessWords } from "./readiness";
import { sentRow } from "./row-fixtures";

const session = (key: string, hostId = "h1"): Session => ({
  key,
  hostId,
  run: undefined,
  session: key,
  folder: "~/a",
  title: key,
  state: "waiting",
  at: 1,
  harness: "claude",
});
const host = (patch: Partial<Host> = {}): Host => ({ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }], ...patch });
const yes = () => true;
const no = () => false;

describe("mergeSessions", () => {
  it("keeps a session whose computer did not answer, as the very object it was", () => {
    const a = session("a");
    const b = session("b", "h2");
    const merged = mergeSessions([a, b], [session("b", "h2")], (h) => h === "h2", yes);
    expect(merged.map((s) => s.key).sort()).toEqual(["a", "b"]);
    expect(merged.find((s) => s.key === "a")).toBe(a);
  });

  it("keeps a session that was working as waiting while its computer cannot be heard, and leaves one that is already quiet as it was", () => {
    const busy = { ...session("a"), state: "working" as const };
    const asking = { ...session("c"), state: "asking" as const };
    const quiet = session("b");
    const merged = mergeSessions([busy, quiet, asking], [], no, yes);
    expect(merged.map((s) => [s.key, s.state])).toEqual([
      ["a", "waiting"],
      ["b", "waiting"],
      ["c", "waiting"],
    ]);
    expect(merged.find((s) => s.key === "b")).toBe(quiet);
  });

  it("drops a session its own computer answered a list without", () => {
    expect(mergeSessions([session("a")], [], yes, yes)).toEqual([]);
  });

  it("drops a session whose computer is no longer linked, answered or not", () => {
    expect(mergeSessions([session("a")], [], no, no)).toEqual([]);
  });

  it("takes the list's own session where it names one, and does not name it twice", () => {
    const fresh = { ...session("a"), title: "New title" };
    expect(mergeSessions([session("a")], [fresh], no, yes)).toEqual([fresh]);
  });

  it("keeps nothing of a computer that answered while keeping another's", () => {
    const merged = mergeSessions([session("a"), session("b", "h2")], [], (h) => h === "h1", yes);
    expect(merged.map((s) => s.key)).toEqual(["b"]);
  });
});

describe("awayHostsOf", () => {
  it("reads the list's away member, and names none when it has none", () => {
    expect([
      ...awayHostsOf({
        away: [
          { hostId: "h1", why: "no_answer" },
          { hostId: "h2", why: "offline" },
        ],
      }),
    ]).toEqual([
      ["h1", "no_answer"],
      ["h2", "offline"],
    ]);
    expect(awayHostsOf({ sessions: [] }).size).toBe(0);
    expect(awayHostsOf(undefined).size).toBe(0);
  });

  it("ignores what is not a computer's entry", () => {
    expect(awayHostsOf({ away: [null, 3, { why: "offline" }, { hostId: "", why: "offline" }, { hostId: "h1" }] })).toEqual(new Map([["h1", "no_answer"]]));
    expect(awayHostsOf({ away: "h1" }).size).toBe(0);
  });
});

describe("awayOf and awayWords", () => {
  it("is off for a computer that is offline, not answering for one the list could not hear from, and none for one that is there", () => {
    expect(awayOf(host({ online: false }))).toBe("offline");
    expect(awayOf(host({ away: "no_answer" }))).toBe("no_answer");
    expect(awayOf(host())).toBeUndefined();
    expect(awayOf(undefined)).toBeUndefined();
  });

  it("says it with the computer's name", () => {
    expect(awayWords("offline", "Bison")).toBe("Bison is offline");
    expect(awayWords("offline", "Bison", true)).toBe("Bison is asleep");
    expect(awayWords("no_answer", "Bison")).toBe("Bison isn’t answering");
  });

  it("uses the picker's words for a state, so a row and the picker never differ", () => {
    for (const kind of ["asleep", "offline"] as const) {
      expect(awayWords("offline", "Bison", kind === "asleep")).toBe(readinessWords({ kind, since: undefined }, "Bison", 0).title);
    }
    expect(awayWords("no_answer", "Bison")).toBe(readinessWords({ kind: "no_answer" }, "Bison", 0).title);
  });
});

describe("hereOf", () => {
  const base = { listed: false, host: "h1", known: host(), open: false };
  it("says it is not here only when its own computer answered, does not name it, and nothing of it is open", () => {
    expect(hereOf(base)).toBe("gone");
    expect(hereOf({ ...base, open: true })).toBe("away");
    expect(hereOf({ ...base, known: host({ online: false }) })).toBe("away");
    expect(hereOf({ ...base, known: host({ away: "no_answer" }) })).toBe("away");
    expect(hereOf({ ...base, listed: true, known: host({ online: false }) })).toBe("here");
  });

  it("cannot tell which computer, or says it is gone for one that is no longer linked", () => {
    expect(hereOf({ ...base, host: undefined, known: undefined, open: true })).toBe("unknown");
    expect(hereOf({ ...base, known: undefined, open: true })).toBe("unknown");
  });
});

describe("unlistedOf", () => {
  const to = { host: "h1", session: "a" };
  it("makes a stand-in of where the newest row's words go while the computer is away", () => {
    const { here, session: stand } = unlistedOf({
      key: "a",
      sent: [sentRow("m1", "x", 0, { to, state: { kind: "not_sent" } })],
      keptHost: undefined,
      hosts: [host({ online: false })],
    });
    expect(here).toBe("away");
    expect(stand).toMatchObject({ key: "a", hostId: "h1", session: "a", run: undefined });
  });

  it("uses the computer the cache names when there is no row, and none when the computer answered", () => {
    expect(unlistedOf({ key: "a", sent: [], keptHost: "h1", hosts: [host({ online: false })] }).session).toMatchObject({ hostId: "h1", session: "a" });
    expect(unlistedOf({ key: "a", sent: [], keptHost: "h1", hosts: [host()] })).toEqual({ here: "gone" });
  });

  it("keeps the thread for an open row while the computer is up, and ends it with the row", () => {
    const open = sentRow("m1", "x", 0, { to, state: { kind: "unknown", key: "k", at: 0 } });
    expect(unlistedOf({ key: "a", sent: [open], keptHost: undefined, hosts: [host()] }).here).toBe("away");
    expect(unlistedOf({ key: "a", sent: [{ ...open, state: { kind: "delivered" } }], keptHost: undefined, hosts: [host()] }).here).toBe("gone");
  });
});

describe("a computer not heard from yet", () => {
  it("is neither off nor away: its presence is unknown until the first hosts frame", () => {
    expect(awayOf(host({ online: false, unheard: true }))).toBeUndefined();
  });

  it("reads connecting, not offline, in the thread, while a computer is unheard", () => {
    expect(linkOf(host({ online: false, unheard: true }))).toBe("online");
    expect(linkOf(host({ online: false }))).toBe("offline");
  });
});
