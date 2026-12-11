// A watch is answered in the conversation (rules audit R3, PR-3). The intake call used to class "a watch" as work to start, so a task started that had no way to make a
// routine ("I can't run in the background between messages") while the conversation said the watch was up; no routine existed. The route is the one boundary: a watch, a
// "tell me when" or a repeat check is "answer", where the conversation makes the routine with `sylo schedule create` in that same reply, and lab's task prompts never
// say a job can't run in the background. Staging only: the default mode reads no intake, and its own prompts are not touched.
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import {
  type BoardIndex,
  boardOf,
  compile,
  INTAKE_INSTRUCTION,
  INTAKE_OWN_LINE,
  INTAKE_SLIPS_LINE,
  INTAKE_TASKS_LINE,
  INTAKE_TO_LINE,
  type IntakeItem,
  intakeInput,
  keepsBy,
  routeOf,
} from "./intake.ts";
import { systemPrompt } from "./prompt.ts";
import { BROWSER_TEXT, COMMANDS_TEXT, CONVERSATION_TEXT, CORE_TEXT, LAB_GUIDE_TEXT, TASK_TEXT, UNCENSORED_TEXT } from "./prompt-text.ts";

const route = (name: string): string => INTAKE_INSTRUCTION.split("\n").find((each) => each.startsWith(`- "${name}"`)) ?? "";

describe("the intake route for a watch", () => {
  test("a watch is not work to start: the new route does not list it", () => {
    expect(route("new")).not.toMatch(/\ba watch\b/iu);
    expect(route("new")).not.toMatch(/tell me when/iu);
  });

  // A watch they asked for is `done`, a task (its first look now, its routine left in its note as task.md says), so the answer route no longer carries it. The sentence
  // that did is gone; a revert puts it back and this fails.
  test("a watch, a tell-me-when and a repeat check are no longer named under answer: a watch is something done for them", () => {
    const answer = route("answer");
    expect(answer).not.toContain("A watch");
    expect(answer).not.toContain("tell me when");
    expect(answer).not.toContain("no task");
    expect(INTAKE_INSTRUCTION).toContain('"done" (something done for them, or found out as a job: work on sites, forms or code, a watch,');
  });

  test("the instruction still tells running or changing a routine to answer, and keeps no em dash", () => {
    expect(route("answer")).toContain('Running, asking about or changing one of their <routines> is "answer"');
    expect(INTAKE_INSTRUCTION).not.toContain("—");
  });
});

const NO_BACKGROUND =
  /(?:can'?t|cannot|can not|unable to|not able to|don'?t|do not|won'?t) (?:\w+ ){0,2}(?:run|work|check|watch|keep|monitor)[^.\n]{0,60}(?:in the background|between (?:our |your )?messages|when you'?re away|on my own)/iu;

function labPrompts(): string {
  const index = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true }).index();
  const places = ["conversation", "task", "browser"] as const;
  const prompts = places.map((place) =>
    systemPrompt({
      index,
      now: Date.UTC(2026, 10, 10, 17, 30),
      syloName: "Max",
      settings: { name: "Ana", timeZone: "Europe/Lisbon" },
      tasks: [],
      place,
      autonomy: { level: "proactive" },
    }),
  );
  return [
    ...prompts,
    ...Object.values({
      core: CORE_TEXT,
      commands: COMMANDS_TEXT,
      conversation: CONVERSATION_TEXT,
      task: TASK_TEXT,
      browser: BROWSER_TEXT,
      uncensored: UNCENSORED_TEXT,
    }),
    ...Object.values(LAB_GUIDE_TEXT),
  ].join("\n\n");
}

