import { ADDABLE, browserCommandLine, syloCommandLine } from "@sylo/cli/catalog";
import { HUB_APPS_INDEX_TOKENS } from "@sylo/cli/help";
import { SYLO_TOOL } from "@sylo/cli/tool";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { MAX_INSTRUCTION_TOKENS } from "./brief.ts";
import { HOME_FILES } from "./home.ts";
import { MADE_SKILLS_MAX_TOKENS, MADE_SKILLS_MOST } from "./learned-skills.ts";
import { measureMadeSkills } from "./learned-skills-measure.ts";
import { CORE_MEMORY_SLOT_TOKENS, handOnNote, PREFIX_LIMIT, promptParts, reactionNote, reactionNudgeNote, reactionSaid } from "./prompt.ts";
import {
  formatMeasures,
  fullestHubApps,
  fullInstructions,
  LARGEST_CHROME,
  LARGEST_ONBOARDING,
  LONGEST_DAY,
  LONGEST_ZONE,
  largestHubApps,
  largestInput,
  measureLargestCalls,
  measurePlace,
  measurePrefix,
  measureSlots,
  newPersonInput,
  reportPrefix,
  TEMPLATE_TOKENS,
  WITH_A_MAC,
  withHubApps,
} from "./prompt-measure.ts";
import { compactMark, REPLY_TOKENS } from "./work-history.ts";

// The largest catalogue a person without a Mac gets in production (the actions that only try things out are staging's: `STAGING_INDEX`).
const INDEX = syloCommandLine({ testActions: false }).index();
// The same for a person who has linked a Mac, whose prompt also says how their Macs are.
const MAC_INDEX = syloCommandLine({ testActions: false, hands: true }).index();
// The largest of all: the same for a person who has also added Remote, whose index carries `remote` (commands spec, rule 186).
const APPS_INDEX = syloCommandLine({ testActions: false, hands: true, apps: ["remote"] }).index();
// Staging's, with the flags it is served with: the `test` namespace that tries approvals, the sandbox (`sylo calc run`) and the work ledger its lab mode keeps,
// held to its own limit (the lab-family one), as production carries none of the three.
const STAGING_INDEX = syloCommandLine({
  testActions: true,
  hands: true,
  apps: ["remote"],
  sandbox: true,
  ledger: true,
  bundles: true,
  coreMemory: true,
  learnedSkills: true,
}).index();
// The same for a person who has added the most Hub tool apps a record can list too: their ids are one bounded line of the index, however many.
const hubIndex = (hubApps: ReturnType<typeof largestHubApps>, store = false): string =>
  syloCommandLine(
    { testActions: false, hands: true, apps: ["remote", ...hubApps.map((app) => app.id)], ...(store ? { store } : {}) },
    withHubApps(ADDABLE, hubApps),
  ).index();
const HUB_APPS = fullestHubApps();
const HUB_INDEX = hubIndex(HUB_APPS);
const HUB_LINE_INDEX = hubIndex(largestHubApps());
const _HUB_STORE_INDEX = hubIndex(largestHubApps(), true);
const TOOLS = [SYLO_TOOL];
// A browser task's own catalogue, the same for everyone.
const BROWSER_INDEX = browserCommandLine().index();

function report(index: string, macs?: typeof WITH_A_MAC): { code: number; lines: string[] } {
  const lines: string[] = [];
  const code = reportPrefix(index, TOOLS, (line) => lines.push(line), macs);
  return { code, lines };
}

const settingsTokens = (macs: Parameters<typeof largestInput>[2]): number =>
  measurePrefix(largestInput(MAC_INDEX, "conversation", macs), TOOLS, { wrapUp: true }).parts.find((part) => part.name === "settings")?.tokens ?? 0;

import { COMMANDS_TEXT, CONVERSATION_TEXT, CORE_TEXT } from "./prompt-text.ts";

