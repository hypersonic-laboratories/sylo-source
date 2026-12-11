// The scripted host: every scenario the screens are proved against, and the way a run plays out in it.
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFixture, isScenario, SCENARIOS, sizeFrom } from "./fixture";
import { foldLines, type Session, sectionsOf } from "./model";
import { type CodeSource, isRefused } from "./source";

/** The lines the host gives for a session read from its first (none when it refuses). */
async function linesOf(host: CodeSource, session: Session): Promise<readonly string[]> {
  const read = await host.read(session, 0);
  return isRefused(read) ? [] : read.lines;
}

afterEach(() => vi.useRealTimers());

describe("the scripted host", () => {
  it("knows its scenarios and refuses other names", () => {
    expect(SCENARIOS.every((name) => isScenario(name))).toBe(true);
    expect(isScenario("production")).toBe(false);
    expect(isScenario(undefined)).toBe(false);
  });

  it("shapes each scenario as its name says", async () => {
    const of = (name: (typeof SCENARIOS)[number]) => createFixture(name, { hold: true });
    expect(of("none").snapshot().hosts).toEqual([]);
    expect(of("empty").snapshot()).toMatchObject({ sessions: [], hosts: [{ online: true }] });
    expect(of("offline").snapshot().hosts[0]?.online).toBe(false);
    expect(await of("signedout").setup?.status("host-bison")).toBe("signed_out");
    expect(of("few").snapshot().sessions.length).toBeGreaterThan(2);
    expect(of("many").snapshot().sessions.length).toBeGreaterThan(10);
    expect(of("approval").snapshot().asks).toHaveLength(1);
    expect(of("question").snapshot().asks[0]?.tool).toBe("AskUserQuestion");
    expect(
      of("finished")
        .snapshot()
        .sessions.find((s) => s.key === of("finished").focus)?.state,
    ).toBe("ended");
    expect(
      of("interrupted")
        .snapshot()
        .sessions.find((s) => s.key === of("interrupted").focus)?.state,
    ).toBe("waiting");
    expect(
      of("streaming")
        .snapshot()
        .sessions.find((s) => s.key === of("streaming").focus)?.state,
    ).toBe("working");
  });

  it("streams a working run a little at a time until it waits for the person", async () => {
    vi.useFakeTimers();
    const host = createFixture("streaming", { pace: 1 });
    const session = host.snapshot().sessions.find((s) => s.key === host.focus);
    expect(session?.state).toBe("working");
    if (!session) throw new Error("no focus");
    const first = (await linesOf(host, session)).length;
    await vi.advanceTimersByTimeAsync(60_000);
    const later = await linesOf(host, session);
    expect(later.length).toBeGreaterThan(first);
    expect(host.snapshot().sessions.find((s) => s.key === session.key)?.state).toBe("waiting");
    host.dispose();
  });

  it("goes on when an approval is allowed and carries on without it when declined", async () => {
    const host = createFixture("approval", { hold: true });
    const ask = host.snapshot().asks[0];
    const session = host.snapshot().sessions.find((s) => s.key === ask?.run);
    if (!ask || !session) throw new Error("no ask");
    expect(session.state).toBe("asking");
    expect(await host.answer(ask, "deny")).toEqual({ ok: true });
    expect(host.snapshot().asks).toEqual([]);
    expect(host.snapshot().sessions.find((s) => s.key === session.key)?.state).toBe("working");
    host.dispose();
  });

  it("starts a session in a folder, refuses one on a Mac that is idle or signed out, and refuses words to a finished one", async () => {
    const live = createFixture("few", { hold: true });
    const hostId = live.snapshot().hosts[0]?.id ?? "";
    const outcome = await live.start({ hostId, harness: "claude", folder: "~/Developer/x", text: "Do the thing" });
    expect(outcome).toMatchObject({ ok: true });
    expect(live.snapshot().sessions.some((s) => s.folder === "~/Developer/x" && s.title === "Do the thing")).toBe(true);
    expect(await live.start({ hostId, harness: "claude", folder: "~/Developer/y", text: "Run it" })).toMatchObject({ ok: true });
    expect(await live.start({ hostId, harness: "codex", folder: "~/Developer/y", text: "Run it" })).toMatchObject({ ok: true });
    live.dispose();

    const idle = createFixture("offline", { hold: true });
    expect(await idle.start({ hostId: idle.snapshot().hosts[0]?.id ?? "", harness: "claude", folder: "~/a", text: "x" })).toEqual({
      ok: false,
      code: "offline",
    });
    const out = createFixture("signedout", { hold: true });
    // a computer whose program says it can't run yet still starts a session: the refusal is gone, and the run fails with the program's own words
    expect((await out.start({ hostId: out.snapshot().hosts[0]?.id ?? "", harness: "claude", folder: "~/a", text: "x" })).ok).toBe(true);
    // a run of Codex that has ended is finished; a run of Claude Code goes on as itself (device-host spec, rule 57)
    const done = createFixture("mixed", { hold: true });
    const ended = done.snapshot().sessions.find((s) => s.key === "r000000000000002c");
    if (!ended) throw new Error("no ended Codex run");
    expect(await done.send(ended, "more")).toMatchObject({ ok: false, code: "not_allowed", detail: "ended" });
  });

  it("writes lines the thread folds into what a person reads", async () => {
    const host = createFixture("finished", { hold: true });
    const session = host.snapshot().sessions.find((s) => s.key === host.focus);
    if (!session) throw new Error("no focus");
    const rows = foldLines(await linesOf(host, session), { harness: "claude", working: false });
    expect(rows.map((r) => r.kind)).toEqual(expect.arrayContaining(["says", "steps", "done"]));
  });

  it("shows Claude Code and Codex sessions side by side on two Macs, a Codex one asking and a Claude Code one with its follow-up", async () => {
    const host = createFixture("mixed", { hold: true });
    const snap = host.snapshot();
    expect(new Set(snap.sessions.map((s) => s.harness))).toEqual(new Set(["claude", "codex"]));
    // two Macs: the online one holds most of the sessions, the idle one a session that reads as idle
    const sections = sectionsOf(snap.sessions, snap.hosts);
    expect(sections.map((s) => s.offline)).toEqual([false, true]);
    expect(snap.sessions.find((s) => s.hostId === "host-studio")?.state).toBe("offline");
    // the Codex session asks to run a command
    const ask = snap.asks[0];
    const asking = snap.sessions.find((s) => s.key === ask?.run);
    expect(ask?.tool).toBe("codex.command");
    expect(asking).toMatchObject({ harness: "codex", state: "asking" });
    // a session of each program is read as a thread: its words, its steps and where the turn ended
    for (const harness of ["claude", "codex"] as const) {
      const session = snap.sessions.find((s) => s.harness === harness && s.state !== "offline");
      if (!session) throw new Error(`no ${harness} session`);
      const rows = foldLines(await linesOf(host, session), { harness, working: false });
      expect(rows.map((r) => r.kind)).toEqual(expect.arrayContaining(["you", "says", "steps"]));
    }
    // allowing carries the Codex run on to its end
    if (!ask) throw new Error("no ask");
    expect(await host.answer(ask, "allow")).toEqual({ ok: true });
    expect(host.snapshot().asks).toEqual([]);
    host.dispose();
  });

  it("keeps the words of the mixed sessions to what a person would say", async () => {
    const host = createFixture("mixed", { hold: true });
    const words: string[] = [];
    for (const session of host.snapshot().sessions) {
      words.push(session.title);
      words.push(...(await linesOf(host, session)));
    }
    expect(words.join("\n")).not.toMatch(/\b(agents?|assistants?|bots?|gemini|chatgpt)\b/i);
  });
});

