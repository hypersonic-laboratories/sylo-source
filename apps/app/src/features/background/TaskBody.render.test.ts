/**
 * The task detail's default view and its advanced one, drawn by react-native-web (server render, no browser): by default the head, the details card and the
 * timeline of plain rows; the whole transcript only when it is asked for ("Full transcript"), and then not the timeline.
 */

import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

// the language hook pulls in expo-localization, which needs a native runtime this test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => {},
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    withRepeat: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0, inOut: curve, out: curve, in: curve },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
    LinearTransition: {},
  };
});
vi.mock("react-native-svg", async () => {
  const web = await import("react-native-web");
  return { default: web.View, Svg: web.View, Path: web.View, Circle: web.View };
});
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
// a glyph is drawn as its own name, so the marks of the rows can be read back
vi.mock("expo-symbols", () => ({
  SymbolView: ({ name }: { name: { web?: string } }) => createElement("span", { "data-glyph": name.web }),
}));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
// the transcript's step marks are the fx barrel's; the rest of it (shaders, text effects) is not what these views are made of
vi.mock("../../state/onboarding.ts", () => ({ useAgentName: () => "your Sylo" }));
// the ui barrel pulls every illustration of the app: the views are made of these
vi.mock("../../ui/index.ts", async () => ({
  ...(await import("../../ui/Text.tsx")),
  ...(await import("../../ui/PressableScale.tsx")),
  ...(await import("../../ui/Timeline.tsx")),
  ...(await import("../../ui/SheetParts.tsx")),
  ...(await import("../../ui/Chip.tsx")),
  ...(await import("../../ui/LetterDisc.tsx")),
  ...(await import("../../ui/Button.tsx")),
}));
vi.mock("../../fx/index.ts", () => ({ StepMark: ({ state }: { state: string }) => createElement("i", { "data-mark": state }) }));
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({
  useReducedMotion: () => true,
  useAmbientMotion: () => false,
  useLivingMotion: () => false,
  useReduceTransparency: () => false,
}));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => ({
      scheme: "light",
      isDark: false,
      colors: colors.light,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.light])),
      light: { glow: { cta: "", picked: "" } },
      i: 0,
    }),
  };
});

import { readOf } from "../sylo/journal/task-read.ts";
import { rowWords } from "./activity.ts";
import { TaskBody } from "./TaskBody.tsx";
import { type Task, taskFromDetail, taskIn } from "./task.ts";

const NOW = 2_000_000;
const task: Task = {
  id: "r",
  title: "Check the visa rules for Portugal",
  emoji: "🛂",
  status: "done",
  now: "Done",
  startedAt: NOW - 600_000,
  endedAt: NOW - 60_000,
  steps: [
    { id: "0", label: "I’m searching the web for “Portugal visa US passport”", at: NOW - 540_000, state: "done", kind: "search" },
    { id: "1", label: "I’m reading portugal.gov.pt", at: NOW - 500_000, state: "done", kind: "read", site: "portugal.gov.pt" },
    { id: "2", label: "Only the official pages", at: NOW - 450_000, state: "done", kind: "steer" },
    { id: "3", label: "I confirmed the 90 day rule", at: NOW - 400_000, state: "done", kind: "other" },
    { id: "4", label: "I’m checking which of them have a table I like", at: NOW - 350_000, state: "done" },
    { id: "5", label: "I’m opening your notes on past trips", at: NOW - 300_000, state: "done", kind: "memory" },
  ],
  groups: [],
  brief: "Check whether I need a visa for Portugal.",
  result: "No visa needed.\n\nYou don’t need a visa.",
  summary: "No visa needed",
  next: ["Check the passport’s date."],
  notes: ["Passport valid 3 months past the trip."],
  wrote: [{ id: "w", at: NOW - 60_000, text: "No visa needed.\n\nYou don’t need a visa." }],
  stop: "none",
  live: false,
  import: false,
};
/** A task at work: its line under the title is the step it is on. */
const going: Task = {
  ...task,
  status: "running",
  now: "I’m reading booking.com",
  live: true,
  endedAt: undefined as never,
  steps: [{ id: "1", label: "I’m reading booking.com", at: NOW - 20_000, state: "running", kind: "read", site: "booking.com" }],
};
const { endedAt: _, ...goingTask } = going;

