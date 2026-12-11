import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { keptHeader } from "@sylo/cli/output";
import { CONTENT_LINE } from "@sylo/protocol/box/observation";
import { describe, expect, test } from "vitest";
import { outcomeMessages } from "./agent-run.ts";
import { cutOf } from "./browser-context.ts";
import {
  FIT,
  fitContext,
  heldChars,
  KEPT_STEPS,
  MANUALS_KEPT_CHARS,
  messageTokens,
  OLD_RESULT_CHARS,
  OLD_RESULT_LINE,
  OUTCOME_ID,
  RESULTS_CUT_BACK_CHARS,
  RESULTS_KEPT_CHARS,
  RoomFit,
  RUN_KEEP_CHARS,
  SAVED_RESULT_CHARS,
  seriesFit,
} from "./context-fit.ts";
import { textOf, usage } from "./testing.ts";
import { REPLY_TOKENS } from "./work-history.ts";

function person(text: string): UserMessage {
  return { role: "user", content: text, timestamp: 1 };
}

function call(id: string, command = "sylo web search --query x"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "sylo", arguments: { command } }],
    api: "t",
    provider: "t",
    model: "t",
    usage: usage(),
    stopReason: "toolUse",
    timestamp: 1,
  };
}

function result(id: string, text: string, details?: ToolResultMessage["details"]): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "sylo",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 1,
    ...(details === undefined ? {} : { details }),
  };
}

/** `count` steps, each one command whose result is `size` characters long and starts with its own number. */
function steps(count: number, size = 25_000): AgentMessage[] {
  return Array.from({ length: count }, (_, at) => [call(`c${at}`), result(`c${at}`, `result ${at} ${"x".repeat(size)}`)]).flat();
}

function results(messages: readonly AgentMessage[]): string[] {
  return messages.flatMap((message) => (message.role === "toolResult" ? [textOf(message)] : []));
}

