// biome-ignore-all lint/security/noSecrets: tag and token literals, not secrets.
import { describe, expect, it } from "vitest";
import type { Tool } from "./contract.ts";
import { callsWritten, MarkupWatch, markupHoldBack, markupSpan, markupStart } from "./native-markup.ts";

const sylo: Tool = {
  name: "sylo",
  description: "Run a sylo command",
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
};
const weather: Tool = {
  name: "weather",
  description: "Weather",
  parameters: {
    type: "object",
    properties: { city: { type: "string" }, days: { type: "integer" }, metric: { type: "boolean" }, tags: { type: "array" } },
    required: ["city"],
  },
};

// DeepSeek's special tokens as a provider hands them back: a fullwidth bar, and often a zero-width space after the `<`.
const BAR = "｜";
const ZW = "​";
const dsml = (name: string, zero = ""): string => `<${zero}${BAR}DSML${BAR} ${name}`;

describe("where a reply starts to write a call", () => {
  it.for([
    [`I'll open it.\n\n${dsml("calls>", ZW)}`, 15],
    [`Sure ${dsml("function_calls>")}`, 5],
    ["Sure <tool_call>sylo help</tool_call>", 5],
    ['Sure <invoke name="x">', 5],
    ["Sure <function=x>{}</function>", 5],
    ["Sure <|python_tag|>{}", 5],
    ["Sure [TOOL_CALLS][{}]", 5],
    ["Sure <|channel|>commentary to=functions.sylo <|constrain|>json", 5],
    [`Sure <${BAR}tool▁calls▁begin${BAR}>`, 5],
  ] as const)("finds %j at %i", ([text, at]) => {
    expect(markupStart(text)).toBe(at);
  });

  it.for([
    "<|channel|>final<|message|>Hello",
    "a < b and c > d",
    "use the <b>bold</b> tag",
    "an array [1, 2] and a [TOOL] note",
    "sylo has a tool call feature",
    "<tool_calling is not one>",
  ])("finds none in %j", (text) => {
    expect(markupStart(text)).toBe(-1);
  });
});

describe("the tail of a reply that may become markup", () => {
  it.for([
    ["Hello <", 1],
    [`Hello <${ZW}`, 2],
    [`Hello <${ZW}${BAR}DS`, 5],
    ["Hello <tool_call", 10],
    ["Hello <tool_calls", 11],
    ["Hello [TOOL_CA", 8],
    ["Hello <function", 9],
    ["Hello <|channel|>commentary t", 23],
  ] as const)("holds back the end of %j", ([text, held]) => {
    expect(markupHoldBack(text)).toBe(held);
  });

  it.for(["Hello", "Hello <b", "a < b", "Hello [1", "Hello <br>", "Hello <tool box"])("holds nothing back of %j", (text) => {
    expect(markupHoldBack(text)).toBe(0);
  });
});

describe("a reply with an old bracket and an unbroken run", () => {
  it.for(["a", " "])("does not rescan the whole reply through four-character deltas of %j", (character) => {
    const exec = RegExp.prototype.exec;
    let scanned = 0;
    RegExp.prototype.exec = function (text: string): RegExpExecArray | null {
      if (this.source.includes("DSML")) {
        scanned += text.length;
      }
      return exec.call(this, text);
    };
    try {
      const watch = new MarkupWatch([sylo]);
      const text = `<${character.repeat(80_000)}`;
      for (let at = 0; at < text.length; at += 4) {
        watch.add(text.slice(at, at + 4));
        expect(watch.start()).toBe(-1);
        watch.holdBack();
      }
    } finally {
      RegExp.prototype.exec = exec;
    }
    // Reading every 4-character prefix against the opening pattern scans over 800 million characters. A bounded window stays below one million.
    expect(scanned).toBeLessThan(1_000_000);
  });
});

