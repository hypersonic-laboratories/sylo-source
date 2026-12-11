import { type DeltaFrame, MAX_TEXT } from "@sylo/protocol/client/frames";
import { plainDashes } from "@sylo/protocol/client/plain-dashes";
import { connectCardBlock, findUiBlocks } from "@sylo/protocol/client/ui";
import { describe, expect, test, vi } from "vitest";
import {
  blockReport,
  type CommitHow,
  committedText,
  GATED_HOLD_CHARS,
  PROGRESS_HOLD_CHARS,
  ReplyWriter,
  type UiBlockReport,
  withoutInternalLinks,
  withoutMarkup,
  withoutTypedCommands,
} from "./reply.ts";
import type { SyloMessage } from "./store.ts";
import { commandKey, NOTHING_KNOWN } from "./typed-command.ts";

/** How many times a whole message was filtered for commands in one go. */
const typedReads = vi.hoisted(() => ({ count: 0 }));
vi.mock("./typed-command.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./typed-command.ts")>();
  return {
    ...real,
    filterTyped: (...args: Parameters<typeof real.filterTyped>) => {
      typedReads.count += 1;
      return real.filterTyped(...args);
    },
  };
});

function writer(dropsNonReplies?: () => boolean, said?: () => readonly string[]): { writer: ReplyWriter; deltas: DeltaFrame[]; committed: SyloMessage[] } {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  let next = 0;
  const target = {
    send: (frame: DeltaFrame) => deltas.push(frame),
    commit: async (message: SyloMessage) => {
      committed.push(message);
    },
    newMessageId: () => `m${++next}`,
  };
  return {
    writer: new ReplyWriter(target, {
      ...(dropsNonReplies === undefined ? {} : { dropsNonReplies }),
      ...(said === undefined ? {} : { said }),
    }),
    deltas,
    committed,
  };
}

describe("a reply's frames", () => {
  test("each delta streams under one message id, and the reply ends committed whole", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Hello");
    expect(reply.streaming()).toEqual({ messageId: "m1", text: "Hello" });
    await reply.append(" there ");
    await reply.end("Hello there ", true);
    expect(deltas).toEqual([
      { type: "delta", messageId: "m1", text: "Hello" },
      { type: "delta", messageId: "m1", text: " there " },
    ]);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: "Hello there" }]);
    expect(reply.streaming()).toBeUndefined();
    expect(reply.committed).toBe(1);
  });

  test("each model reply is a message of its own, and one with only whitespace or no text is none", async () => {
    const { writer: reply, committed } = writer();
    await reply.append("One moment.");
    await reply.end("", true);
    await reply.append("\n\n  ");
    await reply.end("", true);
    await reply.end("", true);
    await reply.append("\nFound it.");
    await reply.end("", true);
    expect(committed.map((message) => [message.messageId, message.text])).toEqual([
      ["m1", "One moment."],
      ["m2", "Found it."],
    ]);
  });

  test("a stopped reply ends with what was already written", async () => {
    const { writer: reply, committed } = writer();
    await reply.append("Half a");
    await reply.end("Half a sentence that never streamed", false);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: "Half a" }]);
  });

  test("a reply that streamed nothing but finished with text is written whole", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.end("All at once", true);
    expect(deltas).toEqual([{ type: "delta", messageId: "m1", text: "All at once" }]);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: "All at once" }]);
  });

  test("text longer than a frame allows continues as the next message, never splitting a surrogate pair", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append(`${"a".repeat(MAX_TEXT - 1)}😀b`);
    await reply.end("", true);
    expect(committed.map((message) => message.text.length)).toEqual([MAX_TEXT - 1, 3]);
    expect(committed[1]?.text).toBe("😀b");
    expect(deltas.every((frame) => frame.text.isWellFormed() && frame.text.length <= MAX_TEXT)).toBe(true);
  });

  describe("a message that goes on from one a full frame ended says so, with the white space at the cut", () => {
    const howWriter = () => {
      const committed: { text: string; runsOn?: string }[] = [];
      let next = 0;
      const reply = new ReplyWriter({
        send: () => undefined,
        commit: async (message: SyloMessage, how?: CommitHow) => {
          committed.push({ text: message.text, ...(how?.runsOn === undefined ? {} : { runsOn: how.runsOn }) });
        },
        newMessageId: () => `m${++next}`,
      });
      return { reply, committed };
    };

    test("a paragraph break that comes in a later chunk is kept", async () => {
      const { reply, committed } = howWriter();
      await reply.append(`${"a".repeat(MAX_TEXT)} `);
      await reply.append("\n\nNext paragraph.");
      await reply.end("", true);
      expect(committed).toEqual([{ text: "a".repeat(MAX_TEXT) }, { text: "Next paragraph.", runsOn: " \n\n" }]);
    });

    test("a cut inside a word runs on with nothing between, and a reply that ends at the cut leaves nothing to the next", async () => {
      const { reply, committed } = howWriter();
      await reply.append(`${"a".repeat(MAX_TEXT)}bc`);
      await reply.end("", true);
      await reply.append(`${"x".repeat(MAX_TEXT)} `);
      await reply.end("", true);
      await reply.append("A new reply.");
      await reply.end("", true);
      expect(committed).toEqual([{ text: "a".repeat(MAX_TEXT) }, { text: "bc", runsOn: "" }, { text: "x".repeat(MAX_TEXT) }, { text: "A new reply." }]);
    });

    test("a message that ends for any other reason says nothing of the kind", async () => {
      const { reply, committed } = howWriter();
      await reply.append("One.");
      await reply.end("", true);
      await reply.append("Two.");
      await reply.end("", true);
      expect(committed).toEqual([{ text: "One." }, { text: "Two." }]);
    });
  });

  test("a blank line, a heading or a list never starts another message: one reply is one message, wherever the deltas split it", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Found two.  \n");
    await reply.append(" \n\n");
    await reply.append("The first is at 7.\nThe second at 9.\n\n\nWant");
    await reply.append(" either?");
    await reply.end("", true);
    expect(committed.map((message) => [message.messageId, message.text])).toEqual([
      ["m1", "Found two.  \n \n\nThe first is at 7.\nThe second at 9.\n\n\nWant either?"],
    ]);
    expect(deltas.every((frame) => frame.messageId === "m1")).toBe(true);
  });

  test("a markdown file asked for raw arrives as one message, with its headings, rule, list and blank lines as written", async () => {
    const file = [
      "---",
      "name: audit",
      "---",
      "",
      "# Audit",
      "",
      "Check one item of the Hub for the person.",
      "",
      "## Which item",
      "",
      "The person's message says it.",
      "",
      "- one",
      "- two",
      "",
      "",
      "",
      "Done.",
    ].join("\n");
    const whole = `Straight dump of what the skill says:\n\n\`\`\`md\n${file}\n\`\`\`\n\nThat is all of it.`;
    for (const size of [1, 5, 37, whole.length]) {
      const { writer: reply, committed } = writer();
      for (let at = 0; at < whole.length; at += size) {
        await reply.append(whole.slice(at, at + size));
      }
      await reply.end(whole, true);
      expect(
        committed.map((message) => message.text),
        `in pieces of ${size}`,
      ).toEqual([whole]);
    }
  });

  // One reply to one ask is one stored message, whatever its markdown (rule 1957 removed the paragraph cut; this keeps it from coming back).
  test("a markdown dump with rules, headings, lists, a code block, a table and runs of blank lines commits exactly one message, byte for byte, in pieces of 1, 7, 64 and whole", async () => {
    const dump = [
      "---",
      "name: audit",
      "description: Check one item",
      "---",
      "",
      "# Audit",
      "",
      "Check one item of the Hub for the person.",
      "",
      "",
      "",
      "## Which item",
      "",
      "- the one they named",
      "- else the newest",
      "",
      "1. read it",
      "2. test it",
      "",
      "```ts",
      "const ok = true;",
      "",
      "",
      "export { ok };",
      "```",
      "",
      "| step | done |",
      "| --- | --- |",
      "| read | yes |",
      "",
      "***",
      "",
      "### Last",
      "",
      "That is all.",
      "---",
    ].join("\n");
    for (const size of [1, 7, 64, dump.length]) {
      const { writer: reply, deltas, committed } = writer();
      for (let at = 0; at < dump.length; at += size) {
        await reply.append(dump.slice(at, at + size));
      }
      await reply.end(dump, true);
      expect(
        committed.map((message) => message.text),
        `in pieces of ${size}`,
      ).toEqual([dump]);
      expect(new Set(deltas.map((frame) => frame.messageId)).size, `in pieces of ${size}`).toBe(1);
    }
  });

  test.for([1, 37, 4000, 100_000])(
    "a fenced dump longer than a frame closes its fence at a line break and opens it again in the next message, in pieces of %i",
    async (size) => {
      const lines = Array.from({ length: 700 }, (_each, index) => `line ${index}: the contents of this file, as the person asked to see them`);
      const text = `Here is the whole file:\n\n\`\`\`text\n${lines.join("\n")}\n\`\`\`\n\nThat is all of it.`;
      const { writer: reply, committed } = writer();
      for (let at = 0; at < text.length; at += size) {
        await reply.append(text.slice(at, at + size));
      }
      await reply.end(text, true);
      const texts = committed.map((message) => message.text);
      expect(texts.length).toBeGreaterThan(2);
      for (const message of texts) {
        expect(message.length).toBeLessThanOrEqual(MAX_TEXT);
        // every message's fences pair up: no message ends inside code, and none starts in the middle of it
        expect((message.match(/^```/gm) ?? []).length % 2, `fences pair up in ${message.slice(0, 40)}`).toBe(0);
      }
      expect(texts[0]?.startsWith("Here is the whole file:\n\n```text\nline 0:")).toBe(true);
      expect(texts[1]?.startsWith("```text\nline ")).toBe(true);
      expect(texts.at(-1)?.endsWith("```\n\nThat is all of it.")).toBe(true);
      // not a line lost, repeated or cut
      const shown = texts.flatMap((message) => message.split("\n").filter((line) => line.startsWith("line ")));
      expect(shown).toEqual(lines);
    },
  );

  test("a long reply is read for its commands once, at its end, and not again for each delta", async () => {
    const part = `Found a few that work.\n\n- one\n- two\n\n\`\`\`text\n${"a line of the file asked for\n".repeat(20)}\`\`\`\n\nThe rest of the reply is plain words.\n`;
    const text = part.repeat(22);
    const { writer: reply, committed } = writer();
    typedReads.count = 0;
    for (let at = 0; at < text.length; at += 3) {
      await reply.append(text.slice(at, at + 3));
    }
    await reply.end("", true);
    expect(committed).toHaveLength(1);
    // one whole reading, as the message is committed: every delta before it read only the lines it touched
    expect(typedReads.count).toBe(1);
  });

  test("a message's own blank lines, 10 paragraphs and headings, make exactly one committed message", async () => {
    const { writer: reply, committed } = writer();
    const text = Array.from({ length: 10 }, (_item, index) => `## Part ${index + 1}\n\nWords of part ${index + 1}.`).join("\n\n");
    for (let at = 0; at < text.length; at += 11) {
      await reply.append(text.slice(at, at + 11));
    }
    await reply.end(text, true);
    expect(committed.map((message) => message.text)).toEqual([text]);
    expect(reply.committed).toBe(1);
  });

  test("the sync gets what was sent, not whitespace still waiting to see if a paragraph ends", async () => {
    const { writer: reply } = writer();
    await reply.append("One.\n");
    expect(reply.streaming()).toEqual({ messageId: "m1", text: "One." });
    await reply.append("Two.");
    expect(reply.streaming()).toEqual({ messageId: "m1", text: "One.\nTwo." });
  });

  test("a surrogate pair split across deltas waits for its second half", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Hi \uD83D");
    await reply.append("\uDE00!");
    await reply.end("", true);
    expect(deltas.map((frame) => frame.text)).toEqual(["Hi ", "😀!"]);
    expect(committed[0]?.text).toBe("Hi 😀!");
  });
});

describe("markup a model writes out as text", () => {
  // DeepSeek's fullwidth bar, which its special tokens are written with.
  const Bar = "\uFF5C";
  const Dsml = `${Bar}DSML${Bar}`;

  test("is never shown, nor anything after it in the reply, even split across deltas", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Here's what I have. <");
    await reply.append(`${Dsml} calls>`);
    await reply.append(`<${Dsml} invoke name="sylo">`);
    await reply.end("", true);
    expect(deltas.map((delta) => delta.text).join("")).toBe("Here's what I have. ");
    expect(committed.map((message) => message.text)).toEqual(["Here's what I have."]);
    await reply.append("A reply < after it shows again, and so does a lone <");
    await reply.end("", true);
    expect(committed.at(-1)?.text).toBe("A reply < after it shows again, and so does a lone <");
  });

  test("is never shown with the zero-width characters a provider puts inside it, nor when they split across deltas", async () => {
    const zero = "\u200B";
    const { writer: reply, deltas, committed } = writer();
    await reply.append(`I'll open it. <${zero}`);
    await reply.append(`${Bar}DSML${Bar} calls>\n<${zero}${Bar}DSML${Bar} invoke name="sylo">`);
    await reply.end("", true);
    expect(deltas.map((delta) => delta.text).join("")).toBe("I'll open it. ");
    expect(committed.map((message) => message.text)).toEqual(["I'll open it."]);
    expect(withoutMarkup(`Found it.<${zero}${Bar}tool_calls_begin${Bar}>`)).toBe("Found it.");
    await reply.append(`Not markup <${zero}`);
    await reply.end("", true);
    expect(committed.at(-1)?.text).toBe(`Not markup <${zero}`.trim());
  });

  test("leaves a reply written whole at its end with only what came before the markup, or nothing", async () => {
    const { writer: reply, committed } = writer();
    await reply.end(`<${Dsml} calls>\n<${Dsml} invoke name="sylo">`, true);
    expect(committed).toEqual([]);
    expect(withoutMarkup(`Found it.<${Bar}tool_calls_begin${Bar}>`)).toBe("Found it.");
  });
});

