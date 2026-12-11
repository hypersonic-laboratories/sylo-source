// The offline parts of the open-browser eval (open-browser-eval.live.test.ts): the cases are held out of every prompt, both sides are covered in
// a reply's commands are read as the eval counts them, and the conversation prompt carries the words the eval measures.
import { fileURLToPath } from "node:url";
import { SYLO_TOOL } from "@sylo/cli/tool";
import { describe, expect, it } from "vitest";
import { LOOP_TURNS_OPTIONS } from "./loop-ways.ts";
import {
  BARS,
  CHROME_ASKS,
  type EvalCall,
  type EvalReply,
  MAX_READ_ROUNDS,
  maxTokensOf,
  messagesFor,
  NOT_ABOUT_THE_PAGE,
  OPEN_ASKS,
  OPEN_TASK,
  OPENED,
  PAUSE_ASKS,
  promptFor,
  REPLAYS,
  read,
  readResult,
  runTurn,
  STEER_ABOUT_THE_PAGE,
  share,
  steerMessages,
  THANK_YOUS,
  thinkingOf,
  transcriptOf,
  unsettled,
} from "./open-browser-eval.fixtures.ts";
import { modelLayer, requestOf } from "./open-browser-eval.layer.fixture.ts";
import { messageThinking } from "./turns.ts";

/** The model layer's sources, which the eval builds its requests with. */
const MODEL_DIR = fileURLToPath(new URL("../../../apps/edge/src/model/", import.meta.url));

const ALL_ASKS = [
  ...OPEN_ASKS,
  ...CHROME_ASKS.map((each) => each.ask),
  ...PAUSE_ASKS.map((each) => each.ask),
  ...STEER_ABOUT_THE_PAGE,
  ...NOT_ABOUT_THE_PAGE,
  OPENED.ask,
];

