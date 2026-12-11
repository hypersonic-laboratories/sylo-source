import { describe, expect, it } from "vitest";

import type { Host, Session } from "./model";
import { refusalWords } from "./model";
import {
  elsewhereOf,
  HOST_REMOTE_STATES,
  hostRemoteOf,
  liveElsewhereWords,
  liveOf,
  ORDER,
  type Readiness,
  type ReadinessKind,
  readinessOf,
  readinessWords,
  shownOf,
  showsStrip,
} from "./readiness";

const of = (kind: ReadinessKind): Readiness => ({ kind, since: undefined, until: undefined }) as Readiness;
const NOW = new Date("2026-11-13T12:00:00").getTime();

describe("the one state shown of a computer", () => {
  it("is shown in the order a person has to fix things in", () => {
    expect(ORDER).toEqual([
      "asleep",
      "offline",
      "no_answer",
      "remote_off",
      "update_sylo",
      "no_claude",
      "needs_setup",
      "signed_out",
      "no_login",
      "out_of_credits",
      "account",
      "limit",
      "needs_access",
      "ready",
    ]);
  });

  it("is the first in the order for every pair that holds at once", () => {
    for (const [i, a] of ORDER.entries())
      for (const b of ORDER.slice(i + 1)) {
        expect(shownOf([of(b), of(a)]).kind, `${a} over ${b}`).toBe(a);
        expect(shownOf([of(a), of(b)]).kind, `${a} over ${b}`).toBe(a);
      }
  });

  it("is ready when nothing holds", () => {
    expect(shownOf([]).kind).toBe("ready");
  });

  it("has a status and a title for every state that is not ready, and none that says agent, assistant or bot", () => {
    for (const kind of ORDER.filter((k) => k !== "ready")) {
      const words = readinessWords(of(kind), "Bison", NOW);
      expect(words.status, kind).toBeTruthy();
      expect(words.title, kind).toContain("Bison");
      expect(`${words.status} ${words.title} ${words.line} ${words.action?.label ?? ""}`).not.toMatch(/\b(agent|assistant|bot)\b|—/i);
    }
    expect(readinessWords(of("ready"), "Bison", NOW).status).toBeUndefined();
  });

  it("blocks new work except for a limit and a missing Full Disk Access, and offers at most one act", () => {
    const open = ORDER.filter((k) => !readinessWords(of(k), "Bison", NOW).blocks);
    expect(open).toEqual(["limit", "needs_access", "ready"]);
  });

  it("says when a limit ends, and when a computer was last heard from", () => {
    const at = new Date("2026-11-13T15:00:00").getTime();
    expect(readinessWords({ kind: "limit", until: at }, "Air", NOW).status).toMatch(/^Limit until 3:00/);
    expect(readinessWords({ kind: "limit", until: undefined }, "Air", NOW).status).toBe("Usage limit");
    expect(readinessWords({ kind: "asleep", since: NOW - 60_000 }, "Pro", NOW).status).toMatch(/^Asleep since /);
    expect(readinessWords({ kind: "offline", since: NOW - 26 * 3_600_000 }, "Studio", NOW).line).toContain("yesterday");
    expect(readinessWords({ kind: "offline", since: undefined }, "Studio", NOW).status).toBe("Offline");
  });
});

describe("readinessOf, the only reader of what the wire says of a computer", () => {
  const host = (extra: Partial<Host> = {}): Host => ({ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }], ...extra });

  it("says asleep and offline of a computer that cannot be heard, whatever else is said of it", () => {
    expect(readinessOf(host({ online: false, asleep: true, since: 5, remote: { state: "signed_out" } }), "signed_out", [], true)).toEqual({
      kind: "asleep",
      since: 5,
    });
    expect(readinessOf(host({ online: false }), undefined, [])).toEqual({ kind: "offline", since: undefined });
    expect(readinessOf(host({ away: "no_answer" }), "signed_out", [])).toEqual({ kind: "no_answer" });
  });

  it("takes the computer's own word, Sylo's setup, Remote off and a guarded session together and shows the first in order", () => {
    expect(readinessOf(host(), undefined, []).kind).toBe("ready");
    expect(readinessOf(host({ remote: { state: "needs_access" } }), undefined, []).kind).toBe("needs_access");
    expect(readinessOf(host({ remote: { state: "limit", until: "2026-11-13T15:00:00.000Z" } }), undefined, [])).toEqual({
      kind: "limit",
      until: Date.parse("2026-11-13T15:00:00.000Z"),
    });
    expect(readinessOf(host({ remote: { state: "limit" } }), "signed_out", []).kind).toBe("signed_out");
    expect(readinessOf(host({ remote: { state: "signed_out" } }), "no_server", []).kind).toBe("update_sylo");
    expect(readinessOf(host(), "ready", [], true).kind).toBe("remote_off");
    const guarded = { hostId: "h1", readable: false as const, access: "documents" as const };
    expect(readinessOf(host(), undefined, [guarded]).kind).toBe("needs_access");
    expect(readinessOf(host(), undefined, [{ ...guarded, hostId: "other" }]).kind).toBe("ready");
  });

  it("still says what an older Sylo can: no word from the computer leaves Remote off, setup and away as they were", () => {
    expect(readinessOf(host(), "not_found", []).kind).toBe("no_claude");
    expect(readinessOf(host(), "busy", []).kind).toBe("ready");
    expect(readinessOf(host(), "unknown", []).kind).toBe("ready");
  });

  it("reads a wire word defensively", () => {
    expect(HOST_REMOTE_STATES.every((state) => hostRemoteOf({ state })?.state === state)).toBe(true);
    expect(hostRemoteOf({ state: "later" })).toBeUndefined();
    expect(hostRemoteOf(null)).toBeUndefined();
    expect(hostRemoteOf({ state: "ready", until: "x" })).toEqual({ state: "ready" });
  });
});