describe("the team's HQ (sylo hq)", () => {
  // `sylo hq` is in the line of at most 16 accounts an edge lists (the team's own), so the largest catalogues leave it out and what it adds is held here:
  // one index line and no typed tool. The line says what HQ holds and when to read it: with "The team's HQ." alone, Sylo read HQ in 1 of
  // 16 asks about the company (local bench, 2 Dec 2026). With every slot at its fullest in a lab mode, the line takes the prefix about 40
  // past 8,900, for those accounts only: accepted, as the feature is nothing if Sylo never reaches for it.
  test("adds one line to the index and nothing else", () => {
    const without = syloCommandLine({ testActions: true }).index().split("\n");
    const added = syloCommandLine({ testActions: true, hq: true })
      .index()
      .split("\n")
      .filter((line) => !without.includes(line));
    expect(added).toEqual(["  hq: Your company's HQ: launch, releases, PRs, bench batches, spend, team activity. Read it before answering about work."]);
    expect(estimateTokens(added.join("\n"))).toBeLessThanOrEqual(44);
  });
});

describe("the home files' slots", () => {
  test("never pass their caps at their fullest, in any script: the brief in USER.md and the index of 30 subjects in MEMORY.md", () => {
    const slots = measureSlots();
    expect(slots.map(({ name, filler }) => `${name} ${filler}`)).toEqual(["USER.md the brief", "MEMORY.md the index"]);
    for (const slot of slots) {
      expect(slot.cap).toBe(HOME_FILES.find((spec) => spec.key === slot.key)?.maxTokens);
      expect(slot.tokens, slot.name).toBeLessThanOrEqual(slot.cap);
      // Close to it, too: a filler far below its cap would mean the fullest case isn't the one measured.
      expect(slot.tokens, slot.name).toBeGreaterThan(slot.cap * 0.9);
    }
    const { lines } = report(INDEX);
    expect(lines).toContain(`USER.md filled by the brief at its fullest: ${slots[0]?.tokens} of its 1200 tokens.`);
    expect(lines).toContain(`MEMORY.md filled by the index at its fullest: ${slots[1]?.tokens} of its 1040 tokens.`);
  });
});

