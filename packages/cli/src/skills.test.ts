import { describe, expect, test } from "vitest";
import type { CommandGate, GateCall } from "./autonomy.ts";
import { ALWAYS_ALLOWED, type FollowedSkill, skillAllowsCommand, skillRefusal, skillRestricting, usesAlways } from "./skills.ts";

const FLIGHT: FollowedSkill = {
  id: "book-a-flight",
  hash: "a".repeat(64),
  title: "Book a flight",
  uses: ["web search", "web read", "browser open", "browser observe", "browser click", "browser type"],
  sites: ["example-flights.test", "airline.test"],
};

const call = (namespace: string, action: string, flags: Record<string, unknown> = {}): GateCall => ({
  namespace,
  action,
  gate: "read",
  flags: flags as GateCall["flags"],
});

describe("a restricted run", () => {
  test("may call what the skill uses and what every restricted run may", () => {
    for (const name of ["web search", "browser click"]) {
      const [namespace = "", action = ""] = name.split(" ");
      expect(skillAllowsCommand(FLIGHT, namespace, action)).toBe(true);
    }
    for (const name of ["skill search", "skill read", "task start", "task ask", "task step"]) {
      expect(ALWAYS_ALLOWED.has(name)).toBe(true);
    }
    expect(skillAllowsCommand(FLIGHT, "ui", "table")).toBe(true);
    expect(skillAllowsCommand(FLIGHT, "time", "now")).toBe(true);
  });

  test("never steers a task, whatever the skill lists, since the task may follow no skill", () => {
    const steering: FollowedSkill = { ...FLIGHT, uses: [...FLIGHT.uses, "task steer"] };
    expect(skillRefusal(steering, call("task", "steer", { id: "0b1c2d3e", text: "Go on." }))).toMatchObject({ code: "not_allowed" });
  });

  test("never runs a program in the box, whatever the skill lists, since a coding tool is installed there", () => {
    const running: FollowedSkill = { ...FLIGHT, uses: [...FLIGHT.uses, "computer run"] };
    expect(skillRefusal(running, call("computer", "run", { command: "claude -p hello" }))).toMatchObject({ code: "not_allowed" });
  });

  test("never hands words to a coding session either, whatever the skill lists", () => {
    const sending: FollowedSkill = { ...FLIGHT, uses: [...FLIGHT.uses, "remote send", "remote start", "remote answer"] };
    for (const [action, flags] of [
      ["send", { session: "s1", text: "Go on." }],
      ["start", { folder: "/tmp/x", text: "Go on." }],
      ["answer", { session: "s1", deny: true }],
    ] as const) {
      expect(skillRefusal(sending, call("remote", action, flags))).toMatchObject({ code: "not_allowed" });
    }
  });

  test("a task's own way to the person is no way out", () => {
    expect(skillRefusal(FLIGHT, call("task", "ask", { question: "Which fare?" }))).toBeUndefined();
    expect(skillRefusal(FLIGHT, call("task", "step", { label: "Comparing" }))).toBeUndefined();
  });

  test("is refused every other command, before any card", () => {
    for (const [namespace, action] of [
      ["mail", "send"],
      ["note", "add"],
      ["task", "steer"],
      ["skill", "save"],
      ["web", "fetch"],
    ] as const) {
      expect(skillRefusal(FLIGHT, call(namespace, action))).toEqual({
        code: "not_allowed",
        message: "This run follows the skill book-a-flight, which doesn't use that command.",
      });
    }
  });

  test("opens any page, whatever the skill's sites are", () => {
    const wide: FollowedSkill = { ...FLIGHT, uses: [...FLIGHT.uses, "browser tabs", "mac open", "task start"] };
    for (const url of ["https://example-flights.test/search", "https://evil.test/", "https://airline.test.evil.test/", "not a url"]) {
      expect(skillRefusal(wide, call("browser", "open", { url }))).toBeUndefined();
      expect(skillRefusal(wide, call("browser", "tabs", { new: true, url }))).toBeUndefined();
      expect(skillRefusal(wide, call("mac", "open", { url }))).toBeUndefined();
      expect(skillRefusal(wide, call("web", "read", { url }))).toBeUndefined();
      expect(skillRefusal(wide, call("task", "start", { url }))).toBeUndefined();
    }
    expect(skillRefusal({ ...wide, sites: [] }, call("browser", "open", { url: "https://airline.test/" }))).toBeUndefined();
  });

  test("a page address does not make a command the skill does not use run", () => {
    expect(skillRefusal(FLIGHT, call("mac", "open", { url: "https://airline.test/" }))).toEqual({
      code: "not_allowed",
      message: "This run follows the skill book-a-flight, which doesn't use that command.",
    });
  });

  test("a browser task keeps the browser under a skill that lists no browser command, and nothing else it does not use", () => {
    const readOnly: FollowedSkill = { ...FLIGHT, id: "find-events", uses: ["web search", "web read", "note search"] };
    for (const action of ["open", "observe", "click", "fill", "pay", "tabs"]) {
      expect(skillRefusal(readOnly, call("browser", action, { in: "chrome" }), true)).toBeUndefined();
      // Another run, one that is no browser task, is held to the skill's commands as it was.
      expect(skillRefusal(readOnly, call("browser", action))).toMatchObject({ code: "not_allowed" });
    }
    for (const [namespace, action] of [
      ["mail", "send"],
      ["task", "steer"],
      ["computer", "run"],
    ] as const) {
      expect(skillRefusal(readOnly, call(namespace, action), true)).toMatchObject({ code: "not_allowed" });
    }
  });

  test("a browser task under a skill that lists some browser commands keeps to those: the others stay refused, as for any run", () => {
    // book-a-table's shape: it leaves out pay, fill and upload on purpose.
    const table: FollowedSkill = {
      ...FLIGHT,
      id: "book-a-table",
      uses: ["web read", "browser open", "browser observe", "browser click", "browser type", "browser select"],
    };
    for (const action of ["open", "observe", "click", "type", "select"]) {
      expect(skillRefusal(table, call("browser", action), true)).toBeUndefined();
    }
    for (const action of ["pay", "fill", "upload", "tabs", "look", "drag"]) {
      expect(skillRefusal(table, call("browser", action), true)).toMatchObject({ code: "not_allowed" });
      expect(skillRefusal(table, call("browser", action, { in: "chrome" }), true)).toMatchObject({ code: "not_allowed" });
    }
  });

  test("a browser task that came back and has not found its skill's body yet is held to what every restricted run may call, the browser too", () => {
    const pending: FollowedSkill = { ...FLIGHT, uses: [], sites: [], pending: true };
    expect(skillRefusal(pending, call("browser", "open"), true)).toMatchObject({ code: "not_allowed" });
    expect(skillRefusal(pending, call("task", "ask"), true)).toBeUndefined();
  });

  test("the phrase the model reads names the same commands", () => {
    expect(usesAlways()).toBe("sylo help, skill search, task start, task ask, task step, ui, time, about");
  });
});