describe("a reply that is no message only when it is empty", () => {
  test.for([[""], [" "], [" ", "\n", "\t"]])("%j sends no delta and commits nothing", async (pieces) => {
    const { writer: reply, deltas, committed } = writer(() => true);
    for (const piece of pieces) {
      await reply.append(piece);
      expect(reply.streaming()).toBeUndefined();
    }
    await reply.end(pieces.join(""), true);
    expect(deltas).toEqual([]);
    expect(committed).toEqual([]);
    expect(reply.committed).toBe(0);
  });

  test.for([["."], ["(no reply)"], ["\u{1F44D}"], ["Nothing", "."], ["NO_REPLY"], ["Nothing to add."], ["*", "nods", "*"]])(
    "%j is the model's reply and is delivered as written, where the writer drops non-replies as where it does not",
    async (pieces) => {
      for (const drops of [true, false]) {
        const { writer: reply, deltas, committed } = writer(() => drops);
        for (const piece of pieces) {
          await reply.append(piece);
        }
        await reply.end(pieces.join(""), true);
        expect(deltas.map((delta) => delta.text).join("")).toBe(pieces.join(""));
        expect(committed.map((message) => message.text)).toEqual([pieces.join("")]);
      }
    },
  );

  test("a reply with words streams from its first word", async () => {
    const { writer: reply, deltas, committed } = writer(() => true);
    await reply.append("\u{1F602} ");
    await reply.append("Ha, ");
    await reply.append("right?");
    await reply.end("\u{1F602} Ha, right?", true);
    expect(deltas.map((delta) => delta.text).join("")).toBe("\u{1F602} Ha, right?");
    expect(committed.map((message) => message.text)).toEqual(["\u{1F602} Ha, right?"]);
  });

  test("a closing line that says there is nothing to add is part of the reply and is committed with it", async () => {
    const { writer: reply, committed } = writer(() => true);
    await reply.append("Started the sign-in.\n\nNothing to add.");
    await reply.end("Started the sign-in.\n\nNothing to add.", true);
    expect(committed.map((message) => message.text)).toEqual(["Started the sign-in.\n\nNothing to add."]);
  });
});

// One reply never shows the person the same words twice (the first line an intake call committed, then the turn's own reply).
describe("a reply that begins by saying again what the person was told", () => {
  const Ack = "I'll look up the best-reviewed standing desks under $500.";
  async function write(pieces: readonly string[], told: readonly string[] = [Ack], drops = true): Promise<{ deltas: string; committed: string[] }> {
    const {
      writer: reply,
      deltas,
      committed,
    } = writer(
      () => drops,
      () => told,
    );
    for (const piece of pieces) {
      await reply.append(piece);
    }
    await reply.end(pieces.join(""), true);
    return { deltas: deltas.map((delta) => delta.text).join(""), committed: committed.map((message) => message.text) };
  }

  test("a reply that is only that line commits nothing and sends nothing", async () => {
    for (const pieces of [[Ack], ["I'll look up the best-reviewed", " standing desks under $500", "."]]) {
      const out = await write(pieces);
      expect(out.committed).toEqual([]);
      expect(out.deltas).toBe("");
    }
  });

  test("a closing line that says there is nothing to add is kept with the rest of the reply", async () => {
    const out = await write([...`${Ack} Found three that fit. Nothing to add till it lands.`]);
    expect(out.committed).toEqual(["Found three that fit. Nothing to add till it lands."]);
  });

  test("the line cut from the start, the rest of the reply passes and nothing of the line is ever streamed", async () => {
    const out = await write([...`${Ack} Found three that fit.`]);
    expect(out.committed).toEqual(["Found three that fit."]);
    expect(out.deltas).toBe("Found three that fit.");
  });

  test("the line is compared without case, quote marks or the shape of white space", async () => {
    // biome-ignore lint/security/noSecrets: a sentence in odd case and quotes, which only looks random.
    const out = await write(["\u201Ci\u2019ll LOOK UP the best-reviewed\n standing   desks under $500.\u201D\n\nFound three."]);
    expect(out.committed).toEqual(["Found three."]);
  });

  test("words that only resemble the line are the model's own and pass, held only until they differ", async () => {
    for (const reply of [
      "I'll look up the best-reviewed standing desks under $500 and compare three.",
      "On it, Jack. The research is already running.",
      "I'll look up desks.",
      `Sure. ${Ack}`,
    ]) {
      const out = await write([...reply]);
      expect(out.committed).toEqual([reply]);
      expect(out.deltas).toBe(reply);
    }
  });

  describe("a first sentence that only says the line again in other words (the owner's: 3 teaspoons in a tablespoon)", () => {
    const Line = "There are 3 teaspoons in a tablespoon.";

    test("is cut, the rest of the reply passes, whatever shape its words come in", async () => {
      for (const reply of [
        "Three teaspoons in a tablespoon.",
        "Three teaspoons in a tablespoon. That is also half a fluid ounce.",
        "3 teaspoons in a tablespoon. That is also half a fluid ounce.",
      ]) {
        const out = await write([...reply], [Line]);
        expect(out.committed).toEqual(reply.includes("That") ? ["That is also half a fluid ounce."] : []);
        expect(out.deltas.trim()).toBe(reply.includes("That") ? "That is also half a fluid ounce." : "");
      }
      const cups = await write([..."Four cups in a quart. That's also 32 fluid ounces."], ["Four cups are in a quart."]);
      expect(cups.committed).toEqual(["That's also 32 fluid ounces."]);
    });

    test("is held only while its words are still the line's, so a reply with words of its own streams from the first of them", async () => {
      const { writer: reply, deltas } = writer(
        () => true,
        () => [Line],
      );
      await reply.append("Three teaspoons");
      expect(deltas).toEqual([]);
      await reply.append(" in a tablespoon, and a quarter of a cup is 4 tablespoons.");
      expect(deltas.map((delta) => delta.text).join("")).toBe("Three teaspoons in a tablespoon, and a quarter of a cup is 4 tablespoons.");
    });

    test("stays when it contradicts or corrects the line: a dropped not, a changed decimal, words in another order or a changed direction", async () => {
      const cases: readonly (readonly [string, string])[] = [
        ["It will not rain Friday.", "It will rain Friday."],
        ["Version 1.2 is out.", "Version 2.1 is out."],
        ["Alice owes Bob 40 dollars.", "Bob owes Alice 40 dollars."],
        ["The train goes from Friday to Tuesday.", "The train goes to Friday from Tuesday."],
        ["It is probably 3 teaspoons in a tablespoon.", "It is 4 teaspoons in a tablespoon."],
      ];
      for (const [line, reply] of cases) {
        const out = await write([...reply], [line]);
        expect(out.committed).toEqual([reply]);
      }
    });

    test("stays when it adds a word the line lacks, changes a number or says less than most of the line", async () => {
      for (const reply of [
        "Not 3 teaspoons in a tablespoon.",
        "Four teaspoons in a tablespoon.",
        "Three teaspoons in a tablespoon, exactly.",
        "A tablespoon.",
        "Teaspoons are small.",
      ]) {
        const out = await write([...reply], [Line]);
        expect(out.committed).toEqual([reply]);
      }
    });
  });

  test("cuts each line once, every line of several the person was told", async () => {
    const out = await write(["Two things. ", "Two things. Found three."], ["Two things.", "Another line."]);
    expect(out.committed).toEqual(["Two things. Found three."]);
    const both = await write(["Two things. Another line. Found three."], ["Two things.", "Another line."]);
    expect(both.committed).toEqual(["Found three."]);
  });

  test("where nothing was told it holds nothing back and cuts nothing", async () => {
    expect((await write([Ack], [], false)).committed).toEqual([Ack]);
    const out = await write(["Found three.\n\nNothing to add."], [Ack], true);
    expect(out.committed).toEqual(["Found three.\n\nNothing to add."]);
  });
});