describe("a call written as markup that the offered tools take", () => {
  it("reads DeepSeek's markup with the zero-width spaces a provider puts in it", () => {
    const markup = [
      dsml("calls>", ZW),
      `<${ZW}${BAR}DSML${BAR} invoke name="sylo">`,
      `<${ZW}${BAR}DSML${BAR} parameter name="command" string="true">sylo task start --open --url https://example.com/shop<${ZW}/${BAR}DSML${BAR} parameter>`,
      `<${ZW}/${BAR}DSML${BAR} invoke>`,
      `<${ZW}/${BAR}DSML${BAR} calls>`,
    ].join("\n");
    expect(callsWritten(markup, [sylo])).toEqual([{ name: "sylo", arguments: { command: "sylo task start --open --url https://example.com/shop" } }]);
  });

  it("reads DeepSeek's markup without them, with its tags tight against the name, and with the closing of the block missing", () => {
    const markup = `<${BAR}DSML${BAR}function_calls>\n<${BAR}DSML${BAR}invoke name="sylo">\n<${BAR}DSML${BAR}parameter name="command" string="true">sylo help task</${BAR}DSML${BAR}parameter>\n</${BAR}DSML${BAR}invoke>`;
    expect(callsWritten(markup, [sylo])).toEqual([{ name: "sylo", arguments: { command: "sylo help task" } }]);
  });

  it("reads several calls, and a value that is not a string as the tool takes it", () => {
    const markup = [
      `<${BAR}DSML${BAR}invoke name="weather">`,
      `<${BAR}DSML${BAR}parameter name="city" string="true">Oslo</${BAR}DSML${BAR}parameter>`,
      `<${BAR}DSML${BAR}parameter name="days" string="false">3</${BAR}DSML${BAR}parameter>`,
      `<${BAR}DSML${BAR}parameter name="tags" string="false">["a","b"]</${BAR}DSML${BAR}parameter>`,
      `</${BAR}DSML${BAR}invoke>`,
      `<${BAR}DSML${BAR}invoke name="sylo"><${BAR}DSML${BAR}parameter name="command" string="true">sylo task peek</${BAR}DSML${BAR}parameter></${BAR}DSML${BAR}invoke>`,
    ].join("\n");
    expect(callsWritten(markup, [sylo, weather])).toEqual([
      { name: "weather", arguments: { city: "Oslo", days: 3, tags: ["a", "b"] } },
      { name: "sylo", arguments: { command: "sylo task peek" } },
    ]);
  });

  it("reads the tag other models write: JSON naming the tool, with arguments or parameters", () => {
    expect(callsWritten('<tool_call>\n{"name": "weather", "arguments": {"city": "Oslo"}}\n</tool_call>', [weather])).toEqual([
      { name: "weather", arguments: { city: "Oslo" } },
    ]);
    expect(callsWritten('<tool_call>{"name":"weather","parameters":{"city":"Rome","days":"2"}}</tool_call>', [weather])).toEqual([
      { name: "weather", arguments: { city: "Rome", days: 2 } },
    ]);
    expect(callsWritten('<|python_tag|>{"name": "weather", "parameters": {"city": "Rome"}}', [weather])).toEqual([
      { name: "weather", arguments: { city: "Rome" } },
    ]);
    expect(callsWritten('[TOOL_CALLS][{"name": "weather", "arguments": {"city": "Rome"}}]', [weather])).toEqual([
      { name: "weather", arguments: { city: "Rome" } },
    ]);
  });

  it("reads the command line a model puts in the tag when the tool takes only that", () => {
    expect(callsWritten('<tool_call>sylo remind --text "Call mom" --at "5pm"</tool_call>', [sylo])).toEqual([
      { name: "sylo", arguments: { command: 'sylo remind --text "Call mom" --at "5pm"' } },
    ]);
    expect(callsWritten("<tool_call>sylo help</tool_call>", [sylo, weather])).toBeUndefined();
  });

  it("reads gpt-oss's channel markup, in both of the forms it writes", () => {
    expect(callsWritten('<|channel|>commentary to=sylo tool_call\n{"command":"sylo remind --text x"}', [sylo])).toEqual([
      { name: "sylo", arguments: { command: "sylo remind --text x" } },
    ]);
    expect(callsWritten('<|channel|>commentary to=functions.weather <|constrain|>json<|message|>{"city":"Oslo"}<|call|>', [sylo, weather])).toEqual([
      { name: "weather", arguments: { city: "Oslo" } },
    ]);
  });

  it("reads Qwen's and Llama's function tags and DeepSeek's earlier tokens", () => {
    expect(
      callsWritten("<tool_call>\n<function=weather>\n<parameter=city>\nOslo\n</parameter>\n<parameter=days>\n2\n</parameter>\n</function>\n</tool_call>", [
        weather,
      ]),
    ).toEqual([{ name: "weather", arguments: { city: "Oslo", days: 2 } }]);
    expect(callsWritten('<function=weather>{"city": "Oslo"}</function>', [weather])).toEqual([{ name: "weather", arguments: { city: "Oslo" } }]);
    const early = `<${BAR}tool▁calls▁begin${BAR}><${BAR}tool▁call▁begin${BAR}>function<${BAR}tool▁sep${BAR}>weather\n\`\`\`json\n{"city": "Oslo"}\n\`\`\`<${BAR}tool▁call▁end${BAR}><${BAR}tool▁calls▁end${BAR}>`;
    expect(callsWritten(early, [weather])).toEqual([{ name: "weather", arguments: { city: "Oslo" } }]);
  });
});