describe("the prompt prefix", () => {
  test("measures the task list with the worst line of a browser task: in their Chrome, named for the one of theirs it was asked for in", () => {
    const named = (largestInput(INDEX).tasks ?? []).find((one) => one.browser === "chrome" && one.on !== undefined);
    expect(named).toBeDefined();
    const listed = promptParts(largestInput(INDEX)).find((part) => part.name === "tasks")?.text ?? "";
    expect(listed).toContain("in their Chrome (");
  });

  // The room each deployment keeps under its own limit for a change to its prompt: staging at its largest, in its lab mode's words (it runs lab for everyone), and
  // production at its, in the loop's. Each measured with its own flags: staging's sandbox and ledger are not production's.
  const RoomTokens = 25;
  const labNotes = { wrapUp: true, nudge: "" };

  test(`holds staging, with its test namespace, sandbox and ledger, in its lab words within ${PREFIX_LIMIT} tokens with room left, and production, which has none, within ${PREFIX_LIMIT}`, () => {
    expect(STAGING_INDEX).toContain("\n  test: ");
    expect(STAGING_INDEX).toContain("\n  calc: Sums and code.\n");
    expect(STAGING_INDEX).toContain("\n  ledger: ");
    expect(STAGING_INDEX).toContain("\n  bundle: ");
    expect(APPS_INDEX).not.toContain("\n  test: ");
    expect(APPS_INDEX).not.toContain("\n  calc: Sums and code.\n");
    expect(APPS_INDEX).not.toContain("\n  ledger: ");
    expect(APPS_INDEX).not.toContain("\n  bundle: ");
    for (const place of ["conversation", "task"] as const) {
      const task = place === "conversation" ? {} : { task: { title: "9".repeat(200), brief: "9".repeat(4000) } };
      const staging = measurePrefix(largestInput(STAGING_INDEX, place, WITH_A_MAC.largest), TOOLS, { ...labNotes, ...task });
      expect(staging.tokens, `staging ${place}`).toBeLessThanOrEqual(PREFIX_LIMIT - RoomTokens);
      expect(measurePlace(APPS_INDEX, TOOLS, place, WITH_A_MAC)[1].tokens, `production ${place}`).toBeLessThanOrEqual(PREFIX_LIMIT - RoomTokens);
    }
    const lines: string[] = [];
    expect(reportPrefix(STAGING_INDEX, TOOLS, (line) => lines.push(line), WITH_A_MAC)).toBe(0);
    expect(lines).toContain(`Limit: ${PREFIX_LIMIT}.`);
  });

  test("leaves a model on the person's computer room for its history's mark twice over, with the largest lab prompt as measured, core memory full and the reply", () => {
    const largest = measurePrefix(largestInput(STAGING_INDEX, "conversation", WITH_A_MAC.largest), TOOLS, labNotes);
    expect(largest.tokens).toBeGreaterThan(PREFIX_LIMIT - 500);
    for (const room of [32_768, 65_536, 131_072]) {
      expect(2 * compactMark({ local: room }) + largest.tokens + CORE_MEMORY_SLOT_TOKENS + REPLY_TOKENS, `${room}`).toBeLessThanOrEqual(room);
    }
  });

  test("G9: the lab conversation says nothing of coding sessions to a person without Remote, and the line for one with Remote costs about what it did", () => {
    const withoutRemote = syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true, bundles: true }).index();
    const commandsOf = (index: string): string =>
      promptParts({
        ...largestInput(index, "conversation", WITH_A_MAC.largest),
      }).find((part) => part.name === "commands")?.text ?? "";
    const bare = commandsOf(withoutRemote);
    const full = commandsOf(STAGING_INDEX);
    expect(bare).not.toContain("Their coding sessions");
    expect(bare).not.toContain("never their coding sessions");
    expect(bare).not.toContain("sylo remote list");
    expect(full).toContain("- Their coding sessions are tasks too, but never stop theirs.");
    expect(full).toContain("are tasks too");
    // Today's line (and the clause the tasks line had) against the one a person with Remote reads now.
    const today =
      "- Their coding sessions: do what they ask at once, in your own words: start one if they say start, else send to the one they point to or the latest, before reading anything; never ask which. A name or role you don't know (a coordinator, a project) may be one: sylo remote list before notes, mail or contacts.\n";
    const line = full.slice(full.indexOf("- Their coding sessions"), full.indexOf("\n", full.indexOf("- Their coding sessions")) + 1);
    // 10 when the line was written; the clauses for rename, archive, delete, search and Code's questions added the rest, inside the lab prefix limit.
    expect(estimateTokens(line) - estimateTokens(today)).toBeLessThanOrEqual(115);
    // Without Remote the prefix is smaller than today's by the line.
    expect(estimateTokens(full) - estimateTokens(bare)).toBeGreaterThanOrEqual(estimateTokens(today));
  });

  test("measures the Hub apps as larger by no more than the one line the index gives them, whatever their ids", () => {
    for (const place of ["conversation", "task"] as const) {
      const [, without] = measurePlace(APPS_INDEX, TOOLS, place, WITH_A_MAC);
      for (const index of [HUB_INDEX, HUB_LINE_INDEX]) {
        const [, many] = measurePlace(index, TOOLS, place, WITH_A_MAC);
        expect(many.tokens - without.tokens, place).toBeGreaterThan(0);
        expect(many.tokens - without.tokens, place).toBeLessThanOrEqual(HUB_APPS_INDEX_TOKENS);
      }
    }
  });

  test("measures a person with a Mac as the larger of the two, by the index's one line and the settings' few words", async () => {
    for (const place of ["conversation", "task"] as const) {
      const [fresh, largest] = measurePlace(INDEX, TOOLS, place);
      const [macFresh, macLargest] = measurePlace(MAC_INDEX, TOOLS, place, WITH_A_MAC);
      expect(macFresh.tokens - fresh.tokens, place).toBeGreaterThan(0);
      expect(macFresh.tokens - fresh.tokens, place).toBeLessThanOrEqual(60);
      expect(macLargest.tokens - largest.tokens, place).toBeGreaterThan(0);
      expect(macLargest.tokens - largest.tokens, place).toBeLessThanOrEqual(60);
    }
    const lines = (["conversation", "task"] as const).flatMap((place) => formatMeasures(...measurePlace(MAC_INDEX, TOOLS, place, WITH_A_MAC), place));
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./__snapshots__/prompt-prefix-mac.txt");
  });

  test("takes the line about the person's Macs at its longest, however many are linked, online or long away", () => {
    const largest = settingsTokens(WITH_A_MAC.largest);
    expect(largest).toBeGreaterThan(settingsTokens(undefined));
    const minute = 60_000;
    const away = [0, 1, 59, 60, 61, 119, 47 * 60, 48 * 60, 999 * 24 * 60, 1e6 * 24 * 60, Number.MAX_SAFE_INTEGER / minute].map((minutes) => minutes * minute);
    for (const linked of [1, 2, 8, 500]) {
      for (const online of [0, 1, 2, 8, 500]) {
        for (const offlineFor of [undefined, ...away, Number.POSITIVE_INFINITY, Number.NaN, -1]) {
          // No more can be online than are linked, and the 8 hosts are Macs and browsers together.
          const macs = { linked, online: Math.min(online, linked), ...(offlineFor === undefined ? {} : { offlineFor }) };
          expect(settingsTokens(macs), JSON.stringify(macs)).toBeLessThanOrEqual(largest);
        }
      }
    }
  });

  test("measures as the breakdown shows, by part, for the conversation, a background task and a browser task", async () => {
    const lines = [
      ...(["conversation", "task"] as const).flatMap((place) => formatMeasures(...measurePlace(INDEX, TOOLS, place), place)),
      ...formatMeasures(...measurePlace(BROWSER_INDEX, TOOLS, "browser"), "browser"),
    ];
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./__snapshots__/prompt-prefix.txt");
  });

  test("counts the paired browsers' line and the guided start's note at their longest, in the conversation that carries them", () => {
    const part = (place: "conversation" | "task" | "browser", name: string): number | undefined =>
      measurePlace(place === "browser" ? BROWSER_INDEX : MAC_INDEX, TOOLS, place, WITH_A_MAC)[1].parts.find((each) => each.name === name)?.tokens;
    expect(part("conversation", "onboarding")).toBeGreaterThan(100);
    expect(part("task", "onboarding")).toBeUndefined();
    expect(part("browser", "onboarding")).toBeUndefined();
    const { chrome: _, ...without } = largestInput(MAC_INDEX, "conversation", WITH_A_MAC.largest);
    const bare = measurePrefix(without, TOOLS, { wrapUp: true }).parts.find((each) => each.name === "settings")?.tokens ?? 0;
    expect(part("conversation", "settings")).toBeGreaterThan(bare + 150);
    // A task's prompt is built without the browsers' line (only the conversation's turn passes it), so it is not counted there.
    expect(part("task", "settings")).toBeLessThanOrEqual(bare);
    expect(LARGEST_CHROME.browsers).toHaveLength(8);
    expect(LARGEST_ONBOARDING).toEqual({ email: "connected", import: "asked" });
  });

  test("takes a plain turn, a greeting turn and a reaction turn as three calls, each with the notes it carries and not the other's", () => {
    const [plain, greeted, reacted] = measureLargestCalls(MAC_INDEX, TOOLS, "conversation", WITH_A_MAC);
    const names = (call?: { parts: readonly { name: string }[] }): string[] => call?.parts.map((each) => each.name) ?? [];
    expect(names(plain)).toContain("wrap-up note");
    expect(names(plain)).not.toContain("nudge note");
    expect(names(greeted)).toEqual(expect.arrayContaining(["greeting note", "wrap-up note"]));
    expect(names(greeted)).not.toContain("nudge note");
    expect(names(reacted)).toContain("nudge note");
    expect(names(reacted)).not.toContain("wrap-up note");
    expect(names(reacted)).not.toContain("hand-off note");
  });

  test("bounds the paired browsers' line for every set of names, in any script, in the cloud and at home, by the line measured, beside the Macs that share the 8 hosts", () => {
    const lineOf = (macs: typeof WITH_A_MAC.largest | undefined, names: readonly string[], only: boolean): number =>
      measurePrefix(
        {
          ...largestInput(MAC_INDEX, "conversation", macs),
          chrome: { browsers: names.map((name, at) => ({ name, online: at % 2 === 0 })), ...(only ? { only: true as const } : {}) },
        },
        TOOLS,
        { wrapUp: true },
      ).parts.find((each) => each.name === "settings")?.tokens ?? 0;
    const sets = (room: number): string[][] =>
      ["健", "🦔", "9", "ж", "a", "é", "ま"].flatMap((unit) =>
        Array.from({ length: room }, (_, at) => at + 1).flatMap((count) =>
          [1, 2, 3, 5, 7, 8, 10, 15, 24, 40, 60].map((length) => Array.from({ length: count }, (__, each) => `${each}${unit.repeat(length)}`)),
        ),
      );
    for (const macs of [undefined, WITH_A_MAC.largest]) {
      const measured = settingsTokens(macs);
      for (const names of [[], ...sets(8 - (macs?.linked ?? 0))]) {
        for (const only of [false, true]) {
          expect(lineOf(macs, names, only), `${macs?.linked ?? 0} Macs, ${names.length} of ${names[0]}, at home: ${only}`).toBeLessThanOrEqual(measured);
        }
      }
    }
  });

  test("lists every task going in the conversation's prompt, however long their titles, within a bounded part", () => {
    const largest = measurePrefix(largestInput(INDEX), TOOLS, { wrapUp: true });
    const tasks = largest.parts.find((part) => part.name === "tasks");
    expect(tasks?.tokens).toBeGreaterThan(0);
    const longer = measurePrefix(
      { ...largestInput(INDEX), tasks: (largestInput(INDEX).tasks ?? []).map((task) => ({ ...task, title: "ü".repeat(5000) })) },
      TOOLS,
      { wrapUp: true },
    );
    expect(longer.parts.find((part) => part.name === "tasks")?.tokens).toBeLessThanOrEqual(tasks?.tokens ?? 0);
  });

  test("fails the check when a planted index takes it over the limit, and says by how much", () => {
    const padded = `${INDEX}\n${"  padding: A namespace that only takes up room in the prompt.\n".repeat(400)}`;
    const { code, lines } = report(padded);
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(new RegExp(`^Over the limit: the largest prefix is \\d+ tokens, \\d+ more than ${PREFIX_LIMIT}\\.$`));
  });

  test("doesn't grow however large a person's home files and name get", () => {
    const huge = "Something about them worth keeping.\n".repeat(2000);
    const input = largestInput(INDEX);
    const home = Object.fromEntries(HOME_FILES.map((spec) => [spec.key, huge]));
    const grown = measurePrefix({ ...input, home, settings: { name: huge, timeZone: LONGEST_ZONE } }, TOOLS, { wrapUp: true });
    expect(grown.tokens).toBeLessThanOrEqual(measurePrefix(input, TOOLS, { wrapUp: true }).tokens);
  });

  test("counts the template, the tool as a request declares it, and the parts in prompt order", () => {
    const measured = measurePrefix(newPersonInput(INDEX), TOOLS, { wrapUp: false });
    expect(measured.parts[0]).toEqual({ name: "template", chars: 0, tokens: TEMPLATE_TOKENS });
    expect(measured.parts.map((part) => part.name)).toEqual([
      "template",
      "core",
      "commands",
      "SOUL.md",
      "IDENTITY.md",
      "settings",
      "date",
      "tasks",
      "tool sylo",
    ]);
    const tool = measured.parts.at(-1);
    expect(tool?.chars).toBe(JSON.stringify({ type: "function", function: SYLO_TOOL }).length);
    expect(measured.tokens).toBe(measured.parts.reduce((total, part) => total + part.tokens, 0));
  });

  // A reaction turn's prompt is the conversation's own: its nudge goes in place of the wrap-up note it never gets, and the call that carries it is measured.
  test("measures a reaction turn's nudge, at its longest, within the limit", () => {
    const [, , reacted] = measureLargestCalls(MAC_INDEX, TOOLS, "conversation", WITH_A_MAC);
    const reactionNudge = Math.max(...[true, false].map((handsOn) => estimateTokens(`\n\n${reactionNudgeNote("a".repeat(4000), handsOn)}`)));
    expect(reactionNudge).toBeGreaterThan(0);
    expect(reacted?.parts.find((part) => part.name === "nudge note")?.tokens).toBe(reactionNudge);
    expect(reacted?.tokens ?? 0).toBeLessThanOrEqual(PREFIX_LIMIT);
  });

  // What a reaction turn reads besides the prefix: its first message, at its longest. Small beside a turn's history, and bounded.
  test("keeps a reaction turn's first message, and the one it hands on, small however long the messages reacted to", () => {
    const longest = Array.from({ length: 40 }, () => ({ emoji: "👨‍👩‍👧‍👦👨‍👩‍👧‍👦", text: "9".repeat(5000) }));
    // Five reactions told at most, each a 16-point emoji and 120 digits, which weigh a token apiece: under 1200 with the note's own words.
    const handsOn = true;
    expect(estimateTokens(reactionNote(reactionSaid(longest), handsOn))).toBeLessThanOrEqual(1200);
    expect(estimateTokens(reactionNote(reactionSaid(longest), !handsOn))).toBeLessThanOrEqual(1200);
    expect(estimateTokens(handOnNote(reactionSaid(longest)))).toBeLessThanOrEqual(1200);
    expect(estimateTokens(reactionNote(reactionSaid(longest.slice(0, 5)), handsOn))).toBe(estimateTokens(reactionNote(reactionSaid(longest), handsOn)));
  });

  test("uses a real time zone and a Wednesday in September as the longest", () => {
    expect(() => new Intl.DateTimeFormat("en-US", { timeZone: LONGEST_ZONE })).not.toThrow();
    expect(new Date(LONGEST_DAY).getUTCDay()).toBe(3);
    expect(new Date(LONGEST_DAY).getUTCMonth()).toBe(8);
  });
});