describe("a `sylo` command the model typed as text", () => {
  const typedSend = 'sylo test send --to me --text "Test message."';

  test("is never sent, however the deltas split it, nor anything of it the sync could show", async () => {
    const { writer: reply, deltas, committed } = writer();
    for (const delta of ["s", "ylo", " test", " send --to me", ' --text "Test message."']) {
      await reply.append(delta);
      expect(reply.streaming()).toBeUndefined();
    }
    await reply.end(typedSend, true);
    expect(deltas).toEqual([]);
    expect(committed).toEqual([]);
    expect(reply.committed).toBe(0);
  });

  test("cuts the reply there, whether the command is alone or after a shell prompt: the words after it are not shown", async () => {
    const { writer: reply, committed } = writer();
    await reply.append(`On it.\n\n$ ${typedSend}\n\n`);
    await reply.append("```bash\nsylo help test send\n$ sylo test send --to me --text hi\n```\n\nDone");
    await reply.end("", true);
    expect(committed.map((message) => [message.messageId, message.text])).toEqual([["m1", "On it."]]);
  });

  test("never cuts a code block or a code span the person sees in full, with a command in it", async () => {
    const { writer: reply, committed } = writer();
    const text = "Here it is: `sylo time now`\n\n```bash\nsylo help test send\n```\n\nRun it.";
    for (const delta of text.match(/.{1,3}/gs) ?? []) {
      await reply.append(delta);
    }
    await reply.end("", true);
    expect(committed.map((message) => message.text)).toEqual([text]);
  });

  test("leaves a message that only began like one: it streams once it can't be one, from its first character", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("s");
    expect(deltas).toEqual([]);
    await reply.append("ure, sylo remembers it.");
    await reply.append("\n\nsylo");
    await reply.append("s are hedgehogs");
    await reply.end("", true);
    expect(deltas.map((delta) => delta.text)).toEqual(["sure, sylo remembers it.", "\n", "\nsylos are hedgehogs"]);
    expect(committed.map((message) => message.text)).toEqual(["sure, sylo remembers it.\n\nsylos are hedgehogs"]);
  });

  test("cuts the reply at a command that follows words, however the deltas split it", async () => {
    const whole = "Done. sylo task start --title x --brief y";
    for (const size of [1, 2, 3, 5, whole.length]) {
      const { writer: reply, deltas, committed } = writer();
      for (let at = 0; at < whole.length; at += size) {
        await reply.append(whole.slice(at, at + size));
      }
      await reply.end(whole, true);
      expect(deltas.map((delta) => delta.text).join(""), `in pieces of ${size}`).toBe("Done. ");
      expect(
        committed.map((message) => message.text),
        `in pieces of ${size}`,
      ).toEqual(["Done."]);
    }
  });

  test("sends a code block whole once a line of it shows it isn't all commands", async () => {
    const { writer: reply, committed } = writer();
    await reply.append("```\nsylo time now\nthen wait\n```");
    await reply.end("", true);
    expect(committed.map((message) => message.text)).toEqual(["```\nsylo time now\nthen wait\n```"]);
  });

  test("leaves out the last message of a reply cut off while it may still be one", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("On it.\n\nsylo te");
    await reply.end("", false);
    expect(deltas.map((delta) => delta.text)).toEqual(["On it.\n"]);
    expect(committed.map((message) => message.text)).toEqual(["On it."]);
  });

  test("is never shown glued to words, written sylo-task, however the deltas split it", async () => {
    // the owner's run: the words and the command in one message, no break between, and nothing of it in the chat
    const line = 'sylo-task start --title "Research Solar Panels in Ohio" --brief "Determine the cost, ROI, and available incentives."';
    const whole = `It depends on the sun your roof gets.I'll check the incentives.On it.${line}`;
    for (const size of [1, 2, 3, 7, whole.length]) {
      const { writer: reply, deltas, committed } = writer();
      for (let at = 0; at < whole.length; at += size) {
        await reply.append(whole.slice(at, at + size));
      }
      await reply.end(whole, true);
      expect(deltas.map((delta) => delta.text).join(""), `in pieces of ${size}`).toBe("It depends on the sun your roof gets.I'll check the incentives.On it.");
      expect(committed.map((message) => message.text)).toEqual(["It depends on the sun your roof gets.I'll check the incentives.On it."]);
    }
  });

  test("is never shown on a line of its own in a message with words, nor as a lone sylo-task", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("on it\nsylo-task start --title x --brief y\nWill text you.\n\nsylo-task\n\nDone");
    await reply.end("", true);
    expect(committed.map((message) => message.text)).toEqual(["on it"]);
    expect(deltas.map((delta) => delta.text).join("")).not.toContain("sylo");
  });

  test("is taken out of a whole reply the same way, and counted", () => {
    expect(withoutTypedCommands("On it.sylo-task start --title x --brief y")).toEqual({ text: "On it.", typed: 1 });
    // a product name and a command in a sentence are words
    expect(withoutTypedCommands("Sylo Vault keeps your passwords.")).toEqual({ text: "Sylo Vault keeps your passwords.", typed: 0 });
    expect(withoutTypedCommands("Done. I ran sylo time now.")).toEqual({ text: "Done. I ran sylo time now.", typed: 0 });
    // a command the run already ran is the reply reporting on it
    expect(
      withoutTypedCommands("Done.\nsylo time now", undefined, { ...NOTHING_KNOWN, ran: (command) => commandKey(command) === commandKey("sylo time now") }),
    ).toEqual({ text: "Done.\nsylo time now", typed: 0 });
    expect(withoutTypedCommands(`On it.\n\n${typedSend}`)).toEqual({ text: "On it.", typed: 1 });
    expect(withoutTypedCommands(typedSend)).toEqual({ text: "", typed: 1 });
    expect(withoutTypedCommands("On it.\n\nRunning it now.")).toEqual({ text: "On it.\n\nRunning it now.", typed: 0 });
  });
});