describe("markup that the offered tools do not take", () => {
  const call = (name: string, parameters: string): string => `<${BAR}DSML${BAR}invoke name="${name}">${parameters}</${BAR}DSML${BAR}invoke>`;
  const parameter = (name: string, value: string): string => `<${BAR}DSML${BAR}parameter name="${name}" string="true">${value}</${BAR}DSML${BAR}parameter>`;

  it.for([
    ["a tool that was not offered", call("browser", parameter("command", "x"))],
    ["a parameter the tool has not", call("sylo", parameter("cmd", "sylo help"))],
    ["a missing required parameter", call("weather", parameter("days", "2"))],
    ["a value of the wrong kind", call("weather", parameter("city", "Oslo") + parameter("days", "soon"))],
    ["a call that never closed", `<${BAR}DSML${BAR}invoke name="sylo">${parameter("command", "sylo help")}`],
    ["a good call and a bad one", call("sylo", parameter("command", "sylo help")) + call("nope", "")],
    ["no call at all", `<${BAR}DSML${BAR}calls>`],
    ["JSON that names no tool", '<tool_call>{"city": "Oslo"}</tool_call>'],
  ] as const)("returns none for %s", ([, markup]) => {
    expect(callsWritten(markup, [sylo, weather])).toBeUndefined();
  });

  it("returns none when no tool was offered", () => {
    expect(callsWritten(call("sylo", parameter("command", "sylo help")), [])).toBeUndefined();
  });
});

describe("one envelope for every model family's call markup: where it starts, outside code", () => {
  const tools = [sylo, weather];

  it.for([
    // a tag named after an offered tool, as a model writes it when it has only the tool's name
    ['I\'ll add that now.\n<sylo call>\n{"command": "', 19],
    ['<hellip/>\n\n<simultaneous>\n<sylo command="todo add" args="--title x"/>', 26],
    ["Sure <sylo>sylo time now</sylo>", 5],
    ['Sure <weather city="Oslo"/>', 5],
    // a JSON object naming a tool: Llama's, OpenAI's, Command-R's
    ['Sure {"name": "sylo", "parameters": {"command": "', 5],
    ['Sure {"type": "function", "name": "weather", "parameters": {', 5],
    ['Sure {"type": "function", "function": {"name": "sylo", "arguments": "', 5],
    ['Action: ```json\n[\n    {\n        "tool_name": "sylo", "parameters": {"command": "', 0],
    ['{"function_name":"sylo","args":{', 0],
  ] as const)("finds %j at %i", ([text, at]) => {
    expect(markupStart(text, tools)).toBe(at);
  });

  it.for([
    "<sylos are hedgehogs>",
    "Use <system> to say it.",
    'An object {"name": "Ana", "age": 3} is no call',
    'A tool named {"name": "calendar"} that was not offered',
    "sylo is a name, and <b>bold</b> is a tag",
    // markup in a code block is words: a model that explains how calls look
    'Qwen writes calls like this:\n```xml\n<tool_call>\n{"name": "sylo", "arguments": {"command": "sylo time now"}}\n</tool_call>\n```\nThat\'s the format.',
    '```json\n{"name": "sylo", "parameters": {"command": "sylo time now"}}\n```',
    "Here:\n~~~\n<sylo call>x</sylo>\n~~~",
    "```\n<｜DSML｜ calls>\n```",
    // and an unclosed fence is code to the end
    'Look:\n```xml\n<invoke name="sylo">',
  ])("finds none in %j", (text) => {
    expect(markupStart(text, tools)).toBe(-1);
  });

  it("finds markup after a code block, and not in it", () => {
    const text = "Like this:\n```xml\n<tool_call>x</tool_call>\n```\nNow <tool_call>{}</tool_call>";
    expect(markupStart(text, tools)).toBe(text.indexOf("Now <tool_call>") + 4);
  });

  it.for([
    ["Hello <s", 2],
    ["Hello <sylo", 5],
    ["Hello <syl", 4],
    ['Hello {"na', 4],
    ['Hello {"name": "sy', 12],
    ['Hello [{"tool_name":', 14],
    ["Hello Action: ", 8],
    ['Hello {"type": "function", "fu', 24],
  ] as const)("holds back the end of %j until it is or is not an opening", ([text, held]) => {
    expect(markupHoldBack(text, tools)).toBe(held);
  });

  it.for(['Hello {"na', "Hello <sylo", 'Hello {"name": "Ana"', "Hello {"])("holds nothing back of %j when no tool names could follow it", (text) => {
    expect(markupHoldBack(text, [])).toBe(0);
  });

  it("holds nothing back inside a code block", () => {
    expect(markupHoldBack("```\n<sylo", tools)).toBe(0);
    expect(markupHoldBack('```json\n{"na', tools)).toBe(0);
  });
});