describe("fitContext", () => {
  test("reads every result whole while they come to no more than the budget: a job that reads as it goes keeps what it read", () => {
    const input = [person("Find me a sofa."), ...steps(20, 5_000)];
    expect(fitContext(input)).toEqual(input);
  });

  test("past the budget, cuts the older command results to their start and says so, and reads the newest whole, the last steps whatever they come to", () => {
    const size = 25_000;
    const texts = results(fitContext([person("Find me a sofa."), ...steps(8, size)]));
    expect(texts).toHaveLength(8);
    const whole = Math.max(KEPT_STEPS, Math.floor(RESULTS_KEPT_CHARS / `result 0 ${"x".repeat(size)}`.length));
    expect(whole).toBeLessThan(8);
    for (const [at, text] of texts.entries()) {
      if (at < 8 - whole) {
        expect(text).toBe(`${`result ${at} ${"x".repeat(size)}`.slice(0, OLD_RESULT_CHARS)}\n${OLD_RESULT_LINE}`);
      } else {
        expect(text).toBe(`result ${at} ${"x".repeat(size)}`);
      }
    }
    // The last steps stay whole however large they are.
    const huge = results(fitContext([person("go"), ...steps(5, RESULTS_KEPT_CHARS)]));
    expect(huge.slice(-KEPT_STEPS).every((text) => text.length > RESULTS_KEPT_CHARS)).toBe(true);
    expect(huge[0]?.endsWith(OLD_RESULT_LINE)).toBe(true);
  });

  test("never touches what the person wrote, what the run wrote, or the system prompt", () => {
    const long = "y".repeat(10_000);
    const input: AgentMessage[] = [{ role: "system", content: long, timestamp: 1 }, person(long), ...steps(6), person(`and also ${long}`)];
    const fit = fitContext(input);
    expect(fit.filter((message) => message.role === "user" || message.role === "system")).toEqual(
      input.filter((message) => message.role === "user" || message.role === "system"),
    );
    expect(fit.filter((message) => message.role === "assistant")).toEqual(input.filter((message) => message.role === "assistant"));
  });

  test("cutting again changes nothing, and a result already short is left as it is", () => {
    const once = fitContext([person("go"), ...steps(7), call("s", "sylo time now"), result("s", "Wednesday")]);
    expect(fitContext(once)).toEqual(once);
    expect(results(fitContext([person("go"), ...steps(1, 100)]))).toEqual([`result 0 ${"x".repeat(100)}`]);
    const early = fitContext([person("go"), call("a"), result("a", "Short."), ...steps(5)]);
    expect(results(early)[0]).toBe("Short.");
  });

  test("a card's outcome is read as it was given, however long ago", () => {
    const outcome = outcomeMessages({ seq: 7, text: `Approved: ${"the sofa, ".repeat(100)}`, at: 5 });
    const fit = fitContext([person("Buy it."), ...outcome, ...steps(9)]);
    expect(fit[1]).toEqual(outcome[0]);
    expect(fit[2]).toEqual(outcome[1]);
    expect(outcome[1].toolCallId.startsWith(OUTCOME_ID)).toBe(true);
  });

  test("the manuals most lately read stay whole, up to a size, and older ones are cut", () => {
    const manual = (id: string): AgentMessage[] => [call(id, `sylo help note add`), result(id, `Usage: ${"flag ".repeat(300)}`, { manual: true })];
    const size = `Usage: ${"flag ".repeat(300)}`.length;
    const count = Math.floor(MANUALS_KEPT_CHARS / size) + 2;
    const fit = fitContext([person("go"), ...Array.from({ length: count }, (_, at) => manual(`m${at}`)).flat(), ...steps(5)]);
    const manuals = fit.filter((message) => message.role === "toolResult" && message.toolCallId.startsWith("m"));
    expect(manuals.map(textOf).filter((text) => text.endsWith(OLD_RESULT_LINE)).length).toBeGreaterThan(0);
    expect(textOf(manuals.at(-1) as AgentMessage)).not.toContain(OLD_RESULT_LINE);
    expect(textOf(manuals[0] as AgentMessage)).toContain(OLD_RESULT_LINE);
  });

  test("a result that holds a page is cut like the others once it is not among the latest pages, to its head alone", () => {
    const page = (at: number): string =>
      ["Clicked.", `Page: "P${at}"`, "URL: https://example.com/", "Tabs:", "  t1", CONTENT_LINE, "  e1 button".repeat(2_000)].join("\n");
    const input = [person("go"), ...Array.from({ length: 6 }, (_, at) => [call(`p${at}`), result(`p${at}`, page(at))]).flat()];
    const texts = results(fitContext(input));
    expect(texts[0]).not.toContain("e1 button");
    expect(texts[0]).toContain('Page: "P0"');
    expect(texts.at(-1)).toContain("e1 button");
  });

  test("keeps the details of a result it cuts, and drops a picture from it", () => {
    const cut = fitContext([
      person("go"),
      call("a"),
      {
        ...result("a", "z".repeat(2_000), { action: "web search", acted: true }),
        content: [
          { type: "text", text: "z".repeat(2_000) },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
      },
      ...steps(4, 60_000),
    ]);
    const first = cut.find((message): message is ToolResultMessage => message.role === "toolResult");
    expect(first?.details).toEqual({ action: "web search", acted: true });
    expect(first?.content).toHaveLength(1);
  });
  test("past the budget the cut goes back to about half of it, so the start of what a call reads moves rarely and the provider's cache holds between", () => {
    const all = [person("Find me a sofa."), ...steps(40, 8_000)];
    /** The characters of a call that come after the first message that differs from the call before's: what a provider's cache cannot reuse. */
    const missed = (previous: readonly AgentMessage[], after: readonly AgentMessage[]): number => {
      let same = 0;
      while (same < previous.length && same < after.length && JSON.stringify(previous[same]) === JSON.stringify(after[same])) {
        same += 1;
      }
      return after.slice(same).reduce((total, message) => total + (message.role === "toolResult" ? textOf(message).length : 200), 0);
    };
    const misses: number[] = [];
    let before: AgentMessage[] = [];
    for (let step = 1; step <= 40; step += 1) {
      const after = fitContext(all.slice(0, 1 + 2 * step));
      misses.push(missed(before, after));
      before = after;
    }
    // Up to the budget a call adds its own step only. After it, a call cuts back about once in 60,000 characters of new results and adds its step in
    // between: before this, every call past the budget missed the whole ~116,000.
    const past = misses.slice(15);
    expect(Math.max(...misses.slice(0, 14))).toBeLessThan(9_000);
    expect(past.filter((each) => each > 9_000).length).toBeLessThanOrEqual(Math.ceil(past.length / 6));
    expect(past.reduce((total, each) => total + each, 0) / past.length).toBeLessThan(RESULTS_KEPT_CHARS / 4);
    const cutTo = fitContext(all).filter((message) => message.role === "toolResult" && textOf(message).endsWith(OLD_RESULT_LINE)).length;
    expect(cutTo).toBeGreaterThan(0);
    // Right after a cut the results held are about the cut-back size, not the budget.
    const held = (messages: readonly AgentMessage[]): number =>
      results(messages)
        .filter((text) => !text.endsWith(OLD_RESULT_LINE))
        .reduce((total, text) => total + text.length, 0);
    const sizes = Array.from({ length: 40 }, (_, step) => held(fitContext(all.slice(0, 1 + 2 * (step + 1)))));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(RESULTS_KEPT_CHARS + 8_100);
    expect(Math.min(...sizes.slice(15))).toBeLessThanOrEqual(RESULTS_CUT_BACK_CHARS + 8_100);
  });

  test("a run carried on from a checkpoint that kept the cut results is cut at the same place as one that held them all", () => {
    const all = [person("Find me a sofa."), ...steps(40, 8_000)];
    for (let kept = 10; kept <= 36; kept += 1) {
      const saved = fitContext(all.slice(0, 1 + 2 * kept));
      const carried = fitContext([...saved, ...all.slice(1 + 2 * kept)]);
      expect(carried).toEqual(fitContext(all));
    }
    // Results of every size, the short ones that cutting would not shorten among them.
    const mixed = [
      person("go"),
      ...Array.from({ length: 60 }, (_, at) => [call(`c${at}`), result(`c${at}`, `result ${at} ${"x".repeat((at * 7_919) % 30_000)}`)]).flat(),
    ];
    for (let kept = 5; kept <= 55; kept += 1) {
      expect(fitContext([...fitContext(mixed.slice(0, 1 + 2 * kept)), ...mixed.slice(1 + 2 * kept)])).toEqual(fitContext(mixed));
    }
  });
});

describe("a result that was kept whole, and the limits of a mode that keeps them", () => {
  test("is cut to its start and the way to its rest, in place of 'run it again'", () => {
    const header = keptHeader("wabcdefghi", 25_000);
    const text = (at: number): string => `${header}\nresult ${at} ${"x".repeat(25_000)}`;
    const input = [person("go"), ...Array.from({ length: 8 }, (_, at) => [call(`c${at}`), result(`c${at}`, text(at))]).flat()];
    const texts = results(fitContext(input));
    const cut = texts[0] ?? "";
    expect(cut).toBe(
      `${text(0).slice(0, OLD_RESULT_CHARS)}\n(The rest is kept: sylo task read --id work/wabcdefghi --offset ${OLD_RESULT_CHARS - header.length - 1}.)`,
    );
    expect(cut).not.toContain(OLD_RESULT_LINE);
    expect(texts.at(-1)).toBe(text(7));
    // the offset is where the file goes on: the file's text starts after the header line
    expect(`result 0 ${"x".repeat(25_000)}`.slice(0, OLD_RESULT_CHARS - header.length - 1)).toBe(cut.split("\n")[1]);
  });

  test("cutting a kept result again changes nothing, and a result cut by an older run still reads as cut", () => {
    const header = keptHeader("wabcdefghi", 25_000);
    const input = [
      person("go"),
      ...Array.from({ length: 8 }, (_, at) => [call(`c${at}`), result(`c${at}`, `${header}\nresult ${at} ${"x".repeat(25_000)}`)]).flat(),
    ];
    const once = fitContext(input);
    expect(fitContext(once)).toEqual(once);
    const old = [person("go"), call("a"), result("a", `${"y".repeat(OLD_RESULT_CHARS)}\n${OLD_RESULT_LINE}`), ...steps(2, 100)];
    expect(fitContext(old)).toEqual(old);
  });

  test("every mode reads the default limits (120,000 characters kept, cut back to 60,000); only a series' fit moves them, and cuts once at its mark", () => {
    expect(RESULTS_KEPT_CHARS).toBe(120_000);
    expect(RESULTS_CUT_BACK_CHARS).toBe(60_000);
    expect(FIT).toEqual({ kept: 120_000, cutBack: 60_000 });
    const input = [person("go"), ...steps(12, 9_000)];
    // by default nothing is cut: twelve results of 9,000 are under 120,000
    expect(results(fitContext(input)).filter((text) => text.endsWith(OLD_RESULT_LINE))).toHaveLength(0);
    // a series that compacts at 20,000 tokens keeps 56,000 characters: the seventh result passes it and the cut goes back to the last three steps (27,000, over the 14,000 cut-back), and the eleventh passes it again, so eight are cut
    const texts = results(fitContext(input, seriesFit(20_000)));
    expect(texts.filter((text) => text.endsWith(OLD_RESULT_LINE))).toHaveLength(8);
    expect(texts.slice(-KEPT_STEPS).every((text) => !text.endsWith(OLD_RESULT_LINE))).toBe(true);
    // at Sylo's own mark the same twelve results are far under what is kept: nothing is cut
    expect(fitContext(input, seriesFit(128_000))).toEqual(input);
  });
});

describe("seriesFit", () => {
  test("the limits of a series come from its compaction mark alone, at four characters to a token", () => {
    expect(seriesFit(128_000)).toEqual({
      kept: 358_400,
      cutBack: 89_600,
      heavyWhole: 358_400,
      heavyTrimmedTo: 89_600,
      compactAtChars: 716_800,
      keepChars: 89_600,
    });
    // a person's own cloud key (20,000 tokens) and a mark of 16,384
    expect(seriesFit(20_000)).toEqual({
      kept: 56_000,
      cutBack: 14_000,
      heavyWhole: 56_000,
      heavyTrimmedTo: 14_000,
      compactAtChars: 112_000,
      keepChars: RUN_KEEP_CHARS,
    });
    expect(seriesFit(16_384)).toMatchObject({ kept: 45_875, cutBack: 11_468, compactAtChars: 91_750, keepChars: RUN_KEEP_CHARS });
  });

  test("never above Sylo's own mark, and never past what a checkpoint saves", () => {
    expect(seriesFit(10_000_000)).toEqual(seriesFit(128_000));
    expect(seriesFit(Number.NaN)).toEqual(seriesFit(128_000));
    expect(seriesFit()).toEqual(seriesFit(128_000));
    expect(seriesFit(128_000).kept).toBeLessThanOrEqual(SAVED_RESULT_CHARS * 0.9);
    expect(seriesFit(500_000).kept).toBeLessThanOrEqual(SAVED_RESULT_CHARS * 0.9);
  });

  test("a summary leaves at most half of where the next waits, so a small room is not summarised every step", () => {
    for (const mark of [128_000, 20_000, 16_384, 8_192, 4_096, 1_000]) {
      const fit = seriesFit(mark);
      expect(fit.keepChars).toBeLessThanOrEqual(fit.compactAtChars / 2);
    }
    expect(seriesFit(8_192)).toMatchObject({ kept: 22_937, compactAtChars: 45_874, keepChars: 22_937 });
    expect(seriesFit(4_096)).toMatchObject({ kept: 11_468, compactAtChars: 22_936, keepChars: 11_468 });
  });

  test("results and pages together, and pictures beside them, stay under one and a half marks (the room of a local model is twice its mark)", () => {
    for (const mark of [128_000, 20_000, 16_384, 4_096]) {
      const fit = seriesFit(mark);
      expect((fit.kept + fit.heavyWhole) / 4).toBeLessThanOrEqual(1.5 * mark);
    }
  });

  test("a result's head, which a cut leaves, weighs nothing against the limits and a save's budget; a whole one weighs its characters", () => {
    const head = cutOf(result("h", "y".repeat(5_000)));
    expect(heldChars(head)).toBe(0);
    // Only a cut that `cutOf` made says it is one: a result whose text ends as a head does is held whole.
    expect(heldChars(result("f", `${"y".repeat(5_000)}\n${OLD_RESULT_LINE}`))).toBe(5_000 + 1 + OLD_RESULT_LINE.length);
    expect(heldChars(result("s", "short"))).toBe(0);
    expect(heldChars(result("w", "z".repeat(5_000)))).toBe(5_000);
  });

  test("the default fit is unchanged and carries no page numbers", () => {
    expect(FIT).toEqual({ kept: 120_000, cutBack: 60_000 });
    expect(Object.keys(FIT)).not.toContain("heavyWhole");
  });
});

describe("a call within a small room (a model on the person's computer)", () => {
  const korean = (n: number): string => `Page ${n}: ${"서울 호텔 가격과 후기 ".repeat(250)}`;
  const run = (count: number): AgentMessage[] => [
    person("compare the hotels"),
    ...Array.from({ length: count }, (_, at) => [call(`c${at}`, `sylo web read --url https://example.com/${at}`), result(`c${at}`, korean(at))]).flat(),
  ];
  const sent = (messages: readonly AgentMessage[]): number => messages.reduce((sum, message) => sum + messageTokens(message), 0);
  /** A prompt of about `tokens` estimated tokens, as pi puts it first. */
  const prompt = (tokens: number): AgentMessage =>
    ({ role: "system", content: "p".repeat(Math.floor(tokens / 0.35)), timestamp: 1 }) as unknown as AgentMessage;
  /** What the catalogue says of a call: a read, unless it sends or books. */
  const reads = (args: unknown): boolean => !/ (send|book) /u.test(String((args as { readonly command?: unknown }).command));
  const room = 32_768;
  const budget = room - REPLY_TOKENS;

  test("is left as it is while it fits", () => {
    const messages = run(2);
    expect(sent(messages)).toBeLessThan(budget);
    expect(new RoomFit(room, { reads }).fit(messages, messages)).toEqual(messages);
  });

  test("stops as soon as the call fits: once the older result is cut the newest is read whole", () => {
    const page = (name: string): string => `${name} ${"rooms, prices and reviews ".repeat(230)}`;
    const messages = [
      prompt(12_400),
      person("compare two hotels"),
      call("c1", "sylo web read --url https://a.example.com"),
      result("c1", page("Hotel A")),
      call("c2", "sylo web read --url https://b.example.com"),
      result("c2", page("Hotel B")),
    ];
    expect(sent(messages)).toBeGreaterThan(budget);
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    expect(sent(fitted)).toBeLessThanOrEqual(budget);
    expect(textOf(fitted[3] as never)).not.toBe(textOf(messages[3] as never));
    expect(fitted[5]).toBe(messages[5]);
  });

  test("cuts the newest step only when the call does not fit without it, and then only as far as it needs, never to the line", () => {
    const messages = [
      prompt(15_200),
      person("read the page"),
      call("c1", "sylo web read --url https://a.example.com"),
      result("c1", `Page ${"words ".repeat(1_600)}`),
    ];
    expect(sent(messages)).toBeGreaterThan(budget);
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    const newest = textOf(fitted[3] as never);
    expect(sent(fitted)).toBeLessThanOrEqual(budget);
    expect(newest).not.toBe(OLD_RESULT_LINE);
    expect(newest.startsWith("Page words words")).toBe(true);
    // As far as it needs: what is left of it is most of the room the call had for it.
    expect(sent(fitted)).toBeGreaterThan(budget - 200);
  });

  test("never puts a line longer than a result in its place", () => {
    const messages = [prompt(15_900), person("check both"), call("c1", "sylo calendar list"), result("c1", "Today: dentist at 3pm."), ...run(1).slice(1)];
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    expect(textOf(fitted[3] as never)).toBe("Today: dentist at 3pm.");
  });

  test("never cuts what a send or a booking answered, older or newest: the model is never told to run it again", () => {
    const sentLine = "Sent to Ana: 'See you Friday at 7.'";
    const messages = [
      prompt(15_500),
      person("reply to Ana that Friday works"),
      call("c1", "sylo mail send --to ana --text 'See you Friday at 7.'"),
      result("c1", sentLine),
      call("c2", `sylo mail read --id 1`),
      result("c2", `Inbox ${"a message from Ana about Friday ".repeat(120)}`),
      call("c3", "sylo hotel book --id 7"),
      result("c3", `Booked: ${"Casa do Rio, two nights, ref LX-48213. ".repeat(20)}`),
    ];
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    expect(textOf(fitted[3] as never)).toBe(sentLine);
    expect(fitted[7]).toBe(messages[7]);
    // The read between them is what is cut.
    expect(textOf(fitted[5] as never)).not.toBe(textOf(messages[5] as never));
  });

  test("spares the help pages a run read last, as fitContext does", () => {
    const manual = result("m1", `Usage: ${"flag ".repeat(2_000)}`, { manual: true });
    const messages = [prompt(11_000), person("send it"), call("m1", "sylo help mail send"), manual, ...run(2).slice(1)];
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    expect(sent(fitted)).toBeLessThanOrEqual(budget);
    expect(fitted[3]).toBe(manual);
  });

  for (const small of [8_192, 16_384]) {
    test(`a room of ${small}, too small for a reply, has nothing cut: no cut can make it fit`, () => {
      const messages = [
        prompt(2_800),
        person("what's on my calendar?"),
        call("c1", "sylo calendar list"),
        result("c1", `Today: dentist at 3pm. ${"Tomorrow: nothing. ".repeat(5)}`),
      ];
      expect(new RoomFit(small, { reads }).fit(messages, messages)).toEqual(messages);
    });
  }

  test("a result cut for one call stays cut for the next, which reads the same start", () => {
    const fit = new RoomFit(room, { reads });
    const first = run(12);
    const before = fit.fit(first, first);
    const next = [...first, call("c12", "sylo web read --url https://example.com/12"), result("c12", "short")];
    const after = fit.fit(next, next);
    expect(JSON.stringify(after.slice(0, 6))).toBe(JSON.stringify(before.slice(0, 6)));
  });

  test("never cuts a card's outcome", () => {
    const [made, outcome] = outcomeMessages({ seq: 1, at: 1, text: korean(0).repeat(4) });
    const messages = [person("go on"), made, outcome, ...run(12).slice(1)] as AgentMessage[];
    const fitted = new RoomFit(room, { reads }).fit(messages, messages);
    expect(fitted[2]).toBe(messages[2]);
  });
});