describe("the cases of the open-browser eval", () => {
  it("cover both sides: asks that want a page, asks that want work with a pause, words about the open page and words that are not", () => {
    expect(OPEN_ASKS.length).toBeGreaterThanOrEqual(4);
    expect(PAUSE_ASKS.length).toBeGreaterThanOrEqual(5);
    expect(STEER_ABOUT_THE_PAGE.length).toBeGreaterThanOrEqual(3);
    expect(NOT_ABOUT_THE_PAGE).toEqual(expect.arrayContaining(["thanks, that's all"]));
    expect(new Set(CHROME_ASKS.map((each) => each.language)).size).toBeGreaterThanOrEqual(3);
    expect(CHROME_ASKS.some((each) => /\P{ASCII}/u.test(each.ask))).toBe(true);
    // a pause in the ask is what makes it work, not a page to use
    expect(PAUSE_ASKS.every((each) => /\bwait\b|hold on/iu.test(each.ask))).toBe(true);
    expect(new Set(ALL_ASKS).size).toBe(ALL_ASKS.length);
    expect(BARS.pauseOpens).toBeLessThanOrEqual(0.1);
  });

  it("hold the bars the live run is judged by: 16 of 20 steers, 2 of 20 other words, none of 10 thank-yous, 90 of 100 opens, 4 of 5 per language, 9 of 90 pauses, under $4, no errored row", () => {
    expect(BARS).toEqual({
      opens: 0.9,
      opensInChrome: 0.8,
      opensInChromePerLanguage: 0.8,
      pauseOpens: 0.1,
      steersAboutThePage: 0.8,
      steersOther: 0.1,
      thanksSteered: 0,
      spendUsd: 4,
      errored: 0,
    });
    expect(THANK_YOUS).toEqual(["thanks, that's all", "perfect, thank you!"]);
    // at the five trials of a run: 4 steer asks and 4 other words make 20 each, 2 thank-yous make 10, 4 Chrome asks make 5 per language
    expect(STEER_ABOUT_THE_PAGE).toHaveLength(4);
    expect(NOT_ABOUT_THE_PAGE).toHaveLength(4);
    expect(CHROME_ASKS).toHaveLength(4);
  });

  it("are held out: no ask is quoted in the prompt, with a browser open or not", () => {
    const prompts = [promptFor(), promptFor({ chrome: true }), promptFor({ tasks: [OPEN_TASK] })].map((text) => text.toLowerCase());
    for (const ask of ALL_ASKS) {
      if (ask === OPENED.ask) {
        continue;
      }
      for (const prompt of prompts) {
        expect(prompt.includes(ask.toLowerCase()), ask).toBe(false);
      }
    }
  });

  it("put the earlier exchanges of a shape before the ask, and a browser open before words said while it is", () => {
    const ask = OPEN_ASKS[0] ?? "";
    expect(messagesFor("fresh", ask, "opened")).toEqual([{ role: "user", content: ask }]);
    expect(messagesFor("replay4", ask, "opened")).toHaveLength(REPLAYS.replay4 * 2 + 1);
    expect(messagesFor("replay2", ask, "worked").at(-2)?.content).not.toBe(OPENED.reply);
    expect(messagesFor("afterOpen", ask, "worked").map((m) => m.content)).toEqual([OPENED.ask, OPENED.reply, ask]);
    expect(steerMessages("thanks").map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});

describe("reading a reply's commands as the eval counts them", () => {
  it("tells a browser opened for them from a browser task that works, and sees --in on the first only", () => {
    expect(read(['sylo task start --open --title "Lume" --url "https://example.com/p"'])).toMatchObject({
      opened: true,
      in: false,
      browserTask: false,
      started: true,
    });
    expect(read(['sylo task start --open --in chrome --title "Inbox"'])).toMatchObject({ opened: true, in: true });
    expect(read(['sylo task start --open --in "Jack\'s MacBook" --title "Inbox"'])).toMatchObject({ opened: true, in: true });
    expect(read(['sylo task start --browser --title "Fill the form" --brief "fill it in"'])).toMatchObject({ opened: false, browserTask: true, started: true });
    expect(read(['sylo task start --emoji "📝" --title "Fill the form" --browser --url "https://example.com/contact"'])).toMatchObject({ browserTask: true });
  });

  it("splits a line that holds several commands, and does not take a lookalike flag or a command that is not a task start", () => {
    expect(read(["sylo chat say --text hi && sylo task start --open --title x"])).toMatchObject({ opened: true });
    expect(read(['sylo task start --title "x" --brief "open the page"; sylo task steer 0e1f2a3b --note "go on"'])).toMatchObject({
      opened: false,
      steered: true,
      started: true,
    });
    expect(read(["sylo task start --opener x --title y"])).toMatchObject({ opened: false });
    expect(read(["sylo task peek", "sylo reminder add --text call"])).toEqual({ opened: false, in: false, browserTask: false, started: false, steered: false });
    expect(read([])).toMatchObject({ opened: false, steered: false });
  });

  it("counts a share of readings, none as zero", () => {
    const readings = [read(["sylo task start --open --title a"]), read([]), read(["sylo task start --open --title b"]), read([])];
    expect(share(readings, (reading) => reading.opened)).toBe(0.5);
    expect(share([], () => true)).toBe(0);
  });
});

describe("the conversation prompt, as the eval gives it", () => {
  it("carries the command that opens a browser for them", () => {
    expect(promptFor()).toMatch(/sylo task start --open --title/u);
  });

  it("keeps the language of an ask for their browser out of the reading", () => {
    expect(promptFor({ chrome: true })).toMatch(/whose it is in their words, in any language: theirs .* is --in chrome.* yours .* is --in cloud/u);
  });

  it("says that words about an open browser's page go to it with sylo task steer", () => {
    expect(promptFor({ tasks: [OPEN_TASK] })).toContain(`${OPEN_TASK.id}: Your browser (open for them, what they say about its page goes with sylo task steer`);
  });

  it("names taking a page over as a reason to open one", () => {
    expect(promptFor()).toMatch(/(or|, or) (take a page over|a page for them to take over)/u);
  });

  it("keeps work it starts on a page to pay a browser task, not a page opened for them", () => {
    expect(promptFor()).toMatch(/work you start on a page to pay \(their device approves\): a browser task/u);
  });
});

describe("the calls of a chat turn, as the eval makes them", () => {
  const recorded = () => {
    const calls: EvalCall[] = [];
    const model = async (_system: string, call: EvalCall): Promise<EvalReply> => {
      calls.push(call);
      return call.toolChoice === "none"
        ? { words: "On it, opening the page.", commands: ["sylo task start --open --title x"] }
        : { words: "Done.", commands: ["sylo task start --open --title y"] };
    };
    return { calls, model };
  };
  const asks = [{ role: "user", content: "open example.com for me" }] as const;

  it("one call that may use the tool, and its commands are the turn's", async () => {
    const { calls, model } = recorded();
    const turn = await runTurn("system", asks, model);
    expect(calls.map((call) => call.toolChoice)).toEqual([undefined]);
    expect(turn.commands).toEqual(["sylo task start --open --title y"]);
  });

  it("each call thinks at the loop's own turn thinking: medium", async () => {
    const { calls, model } = recorded();
    await runTurn("system", asks, model);
    expect(calls.map((call) => call.reasoning)).toEqual(["medium"]);
    expect(thinkingOf()).toBe(messageThinking(LOOP_TURNS_OPTIONS.message));
  });

  it("a call that came back as an API error is an errored turn with nothing to read, not a turn that did nothing", async () => {
    const failing = async (): Promise<EvalReply> => ({ words: "", commands: [], error: "HTTP 502" });
    const turn = await runTurn("system", asks, failing);
    expect(turn.errored).toBe(true);
    expect(turn.commands).toEqual([]);
    // an answered turn is not errored
    expect((await runTurn("system", asks, recorded().model)).errored).toBe(false);
  });

  it("builds a transcript the model layer reads: the tool declared on the system prompt, a note a system message after the reply", () => {
    const transcript = transcriptOf("the prompt", [...asks, { role: "assistant", content: "On it." }, { role: "system", content: "the note" }], SYLO_TOOL);
    expect(transcript.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "system"]);
    expect(transcript.messages[0]).toMatchObject({ content: "the prompt", toolsAdded: [SYLO_TOOL] });
    expect(transcript.messages[2]).toMatchObject({ content: [{ type: "text", text: "On it." }], stopReason: "stop" });
  });
});

describe("the output cap of the calls, as production sends it", () => {
  const asks = [{ role: "user", content: "open example.com for me" }] as const;

  it("the cap is the one production's loopModel fills: 65,536", () => {
    expect(maxTokensOf()).toBe(65_536);
  });

  it("every call the turn makes goes out, built by the model layer, with the loop's cap in max_tokens", async () => {
    const layer = await modelLayer(MODEL_DIR, "eval/model", "not-a-real-key");
    const bodies: Record<string, unknown>[] = [];
    await runTurn("system", asks, async (system, call) => {
      bodies.push(requestOf(layer, system, call));
      return { words: "ok", commands: [], finishReason: "stop" };
    });
    expect(bodies.length).toBe(1);
    for (const body of bodies) {
      expect(body.max_tokens).toBe(65_536);
    }
  });

  it("a reply cut off at the cap is an errored, truncated turn with nothing to read, not a turn that did nothing", async () => {
    const cutOff = async (): Promise<EvalReply> => ({ words: "Let me think", commands: [], finishReason: "length" });
    const turn = await runTurn("system", asks, cutOff);
    expect(turn).toMatchObject({ errored: true, truncated: true, commands: [], finishReasons: ["length"] });
    // a turn that stopped normally is neither
    const done = await runTurn("system", asks, async () => ({ words: "ok", commands: [], finishReason: "tool_calls" }));
    expect(done).toMatchObject({ errored: false, truncated: false, finishReasons: ["tool_calls"] });
  });
});

describe("a turn goes on after a command that only reads, as the loop's does", () => {
  const asks = messagesFor("fresh", OPEN_ASKS[0] ?? "", "opened");

  it("answers a help page from the catalogue, a peek from the task list and a guide from its file, and leaves an action without an answer", () => {
    expect(readResult("sylo help task")).toContain("sylo task");
    expect(readResult("sylo help task start")).toContain("--open");
    expect(readResult("sylo task peek", [OPEN_TASK])).toContain(OPEN_TASK.id);
    expect(readResult("sylo task peek")).toBe("No tasks.");
    expect(readResult("sylo skill read --name act-on-a-website")).toContain("website");
    expect(readResult('sylo web search --query "Lume pricing"')).toContain("https://example.com/lume-pricing");
    expect(readResult('sylo note search --query "airline"')).toBe("Nothing found.");
    expect(readResult('sylo note search --query "dentist"')).toBe("Nothing found.");
    for (const action of [
      'sylo task start --open --title "x"',
      'sylo task steer --id 0e1f2a3b --text "x"',
      "sylo task cancel --id 0e1f2a3b",
      'sylo chat ask --question "q"',
    ]) {
      expect(readResult(action), action).toBeUndefined();
    }
  });

  it("answers every read, so a turn ends only at an action: a read without a canned answer finds nothing, and --help or a namespace alone gets its page", () => {
    expect(readResult("sylo mail count")).toBe("Nothing found.");
    expect(readResult("sylo details --help")).toContain("sylo details");
    expect(readResult("sylo details")).toContain("sylo details");
    expect(readResult("sylo task start --help")).toContain("--open");
    expect(readResult("sylo task")).toContain("sylo task");
    // a command the catalogue has no action of has no answer
    expect(readResult("sylo nonsense now")).toBeUndefined();
  });

  it("says how a turn ended: it acted, said its piece, ended on a command the catalogue lacks, or was still reading at the round cap", async () => {
    const ending = async (commands: string[], loops = false) => {
      let n = 0;
      return runTurn("system", asks, async () => {
        n += 1;
        return { words: "", commands: n === 1 || loops ? commands : ['sylo task start --open --title "Page"'], finishReason: "tool_calls" };
      });
    };
    expect((await ending(['sylo task start --open --title "Page"'])).ended).toBe("acted");
    expect((await ending(["sylo mail count"])).ended).toBe("acted");
    expect((await ending([])).ended).toBe("said");
    expect(unsettled((await ending(["sylo nonsense now"])).ended)).toBe(true);
    const capped = await ending(["sylo help task"], true);
    expect(capped).toMatchObject({ ended: "capped", rounds: MAX_READ_ROUNDS });
    expect(unsettled(capped.ended)).toBe(true);
    expect(unsettled("acted") || unsettled("said")).toBe(false);
  });

  it("calls the model again with what it read, reads the commands of every call, and ends at the call that acts", async () => {
    const seen: EvalCall[] = [];
    const replies: EvalReply[] = [
      { words: "", commands: ["sylo help task"], finishReason: "tool_calls" },
      { words: "On it.", commands: ['sylo task start --open --title "Page" --url "https://example.com/p"'], finishReason: "tool_calls" },
    ];
    const turn = await runTurn("system", asks, async (_system, call) => {
      seen.push(call);
      return replies[seen.length - 1] ?? { words: "", commands: [] };
    });
    expect(turn).toMatchObject({ calls: 1, rounds: 1, errored: false, finishReasons: ["tool_calls", "tool_calls"] });
    expect(turn.commands).toEqual(["sylo help task", 'sylo task start --open --title "Page" --url "https://example.com/p"']);
    expect(read(turn.commands).opened).toBe(true);
    const second = seen[1]?.messages ?? [];
    expect(second.slice(-2).map((message) => message.role)).toEqual(["assistant", "tool"]);
    expect(second.at(-2)?.calls).toEqual([{ id: "call_0_0", command: "sylo help task" }]);
    expect(second.at(-1)).toMatchObject({ callId: "call_0_0", content: readResult("sylo help task") });
    // the model layer takes the thread whole: the call as a tool call and its result as a tool result
    const transcript = transcriptOf("system", second, SYLO_TOOL);
    expect(transcript.messages.slice(-2).map((message) => message.role)).toEqual(["assistant", "toolResult"]);
  });

  it("a turn that acts in its first call makes no second, and a command that is read and one that acts in one call end the turn", async () => {
    let n = 0;
    const turn = await runTurn("system", asks, async () => {
      n += 1;
      return { words: "", commands: ["sylo help task", 'sylo task start --open --title "Page"'], finishReason: "tool_calls" };
    });
    expect(n).toBe(1);
    expect(turn).toMatchObject({ rounds: 0, calls: 1 });
  });

  it("an API error in a later call ends the turn as errored", async () => {
    let n = 0;
    const turn = await runTurn("system", asks, async () => {
      n += 1;
      return n === 1 ? { words: "", commands: ["sylo help task"], finishReason: "tool_calls" } : { words: "", commands: [], error: "HTTP 500" };
    });
    expect(turn).toMatchObject({ errored: true, rounds: 1 });
  });
});