describe("a UI block in a reply", () => {
  const Block = [
    "```sylo-ui",
    "root = Stack([t, b])",
    "",
    't = Table([["", "Ryanair", "easyJet"], ["Bag", "extra", "free"]])',
    "",
    'b = Buttons([Button("Hold easyJet")])',
    "```",
  ].join("\n");

  test("stays in the one message with the words around it, however the deltas split it, and is committed as written when it reads cleanly", async () => {
    const { writer: reply, deltas, committed } = writer();
    const text = `easyJet works out cheaper with a bag.\n\n${Block}\n\nWant me to hold it?`;
    for (let at = 0; at < text.length; at += 7) {
      await reply.append(text.slice(at, at + 7));
    }
    await reply.end(text, true);
    expect(committed.map((message) => message.text)).toEqual([text]);
    expect(deltas.every((delta) => delta.messageId === "m1")).toBe(true);
  });

  test("is committed repaired: an unknown component dropped and a failing action taken off, so its button sends only its label", async () => {
    const { writer: reply, committed } = writer();
    await reply.append(
      [
        "```sylo-ui",
        "root = Stack([t, x, b])",
        't = Table([["", "A"], ["Price", "£4"]])',
        'x = Carousel(["one", "two"])',
        // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
        'b = Buttons([Button("Open it", @OpenUrl("javascript:alert(1)"))])',
        "```",
      ].join("\n"),
    );
    await reply.end("", true);
    const [message] = committed;
    expect(message?.text).not.toContain("Carousel");
    expect(message?.text).not.toContain("javascript");
    expect(message?.text).toContain('Button("Open it")');
    expect(message?.text.startsWith("```sylo-ui\nroot = Stack(")).toBe(true);
  });

  test("becomes its plain text when nothing in it can be drawn, and is closed when the model never closed it", async () => {
    const broken = writer();
    await broken.writer.append('Here:\n```sylo-ui\nroot = Grid([a])\na = Card("Padella", "Pasta")\n```');
    await broken.writer.end("", true);
    expect(broken.committed.map((message) => message.text)).toEqual(["Here:\n\nPadella · Pasta"]);

    const open = writer();
    await open.writer.append('```sylo-ui\nroot = Stack([c])\nc = Checklist("Packing", ["Passport", "Charger"])');
    await open.writer.end("", true);
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    expect(open.committed.map((message) => message.text)).toEqual(['```sylo-ui\nroot = Stack([c])\nc = Checklist("Packing", ["Passport", "Charger"])\n```']);
  });

  /** Streams `text` in pieces of `size` and returns what was committed. */
  async function streamed(text: string, size: number): Promise<{ texts: string[]; deltas: DeltaFrame[] }> {
    const { writer: reply, committed, deltas } = writer();
    for (let at = 0; at < text.length; at += size) {
      await reply.append(text.slice(at, at + size));
    }
    await reply.end(text, true);
    return { texts: committed.map((message) => message.text), deltas };
  }

  /** What every committed message must be: within a frame, at most one block, which is whole (closed) and the only thing a fence is open over. */
  function expectWhole(texts: readonly string[], context: string): void {
    for (const text of texts) {
      expect(text.length, context).toBeLessThanOrEqual(MAX_TEXT);
      const blocks = findUiBlocks(text, true);
      expect(blocks.length, `${context}: at most one block in a message`).toBeLessThanOrEqual(1);
      expect(
        blocks.every((block) => !block.open),
        `${context}: a block is closed`,
      ).toBe(true);
      // no message opens in the middle of a block: raw statements or a stray closing fence
      expect(text, context).not.toMatch(/^\s*(?:=|```\s*$)/);
      expect(text, context).not.toMatch(/^\s*[a-z]\w* = [A-Z]/);
    }
  }

  test.for([1, 7, 37, 1000, 100_000])("a block that would cross the frame begins the next message, whole, in pieces of %i", async (size) => {
    const words = "Reading the fares one by one. "
      .repeat(Math.ceil(15_900 / 30))
      .slice(0, 15_900)
      .trimEnd();
    const text = `${words}\n\n${Block}\n\nWant me to hold it?`;
    const { texts } = await streamed(text, size);
    expectWhole(texts, `pieces of ${size}`);
    // the words, then the block with its quick replies as written and the words after it
    expect(texts).toEqual([words, `${Block}\n\nWant me to hold it?`]);
  });

  test("a block with room left in the frame stays in the message with the words around it", async () => {
    const words = "Reading the fares one by one. ".repeat(100).trim();
    const text = `${words}\n\n${Block}\n\nWant me to hold it?`;
    for (const size of [3, 41, 100_000]) {
      expect((await streamed(text, size)).texts, `pieces of ${size}`).toEqual([text]);
    }
  });

  test.for([1, 9, 100_000])("a second block begins a message of its own, drawn, in pieces of %i", async (size) => {
    const connect = connectCardBlock(["slack"]);
    const text = `Here are the fares.\n\n${Block}\n\nAnd your Slack:\n\n${connect}\n\nShall I go ahead?`;
    const { texts } = await streamed(text, size);
    expectWhole(texts, `pieces of ${size}`);
    expect(texts).toEqual([`Here are the fares.\n\n${Block}\n\nAnd your Slack:`, `${connect}\n\nShall I go ahead?`]);
    // the card is drawn once, as itself: no plain-text copy of it anywhere
    expect(texts.join("\n")).not.toContain("Settings");
  });

  test("a second block written under an alias fence is a message of its own too, and so is a third", async () => {
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    const alias = '```sylo\nroot = Stack([b])\nb = Buttons([Button("Done")])\n```';
    const text = `First.\n\n${Block}\n\n${alias}\n\n${Block}\n\nLast.`;
    for (const size of [1, 13, 100_000]) {
      const { texts } = await streamed(text, size);
      expectWhole(texts, `pieces of ${size}`);
      expect(texts, `pieces of ${size}`).toEqual([`First.\n\n${Block}`, alias.replace("```sylo\n", "```sylo-ui\n"), `${Block}\n\nLast.`]);
    }
  });

  test("a block of wide characters that outgrows the room it was given moves whole to the next message", async () => {
    const wide = "😀".repeat(3800);
    const astral = `\`\`\`sylo-ui\nroot = Stack([q])\nq = Quote("note", "${wide}")\n\`\`\``;
    const words = "w".repeat(9000);
    const text = `${words}\n${astral}\nAfter.`;
    for (const size of [1, 50, 100_000]) {
      const { texts } = await streamed(text, size);
      expectWhole(texts, `pieces of ${size}`);
      expect(texts.length, `pieces of ${size}`).toBe(2);
      expect(texts[0], `pieces of ${size}`).toBe(words);
      // the block, with all of its words, is the first thing in the next message, and the words after it follow
      expect(texts[1]?.startsWith("```sylo-ui\nroot = Stack([q])"), `pieces of ${size}`).toBe(true);
      expect(texts[1]?.includes(wide), `pieces of ${size}`).toBe(true);
      expect(texts[1]?.endsWith("After."), `pieces of ${size}`).toBe(true);
    }
  });

  test("commits nothing for a message that was only a block with no words in it", async () => {
    const { writer: reply, committed } = writer();
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    await reply.append("```sylo-ui\nroot = Stack([])\n```");
    await reply.end("", true);
    expect(committed).toEqual([]);
    expect(reply.committed).toBe(0);
  });
});

/** A writer whose commits wait to be let go, one at a time: what a slow store looks like. */
function slowWriter(): {
  writer: ReplyWriter;
  deltas: DeltaFrame[];
  started: string[];
  committed: string[];
  release(): void;
  failNext(error: Error): void;
  overlapped: () => boolean;
} {
  const deltas: DeltaFrame[] = [];
  const started: string[] = [];
  const committed: string[] = [];
  const waiting: (() => void)[] = [];
  let failure: Error | undefined;
  let running = 0;
  let overlap = false;
  let next = 0;
  const target = {
    send: (frame: DeltaFrame) => deltas.push(frame),
    commit: async (message: SyloMessage) => {
      started.push(message.text);
      running += 1;
      overlap ||= running > 1;
      await new Promise<void>((resolve) => waiting.push(resolve));
      running -= 1;
      if (failure !== undefined) {
        const error = failure;
        failure = undefined;
        throw error;
      }
      committed.push(message.text);
    },
    newMessageId: () => `m${++next}`,
  };
  return {
    writer: new ReplyWriter(target),
    deltas,
    started,
    committed,
    release: () => waiting.shift()?.(),
    failNext: (error) => {
      failure = error;
    },
    overlapped: () => overlap,
  };
}

describe("a reply while its messages are stored", () => {
  // A reply is one message; only a message longer than a frame continues as the next, so these ones are made of that.
  const Frame = "x".repeat(MAX_TEXT);

  test("keeps streaming the next message while the one before it is stored", async () => {
    const { writer: reply, deltas, started, committed, release } = slowWriter();
    await reply.append(`${Frame}Tw`);
    // The first message is handed to the store, which has not finished, and the words that follow it are not held.
    expect(started).toEqual([Frame]);
    expect(committed).toEqual([]);
    await reply.append("o.");
    expect(deltas.at(-1)).toEqual({ type: "delta", messageId: "m2", text: "o." });
    expect(reply.streaming()).toEqual({ messageId: "m2", text: "Two." });
    const ended = reply.end("", true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await ended;
    expect(committed).toEqual([Frame, "Two."]);
    expect(reply.committed).toBe(2);
  });

  test("stores the messages in the order they were written, one at a time, whatever the store's pace", async () => {
    const { writer: reply, started, committed, release, overlapped } = slowWriter();
    await reply.append(`${Frame}${Frame}${Frame}Four`);
    // The first is in the store; the rest wait their turn rather than start beside it.
    expect(started).toEqual([Frame]);
    const ended = reply.end("", true);
    for (let round = 0; round < 6; round += 1) {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await ended;
    expect(started).toEqual([Frame, Frame, Frame, "Four"]);
    expect(committed).toEqual([Frame, Frame, Frame, "Four"]);
    expect(overlapped()).toBe(false);
  });

  test("the end of a model reply waits for every message to be stored, so what follows it knows they are", async () => {
    const { writer: reply, committed, release } = slowWriter();
    await reply.append(`${Frame}Two.`);
    let ended = false;
    const finished = reply.end("", true).then(() => {
      ended = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ended).toBe(false);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended).toBe(false);
    release();
    await finished;
    expect(committed).toEqual([Frame, "Two."]);
  });

  test("a message the store failed to keep stops the ones after it from being stored, and the failure is raised at the end of the reply", async () => {
    const { writer: reply, started, committed, release, failNext } = slowWriter();
    failNext(new Error("disk full"));
    await reply.append(`${Frame}${Frame}Three`);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Words that come after the failure raise it, so the run learns of it without waiting for the end.
    await expect(reply.append(" more")).rejects.toThrow("disk full");
    await expect(reply.end("", true)).rejects.toThrow("disk full");
    expect(started).toEqual([Frame]);
    expect(committed).toEqual([]);
    expect(reply.committed).toBe(0);
  });
});

describe("a quiet run's reply, held whole", () => {
  function held(): ReturnType<typeof writer> {
    const deltas: DeltaFrame[] = [];
    const committed: SyloMessage[] = [];
    let next = 0;
    const target = {
      send: (frame: DeltaFrame) => deltas.push(frame),
      commit: async (message: SyloMessage) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    };
    return { writer: new ReplyWriter(target, { dropsNonReplies: () => true, holdsReplies: () => true }), deltas, committed };
  }

  test("that is empty is no message, and nothing of it was sent", async () => {
    const { writer: reply, deltas, committed } = held();
    await reply.append(" ");
    await reply.end(" ", true);
    expect(deltas).toEqual([]);
    expect(committed).toEqual([]);
  });

  test("that is a lone period is the model's reply, sent whole once it ends", async () => {
    const { writer: reply, committed } = held();
    await reply.append(".");
    await reply.end(".", true);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: "." }]);
  });

  test("that is cut off part way writes nothing", async () => {
    const { writer: reply, deltas, committed } = held();
    await reply.append("Dana wants the tracking number by");
    await reply.end("Dana wants the tracking number by", false);
    expect(deltas).toEqual([]);
    expect(committed).toEqual([]);
  });

  test("that says something is sent whole once it ends", async () => {
    const { writer: reply, committed } = held();
    await reply.append("Dana wants the tracking number by Nov 9.");
    await reply.end("Dana wants the tracking number by Nov 9.", true);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: "Dana wants the tracking number by Nov 9." }]);
  });
});