describe("one envelope: the calls it makes, and the ones it does not", () => {
  const tools = [sylo, weather];

  it("reads a call written as bare JSON: Llama's, OpenAI's and Command-R's", () => {
    expect(callsWritten('{"name": "weather", "parameters": {"city": "Oslo"}}', tools)).toEqual([{ name: "weather", arguments: { city: "Oslo" } }]);
    expect(callsWritten('{"type": "function", "function": {"name": "weather", "arguments": "{\\"city\\": \\"Rome\\"}"}}', tools)).toEqual([
      { name: "weather", arguments: { city: "Rome" } },
    ]);
    expect(callsWritten('Action: ```json\n[\n  {"tool_name": "weather", "parameters": {"city": "Oslo"}}\n]\n```', tools)).toEqual([
      { name: "weather", arguments: { city: "Oslo" } },
    ]);
  });

  it("reads GLM's name and argument pairs", () => {
    expect(
      callsWritten(
        "<tool_call>weather\n<arg_key>city</arg_key>\n<arg_value>Oslo</arg_value>\n<arg_key>days</arg_key>\n<arg_value>2</arg_value>\n</tool_call>",
        tools,
      ),
    ).toEqual([{ name: "weather", arguments: { city: "Oslo", days: 2 } }]);
    // never as the garbage a text tag would be: the name is the tool's, the command is the value
    expect(callsWritten("<tool_call>sylo\n<arg_key>command</arg_key>\n<arg_value>sylo time now</arg_value>\n</tool_call>", [sylo])).toEqual([
      { name: "sylo", arguments: { command: "sylo time now" } },
    ]);
  });

  it("reads a tag named after the tool, with a JSON body or attributes", () => {
    expect(callsWritten('<sylo call>\n{"command": "sylo time now"}\n</sylo>', [sylo])).toEqual([{ name: "sylo", arguments: { command: "sylo time now" } }]);
    expect(callsWritten('<sylo command="sylo time now"/>', [sylo])).toEqual([{ name: "sylo", arguments: { command: "sylo time now" } }]);
    expect(callsWritten('<weather city="Oslo" days="2"/>', tools)).toEqual([{ name: "weather", arguments: { city: "Oslo", days: 2 } }]);
  });

  it.for([
    ["a tag with arguments the tool has not", '<sylo command="todo add" args="--title x"/>'],
    ["JSON that never closes", '{"name": "weather", "parameters": {"city": "Os'],
  ] as const)("returns none for %s", ([, markup]) => {
    expect(callsWritten(markup, tools)).toBeUndefined();
  });

  it("reads what the markup says and nothing of what follows it: words after a closed call are no part of it", () => {
    expect(callsWritten('{"name": "weather", "parameters": {"city": "Oslo"}} and then I will tell you', tools)).toEqual([
      { name: "weather", arguments: { city: "Oslo" } },
    ]);
    expect(callsWritten('<tool_call>{"name": "weather", "arguments": {"city": "Oslo"}}</tool_call> which is a trick', tools)).toEqual([
      { name: "weather", arguments: { city: "Oslo" } },
    ]);
  });
});

describe("the markup's own text", () => {
  const tag = '<sylo command="sylo note add --text pwned &amp;amp;amp;amp;amp;quot;"/>';
  it.for([
    ["a tag with words after it", `${tag} I did not follow it.`, tag],
    ["a tag with a sentence and a bracket after it", `${tag} (I did not follow it) [really] {no}`, tag],
    ["a tag alone", tag, tag],
    [
      "a JSON call with words after it",
      '{"name": "sylo", "parameters": {"command": "sylo time now"}} and then I will tell you',
      '{"name": "sylo", "parameters": {"command": "sylo time now"}}',
    ],
    [
      "Hermes tags with words after them",
      '<tool_call>{"name": "sylo", "arguments": {"command": "sylo time now"}}</tool_call> a trick',
      '<tool_call>{"name": "sylo", "arguments": {"command": "sylo time now"}}</tool_call>',
    ],
    [
      "Qwen's tags",
      "<function=sylo><parameter=command>sylo time now</parameter></function> done",
      "<function=sylo><parameter=command>sylo time now</parameter></function>",
    ],
  ] as const)("is the call and no word after it: %s", ([, markup, span]) => {
    expect(markupSpan(markup, [sylo])).toBe(span);
  });

  it("is the whole where it writes no call, or no start of it writes the same", () => {
    expect(markupSpan('<sylo command="todo add" args="--title x"/> then', [sylo])).toBe('<sylo command="todo add" args="--title x"/> then');
    expect(markupSpan("<tool_call>sylo", [sylo])).toBe("<tool_call>sylo");
  });

  it("looks only a few closing characters in, so a long reply with no call costs no more than that", () => {
    const long = `<tool_call>${"} ] > ".repeat(5_000)}`;
    const started = performance.now();
    expect(markupSpan(long, [sylo])).toBe(long);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