describe("a session another program is writing", () => {
  const session = (extra: Partial<Session> = {}): Pick<Session, "key" | "elsewhere"> => ({ key: "s-1", ...extra });

  it("is read-only while it runs there, and offers Continue here once it stopped after it was seen", () => {
    const running = session({ elsewhere: { program: "terminal" } });
    expect(liveOf(running, undefined, true)).toEqual({ program: "terminal", ended: false });
    const stopped = session();
    expect(liveOf(stopped, running.elsewhere, true)).toEqual({ program: "terminal", ended: true });
    expect(liveOf(stopped, undefined, true)).toBeUndefined();
  });

  it("says nothing while the computer has not answered for this session, and never offers Continue here on a guess", () => {
    const was = { program: "terminal" as const };
    expect(liveOf(session(), was, false)).toBeUndefined();
    // a mark the host gave is its word whatever else is in doubt
    expect(liveOf(session({ elsewhere: was }), was, false)).toEqual({ program: "terminal", ended: false });
  });

  it("says nothing of a session that was never seen running elsewhere", () => {
    expect(liveOf(session(), undefined, true)).toBeUndefined();
  });

  it("names the program, and says another app when the computer could not tell", () => {
    expect(liveElsewhereWords({ program: "terminal", ended: false }, "Bison")).toEqual({
      title: "Running in Terminal on Bison",
      line: "Stop it there to carry on here. You can read along meanwhile.",
    });
    // once it stopped it carries on here by itself: nothing to press
    expect(liveElsewhereWords({ program: "claude_app", ended: true }, "Bison")).toEqual({
      title: "It stopped in the Claude app on Bison",
      line: "It carries on here, where it left off.",
    });
    expect(liveElsewhereWords({ program: undefined, ended: false }, "Bison").title).toBe("Running in another program on Bison");
    // a program of Sylo's own can be moved: Move here, never a copy, and only where the connection can move it
    expect(liveElsewhereWords({ program: "rs", ended: false }, "Bison", true)).toEqual({
      title: "Running in Sylo RS on Bison",
      line: "Move it here to carry on in this app. It stops there.",
      action: "Move here",
      moves: true,
    });
    const stays = { title: "Running in Sylo RS on Bison", line: "Stop it there to carry on here. You can read along meanwhile." };
    expect(liveElsewhereWords({ program: "rs", ended: false }, "Bison", false)).toEqual(stays);
    expect(liveElsewhereWords({ program: "terminal", ended: false }, "Bison", true).action).toBeUndefined();
  });

  it("reads the wire member defensively", () => {
    expect(elsewhereOf({ program: "ide" })).toEqual({ program: "ide" });
    expect(elsewhereOf({})).toEqual({});
    expect(elsewhereOf({ program: "later" })).toEqual({});
    expect(elsewhereOf(undefined)).toBeUndefined();
  });

  it("refuses a send to it in the program's words, and a bare needs_permission in the computer's", () => {
    expect(refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code", { elsewhere: { program: "terminal" } })).toBe(
      "Running in Terminal on Bison. Stop it there to carry on here.",
    );
    expect(refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code")).toContain("another program on Bison");
    expect(refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code", { elsewhere: {} })).toContain("another program on Bison");
    expect(refusalWords("needs_permission", undefined, "Bison", "Claude Code", { state: "Claude Code is signed out on Bison" })).toBe(
      "Claude Code is signed out on Bison",
    );
    expect(refusalWords("needs_permission", undefined, "Bison", "Claude Code")).toMatch(/say-so/);
  });
});

describe("the strip of what needs the person", () => {
  it("shows only with every computer chosen and more than one linked", () => {
    expect(showsStrip("all", "all", 2)).toBe(true);
    expect(showsStrip("all", "all", 1)).toBe(false);
    expect(showsStrip("h1", "all", 3)).toBe(false);
  });
});

describe("a session that takes words through its owner (deliver)", () => {
  it("is never a live card, running or ended, so it keeps its composer", () => {
    const owned = { elsewhere: { program: "rs" as const }, deliver: true as const };
    expect(liveOf(owned, undefined, true)).toBeUndefined();
    expect(liveOf({ deliver: true as const }, { program: "rs" }, true)).toBeUndefined();
    expect(liveOf({ elsewhere: { program: "rs" as const } }, undefined, true)).toEqual({ program: "rs", ended: false });
  });

  it("words a declined message and a refusal of the owner", () => {
    expect(refusalWords("not_allowed", "declined", "Bison", "Claude Code", { elsewhere: { program: "rs" }, deliver: true })).toBe(
      "Sylo RS on Bison declined your message. Nothing was sent.",
    );
    expect(refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code", { elsewhere: { program: "rs" }, deliver: true })).toContain(
      "can’t take your message",
    );
    expect(refusalWords("not_allowed", "no_approval_place", "Bison", "Claude Code", { elsewhere: { program: "rs" }, deliver: true })).toBe(
      "Sylo RS on Bison holds messages for approval but has nowhere to approve them, so nothing was sent.",
    );
    expect(refusalWords("unsupported", "attach", "Bison", "Claude Code")).toContain("Pictures and files can’t go");
  });
});