// `<Trans>` reads the language from a provider, as the app's root gives it
const renderToStaticMarkup = (node: Parameters<typeof render>[0]) => render(createElement(I18nProvider, { i18n }, node));

const html = (over: Partial<Parameters<typeof TaskBody>[0]> = {}) => renderToStaticMarkup(createElement(TaskBody, { task, now: NOW, ...over }));
/** The text nodes of a render, one per element of text. */
const texts = (out: string): string[] =>
  out
    .split(/<[^>]*>/)
    .map((t) => t.trim())
    .filter((t) => t !== "");
/** The glyphs of a render, in order. */
const glyphs = (out: string): string[] => [...out.matchAll(/data-glyph="([^"]+)"/g)].map((m) => m[1] as string);

describe("the task detail's two views", () => {
  it('by default: the head, the details card and the Activity as one rail, with no "How it got there" and no transcript', () => {
    const out = html();
    // the answer is the lede, said once: the closing message that only repeats it is left off the rail
    expect(out).not.toContain('data-testid="task-result"');
    expect(texts(out).filter((t) => t === "No visa needed")).toHaveLength(1);
    expect(texts(out)).not.toContain("How it got there");
    expect(out).not.toContain('data-testid="task-how"');
    // the title wears its emoji, as the task's row does
    expect(texts(out).slice(texts(out).indexOf("🛂"))[1]).toBe("Check the visa rules for Portugal");
    // five steps are flat: every one is on the rail, none folded
    expect(out).not.toContain('data-testid="task-run"');
    expect(texts(out)).toContain("Reading portugal.gov.pt");
    expect(out).toContain('data-testid="task-milestones"');
    expect(out).toContain('data-testid="task-header"');
    // the head says what it found in one line, a divider, then a short account, as Sylo RS does
    expect(out).toContain('data-testid="task-outcome"');
    expect(texts(out)).toContain("No visa needed");
    expect(out).toContain('data-testid="task-head-divider"');
    expect(out.indexOf('data-testid="task-outcome"')).toBeLessThan(out.indexOf('data-testid="task-head-divider"'));
    expect(out.indexOf('data-testid="task-head-divider"')).toBeLessThan(out.indexOf('data-testid="task-summary"'));
    expect(texts(out)).toContain("You don’t need a visa.");
    expect(out).toContain('data-testid="task-details"');
    expect(out).toContain('data-testid="task-activity"');
    // the words the record kept, less the leading I: no tense is changed
    expect(out).not.toContain("Opened portugal.gov.pt");
    expect(out).toContain("Passport valid 3 months past the trip.");
    expect(out).toContain("Check the passport’s date.");
    expect(out).not.toContain('data-testid="task-thread"');
    // the way into the advanced view is one quiet act, named for what it opens
    expect(out).toContain('data-testid="task-transcript-link"');
    expect(texts(out)).toContain("Full transcript");
  });

  it("a finished task with a record says what it took in one line, and the rows only on a tap; a task without one says nothing", () => {
    const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 };
    const out = html({ task: { ...task, record } });
    expect(out).toContain('data-testid="task-record"');
    expect(texts(out)).toContain("9 min · 65 steps · 38M Sparks");
    // the rows are behind the tap
    expect(out).not.toContain('data-testid="task-record-rows"');
    expect(out).not.toContain("Model calls");
    // it is the last thing on the sheet, below the activity
    expect(out.indexOf('data-testid="task-record"')).toBeGreaterThan(out.indexOf('data-testid="task-activity"'));
    expect(out.lastIndexOf('data-testid="task-record"')).toBeGreaterThan(out.lastIndexOf('data-testid="task-moment"'));
    // the advanced view carries it too, below the transcript
    const full = html({ task: { ...task, record }, transcript: true });
    expect(full).toContain('data-testid="task-record"');
    expect(full.indexOf('data-testid="task-record"')).toBeGreaterThan(full.indexOf('data-testid="task-thread"'));
    expect(html()).not.toContain('data-testid="task-record"');
    expect(html({ task: goingTask as Task })).not.toContain('data-testid="task-record"');
  });

  it("a task that kept files says so in one quiet line, and one that kept none says nothing", () => {
    expect(
      texts(html({ task: { ...task, kept: { files: 3, bytes: 12_000_000 } } }))
        .filter((t) => t.startsWith("Kept"))
        .map((t) => t.replace(/\s/gu, " ")),
    ).toEqual(["Kept 3 files, 12 MB"]);
    expect(
      texts(html({ task: { ...task, kept: { files: 1, bytes: 2_000_000 } }, transcript: true }))
        .filter((t) => t.startsWith("Kept"))
        .map((t) => t.replace(/\s/gu, " ")),
    ).toEqual(["Kept 1 file, 2 MB"]);
    expect(html()).not.toContain('data-testid="task-kept"');
  });

  it("a task this device heard end shows what it kept once the journal's detail is merged in, at both widths of the page", () => {
    const base = { runId: "r-kept", title: "Two notes", steps: [], outcome: "done" as const, startedAt: NOW - 600_000, endedAt: NOW - 60_000 };
    const heard = { ...taskFromDetail(base), live: false };
    expect(heard.kept).toBeUndefined();
    const merged = readOf(heard, { kind: "ready", task: taskFromDetail({ ...base, kept: { files: 2, bytes: 391 } }) });
    expect(merged.kind).toBe("ready");
    const shown = (merged as { task: Task }).task;
    for (const transcript of [false, true]) {
      expect(
        texts(html({ task: shown, transcript }))
          .filter((t) => t.startsWith("Kept"))
          .map((t) => t.replace(/\s/gu, " ")),
      ).toEqual(["Kept 2 files, 1 KB"]);
    }
    // a read that kept nothing leaves the page without the line
    const none = readOf(heard, { kind: "ready", task: taskFromDetail(base) });
    expect(html({ task: (none as { task: Task }).task })).not.toContain('data-testid="task-kept"');
  });

  // a task that reports to the conversation (rule 82) posts no chat message of its own: its closing reply is a `wrote` step of its record (rule 849)
  const REPORT = "Two direct flights.\n\nThe 07:10 is the cheaper, at **95 euros**.";
  const endedBook = {
    going: [],
    ended: [
      {
        runId: "w",
        title: "Find flights to Lisbon",
        startedAt: NOW - 600_000,
        beats: [{ at: NOW - 600_000, state: "running" as const }],
        thread: null,
        ending: "done" as const,
        endedAt: NOW - 60_000,
        stopSent: false,
        summary: "Two direct flights.",
        steps: [
          { stepId: "0", label: "I’m searching the web", at: NOW - 500_000, state: "done" as const, kind: "search" as const },
          { stepId: "1", label: "Two direct flights.", at: NOW - 60_000, state: "done" as const, kind: "wrote" as const, words: REPORT },
        ],
      },
    ],
  };

  it("a done task whose only closing text is a `wrote` step shows its short account under the outcome line", () => {
    const live = taskIn(endedBook, new Map(), "w", new Map()) as Task;
    const out = renderToStaticMarkup(createElement(TaskBody, { task: live, now: NOW }));
    expect(out).toContain('data-testid="task-summary"');
    expect(texts(out)).toContain("Two direct flights.");
    // the outcome line is said once, and no raw markup reaches the page
    expect(texts(out).filter((t) => t === "Two direct flights.")).toHaveLength(1);
    expect(out).not.toContain("**");
    expect(out).not.toContain("Sent to the chat");
  });

  it("a closing reply that opens with the outcome line shows what follows it, never the line twice", () => {
    const line = "Longest is the Golden Gate and the highest too";
    const words = `${line}. Height and length are separate things, so both are given.`;
    const base = endedBook.ended[0];
    const reply = { ...base, summary: line, steps: [{ stepId: "1", label: line, at: NOW - 60_000, state: "done" as const, kind: "wrote" as const, words }] };
    const out = renderToStaticMarkup(createElement(TaskBody, { task: taskIn({ going: [], ended: [reply] }, new Map(), "w", new Map()) as Task, now: NOW }));
    expect(texts(out)).toContain("Height and length are separate things, so both are given.");
    const outcome = /data-testid="task-outcome"[^>]*>([^<]*)</.exec(out)?.[1];
    const paragraph = /data-testid="task-summary"[^>]*>([^<]*)</.exec(out)?.[1];
    expect(outcome).toBe(line);
    expect(paragraph).toBe("Height and length are separate things, so both are given.");
  });

  it("a table reply with a junk stored line shows a real line and prose, never the tag or the cells joined", () => {
    const words = [
      "```sylo-ui",
      "root = Stack([a, t])",
      'a = Text("Oldest is Lisbon, around the 8th century BC. Rome follows.")',
      't = Table([["Capital", "Founded"], ["Lisbon", "c. 8th c. BC"]])',
      "```",
    ].join("\n");
    const reply = {
      ...endedBook.ended[0],
      summary: "sylo-ui",
      steps: [{ stepId: "1", label: "sylo-ui", at: NOW - 60_000, state: "done" as const, kind: "wrote" as const, words }],
    };
    const out = renderToStaticMarkup(createElement(TaskBody, { task: taskIn({ going: [], ended: [reply] }, new Map(), "w", new Map()) as Task, now: NOW }));
    expect(/data-testid="task-outcome"[^>]*>([^<]*)</.exec(out)?.[1]).toBe("Oldest is Lisbon, around the 8th century BC.");
    expect(/data-testid="task-summary"[^>]*>([^<]*)</.exec(out)?.[1]).toBe("Rome follows.");
  });

  it("the same task read from the journal shows the same account", () => {
    const past = taskFromDetail({
      runId: "w",
      title: "Find flights to Lisbon",
      steps: [
        { id: "0", state: "done", label: "I’m searching the web", at: NOW - 500_000 },
        { id: "1", state: "done", label: "Two direct flights.", at: NOW - 60_000, kind: "wrote", words: REPORT },
      ],
      outcome: "done",
      summary: "Two direct flights.",
      startedAt: NOW - 600_000,
      endedAt: NOW - 60_000,
    });
    const out = renderToStaticMarkup(createElement(TaskBody, { task: past, now: NOW }));
    expect(out).toContain('data-testid="task-summary"');
    expect(texts(out)).toContain("Two direct flights.");
  });

  it("the person's words are among the milestones and the message the task closed with is the answer above them, in plain words", () => {
    const out = html();
    expect(out).toContain("You said");
    expect(out).toContain("Only the official pages");
    expect(out).not.toContain("Sent to the chat");
  });

  it("a result that says something other than the lede is the card of what it sent to the chat", () => {
    const out = html({
      task: {
        ...task,
        summary: "A visa is not needed",
        debrief: "I read the official page and found the rule.",
        result: "Passports must be valid for 3 months.",
        wrote: [],
      },
    });
    expect(texts(out).some((t) => t.startsWith("Sent to the chat · "))).toBe(true);
    expect(out).toContain("Passports must be valid for 3 months.");
  });

  it("the advanced view is the whole transcript, and not the timeline", () => {
    const out = html({ transcript: true });
    expect(out).toContain('data-testid="task-thread"');
    expect(out).not.toContain('data-testid="task-activity"');
    expect(out).not.toContain('data-testid="task-details"');
    expect(out).toContain('data-testid="task-timeline-link"');
    expect(out).toContain("Back to the activity");
  });

  it("no row, caption or line of either view starts with I, I’m or I am, and every step is said as its label less that subject, in both views", () => {
    const first = /^I(['’]m| am)?\s/;
    for (const out of [html(), html({ transcript: true }), renderToStaticMarkup(createElement(TaskBody, { task: goingTask, now: NOW }))]) {
      expect(texts(out).filter((t) => first.test(t))).toEqual([]);
    }
    // the rail shows every step of a short task; a transcript group is closed and shows the last step of its stretch, said the same way
    const rail = texts(html()).join("\n");
    for (const s of task.steps.filter((x) => x.kind !== "steer")) expect(rail, s.label).toContain(rowWords(s));
    const transcript = texts(html({ transcript: true })).join("\n");
    for (const id of ["1", "5"]) expect(transcript, id).toContain(rowWords(task.steps.find((s) => s.id === id) as never));
    // the worker's own wording inside a label is shown as written
    expect(texts(html())).toContain("Checking which of them have a table I like");
  });

  it("a task at work says its line under the title the same way", () => {
    const out = renderToStaticMarkup(createElement(TaskBody, { task: goingTask, now: NOW }));
    expect(out).toContain('data-testid="task-now"');
    expect(texts(out)).toContain("Reading booking.com");
  });

  it("the rail's marks are quiet rings with no kind icons, and nothing on it is blue", () => {
    const out = html();
    expect(glyphs(out).filter((g) => ["search", "language", "bookmark", "computer", "bolt"].includes(g))).toEqual([]);
    expect(out).not.toContain('data-testid="task-show-all"');
    expect(out).not.toContain('data-testid="task-sources"');
  });

  it("no word of either view calls the one who works an agent, an assistant or a bot, and none is an em dash", () => {
    for (const out of [html(), html({ transcript: true })]) {
      const text = out.replace(/<[^>]*>/g, " ");
      expect(text).not.toMatch(/\b(agents?|assistants?|bots?)\b/i);
      expect(text).not.toContain("—");
    }
  });

  it("a failed task names the step the record marks failed under Blocked by, with its second line; a stopped one names none", () => {
    const failedStep = {
      id: "f",
      label: "Saturday at 9:00 shows no tables",
      at: NOW - 300_000,
      state: "failed" as const,
      kind: "read" as const,
      site: "prado.pt",
      detail: "The page says no tables are available.",
    };
    const failed: Task = {
      ...task,
      status: "failed",
      now: "I couldn’t finish this",
      result: undefined as never,
      steps: [failedStep],
      debrief: "Prado had no tables.",
    };
    const out = texts(html({ task: failed })).join("\n");
    expect(out).toContain("Blocked by");
    expect(out).toContain("Saturday at 9:00 shows no tables. The page says no tables are available.");
    // its own account of what happened is the head's short summary
    expect(out).toContain("Prado had no tables.");
    const stopped: Task = { ...failed, status: "stopped", steps: [{ ...failedStep, state: "declined" }] };
    expect(texts(html({ task: stopped })).join("\n")).not.toContain("Blocked by");
  });
});

/** A browser task Sylo started with a brief, as on a phone: the live view is passed in as the sheet does (./TaskDetail.tsx). */
const BRIEF = "Sign in to https://www.npmjs.com/login in Jack’s Chrome using his saved login, confirm he’s signed in, then sign out and confirm the sign-out.";
const browsing: Task = {
  id: "b",
  title: "Sign in and out of npmjs",
  emoji: "🌐",
  status: "running",
  now: "I’m filling the sign-in form",
  startedAt: NOW - 600_000,
  live: true,
  browser: true,
  site: "npmjs.com",
  steps: [
    { id: "s1", label: "I’m opening npmjs.com/login", at: NOW - 500_000, state: "done", kind: "read", site: "npmjs.com" },
    { id: "s2", label: "Use the work account", at: NOW - 400_000, state: "done", kind: "steer" },
    { id: "s3", label: "I’m filling the sign-in form", at: NOW - 20_000, state: "running", kind: "hand" },
  ],
  groups: [],
  brief: BRIEF,
  wrote: [],
  stop: "none",
  import: false,
};
const browsed: Task = {
  ...browsing,
  status: "done",
  live: false,
  endedAt: NOW - 10_000,
  now: "Signed in and out of npmjs",
  summary: "Signed in and out of npmjs",
  debrief: "I signed in with your saved login, saw your account page, then signed out and saw the sign-in page again.",
  result: "Signed in and out of npmjs.",
  wrote: [{ id: "w", at: NOW - 10_000, text: "Signed in and out of npmjs." }],
  steps: browsing.steps.map((st) => ({ ...st, state: "done" as const })),
};
const LIVE_VIEW = createElement("div", { "data-testid": "browser-preview" }, "the live view");

describe("every task opens like Sylo RS, a browser task with a brief too", () => {
  for (const [when, t] of [
    ["at work", browsing],
    ["over", browsed],
  ] as const) {
    it(`${when}: the pill, the title, its line and account come first, then the live view as a tile, then the timeline; no bubble, no brief up top`, () => {
      const out = renderToStaticMarkup(createElement(TaskBody, { task: t, now: NOW, browser: LIVE_VIEW }));
      const at = (needle: string): number => {
        const i = out.indexOf(needle);
        expect(i, needle).toBeGreaterThanOrEqual(0);
        return i;
      };
      const order = [
        at('data-testid="task-status"'),
        at(">Sign in and out of npmjs<"),
        at(t.live ? 'data-testid="task-now"' : 'data-testid="task-outcome"'),
        ...(t.live ? [] : [at('data-testid="task-summary"')]),
        at('data-testid="browser-preview"'),
        at('data-testid="task-activity"'),
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
      // what was said to the task is never a bubble in this view, and the brief is no card's first line: it is the timeline's folded first row
      for (const bubble of ['data-testid="task-brief"', 'data-testid="task-message"', 'data-testid="task-thread"']) expect(out).not.toContain(bubble);
      expect(texts(out)).not.toContain("Asked");
      // the brief is the rail's first moment, under the Activity heading
      expect(out.indexOf("npmjs.com/login in Jack")).toBeGreaterThan(out.indexOf('data-testid="task-activity"'));
      expect(texts(out).join("\n")).toContain("Your Sylo handed this off");
    });
  }

  it("the brief and the steer are in the full transcript, as bubbles, under the same head", () => {
    const out = renderToStaticMarkup(createElement(TaskBody, { task: browsing, now: NOW, browser: LIVE_VIEW, transcript: true }));
    expect(out.indexOf('data-testid="task-status"')).toBeLessThan(out.indexOf('data-testid="task-brief"'));
    expect(out).toContain('data-testid="task-message"');
  });

  describe("polish: each text once, going on while it runs, one line shown as it is", () => {
    const failed: Task = {
      ...task,
      status: "failed",
      summary: "Your email isn’t connected, so I couldn’t find the bills",
      result: "Your email isn’t connected, so I couldn’t find the bills.\n\nOnce it is connected, I’ll pull them in.",
      debrief: "Once it is connected, I’ll pull them in.",
      wrote: [],
    };
    it("a closing message that only says the lede and the paragraph is no card, and a paragraph that is the lede again is no paragraph", () => {
      const out = html({ task: failed });
      expect(out).not.toContain("Once it is connected, I’ll pull them in.".repeat(2));
      expect(texts(out).join("\n")).not.toContain("Sent to the chat");
      expect(html({ task: { ...failed, debrief: "Your email isn’t connected, so I couldn’t find the bills." } })).not.toContain('data-testid="task-summary"');
      // the same words in another order are the same words: neither the paragraph nor the card says them again
      const reworded = html({
        task: {
          ...task,
          summary: "Your email isn’t connected, so no bills were found",
          result: "No bills were found, so your email isn’t connected.",
          wrote: [],
        },
      });
      expect(reworded).not.toContain('data-testid="task-summary"');
      expect(texts(reworded).join("\n")).not.toContain("Sent to the chat");
      // a message with a sentence of its own still has its card
      const more = html({ task: { ...task, summary: "No visa needed", result: "Carry the passport along.", debrief: "I read the page.", wrote: [] } });
      expect(texts(more).join("\n")).toContain("Sent to the chat");
    });
    it("a running task's now line is present tense beside its spinner", () => {
      const t: Task = {
        ...goingTask,
        status: "running",
        live: true,
        now: "Opened museumca.org",
        wrote: [],
        steps: [{ id: "1", label: "Opened museumca.org", at: NOW - 20_000, state: "done", kind: "read", site: "museumca.org" }],
      } as Task;
      const out = html({ task: t });
      expect(texts(out)).toContain("Opening museumca.org");
      // the step it finished is a row of the rail in the past tense
      expect(texts(out)).toContain("Opened museumca.org");
    });
    it("a task of one line of work shows it with no folded row", () => {
      const one: Task = { ...task, steps: [task.steps[1] as Task["steps"][number]], brief: "" };
      const out = html({ task: one });
      expect(out).not.toContain('data-testid="task-run"');
      expect(texts(out)).toContain("Reading portugal.gov.pt");
    });
  });
});

/** A long task: 12 steps in two stretches, with a message to it between them, and one step that did not work. */
const step = (n: number, over: Partial<Task["steps"][number]> = {}): Task["steps"][number] => ({
  id: `l${n}`,
  label: `I’m reading page ${n}`,
  at: NOW - 600_000 + n * 10_000,
  state: "done",
  kind: "read",
  ...over,
});
const long: Task = {
  ...task,
  steps: [
    ...[1, 2, 3, 4, 5].map((n) => step(n)),
    { id: "m", label: "Only the official pages", at: NOW - 540_000, state: "done", kind: "steer" },
    ...[6, 7, 8, 9, 10, 11].map((n) => step(n, n === 8 ? { state: "failed", label: "Saturday shows no tables" } : {})),
  ],
};

describe("a long task folds its runs of steps on the rail", () => {
  it("each run between two moments is one row with its count; the person's words and the brief stay on the rail", () => {
    const out = html({ task: long });
    expect(out.match(/data-testid="task-run"/g)).toHaveLength(2);
    expect(texts(out)).toContain("5 steps · Reading page 5");
    // the steps are behind the row
    expect(out).not.toContain('data-testid="task-timeline"');
    expect(texts(out)).not.toContain("Reading page 2");
    expect(texts(out)).toContain("Only the official pages");
    expect(texts(out).some((t) => t.startsWith("You said · "))).toBe(true);
    expect(out.match(/data-testid="task-moment"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("a run with a step that did not work stays quiet with a count; the run a failed task ended in is red with that step", () => {
    const out = html({ task: long });
    expect(texts(out)).toContain("6 steps · 1 didn’t work");
    expect(out).not.toContain('data-testid="task-run-trouble"');
    const ended = html({ task: { ...long, status: "failed" } });
    expect(texts(ended)).toContain("6 steps · Saturday shows no tables");
    expect(texts(ended)).toContain("1 didn’t work");
    expect(ended.match(/data-testid="task-run-trouble"/g)).toHaveLength(1);
  });
});

describe("a task at work shows what it is on inside its rail, not above it", () => {
  const live = (n: number) => step(n, { state: "running", label: "I’m typing into a textbox" });
  const working: Task = {
    ...long,
    status: "running",
    live: true,
    endedAt: undefined as never,
    steps: [...long.steps.slice(0, -1).map((x) => ({ ...x, state: "done" as const })), live(12)],
  };
  const out = html({ task: working });

  it("has no separate row of its own for the step it is on", () => {
    expect(out).not.toContain('data-testid="task-now-step"');
    expect(texts(out).filter((t) => t.includes("Typing into a textbox"))).toHaveLength(1);
  });

  it("turns the ring of the folded row that holds the live step, and labels that row with the step", () => {
    expect(out.match(/data-mark="running"/g)).toHaveLength(1);
    expect(texts(out)).toContain("6 steps · Typing into a textbox");
    // the ring is the folded row's own mark: the nearest mark drawn before that row's words
    const words = out.indexOf("Typing into a textbox");
    const mark = out.lastIndexOf('data-mark="', words);
    expect(out.slice(mark, mark + 20)).toContain('data-mark="running"');
  });

  it("turns the ring of a queued task's wait for the browser, which is going, not done", () => {
    const queued: Task = {
      ...long,
      status: "queued",
      live: true,
      steps: [...long.steps.slice(0, -1), step(12, { state: "running", label: "I’m waiting for the browser" })],
    };
    expect(html({ task: queued }).match(/data-mark="running"/g)).toHaveLength(1);
  });

  it("is a tick, with no turning ring, once the task has ended", () => {
    const ended = html({ task: { ...long, status: "done" } });
    expect(ended).not.toContain('data-mark="running"');
  });

  it("gives a short task's last step the turning ring", () => {
    const short: Task = { ...working, steps: [step(1), live(2)] };
    expect(html({ task: short }).match(/data-mark="running"/g)).toHaveLength(1);
  });
});