describe("no em dash reaches the person, whatever the model wrote", () => {
  test("a dash between words is a spaced hyphen, and at the edge of a line or a quoted cell a hyphen", () => {
    expect(plainDashes("the same flights on ba.com at $1,077 are worth it \u2014 Kayak's cheaper price is the hand-baggage fare")).toBe(
      "the same flights on ba.com at $1,077 are worth it - Kayak's cheaper price is the hand-baggage fare",
    );
    expect(plainDashes("a\u2014b")).toBe("a - b");
    // biome-ignore lint/security/noSecrets: a sentence and a block written out, which only look random.
    expect(plainDashes('t = Table([["\u2014", "a \u2014 b"]])')).toBe('t = Table([["-", "a - b"]])');
    expect(plainDashes("\u2014 first\nlast \u2014")).toBe("- first\nlast -");
    // the default mode leaves an en dash in a route as the model's range; lab's model words are made plain before they get here (plain-dashes.test.ts)
    // biome-ignore lint/security/noSecrets: a sentence and a block written out, which only look random.
    expect(plainDashes("JFK\u2013LHR")).toBe("JFK\u2013LHR");
    // biome-ignore lint/security/noSecrets: a sentence and a block written out, which only look random.
    expect(plainDashes("JFK\u2013LHR", { en: true })).toBe("JFK to LHR");
  });

  test("code, inline code and addresses are data and keep a dash exactly as written", () => {
    const fence = '```ts\n// a \u2014 b\nconst x = "\u2014";\n```';
    expect(plainDashes(`Try this \u2014 it works:\n\n${fence}\n\nDone \u2014 really.`)).toBe(`Try this - it works:\n\n${fence}\n\nDone - really.`);
    // biome-ignore lint/security/noSecrets: sentences and addresses written out, which only look random.
    const json = '```json\n{"k":"a\u2014b"}\n```';
    expect(plainDashes(json)).toBe(json);
    expect(plainDashes("see `a\u2014b` \u2014 ok")).toBe("see `a\u2014b` - ok");
    expect(plainDashes("open https://a.com/p\u2014q now")).toBe("open https://a.com/p\u2014q now");
    expect(plainDashes("[docs](https://a.com/p\u2014q) \u2014 read")).toBe("[docs](https://a.com/p\u2014q) - read");
    // a fence that is never closed holds code to the end of the message
    // biome-ignore lint/security/noSecrets: sentences and addresses written out, which only look random.
    expect(plainDashes("a \u2014 b\n```\nx\u2014y")).toBe("a - b\n```\nx\u2014y");
  });

  test("the quote a reply opens with is the person's words and keeps its dash; a later line is Sylo's", () => {
    const dash = "\u2014";
    expect(plainDashes(`> you said ${dash} hi\n> and ${dash} more\n\nSure ${dash} done`)).toBe(`> you said ${dash} hi\n> and ${dash} more\n\nSure - done`);
    expect(plainDashes(`Sure ${dash} done\n> not a quote ${dash} here`)).toBe("Sure - done\n> not a quote - here");
    expect(plainDashes(`a > b ${dash} c`)).toBe("a > b - c");
  });

  test("a sylo-ui block keeps the dash in an address and loses it in its words", () => {
    // biome-ignore lint/security/noSecrets: sentences and addresses written out, which only look random.
    const block = '```sylo-ui\nroot = Stack([a])\na = Link("Docs \u2014 here", "https://x.com/a\u2014b")\n```';
    // biome-ignore lint/security/noSecrets: sentences and addresses written out, which only look random.
    expect(plainDashes(block)).toBe('```sylo-ui\nroot = Stack([a])\na = Link("Docs - here", "https://x.com/a\u2014b")\n```');
  });

  test("a reply streamed in any pieces is committed plain, and a dash split across deltas is no exception", async () => {
    const dash = "\u2014";
    const whole = `Short answer${dash}yes. And then ${dash} later \`a${dash}b\` ${dash} ok https://x.com/a${dash}b`;
    for (const size of [1, 2, 7, whole.length]) {
      const { writer: reply, committed } = writer();
      for (let at = 0; at < whole.length; at += size) {
        await reply.append(whole.slice(at, at + size));
      }
      await reply.end("", true);
      expect(committed.map((message) => message.text).join("")).toBe(plainDashes(whole));
      expect(committed[0]?.text).toContain(`\`a${dash}b\``);
    }
  });

  test("a reply is committed without one, in its words and in a block's strings", async () => {
    const { writer: reply, committed } = writer();
    await reply.append(
      // biome-ignore lint/security/noSecrets: a sentence and a block written out, which only look random.
      'I\'d take the BA one \u2014 a bag is in the fare.\n\n```sylo-ui\nroot = Stack([a])\na = Fares([Fare("British Airways \u2014 B6", "JFK", "LHR", "6:30pm", "6:40am", "7h", "Nonstop", "$812")])\n```',
    );
    await reply.end("", true);
    const text = committed.map((message) => message.text).join("\n\n");
    expect(text).not.toContain("\u2014");
    expect(text).toContain("I'd take the BA one - a bag is in the fare.");
    expect(text).toContain('Fare("British Airways - B6"');
    expect(committedText("fine - as is")).toBe("fine - as is");
  });
});