describe("lab's task prompts and the background", () => {
  test("no lab prompt or guide says a job can't run in the background, and the guard's own phrasing is caught", () => {
    expect(NO_BACKGROUND.test("One honest thing: I can't run in the background between messages")).toBe(true);
    expect(NO_BACKGROUND.test("I cannot keep watching it when you're away")).toBe(true);
    expect(labPrompts()).not.toMatch(NO_BACKGROUND);
  });

  test("a task is told a repeat check is a routine its conversation makes, to leave the wish in its finish note, and to say nothing of what it can't do", () => {
    for (const text of [TASK_TEXT, BROWSER_TEXT]) {
      expect(text).toContain("sylo task finish --note");
    }
    // The browser text dropped that phrase to fit the lab rail and says it as "say nothing of one" and "Never say a watch can't be done", asserted below.
    expect(TASK_TEXT).toContain("say nothing of what you can or can't do between messages");
    expect(BROWSER_TEXT).toContain("say nothing of one");
    // R6-A: a task makes the watch they asked for (one instruction with the line that keeps an unasked repeat check unoffered); the browser text says what it can't make from the browser and who does (R7).
    expect(TASK_TEXT).toContain("when nobody asked for a repeat check, you neither offer nor make one".replace("when", "When"));
    expect(BROWSER_TEXT).toContain("you can't make the routine from the browser");
    expect(BROWSER_TEXT).toContain("put the watch (what, target, how often) in sylo task finish --note: your conversation makes it");
    expect(BROWSER_TEXT).toContain("Never say a watch can't be done");
    expect(BROWSER_TEXT).not.toContain("sylo schedule");
  });
});

describe("a Vault or autonomy change stays in the conversation", () => {
  const Ask = "Add a login for google formme";
  const said = [{ seq: 1, words: Ask }];
  const acts = { routines: [], said };
  const startLines = (lines: readonly { readonly command: string }[]): string[] =>
    lines.map((each) => each.command).filter((each) => each.startsWith("sylo task start"));

  // The shapes the model writes (measured on dev): "done" is what a Vault add is, so the route it wrote did not matter and code made a task of it.
  test.each(["answer", "new"] as const)("own:true with wants done and route %s compiles to an answer with no task start", (written) => {
    const plan = {
      ack: "I'll open the Vault.",
      items: [item({ words: Ask, wants: "done", route: written, own: true, title: "Add Google login", brief: "Add a login for google." })],
    };
    expect(routeOf(plan.items[0] as IntakeItem)).toBe("answer");
    const [made] = compile(plan, none, undefined, undefined, acts);
    expect(made?.route).toBe("answer");
    expect(made?.own).toBe(true);
    expect(startLines(made?.lines ?? [])).toEqual([]);
  });

  test("the same item without own is still a task (the fixture is the live shape)", () => {
    expect(routeOf(item({ words: Ask, wants: "done", route: "answer" }))).toBe("new");
    const [made] = compile(
      { ack: "", items: [item({ words: Ask, wants: "done", route: "answer", title: "Add Google login", brief: "Add a login for google." })] },
      none,
    );
    expect(made?.route).toBe("new");
  });

  test.each([{ note: "Add a login for google", private: true as const }, { note: "Add a login for google" }, { todo: "Add a login for google" }])(
    "an act the model attached to an own item is dropped, so code never answers it alone: %j",
    (act) => {
      const plan = { ack: "", items: [item({ words: Ask, wants: "done", route: "answer", own: true, act })] };
      const [made] = compile(plan, none, undefined, undefined, acts);
      expect(made?.act).toBeUndefined();
      expect(made?.actDropped?.why).toBe("own");
      expect(made?.own).toBe(true);
    },
  );

  test("code carries no note for an own item whose words an act could be read from", () => {
    const words = "Remind me to add a login for google";
    const [made] = compile({ ack: "", items: [item({ words, wants: "done", route: "answer", own: true })] }, none, undefined, undefined, {
      routines: [],
      said: [{ seq: 1, words }],
    });
    expect(made?.act).toBeUndefined();
  });
  test("lab's instruction names it as an answer, never a job", () => {
    expect(INTAKE_INSTRUCTION).toContain(INTAKE_OWN_LINE);
    expect(INTAKE_OWN_LINE).toContain("a login or card added or edited");
    expect(INTAKE_OWN_LINE).toContain('"own":true');
    expect(INTAKE_OWN_LINE).toContain('"route":"answer"');
    expect(INTAKE_OWN_LINE).not.toContain("—");
  });

  test("lab's instruction names words for another chat as an answer, never a note", () => {
    expect(INTAKE_INSTRUCTION).toContain(INTAKE_TO_LINE);
    expect(INTAKE_TO_LINE).toContain('"to":"chat"');
    expect(INTAKE_TO_LINE).toContain('"route":"answer"');
    expect(INTAKE_TO_LINE).toContain("never a note");
    expect(INTAKE_TO_LINE).not.toContain("—");
  });

  test("lab's instruction has the plan read a slip for what they meant, and a correction as no steer of an ended job; the default's does not", () => {
    expect(INTAKE_INSTRUCTION).toContain(INTAKE_SLIPS_LINE);
    expect(INTAKE_SLIPS_LINE).toContain("most likely meant");
    expect(INTAKE_SLIPS_LINE).toContain("never a steer of a job that has ended");
    expect(INTAKE_SLIPS_LINE).not.toContain("—");
  });

  test("a plan that answers 'Add a login for google for me' or 'save my netflix login' compiles to no task", () => {
    for (const words of ["Add a login for google for me", "save my netflix login"]) {
      const [only] = compile(
        { ack: "", items: [{ words, wants: "know", looks: false, route: "answer" }] },
        boardOf(""),
        (action) => !action.startsWith("ledger"),
      );
      expect(only?.route).toBe("answer");
      expect(only?.lines.some((line) => line.command.includes("sylo task start"))).toBe(false);
    }
  });
});

