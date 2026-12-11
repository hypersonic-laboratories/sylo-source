// What a task's words say once they leave the model as plain text: a row's line, a status, a summary, a title. The model writes Markdown (a bold
// product name) and an emoji in a title; no title string carries a mark or an emoji (the emoji of a task is its own field, drawn beside the title), so the models that make the plain strings take them off, in one place.
import { describe, expect, test } from "vitest";
import { titleWords, washedTitle } from "../../fx/plain-title";
import { readFileSync } from "../../ui/headlessChrome.ts";
import { shownThread } from "../sidechats/kept";
import { liveThings } from "../things/live-model";
import { taskTitle } from "../things/run-title";
import type { EndedRun, GoingRun, RunBook, WrittenBy } from "../things/runs";
import { headOf } from "./activity";
import { helpersFor, sentence } from "./model";
import { shown, taskFromDetail, taskIn } from "./task";

/** Code only: a comment that says what is absent may name it. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const MX = "All three are the **MX Master 3S** (current flagship, with *quiet* clicks) at [Currys](https://example.com).";
const PLAIN = "All three are the MX Master 3S (current flagship, with quiet clicks) at Currys.";

const ended = (over: Partial<EndedRun> & Pick<EndedRun, "runId">): EndedRun => ({
  title: "MX Master price check",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  ending: "done",
  endedAt: 5000,
  stopSent: false,
  ...over,
});
const going = (over: Partial<GoingRun> & Pick<GoingRun, "runId">): GoingRun => ({
  title: "MX Master price check",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...over,
});
const wrote = (text: string): WrittenBy => new Map([["a", [{ id: "w", text, at: 4000 }]]]);
const book = (g: GoingRun[], e: EndedRun[] = []): RunBook => ({ going: g, ended: e });
const NONE: WrittenBy = new Map();
const CHATS = new Map<string, string>();

describe("a task's words carry no Markdown", () => {
  test("the task page's account, summary, debrief and question are the words alone", () => {
    const t = taskIn(book([], [ended({ runId: "a", summary: "**MX Master 3S** wins", debrief: "I compared **three** shops." })]), wrote(MX), "a", CHATS);
    expect(t?.summary).toBe("MX Master 3S wins");
    expect(t?.debrief).toBe("I compared three shops.");
    const none = taskIn(book([], [ended({ runId: "a" })]), wrote(MX), "a", CHATS);
    // a reply of one sentence and no stored line: the head says it once, as the line, without marks, and has no paragraph
    const head = none === undefined ? undefined : headOf(none);
    expect(head?.line).toBe(PLAIN);
    expect(head?.summary).toBeUndefined();
    const asked = taskIn(book([going({ runId: "a", state: "waiting", question: "Which is **cheaper**?" })]), NONE, "a", CHATS);
    expect(asked?.question).toBe("Which is cheaper?");
    expect(
      taskFromDetail({ runId: "r", title: "x", steps: [], startedAt: 1, endedAt: 2, outcome: "done", summary: "**One** line.", debrief: "I did **it**." }),
    ).toMatchObject({
      summary: "One line.",
      debrief: "I did it.",
    });
  });

  test("the brief and what a task said in the chat read as words, in paragraphs", () => {
    expect(taskFromDetail({ runId: "r", title: "x", steps: [], startedAt: 1, brief: "Compare **three** shops.\n\nNo questions." })?.brief).toBe(
      "Compare three shops.\n\nNo questions.",
    );
  });

  test("a step, a label and the line a row says are the words alone", () => {
    expect(shown("Reading **currys.co.uk** prices")).toBe("Reading currys.co.uk prices");
    expect(sentence("**MX Master** found")).toBe("MX Master found");
    const [row] = liveThings(book([], [ended({ runId: "a" })]), CHATS, "Sylo", wrote(MX));
    expect(row?.line).toBe(PLAIN);
    expect(liveThings(book([], [ended({ runId: "b", summary: "**Done** early" })]), CHATS, "Sylo", NONE)[0]?.line).toBe("Done early");
  });

  test("the tasks sheet's helper says its summary without marks", () => {
    const own = helpersFor(book([], [ended({ runId: "a", summary: "All three are the **MX Master 3S**" })]), NONE, null);
    expect(own.finished[0]?.summary).toBe("All three are the MX Master 3S");
    const fromChat = helpersFor(book([], [ended({ runId: "a" })]), wrote("All three are the **MX Master 3S**. More."), null);
    expect(fromChat.finished[0]?.summary).toBe("All three are the MX Master 3S.");
  });
});

describe("a title carries no emoji and no mark", () => {
  test("whoever made it, every task title says the words alone", () => {
    expect(taskTitle("🍜 Best ramen in SF", undefined)).toBe("Best ramen in SF");
    expect(taskTitle("✈️ Flights to Lisbon ✨", undefined)).toBe("Flights to Lisbon");
    expect(taskTitle("**Kindle** prices 👨‍👩‍👧 🇵🇱", undefined)).toBe("Kindle prices");
    // a title that was only a picture has none of its own: it is named by the place it went
    expect(taskTitle("🔋", "alza.at")).toBe("Browsing alza.at");
    const t = taskIn(book([], [ended({ runId: "a", title: "🖱️ MX Master price check" })]), NONE, "a", CHATS);
    expect(t?.title).toBe("MX Master price check");
    expect(liveThings(book([], [ended({ runId: "a", title: "🖱️ MX Master price check" })]), CHATS, "Sylo")[0]?.title).toBe("MX Master price check");
  });

  test("a title that was only a picture or a mark is drawn as a neutral word, never blank", () => {
    expect(titleWords("🔋")).toBe("Untitled");
    expect(titleWords("**")).toBe("Untitled");
    expect(titleWords("   ")).toBe("Untitled");
    expect(titleWords("🔋", "A routine")).toBe("A routine");
    expect(washedTitle("🔋")).toBe("");
    expect(titleWords("🔋 Plan")).toBe("Plan");
  });

  test("keeps the marks of a name that read as text, and numbers", () => {
    expect(titleWords("Acme™ 2 © 2026, 3️⃣ plans")).toBe("Acme™ 2 © 2026, 3 plans");
    expect(titleWords("  a   b \n c ")).toBe("a b c");
  });
});

describe("no title surface draws an emoji", () => {
  test("a side chat named by the model is listed without one", () => {
    const keeping = { kept: new Map([["s1", { title: "✨ Testing a simple greeting", pinned: false, archived: false }]]), changes: new Map() };
    expect(shownThread(keeping as never, "s1").title).toBe("Testing a simple greeting");
    expect(shownThread({ kept: new Map([["s2", { title: "🎉" }]]), changes: new Map() } as never, "s2").title).toBeUndefined();
  });

  test("the task page's title is the words only: its emoji is the task's own field, drawn beside the title, never inside it", () => {
    const header = code(readFileSync(new URL("./TaskHeader.tsx", import.meta.url), "utf8"));
    expect(header).toMatch(/\{titleWords\(task\.title\)\}/);
    expect(header).not.toMatch(/task\.emoji\}\s*\$\{|\$\{task\.emoji/);
  });
});