describe("a block that is rewritten or dropped is told to the host, by kind and count and never by word (rule 276)", () => {
  const fare = (name: string) => `Fare("${name}", "JFK", "LHR", "6:30pm", "6:40am", "7h", "Nonstop", "$812")`;
  const over = ["```sylo-ui", "root = Stack([a])", "a = Fares([", `  ${fare("BA")},`, `  ${fare("Virgin")}`, "])", "```"].join("\n");
  const clean = ["```sylo-ui", "root = Stack([c1])", `c1 = Fares([${fare("BA")}, ${fare("Virgin")}])`, "```"].join("\n");

  test("a block written over several lines is reported repaired, with the fares it was written with and kept", () => {
    expect(blockReport(over, committedText(over))).toEqual({ outcome: "repaired", component: "Fares", written: 2, kept: 2 });
  });

  test("a block that stands as written is not reported, and neither is a reply with none", () => {
    expect(blockReport(clean, committedText(clean))).toBeUndefined();
    expect(blockReport("just words", "just words")).toBeUndefined();
  });

  test("a block committed as plain text is reported as text", () => {
    const text = ["```sylo-ui", "root = Stack([a])", 'a = Weather(@OpenUrl("https://example.com"))', "```"].join("\n");
    expect(blockReport(text, committedText(text))).toEqual({ outcome: "text" });
  });

  const PostOffice = [
    "root = Stack([t, p])",
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    't = Table([["Spot", "Counter hours"], ["Fruitvale Post Office", "Until 4:30pm Fri"]])',
    'p = Place("Fruitvale Post Office", "1 Example Plaza, Oakland, CA")',
  ].join("\n");

  test("a block written under the fence name sylo is committed under sylo-ui, em dashes in its strings made plain, and reported relabelled", () => {
    const written = `Fruitvale is closest.\n\`\`\`sylo\n${PostOffice.replace("Until 4:30pm Fri", "Until 4:30pm \u2014 Fri")}\n\`\`\``;
    const committed = committedText(written);
    expect(committed).toBe(`Fruitvale is closest.\n\`\`\`sylo-ui\n${PostOffice.replace("Until 4:30pm Fri", "Until 4:30pm - Fri")}\n\`\`\``);
    const plain = `\`\`\`sylo\n${PostOffice}\n\`\`\``;
    expect(blockReport(plain, committedText(plain))).toEqual({ outcome: "relabelled", component: "Table" });
  });

  test("the lines of the format left in a fence no block opens under are reported as code, and a fence of other code is not", () => {
    const text = `Here.\n\`\`\`openui-lang\n${PostOffice}\n\`\`\``;
    expect(committedText(text)).toBe(text);
    expect(blockReport(text, committedText(text))).toEqual({ outcome: "code" });
    // biome-ignore lint/security/noSecrets: code written out, which only looks random.
    const python = "```python\nroot = Tk()\nroot.mainloop()\n```";
    expect(blockReport(python, committedText(python))).toBeUndefined();
  });

  test("code a person asked for, in a fence of no name or of a UI name, is committed whole and is not a block", () => {
    // biome-ignore-start lint/security/noSecrets: code written out, which only looks random.
    const replies = [
      "Here is a stack in Python:\n```\nclass Stack:\n    def __init__(self):\n        self.items = []\ns = Stack()\ns.push(1)\n```\nThat prints 1.",
      '```\ntable = Table(title="Star Wars Movies")\ntable.add_column("Released")\n```',
      "```\nt = Table(data)\n```",
      "```ui\nbutton = Buttons(frame)\n```",
      "```\nroot = true\n```",
      "```\nroot = None\n```",
      "```\nroot = Stack()\n```",
      "Make the window:\n```\nroot = Tk()\n```\nThen call mainloop.",
      'Put this in your config:\n```\nroot = "/srv/app"\nport = 8080\n```',
      "```\nroot = Node(1)\nleft = Node(2)\n```",
      '```\nroot = Path("/tmp")\n```',
      "```\nroot = Stack([1, 2, 3])\n```",
    ];
    // biome-ignore-end lint/security/noSecrets: code written out, which only looks random.
    for (const reply of replies) {
      expect(committedText(reply)).toBe(reply.trimEnd());
      // The log names lines of the format left as code (`code`); what has a `Stack` root in it is the one thing that can be that.
      expect(blockReport(reply, committedText(reply))).toEqual(reply.includes("root = Stack(") ? { outcome: "code" } : undefined);
    }
  });

  test("a block under Sylo's own fence name that is cut off, or draws nothing, is committed as words, never as code", () => {
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    const cut = 'Fruitvale is closest.\n```sylo\nroot = Stack([t, p])\nt = Table([["Spot", "Counter ho';
    const committed = committedText(cut);
    expect(committed).not.toContain("```");
    expect(committed).toContain("Spot");
    expect(blockReport(cut, committed)).toEqual({ outcome: "text", component: "Table" });
    const unknown = '```sylo\nroot = Stack([m])\nm = Map("Fruitvale Post Office", "37.77")\n```';
    expect(committedText(unknown)).toBe("Fruitvale Post Office · 37.77");
  });

  test("a line that starts a root after a closed fence is prose, not code left on screen", () => {
    const text = "```ts\nconst x = 1;\n```\nroot = Stack([t]) is how a block starts.";
    expect(blockReport(text, committedText(text))).toBeUndefined();
  });

  test("reading a long reply for blocks takes time in step with its length", () => {
    const spaces = "```\n   \n".repeat(8000);
    const newlines = `\`\`\`\n${"\n".repeat(60_000)}`;
    for (const long of [spaces, newlines, "```ts\n".repeat(10_000)]) {
      const from = performance.now();
      committedText(long);
      blockReport(long, committedText(long));
      expect(performance.now() - from).toBeLessThan(1000);
    }
  });

  test("a block cut off by the end of the reply is closed and shown, never left as code", async () => {
    const { writer: reply, committed } = writer();
    await reply.append(`Fruitvale is closest.\n\n\`\`\`sylo\n${PostOffice}`);
    await reply.end("", true);
    const text = committed.map((message) => message.text).join("\n\n");
    expect(text).toContain("```sylo-ui\nroot = Stack([t, p])");
    expect(text).not.toContain("```sylo\n");
    expect(text.trimEnd().endsWith("```")).toBe(true);
  });

  test("the writer tells the host as it commits", async () => {
    const reports: UiBlockReport[] = [];
    const target = { send: () => undefined, commit: async () => undefined, newMessageId: () => "m1" };
    const reply = new ReplyWriter(target, { onBlock: (report) => reports.push(report) });
    await reply.append(over);
    await reply.end("", true);
    expect(reports).toEqual([{ outcome: "repaired", component: "Fares", written: 2, kept: 2 }]);
  });
});

describe("the Connect card a reply owes (client protocol, rule 291)", () => {
  // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
  const Slack = '```sylo-ui\nroot = Stack([c1])\nc1 = Connect("slack")\n```';

  test("ends the reply that answers them with the card of each app, in a message of its own, streamed after the words", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Slack isn't connected yet.");
    await reply.end("Slack isn't connected yet.", true, ["slack"]);
    expect(committed.map((message) => message.text)).toEqual(["Slack isn't connected yet.", Slack]);
    expect(committed.map((message) => message.messageId)).toEqual(["m1", "m2"]);
    expect(deltas.at(-1)?.messageId).toBe("m2");
  });

  test("writes it even where the reply said nothing, and for several apps one card block", async () => {
    const { writer: reply, committed } = writer();
    await reply.end("", true, ["slack", "notion"]);
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    expect(committed.map((message) => message.text)).toEqual(['```sylo-ui\nroot = Stack([c1, c2])\nc1 = Connect("slack")\nc2 = Connect("notion")\n```']);
  });

  test("adds none where the reply already holds the card, written by the model, nor to a reply that was cut off", async () => {
    const { writer: reply, committed } = writer();
    await reply.append(`Slack isn't connected.\n\n${Slack}`);
    await reply.end("", true, ["slack"]);
    expect(committed.map((message) => message.text)).toEqual([`Slack isn't connected.\n\n${Slack}`]);
    const cut = writer();
    await cut.writer.append("Half a");
    await cut.writer.end("", false, ["slack"]);
    expect(cut.committed.map((message) => message.text)).toEqual(["Half a"]);
  });

  test("shows a card once in a turn, though a later reply owes it too, and adds a card the earlier ones did not show", async () => {
    const { writer: reply, committed } = writer();
    await reply.append("Checking Slack.");
    await reply.end("", true, ["slack"]);
    await reply.append("Still not connected.");
    await reply.end("", true, ["slack", "github"]);
    expect(committed.map((message) => message.text)).toEqual([
      "Checking Slack.",
      Slack,
      "Still not connected.",
      // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
      '```sylo-ui\nroot = Stack([c1])\nc1 = Connect("github")\n```',
    ]);
  });

  test("owes nothing for a name that is no app's, and the card of a model's block that read badly is written anyway", async () => {
    const bad = writer();
    await bad.writer.append("Hmm.");
    await bad.writer.end("", true, ["Not An App"]);
    expect(bad.committed.map((message) => message.text)).toEqual(["Hmm."]);
    const broken = writer();
    await broken.writer.append('Slack isn\'t connected.\n\n```sylo-ui\nroot = Stack([c])\nc = Connect("Slack Inc")\n```');
    await broken.writer.end("", true, ["slack"]);
    expect(broken.committed.at(-1)?.text).toBe(Slack);
  });
});

describe("an answer whose words are out of date by the time it ends (`ReplyTarget.stale`, change `stale-status-is-no-reply`)", () => {
  function staleWriter(stale: (text: string) => boolean): { writer: ReplyWriter; deltas: DeltaFrame[]; committed: SyloMessage[]; asked: string[] } {
    const deltas: DeltaFrame[] = [];
    const committed: SyloMessage[] = [];
    const asked: string[] = [];
    let next = 0;
    const target = {
      send: (frame: DeltaFrame) => deltas.push(frame),
      commit: async (message: SyloMessage) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
      progress: () => () => undefined,
      stale: (text: string) => {
        asked.push(text);
        return stale(text);
      },
    };
    return { writer: new ReplyWriter(target), deltas, committed, asked };
  }

  test("a short answer the target finds stale is never sent or committed, and the next one is written as always", async () => {
    const run = staleWriter((text) => text.startsWith("Still"));
    await run.writer.append("Still working, ");
    await run.writer.append("about halfway.");
    expect(await run.writer.end("Still working, about halfway.", true)).toBe(false);
    expect(run.asked).toEqual(["Still working, about halfway."]);
    expect(run.deltas).toEqual([]);
    expect(run.committed).toEqual([]);
    await run.writer.append("Einstein has 10.");
    await run.writer.end("Einstein has 10.", true);
    expect(run.committed.map((message) => message.text)).toEqual(["Einstein has 10."]);
  });

  test("is asked only of an answer held whole: not of progress, nor of words that already streamed", async () => {
    const run = staleWriter(() => true);
    await run.writer.append("Checking now.");
    expect(await run.writer.end("Checking now.", true, [], { answer: false })).toBe(true);
    const long = `Still working. ${"Einstein 10. ".repeat(40)}`;
    await run.writer.append(long);
    await run.writer.end(long, true);
    expect(run.asked).toEqual([]);
    expect(run.committed.map((message) => message.text)).toEqual([long.trim()]);
  });
});