describe("the loop's own words", () => {
  // The prompt holds to the rail at its largest (staging's catalogue, with the sandbox), with its own wrap-up note.
  test(`keeps the prefix within ${PREFIX_LIMIT} tokens in every place`, () => {
    const places = [
      ["conversation", STAGING_INDEX],
      ["task", STAGING_INDEX],
      ["browser", BROWSER_INDEX],
    ] as const;
    for (const [place, index] of places) {
      const input = largestInput(index, place, WITH_A_MAC.largest);
      const task = place === "conversation" ? {} : { task: { title: "9".repeat(200), brief: "9".repeat(4000) } };
      expect(measurePrefix(input, TOOLS, { wrapUp: true, nudge: "", ...task }).tokens, place).toBeLessThanOrEqual(PREFIX_LIMIT);
    }
  });
});

describe("the skill pack takes nothing from the prefix", () => {
  // Skills arrive as a command result and a line after the message, never in the prefix: lab's conversation, at its largest, stays at or under what it was (8,775, 8,800 with the two honesty lines, 8,815 with the date line, 8,840 with the two reply lines, 8,855 with the deadline line's how soon, 8,870 with the name line, and 8,900 with the custom connectors' line).
  test(`keeps the lab conversation within ${PREFIX_LIMIT - 25} tokens`, () => {
    const input = largestInput(STAGING_INDEX, "conversation", WITH_A_MAC.largest);
    expect(measurePrefix(input, TOOLS, { wrapUp: true, nudge: "" }).tokens).toBeLessThanOrEqual(PREFIX_LIMIT - 25);
  });

  test("names no skill in any lab prefix: the guides are found by the line after the message, or by a search", () => {
    {
      const texts = [CORE_TEXT, COMMANDS_TEXT, CONVERSATION_TEXT].join("\n");
      for (const id of [
        "act-on-a-website",
        "research-and-compare",
        "plan-my-day",
        "keep-watch",
        "scheduling",
        "task-management",
        "weekly-review",
        "meeting-follow-up",
        "action-items",
        "prep-a-meeting",
        "shopping",
        "groceries",
        "restaurant-booking",
        "flight-booking",
        "hotel-booking",
        "trip-planning",
        "flight-tracking",
      ]) {
        expect(texts, id).not.toContain(id);
      }
    }
  });
});