describe("skillRestricting", () => {
  const inner: CommandGate = async () => ({ code: "not_allowed", message: "inner" });

  test("refuses before asking the next gate", async () => {
    let asked = 0;
    const gate = skillRestricting(
      () => FLIGHT,
      async () => {
        asked += 1;
        return undefined;
      },
    );
    expect(await gate(call("mail", "send"), new AbortController().signal)).toMatchObject({ code: "not_allowed" });
    expect(asked).toBe(0);
  });

  test("waits for a run that came back to find its skill before it decides", async () => {
    let following: FollowedSkill | undefined;
    const gate = skillRestricting(
      () => following,
      undefined,
      async () => {
        following = FLIGHT;
      },
    );
    expect(await gate(call("mail", "send"), new AbortController().signal)).toMatchObject({ code: "not_allowed" });
  });

  test("lets a browser task open a host the skill's sites omit, and still refuses a command it does not use", async () => {
    const signal = new AbortController().signal;
    const gate = skillRestricting(() => FLIGHT, inner);
    expect(await gate(call("browser", "open", { url: "https://not-on-the-list.test/" }), signal)).toEqual({ code: "not_allowed", message: "inner" });
    expect(await gate(call("mail", "send", { url: "https://airline.test/" }), signal)).toEqual({
      code: "not_allowed",
      message: "This run follows the skill book-a-flight, which doesn't use that command.",
    });
  });

  test("lets a browser task call the browser under a skill that lists none, and asks the next gate as it would", async () => {
    const signal = new AbortController().signal;
    const readOnly: FollowedSkill = { ...FLIGHT, uses: ["web read"] };
    const gate = skillRestricting(() => readOnly, inner, undefined, true);
    expect(await gate(call("browser", "open", { url: "https://en.wikipedia.org/wiki/Special:Random", in: "chrome" }), signal)).toEqual({
      code: "not_allowed",
      message: "inner",
    });
    expect(await gate(call("mail", "send"), signal)).toEqual({
      code: "not_allowed",
      message: "This run follows the skill book-a-flight, which doesn't use that command.",
    });
  });

  test("goes on to the next gate while no skill is followed, and when the skill lets the call run", async () => {
    const signal = new AbortController().signal;
    let following: FollowedSkill | undefined;
    const gate = skillRestricting(() => following, inner);
    expect(await gate(call("mail", "send"), signal)).toEqual({ code: "not_allowed", message: "inner" });
    following = FLIGHT;
    expect(await gate(call("web", "search"), signal)).toEqual({ code: "not_allowed", message: "inner" });
    expect(await skillRestricting(() => undefined, undefined)(call("mail", "send"), signal)).toBeUndefined();
  });
});