// A gated reply (`ReplyWriterOptions.gated`, a target that `takesBack`): it streams as it is written, its deltas are marked gated, and nothing is committed until the response
// ends (`end`), once the check has ruled. `takeBack` forgets all of it, with one replace for each message that streamed, and the corrected reply starts under the first id.
describe("a gated reply", () => {
  function gated(options: { readonly offer?: boolean; readonly takes?: boolean } = {}) {
    const sent: { readonly frame: DeltaFrame; readonly gated: boolean }[] = [];
    const committed: SyloMessage[] = [];
    const lines: string[] = [];
    let next = 0;
    const target = {
      ...(options.takes === false ? {} : { takesBack: true as const }),
      send: (frame: DeltaFrame, how?: { readonly gated?: true }) => void sent.push({ frame, gated: how?.gated === true }),
      commit: async (message: SyloMessage) => void committed.push(message),
      newMessageId: () => `m${++next}`,
      progress: (text: string) => {
        lines.push(text);
        return () => void lines.push(`end ${text}`);
      },
    };
    const reply = new ReplyWriter(target, { gated: () => true, ...(options.offer === true ? { holdsOffer: () => true } : {}) });
    return { reply, sent, committed, lines };
  }
  const Long = `${"A mortgage is a loan against a home. ".repeat(12)}`;

  test("streams as it is written with every delta marked gated, and commits nothing until the response ends", async () => {
    const { reply, sent, committed } = gated();
    await reply.append(Long);
    await reply.append("You repay it over years.");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((each) => each.gated)).toBe(true);
    expect(committed).toEqual([]);
    expect(reply.streaming()).toMatchObject({ messageId: "m1", gated: true });
    await reply.end(`${Long}You repay it over years.`, true, [], { answer: true });
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: `${Long}You repay it over years.` }]);
  });

  test("a gated reply is held only to GATED_HOLD_CHARS: a line shorter than it is not seen before the response ends, words past it stream", async () => {
    const { reply, sent } = gated();
    await reply.append("Let me look that up. ".repeat(3));
    expect(sent).toEqual([]);
    await reply.append("x".repeat(GATED_HOLD_CHARS));
    expect(sent.length).toBeGreaterThan(0);
    expect(GATED_HOLD_CHARS).toBeLessThan(PROGRESS_HOLD_CHARS);
  });

  test("a target that cannot take back is never sent a gated delta", async () => {
    const { reply, sent } = gated({ takes: false });
    await reply.append(Long);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((each) => !each.gated)).toBe(true);
    expect(reply.streaming()?.gated).toBeUndefined();
  });

  test("takeBack tells the streamed message to clear once, commits nothing, and the corrected reply starts under the same id", async () => {
    const { reply, sent, committed, lines } = gated();
    await reply.append(Long);
    expect(reply.gatedPending).toBe(true);
    reply.takeBack();
    expect(reply.gatedPending).toBe(false);
    const replaces = sent.filter((each) => each.frame.replace === true);
    expect(replaces).toEqual([{ frame: { type: "delta", messageId: "m1", text: "", replace: true }, gated: true }]);
    // the claim check's send-back: the response became progress, shown as the step line
    await reply.end("", true, [], { answer: false, line: "Checking that" });
    expect(lines).toEqual(["Checking that"]);
    expect(committed).toEqual([]);
    await reply.append(Long.replaceAll("mortgage", "loan"));
    await reply.end("", true, [], { answer: true });
    expect(committed).toHaveLength(1);
    expect(committed[0]?.messageId).toBe("m1");
    expect(committed[0]?.text).not.toContain("mortgage");
    expect(sent.filter((each) => each.frame.replace !== true).every((each) => each.frame.messageId === "m1")).toBe(true);
  });

  // Guard G4: a reply split across two messages (past MAX_TEXT) streams both, commits neither before the check, and a take-back clears both.
  test("a reply past MAX_TEXT is two messages: neither is committed before the check, and takeBack sends one replace for each and commits nothing", async () => {
    const { reply, sent, committed } = gated();
    const words = "word ".repeat(Math.ceil((MAX_TEXT + 500) / 5));
    await reply.append(words);
    expect(committed).toEqual([]);
    expect(new Set(sent.map((each) => each.frame.messageId))).toEqual(new Set(["m1", "m2"]));
    reply.takeBack();
    expect(sent.filter((each) => each.frame.replace === true).map((each) => each.frame.messageId)).toEqual(["m1", "m2"]);
    await reply.end("", true, [], { answer: false });
    expect(committed).toEqual([]);
    expect(reply.committed).toBe(0);
  });

  test("a reply past MAX_TEXT that the check lets stand is committed in order when it ends", async () => {
    const { reply, committed } = gated();
    await reply.append("word ".repeat(Math.ceil((MAX_TEXT + 500) / 5)));
    expect(committed).toEqual([]);
    await reply.end("", true, [], { answer: true });
    expect(committed.map((message) => message.messageId)).toEqual(["m1", "m2"]);
  });

  // Guard G4: a short last paragraph waits for the reply's end, so an optional offer can be cut from it before any of it shows.
  test("a short last paragraph is held until the reply ends when an offer may be cut (holdsOffer), and a long one is not", async () => {
    const { reply, sent, committed } = gated({ offer: true });
    await reply.append(`${Long.trim()}\n\n`);
    await reply.append("Want me to ");
    await reply.append("check back?");
    const shown = (): string => sent.map((each) => each.frame.text).join("");
    expect(shown()).toBe(Long.trim());
    expect(shown()).not.toContain("Want me");
    await reply.end(`${Long.trim()}\n\nWant me to check back?`, true, [], { answer: true });
    expect(committed[0]?.text).toBe(`${Long.trim()}\n\nWant me to check back?`);
    expect(shown()).toContain("Want me to check back?");
  });

  test("an end the host cut is neither sent nor committed", async () => {
    const { reply, sent, committed } = gated({ offer: true });
    await reply.append(`${Long.trim()}\n\nWant me to check back?`);
    await reply.end(Long.trim(), true, [], { answer: true, cut: Long.trim() });
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: Long.trim() }]);
    expect(sent.map((each) => each.frame.text).join("")).not.toContain("Want me");
  });

  test("a paragraph past the offer hold streams as it is written", async () => {
    const { reply, sent } = gated({ offer: true });
    await reply.append(`${Long.trim()}\n\n${"More detail follows here. ".repeat(12)}`);
    expect(sent.map((each) => each.frame.text).join("")).toContain("More detail follows here. More detail");
  });
});