const item = (more: Partial<IntakeItem> & Pick<IntakeItem, "words">): IntakeItem => ({ route: "answer", ...more });
const none: BoardIndex = boardOf("");

// What they asked decides the route, so the same job ask is a task every time. Before, `done` kept whatever route the intake model wrote and "Run a Python script and
// show me the output" was a task once and answered inline once.
describe("a job is a task every time", () => {
  test("done compiles to new whichever route the model wrote, as made does", () => {
    expect(routeOf(item({ words: "run it", wants: "done", route: "answer" }))).toBe("new");
    expect(routeOf(item({ words: "run it", wants: "done", route: "new" }))).toBe("new");
    expect(routeOf(item({ words: "a page", wants: "made", route: "answer" }))).toBe("new");
    const [made] = compile(
      { ack: "", items: [item({ words: "Run a Python script and show me the output", wants: "done", title: "Run a script", brief: "Run it." })] },
      none,
    );
    expect(made?.route).toBe("new");
    expect(made?.lines[0]?.command).toContain("sylo task start");
  });

  test("a watch ask is done, so it compiles to a task; a know question answered from memory stays an answer", () => {
    const [watch] = compile(
      { ack: "", items: [item({ words: "keep an eye on the price of this in the background", wants: "done", title: "Price watch", brief: "Watch it." })] },
      none,
    );
    expect(watch?.route).toBe("new");
    const [know] = compile(
      { ack: "", items: [item({ words: "what's the price now", wants: "know", looks: false })] },
      none,
      (action) => !action.startsWith("ledger"),
    );
    expect(know?.route).toBe("answer");
    expect(know?.lines).toEqual([]);
  });

  test("steer, stop, hold and sessions are as written, and an item with no wants keeps its route", () => {
    expect(routeOf(item({ words: "x", wants: "done", route: "steer", target: "t1" }))).toBe("steer");
    expect(routeOf(item({ words: "x", wants: "done", route: "stop", target: "t1" }))).toBe("stop");
    expect(routeOf(item({ words: "x", wants: "done", sessions: true }))).toBe("answer");
    expect(routeOf(item({ words: "x", route: "answer" }))).toBe("answer");
    expect(routeOf(item({ words: "x", route: "new" }))).toBe("new");
  });
});

