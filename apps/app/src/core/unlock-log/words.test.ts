import { describe, expect, it } from "vitest";
import type { LoggedIntent, UnlockLogEntry } from "./entries.ts";
import { checkParts, checkWords, deviceWords, entryWords, failureWords, forkWords, scopeWord } from "./words.ts";

const AT = Date.UTC(2026, 9, 12, 7, 0, 0);
const SESSION: LoggedIntent = {
  id: "s",
  kind: "session",
  device: { kind: "this", id: "d" },
  scopes: [
    { scope: "conversation", epoch: 1 },
    { scope: "core", epoch: 1 },
  ],
  nbf: AT,
  exp: AT + 1,
};
const ROUTINE: LoggedIntent = { ...SESSION, kind: "routine", scopes: [{ scope: "core", epoch: 1 }], routine: { id: "r", title: "Morning brief" } };

describe("the Unlock Log's words", () => {
  it("says who opened what and for what", () => {
    const base = { at: AT, suspect: [] } as const;
    expect(entryWords({ ...base, seq: 1, writer: "app", kind: "intent", intent: SESSION })).toMatchObject({
      what: "Your Sylo was let in while you chatted",
      who: "This device",
      detail: "Can open your conversation and memory",
    });
    const read: UnlockLogEntry = {
      ...base,
      seq: 2,
      writer: "backend",
      kind: "read",
      intent: "s",
      under: SESSION,
      items: [{ scope: "core", kind: "m", id: "1", version: 1 }],
    };
    expect(entryWords(read)).toMatchObject({ what: "Opened 1 item of your memory", who: "The backend, for your Sylo, under this device's permission" });
    const release: UnlockLogEntry = {
      ...base,
      seq: 3,
      writer: "service",
      kind: "release",
      receipt: { id: "x", seq: 1, intent: "r", scopes: [{ scope: "core", epoch: 1 }], due: AT, at: AT },
      under: ROUTINE,
      check: "verified",
    };
    expect(entryWords(release)).toMatchObject({
      what: 'Keys released for "Morning brief"',
      who: "The key-release service, to your Sylo",
      detail: "Opens your memory. Its receipt checks out.",
    });
    const other = { ...SESSION, device: { kind: "listed", id: "p", platform: "ios" } } as const;
    expect(entryWords({ ...base, seq: 4, writer: "app", kind: "intent", intent: other }).who).toBe("Your iPhone");
  });

  it("says why an entry is suspect", () => {
    const entry: UnlockLogEntry = { seq: 1, at: AT, writer: "service", suspect: ["writer", "unlogged-intent"], kind: "read", intent: "z", items: [] };
    expect(entryWords(entry).suspect).toEqual([
      "It came from someone other than who writes this kind of entry.",
      "No device of yours logged the permission it names.",
    ]);
  });

  it("sums up the checks, and flags a fork, a missing release and a restart", () => {
    expect(checkWords({ chain: { ok: true, seq: 4 }, releases: { state: "matched", since: AT, head: { seq: 2, id: "x" }, restarts: [] } })).toEqual({
      lines: ["All 4 entries link up, as this device checked them.", "All 2 releases in the key-release service's record are in your log."],
      isProblem: false,
    });
    const missing = checkWords({
      chain: { ok: true, seq: 4 },
      releases: { state: "missing", since: AT, head: { seq: 3, id: "x" }, missing: [2], restarts: [] },
    });
    expect(missing.isProblem).toBe(true);
    expect(missing.lines[1]).toBe("1 release the key-release service signed is missing from your log.");
    expect(checkWords({ chain: { ok: false, code: "log_fork" }, releases: { state: "unknown", restarts: [] } })).toEqual({
      lines: ["Your log was changed after this device checked it. It isn't shown until you look into it."],
      isProblem: true,
    });
    const restarted = checkWords({ chain: { ok: true, seq: 0 }, releases: { state: "none", since: AT, restarts: [{ since: AT, before: AT - 1 }] } });
    expect(restarted.lines[2]).toMatch(/^The key-release service's record started again on /);
  });

  it("says one entry, one release and one missing release in the singular", () => {
    const one = { seq: 1, id: "x" };
    expect(checkWords({ chain: { ok: true, seq: 1 }, releases: { state: "matched", since: AT, head: one, restarts: [] } }).lines).toEqual([
      "Your log's one entry links up, as this device checked it.",
      "The one release in the key-release service's record is in your log.",
    ]);
    const pending = (lacking: number[]) =>
      checkWords({ chain: { ok: true, seq: 3 }, releases: { state: "pending", since: AT, head: { seq: 3, id: "x" }, missing: lacking, restarts: [] } })
        .lines[1];
    expect(pending([2])).toBe("1 release isn't in your log yet. It usually shows within a minute.");
    expect(pending([1, 2])).toBe("2 releases aren't in your log yet. They usually show within a minute.");
    const missing = checkWords({
      chain: { ok: true, seq: 3 },
      releases: { state: "missing", since: AT, head: { seq: 3, id: "x" }, missing: [1, 2], restarts: [] },
    });
    expect(missing.lines[1]).toBe("2 releases the key-release service signed are missing from your log.");
  });

  it("says releases weren't compared yet only of a log that passed its check, and a build without a key set can't check them", () => {
    expect(checkParts({ chain: { ok: true, seq: 2 }, releases: { state: "unknown", restarts: [] } })).toEqual([
      { part: "chain", text: "All 2 entries link up, as this device checked them.", isProblem: false },
      { part: "releases", text: "Releases haven't been compared with the key-release service's record yet.", isProblem: false },
    ]);
    // nothing is said of releases before the first read, or beside a log that failed and isn't shown
    expect(checkParts({ releases: { state: "unknown", restarts: [] } })).toEqual([]);
    expect(checkParts({ chain: { ok: false, code: "log_stale" }, releases: { state: "unknown", restarts: [] } }).map((said) => said.part)).toEqual(["chain"]);
    // no key set is no failed receipt: no problem is claimed, and nothing says the receipts don't check out
    const uncheckable = checkParts({ chain: { ok: true, seq: 2 }, releases: { state: "uncheckable", since: AT, restarts: [] } })[1];
    expect(uncheckable).toEqual({
      part: "releases",
      text: "This build of the app can't check the key-release service's receipts, so releases aren't compared.",
      isProblem: false,
    });
    const release: UnlockLogEntry = {
      seq: 3,
      at: AT,
      writer: "service",
      suspect: [],
      kind: "release",
      receipt: { id: "x", seq: 1, intent: "r", scopes: [{ scope: "core", epoch: 1 }], due: AT, at: AT },
      under: ROUTINE,
      check: "uncheckable",
    };
    expect(entryWords(release).detail).toBe("Opens your memory. This build of the app can't check its receipt.");
  });

  it("names each part of the checks, a restart included, so a screen never reads a line's standing from its words", () => {
    const parts = checkParts({
      chain: { ok: true, seq: 4 },
      releases: { state: "broken", since: AT, code: "chain_broken", restarts: [{ since: AT, before: AT - 1 }] },
    });
    expect(parts.map((said) => [said.part, said.isProblem])).toEqual([
      ["chain", false],
      ["releases", true],
      ["restart", false],
    ]);
    expect(checkWords({ chain: { ok: true, seq: 4 }, releases: { state: "broken", since: AT, code: "x", restarts: [] } }).isProblem).toBe(true);
  });

  it("says why a read failed, and whether anything from an earlier read is shown", () => {
    expect(failureWords("unreachable", false)).toBe("Couldn't reach your log just now. Nothing has been read yet.");
    expect(failureWords("unreachable", true)).toBe("Couldn't reach your log just now. What's below is from the last read.");
    expect(failureWords("storage", true)).toBe("This device couldn't read what it keeps of your log just now. What's below is from the last read.");
    expect(failureWords("crypto", false)).toBe("This device couldn't check your log just now. Nothing has been read yet.");
  });

  it("calls an errand an errand, and each part of the person's data by their word for it", () => {
    const base = { seq: 1, at: AT, suspect: [], writer: "app" } as const;
    expect(entryWords({ ...base, kind: "intent", intent: { ...SESSION, kind: "task" } }).what).toBe("An errand was signed");
    expect(["core", "conversation", "connectors", "files", "profile", "logins", "routine:r1", "vault"].map(scopeWord)).toEqual([
      "memory",
      "conversation",
      "connected accounts",
      "files",
      "browser sign-ins",
      "saved logins",
      "routine's own data",
      "data",
    ]);
  });

  it("says how many keys the person set aside here, as no problem, and nothing where there is none", () => {
    const checks = { chain: { ok: true, seq: 2 }, releases: { state: "unknown", restarts: [] } } as const;
    expect(checkParts(checks).some((line) => line.part === "aside")).toBe(false);
    expect(checkParts({ ...checks, setAside: 2 })).toContainEqual({
      part: "aside",
      text: "You set the checkpoints of 2 keys aside on this device, so they no longer count here.",
      isProblem: false,
    });
  });

  it("says what a fork is, whose key's checkpoint showed it and what became of that key, and offers to set it aside only once it's gone", () => {
    const fork = { seq: 4, held: "aGVsZA", served: "c2VydmVk" };
    expect(forkWords(fork)).toEqual({ lines: ["Entry 4: this device holds one hash for it, and your log now gives another."] });
    const pin = { entry: 9, key: "a2V5", device: { kind: "unlisted" }, unlisted: { seq: 3, at: AT }, isDeviceRemoved: true, canSetAside: true } as const;
    const removed = forkWords({ ...fork, pin });
    expect(removed.lines[1]).toBe("Entry 9 shows it: it carries a checkpoint signed by a key of a device no longer on your account.");
    expect(removed.lines[2]).toMatch(/^That device was removed from your account on /);
    expect(removed.setAside?.action).toBe("Set this key's checkpoints aside on this device");
    const replaced = forkWords({ ...fork, pin: { ...pin, device: { kind: "listed", id: "p", platform: "ios" }, isDeviceRemoved: false } });
    expect(replaced.lines.slice(1, 2)).toEqual(["Entry 9 shows it: it carries a checkpoint signed by a key of your iPhone."]);
    expect(replaced.lines[2]).toMatch(/^That key was replaced on /);
    // a key still on the account: nothing to set aside, and what to do instead
    const { unlisted: _unlisted, ...rest } = pin;
    const listed = forkWords({ ...fork, pin: { ...rest, device: { kind: "this", id: "d" }, isDeviceRemoved: false, canSetAside: false } });
    expect(listed).toEqual({
      lines: [
        "Entry 4: this device holds one hash for it, and your log now gives another.",
        "Entry 9 shows it: it carries a checkpoint signed by a key of this device.",
        "That key is still on your account, so its checkpoints can't be set aside here. Remove its device, or replace the key, first.",
      ],
    });
  });
});

describe("a listed device's words", () => {
  it("name the desktop app's computer as the device list does: a Windows PC, a Mac, and a Linux PC", () => {
    expect(deviceWords({ kind: "listed", id: "d1", platform: "windows" })).toBe("Your Windows PC");
    expect(deviceWords({ kind: "listed", id: "d2", platform: "macos" })).toBe("Your Mac");
    expect(deviceWords({ kind: "listed", id: "d3", platform: "linux" })).toBe("Your Linux PC");
    expect(deviceWords({ kind: "listed", id: "d4", platform: "beos" })).toBe("Another of your devices");
  });
});