describe("the one reply boundary reads the shape of links and tokens, in lab only", () => {
  /** A lab writer: it drops non-replies and commits through the boundary, with the line code gives a reply left with no words. */
  function lab(emptied?: () => string | undefined): { writer: ReplyWriter; deltas: DeltaFrame[]; committed: SyloMessage[] } {
    const deltas: DeltaFrame[] = [];
    const committed: SyloMessage[] = [];
    let next = 0;
    const target = {
      send: (frame: DeltaFrame) => deltas.push(frame),
      commit: async (message: SyloMessage) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
      ...(emptied === undefined ? {} : { emptied }),
    };
    return { writer: new ReplyWriter(target, { dropsNonReplies: () => true, plainLinks: () => true }), deltas, committed };
  }
  const None = "I have nothing for that.";

  test("G12-e: an internal address is its text, an empty one is gone, and an http, mailto or tel address stays", () => {
    expect(withoutInternalLinks("Open [the note](sylo://note/4) now.")).toBe("Open the note now.");
    expect(withoutInternalLinks("a [](sylo://noop) b")).toBe("a b");
    expect(withoutInternalLinks("[x](sylo://open/1)")).toBe("x");
    expect(withoutInternalLinks('[x](<sylo://open/1> "title")')).toBe("x");
    expect(withoutInternalLinks("<sylo://noop>")).toBe("");
    expect(withoutInternalLinks("see [x](/relative/page) and [y](#anchor)")).toBe("see x and y");
    for (const kept of [
      "[site](https://example.com/a?b=(c))",
      "[site](HTTP://example.com)",
      "[mail](mailto:a@b.co)",
      "[call](tel:+15551234)",
      "<https://example.com>",
    ]) {
      expect(withoutInternalLinks(kept)).toBe(kept);
    }
    expect(withoutInternalLinks("an image ![alt](https://example.com/a.png) stays")).toBe("an image ![alt](https://example.com/a.png) stays");
  });

  test("G12-e: an image or a reference-style link to an internal address is its text; one to a page stays; the person's own typed brackets stay", () => {
    expect(withoutInternalLinks("an image ![alt](sylo://img/1) here")).toBe("an image alt here");
    expect(withoutInternalLinks("![](sylo://img/1)")).toBe("");
    expect(withoutInternalLinks("[![i](https://example.com/i.png)](sylo://y) ok")).toBe("![i](https://example.com/i.png) ok");
    expect(withoutInternalLinks("[![i](sylo://i)](sylo://y)")).toBe("i");
    expect(withoutInternalLinks("Open [x][1] now.\n\n[1]: sylo://open/1")).toBe("Open x now.\n\n");
    expect(withoutInternalLinks('See [x][One] and [y][] and ![z][img].\n[one]: <sylo://a> "t"\n[y]: /relative\n[img]: sylo://i')).toBe(
      "See x and y and z.\n\n",
    );
    expect(withoutInternalLinks("Open [site][a] now.\n\n[a]: https://example.com")).toBe("Open [site][a] now.\n\n[a]: https://example.com");
    expect(withoutInternalLinks("![alt][a]\n[a]: https://example.com/a.png")).toBe("![alt][a]\n[a]: https://example.com/a.png");
    expect(withoutInternalLinks("a list [1][2] and [x][nope]\n\n[1]: https://example.com")).toBe("a list [1][2] and [x][nope]\n\n[1]: https://example.com");
    expect(withoutInternalLinks("Type `[x][1]` and\n```\n[1]: sylo://a\n```\nnote [y][1]")).toBe("Type `[x][1]` and\n```\n[1]: sylo://a\n```\nnote [y][1]");
    expect(committedText("[x][1]\n[1]: sylo://open/1", true)).toBe("x");
    expect(committedText("![a][1]\n[1]: sylo://img", true)).toBe("a");
    expect(committedText("[x][1]\n[1]: sylo://open/1")).toBe("[x][1]\n[1]: sylo://open/1");
    expect(withoutInternalLinks(`${"![a](https://e.com/a.png)".repeat(300)}[`)).toContain("![a]");
  });

  test("G12-e: code is left as written", () => {
    expect(withoutInternalLinks("Type `[x](sylo://a)` here")).toBe("Type `[x](sylo://a)` here");
    // biome-ignore lint/security/noSecrets: a fence written out, which only looks random.
    expect(withoutInternalLinks("```\n[x](sylo://a)\n```")).toBe("```\n[x](sylo://a)\n```");
  });

  test("G12-e: a message with nothing left once its internal links are read away is no message; any other text, whatever its marks or words, stands", () => {
    expect(committedText("[](sylo://noop)", true)).toBe("");
    expect(committedText("...", true)).toBe("...");
    expect(committedText("SILENT", true)).toBe("SILENT");
    expect(committedText("NO_REPLY", true)).toBe("NO_REPLY");
    expect(committedText("OK", true)).toBe("OK");
    expect(committedText("7", true)).toBe("7");
    expect(committedText("[x](sylo://open/1)", true)).toBe("x");
  });

  test("G12-g: the default commits as it did: links, marks and a control token untouched", () => {
    expect(committedText("[](sylo://noop)")).toBe("[](sylo://noop)");
    expect(committedText("Open [x](sylo://open/1)")).toBe("Open [x](sylo://open/1)");
    expect(committedText("SILENT")).toBe("SILENT");
  });

  test("a link split across deltas never reaches a delta as its address, and the message is the plain words", async () => {
    const { writer: reply, deltas, committed } = lab(() => None);
    for (const piece of ["Open [the ", "note](syl", "o://note/4) and ", "[](sylo://noop) done."]) {
      await reply.append(piece);
    }
    await reply.end("Open [the note](sylo://note/4) and [](sylo://noop) done.", true);
    expect(deltas.map((frame) => frame.text).join("")).not.toContain("sylo://");
    expect(committed.map((message) => message.text)).toEqual(["Open the note and done."]);
  });

  test("a reply of one empty internal link streams nothing and is the line the target gives, as the first message", async () => {
    const { writer: reply, deltas, committed } = lab(() => None);
    await reply.append("[](sylo://");
    await reply.append("noop)");
    await reply.end("[](sylo://noop)", true);
    expect(deltas).toEqual([]);
    expect(committed).toEqual([{ from: "sylo", messageId: "m1", text: None }]);
  });

  test("with no line from the target (a follow-up, a reaction, a greeting), an emptied reply is no message", async () => {
    const { writer: reply, committed } = lab();
    await reply.append("[](sylo://noop)");
    await reply.end("[](sylo://noop)", true);
    expect(committed).toEqual([]);
  });

  test("the line stands in only for a reply that said nothing before it: an earlier message of the run is the answer", async () => {
    const { writer: reply, committed } = lab(() => None);
    await reply.append("Done, it is set.");
    await reply.end("Done, it is set.", true);
    await reply.append("[](sylo://noop)");
    await reply.end("[](sylo://noop)", true);
    expect(committed.map((message) => message.text)).toEqual(["Done, it is set."]);
  });

  test("a reply of words that say nothing is the model's reply: it is delivered, and the emptied line is not asked for", async () => {
    const asked = vi.fn(() => None);
    const { writer: reply, committed } = lab(asked);
    await reply.append("Nothing to add.");
    await reply.end("Nothing to add.", true);
    await reply.append("SILENT");
    await reply.end("SILENT", true);
    expect(committed.map((message) => message.text)).toEqual(["Nothing to add.", "SILENT"]);
    expect(asked).not.toHaveBeenCalled();
  });

  test("G12-g: a default writer streams and commits a link as the model wrote it", async () => {
    const { writer: reply, deltas, committed } = writer(() => true);
    await reply.append("Open [x](sylo://open/1)");
    await reply.end("Open [x](sylo://open/1)", true);
    expect(deltas.map((frame) => frame.text).join("")).toBe("Open [x](sylo://open/1)");
    expect(committed.map((message) => message.text)).toEqual(["Open [x](sylo://open/1)"]);
  });
});

describe("note references in a lab reply", () => {
  test("cuts a note's number said as a note, a leading marker and an (id N), and keeps a hashtag and a step number", () => {
    expect(committedText("It is saved: note #21 has you in Porto.", true)).toBe("It is saved: has you in Porto.");
    expect(committedText("Got it, saved #19 for PLC.", true)).toBe("Got it, saved for PLC.");
    expect(committedText("Their locker is B12 (id 4).", true)).toBe("Their locker is B12.");
    expect(committedText("Move it to #rome, then do Step #2 of the form.", true)).toBe("Move it to #rome, then do Step #2 of the form.");
  });

  test("keeps a list line that opens with a number", () => {
    const list = "Your picks:\n#1 pick: the aisle seat\n1. the window seat";
    expect(committedText(list, true)).toBe(list);
  });

  test("leaves the default mode's words as they are", () => {
    expect(committedText("See note #21.", false)).toBe("See note #21.");
  });
});

describe("a reply the instruction cut leaves with nothing (`ReplyWriterOptions.instructed`)", () => {
  /** A writer for a turn where code confirmed standing behaviour: `lab` gives it lab's reply options and a target that shows progress, as a lab turn's has. */
  function instructed(mode: true | "claims", lab: boolean) {
    const deltas: DeltaFrame[] = [];
    const committed: SyloMessage[] = [];
    let next = 0;
    const target = {
      send: (frame: DeltaFrame) => void deltas.push(frame),
      commit: async (message: SyloMessage) => void committed.push(message),
      newMessageId: () => `m${++next}`,
      ...(lab ? { progress: () => () => {}, emptied: () => undefined } : {}),
    };
    const reply = new ReplyWriter(target, {
      instructed: () => mode,
      ...(lab ? { dropsNonReplies: () => true, plainLinks: () => true } : {}),
    });
    return { reply, deltas, committed };
  }
  /** The deltas sent under an id no message frame ever ended: words left on the person's screen until a reload. */
  const ghosts = (deltas: readonly DeltaFrame[], committed: readonly SyloMessage[]): string[] =>
    deltas.filter((frame) => !committed.some((message) => message.messageId === frame.messageId)).map((frame) => frame.text);

  for (const lab of [true, false]) {
    test(`${lab ? "lab" : "a writer without progress"}: an acknowledgement the cut takes whole streams nothing, so no bubble is left that no message ends`, async () => {
      const { reply, deltas, committed } = instructed(true, lab);
      for (const piece of ["Got it, aisle seats ", "from now on."]) {
        await reply.append(piece);
      }
      await reply.end("Got it, aisle seats from now on.", true);
      expect(committed).toEqual([]);
      expect(ghosts(deltas, committed)).toEqual([]);
    });

    test(`${lab ? "lab" : "a writer without progress"}: a claim the cut takes whole streams nothing either`, async () => {
      const { reply, deltas, committed } = instructed("claims", lab);
      await reply.append("I've made that my standing rule.");
      await reply.end("I've made that my standing rule.", true);
      expect(committed).toEqual([]);
      expect(ghosts(deltas, committed)).toEqual([]);
    });
  }

  test("a reply with a sentence the cut keeps streams from that sentence on, and its message frame ends every delta", async () => {
    const { reply, deltas, committed } = instructed(true, false);
    await reply.append("Got it, aisle seats from now on. ");
    expect(deltas).toEqual([]);
    await reply.append("17 times 23 is 391. ");
    expect(deltas.length).toBeGreaterThan(0);
    await reply.append("Want the working?");
    await reply.end("Got it, aisle seats from now on. 17 times 23 is 391. Want the working?", true);
    expect(committed.map((message) => message.text)).toEqual(["17 times 23 is 391. Want the working?"]);
    expect(ghosts(deltas, committed)).toEqual([]);
  });

  test("a Chinese reply streams from its first kept sentence: a full stop of that script ends a sentence", async () => {
    // biome-ignore lint/security/noSecrets: Chinese words, not a secret.
    const [today, tomorrow, rain] = ["今天北京晴，最高二十度。", "明天", "有雨！"];
    const { reply, deltas, committed } = instructed(true, false);
    await reply.append("Got it. ");
    expect(deltas).toEqual([]);
    await reply.append(today);
    await reply.append(tomorrow);
    expect(deltas.length).toBeGreaterThan(0);
    await reply.append(rain);
    await reply.end(`Got it. ${today}${tomorrow}${rain}`, true);
    expect(committed.map((message) => message.text)).toEqual([`${today}${tomorrow}${rain}`]);
    expect(ghosts(deltas, committed)).toEqual([]);
  });

  test("a turn where code confirmed nothing streams as it always did", async () => {
    const { writer: reply, deltas, committed } = writer();
    await reply.append("Got it, aisle seats from now on.");
    expect(deltas.map((frame) => frame.text)).toEqual(["Got it, aisle seats from now on."]);
    await reply.end("Got it, aisle seats from now on.", true);
    expect(committed.map((message) => message.text)).toEqual(["Got it, aisle seats from now on."]);
  });
});