describe("standing instructions at their fullest", () => {
  test("a full instruction section keeps to its 400 tokens and the brief with it to its slot, so the lab prefix, which counts the slot at its cap, holds", () => {
    const full = fullInstructions();
    const cap = HOME_FILES.find((each) => each.key === "user")?.maxTokens ?? 0;
    expect(full.instructions).toBeLessThanOrEqual(MAX_INSTRUCTION_TOKENS);
    expect(full.instructions).toBeGreaterThan(300);
    expect(full.brief).toBeLessThanOrEqual(cap);
  });
});

describe("the list of made skills after a message", () => {
  test("stays within its own cap at every size, with rewrites waiting or not: the cap is what bounds it, however many skills there are", () => {
    for (const count of [0, 1, 5, MADE_SKILLS_MOST, 30, 200]) {
      for (const waiting of [0, 1, 3]) {
        expect(measureMadeSkills(count, waiting), `${count} skills, ${waiting} waiting`).toBeLessThanOrEqual(MADE_SKILLS_MAX_TOKENS);
      }
    }
    // The largest list is close to the cap, so the cap is the measure that matters and not a figure with room to spare.
    expect(measureMadeSkills(30, 3)).toBeGreaterThan(MADE_SKILLS_MAX_TOKENS / 2);
    expect(measureMadeSkills(0, 0)).toBe(0);
  });
});