describe("words to pass to another chat are the turn's own command, never a note", () => {
  const Tell = "tell my main chat that the Lisbon flight is TAP TP 238";
  const acts = { routines: [], said: [{ seq: 1, words: Tell }] };

  // The shapes the model writes (bench-14): wants done or know, route answer or new, with or without a note act it attached.
  test.each([
    { wants: "done", route: "new" },
    { wants: "done", route: "answer" },
    { wants: "know", route: "answer", looks: false },
  ] as const)("to:chat with %j compiles to an answer with no task start and no act", (shape) => {
    const [made] = compile({ ack: "", items: [item({ words: Tell, to: "chat", ...shape })] }, none, undefined, undefined, acts);
    expect(made?.route).toBe("answer");
    expect(made?.act).toBeUndefined();
    expect(made?.lines.some((line) => line.command.includes("sylo task start"))).toBe(false);
    expect(made?.own).toBeUndefined();
  });

  test.each([{ note: Tell }, { note: Tell, private: true as const }, { todo: Tell }])("an act attached to a to:chat item is dropped: %j", (act) => {
    const [made] = compile({ ack: "", items: [item({ words: Tell, wants: "done", to: "chat", act })] }, none, undefined, undefined, acts);
    expect(made?.act).toBeUndefined();
    expect(made?.actDropped?.why).toBe("own");
  });

  test("a to:chat item that also copies a stated sentence keeps no note for it; without to it still does", () => {
    const words = "tell my main chat the Lisbon flight is TAP TP 238";
    const said = [{ seq: 1, words }];
    const states = "the Lisbon flight is TAP TP 238";
    expect(keepsBy({ ack: "", items: [item({ words, wants: "done", keep: [{ fact: states, quote: states }] })] }, said)).toHaveLength(1);
    expect(keepsBy({ ack: "", items: [item({ words, wants: "done", keep: [{ fact: states, quote: states }], to: "chat" })] }, said)).toEqual([]);
  });

  test("an item without to is unchanged: the same words with wants done are a task", () => {
    expect(routeOf(item({ words: Tell, wants: "done", route: "answer" }))).toBe("new");
    expect(routeOf(item({ words: Tell, wants: "done", route: "new", to: "chat" }))).toBe("answer");
  });
});

// A follow-up that named a running task by its card's title started a second task: the call never saw the task's title or brief, only `<tasks>` now carries them.
describe("a follow-up about a task that is going", () => {
  const running = boardOf('Open asks:\n- a1 (3 min ago) "copy the plan" -> t77 going 3 min');

  test("a steer of a task in <tasks> that also says made compiles to a steer and starts nothing", () => {
    const made = compile(
      { ack: "", items: [item({ words: "make it a copy elsewhere", wants: "made", route: "steer", target: "t77", brief: "Write it in a copy." })] },
      running,
      undefined,
      undefined,
      undefined,
      { taskList: true },
    );
    expect(made[0]?.route).toBe("steer");
    const commands = made.flatMap((each) => each.lines.map((line) => line.command));
    expect(commands.some((command) => command.includes("sylo task steer --id t77"))).toBe(true);
    expect(commands.some((command) => command.includes("task start"))).toBe(false);
  });

  test("a steer whose target is none of the going tasks is left to the turn with tasks going, and forced new only with none", () => {
    const stray = {
      ack: "",
      items: [item({ words: "do it another way", wants: "done", route: "steer", target: "zzzz", title: "Other way", brief: "Another way." })],
    };
    const going = compile(stray, running, undefined, undefined, undefined, { sessionSteers: true, taskList: true });
    expect(going[0]?.route).toBe("answer");
    expect(going[0]?.lines.some((line) => line.command.includes("task start"))).toBe(false);
    const idle = compile(stray, none, undefined, undefined, undefined, { sessionSteers: true, taskList: true });
    expect(idle[0]?.route).toBe("new");
    expect(idle[0]?.lines[0]?.command).toContain("sylo task start");
  });

  test("the input carries the block before the message, and the instruction line tells the model to pick the task", () => {
    const input = intakeInput({
      own: "do the first one differently",
      board: "",
      tasks: `<tasks>${JSON.stringify([{ id: "t77", title: "Plan" }])}</tasks>`,
      now: 0,
    });
    expect(input.indexOf("<tasks>")).toBeGreaterThan(input.indexOf("</board>"));
    expect(input.indexOf("<tasks>")).toBeLessThan(input.indexOf("<message>"));
    expect(INTAKE_TASKS_LINE).toContain('"steer" with "target" that id');
    expect(intakeInput({ own: "hi", board: "", now: 0 })).not.toContain("<tasks>");
  });
});

describe("a look-up the turn would do with tools is a task", () => {
  test("a know item that needs a look-up routes new and compiles to a task start, by the plan's reading and not its words", () => {
    const looked = item({ words: "what's the price now", wants: "know", looks: true });
    expect(routeOf(looked)).toBe("new");
    const [made] = compile({ ack: "", items: [looked] }, none);
    expect(made?.route).toBe("new");
    expect(made?.lines[0]?.command).toContain("sylo task start");
    for (const apart of [{ about: "all" as const }, { sessions: true as const }, { own: true as const }, { picture: true as const }]) {
      expect(routeOf({ ...looked, ...apart })).toBe("answer");
    }
  });
});