describe("the big scenario's size knob pages like the host", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "location");
  });

  it("serves ?size=N lines in pages of 60, each page the one that ends before the first line of the page below, down to line 1", async () => {
    Object.defineProperty(globalThis, "location", { value: { search: "?fixture=big&size=1000&probe=1" }, configurable: true });
    const host = createFixture("big", { hold: true });
    const session = host.snapshot().sessions.find((one) => one.key === host.focus);
    if (!session || !host.readTail) throw new Error("no big session");
    const newest = await host.readTail(session, { last: true });
    if (newest === undefined || isRefused(newest)) throw new Error("refused");
    let page = newest;
    const seen: string[] = [...page.lines];
    expect(page.lines).toHaveLength(60);
    expect(page.first).toBe(941);
    let pages = 1;
    while (page.earlier === true && page.first !== undefined) {
      const next = await host.readTail(session, { before: page.first });
      if (next === undefined || isRefused(next)) throw new Error("no page above");
      // the page ends right before the first line of the one below it: no line twice, none missing
      expect(next.first).toBe(Math.max(1, page.first - 60));
      expect(next.lines.length).toBe(page.first - (next.first ?? 0));
      seen.unshift(...next.lines);
      page = next;
      pages += 1;
    }
    expect(page.first).toBe(1);
    expect(pages).toBe(17);
    expect(seen).toHaveLength(1000);
    expect(seen.at(-1)).toContain("That is the newest line");
    // the host is made again after a push dropped the query from the address: it still holds the lines asked for
    Object.defineProperty(globalThis, "location", { value: { search: "" }, configurable: true });
    const again = createFixture("big", { hold: true });
    const sess = again.snapshot().sessions.find((one) => one.key === again.focus);
    const tail = sess && again.readTail ? await again.readTail(sess, { last: true }) : undefined;
    expect(tail !== undefined && !isRefused(tail) ? tail.first : undefined).toBe(941);
  });
});

describe("the size the address asked for", () => {
  it("is the address's own, else the one the page was first opened with, else none", () => {
    expect(sizeFrom("?fixture=big&size=20000&probe=1", undefined)).toBe(20000);
    // the router dropped the query: the browser's navigation entry still has it
    expect(sizeFrom("", "http://127.0.0.1:8799/remote/abc?fixture=big&size=20000&probe=1#x")).toBe(20000);
    expect(sizeFrom("?size=500", "http://h/remote/abc?size=20000")).toBe(500);
    expect(sizeFrom("", "http://h/remote/abc")).toBe(0);
    expect(sizeFrom("", undefined)).toBe(0);
    expect(sizeFrom("?size=abc", undefined)).toBe(0);
  });
});

describe("the scripted host's session another program owns (deliverAs)", () => {
  const OWNED = "00000000-0000-4000-8000-00000000005a";
  const sendAs = async (deliverAs: NonNullable<Parameters<typeof createFixture>[1]>["deliverAs"]) => {
    const host = createFixture("few", { deliverAs });
    const session = host.snapshot().sessions.find((s) => s.key === OWNED);
    expect(session).toMatchObject({ deliver: true, elsewhere: { program: "rs" } });
    return host.send(session as never, "Lead with the fixes");
  };

  it("answers each way the owner can: took it, queued it, holds it, declined it, nowhere to hold it", async () => {
    expect(await sendAs("taken")).toEqual({ ok: true });
    expect(await sendAs("queued")).toEqual({ ok: true, delivery: "queued" });
    expect(await sendAs("held")).toEqual({ ok: true, delivery: "held" });
    expect(await sendAs("refused")).toEqual({ ok: false, code: "not_allowed", detail: "declined", refused: true });
    expect(await sendAs("noplace")).toEqual({ ok: false, code: "not_allowed", detail: "no_approval_place" });
  });
});
