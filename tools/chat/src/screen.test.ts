import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { plain, streamStyle } from "./render.ts";
import { TerminalScreen } from "./screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const REPLY = [
  'Short answer: it depends on what you value. The 1990s side won "for decisive control of the midfield" in most accounts.',
  "",
  "The later side had:",
  "- more depth on the bench",
  "- a better record against the top sides",
  "",
  "Want the numbers?",
].join("\n");
// biome-ignore lint/security/noSecrets: Japanese, a joined emoji, an emoji with its presentation selector and Korean, which only look random.
const WIDE_REPLY = "日本語のテキスト👨‍👩‍👧 and ☀️ then 한국어 too";
// biome-ignore lint/security/noSecrets: Japanese, which only looks random.
const WIDE_TYPED = "東京の天気は？";

/** A screen on a terminal `columns` wide, with the person's keys going in through `type` and the lines readline takes kept in `taken`. */
function open(columns: number): { terminal: VirtualTerminal; screen: TerminalScreen; taken: string[]; type: (keys: string) => Promise<void> } {
  const terminal = new VirtualTerminal(columns);
  const input = new PassThrough();
  const screen = new TerminalScreen(input, terminal, streamStyle(plain));
  const taken: string[] = [];
  screen.readline.on("line", (line) => taken.push(line));
  const type = async (keys: string): Promise<void> => {
    input.write(keys);
    await setImmediate();
  };
  return { terminal, screen, taken, type };
}

/** `text` in pieces of `size` code points, cutting words, surrogate-free characters and joined emoji wherever they fall. */
function pieces(text: string, size: number): string[] {
  const characters = [...text];
  const parts: string[] = [];
  for (let index = 0; index < characters.length; index += size) {
    parts.push(characters.slice(index, index + size).join(""));
  }
  return parts;
}

describe("your Sylo's messages as they stream", () => {
  it("writes a reply longer than three rows once, paragraphs and all, however finely it streams", () => {
    const { terminal, screen } = open(40);
    screen.setPrompt("thinking › ");
    screen.print(["sylo-chat", "#11 you: who was better?"]);
    for (const part of pieces(REPLY, 3)) {
      screen.stream("m-1", part);
    }
    screen.setPrompt("idle › ");
    expect(screen.endStream("m-1", " #12")).toBe(true);
    expect(terminal.lines).toEqual([
      "sylo-chat",
      "#11 you: who was better?",
      'your Sylo: Short answer: it depends on what you value. The 1990s side won "for decisive control of the midfield" in most accounts.',
      "",
      "   The later side had:",
      "   - more depth on the bench",
      "   - a better record against the top sides",
      "",
      "   Want the numbers? #12",
      "idle ›",
    ]);
    expect(terminal.screen.slice(2, 7)).toEqual([
      "your Sylo: Short answer: it depends on w",
      'hat you value. The 1990s side won "for d',
      'ecisive control of the midfield" in most',
      " accounts.",
      "",
    ]);
  });

  it("writes wide characters and joined emoji once, wherever a piece or a row ends, and erases wide typed text it takes", async () => {
    const { terminal, screen, taken, type } = open(13);
    screen.setPrompt("idle › ");
    screen.print(["sylo-chat"]);
    for (const part of pieces(WIDE_REPLY, 2)) {
      screen.stream("m-1", part);
    }
    screen.endStream("m-1", " #3");
    await type(WIDE_TYPED);
    // The prompt and three wide characters fill the 13 columns exactly; the rest wraps.
    expect(terminal.screen.slice(-2)).toEqual([`idle › ${WIDE_TYPED.slice(0, 3)}`, WIDE_TYPED.slice(3)]);
    await type("\r");
    expect(taken).toEqual([WIDE_TYPED]);
    screen.print([`#4 you: ${WIDE_TYPED}`]);
    expect(terminal.lines).toEqual(["sylo-chat", `your Sylo: ${WIDE_REPLY} #3`, `#4 you: ${WIDE_TYPED}`, "idle ›"]);
  });

  it("keeps what the person types out of a reply, and gives the rest of the reply once they've sent it", async () => {
    const { terminal, screen, taken, type } = open(60);
    screen.setPrompt("thinking › ");
    screen.print(["sylo-chat"]);
    screen.stream("m-1", "Here is a long");
    await type("wa");
    expect(terminal.lines).toEqual(["sylo-chat", "your Sylo: Here is a long", "thinking › wa"]);
    expect(terminal.cursor).toEqual([2, 13]);
    screen.stream("m-1", " answer that keeps");
    screen.stream("m-1", " going");
    expect(terminal.lines).toEqual(["sylo-chat", "your Sylo: Here is a long", "thinking › wa"]);
    await type("it\r");
    expect(taken).toEqual(["wait"]);
    screen.print(["#5 you: wait"]);
    screen.stream("m-1", " and going.");
    screen.setPrompt("idle › ");
    screen.endStream("m-1", " #6");
    expect(terminal.lines).toEqual(["sylo-chat", "your Sylo: Here is a long", "#5 you: wait", "your Sylo: … answer that keeps going and going. #6", "idle ›"]);
  });

  it("prints the tail of a message whose frame comes after the next message's words, on a line of its own", () => {
    const { terminal, screen } = open(60);
    screen.setPrompt("thinking › ");
    screen.print(["sylo-chat"]);
    screen.stream("m-1", "First paragraph.");
    // The second paragraph starts streaming before the first one's committed frame arrives (client protocol, rule 22).
    screen.stream("m-2", "Second");
    expect(screen.endStream("m-1", " #7")).toBe(true);
    screen.stream("m-2", " paragraph.");
    expect(screen.endStream("m-2", " #8")).toBe(true);
    expect(terminal.lines).toEqual(["sylo-chat", "your Sylo: First paragraph.", "your Sylo: Second", "   #7", "your Sylo: … paragraph. #8", "thinking ›"]);
  });

  it("prints a reply that ends while the person is typing above what they typed, and leaves their text as it was", async () => {
    const { terminal, screen, type } = open(30);
    screen.setPrompt("idle › ");
    screen.print(["sylo-chat"]);
    await type("a draft that wraps past the edge");
    screen.stream("m-2", "Another reply,\nin two lines");
    expect(terminal.lines).toEqual(["sylo-chat", "idle › a draft that wraps past the edge"]);
    screen.endStream("m-2", " #7");
    expect(terminal.lines).toEqual(["sylo-chat", "your Sylo: Another reply,", "   in two lines #7", "idle › a draft that wraps past the edge"]);
    expect(terminal.cursor).toEqual([4, 9]);
  });

  it("goes on writing where it was when the terminal is resized mid-reply", () => {
    const { terminal, screen } = open(30);
    screen.setPrompt("thinking › ");
    screen.print(["sylo-chat"]);
    const parts = pieces(REPLY, 5);
    parts.forEach((part, index) => {
      screen.stream("m-1", part);
      if (index === 10) {
        terminal.resize(17);
      } else if (index === 30) {
        terminal.resize(52);
      }
    });
    screen.setPrompt("idle › ");
    screen.endStream("m-1", " #2");
    terminal.resize(24);
    expect(terminal.lines).toEqual([
      "sylo-chat",
      'your Sylo: Short answer: it depends on what you value. The 1990s side won "for decisive control of the midfield" in most accounts.',
      "",
      "   The later side had:",
      "   - more depth on the bench",
      "   - a better record against the top sides",
      "",
      "   Want the numbers? #2",
      "idle ›",
    ]);
  });

  it("carries a reply on under lines printed in the middle of it, and prints whole one it never showed", () => {
    const { terminal, screen } = open(50);
    screen.setPrompt("thinking › ");
    screen.stream("m-1", "First half");
    screen.print(["#2 you: sorry, go on"]);
    screen.stream("m-1", " and the second.");
    screen.endStream("m-1", " #3");
    expect(screen.endStream("m-9", " #4")).toBe(false);
    screen.stream("m-5", "Cut off by a dropped connec");
    screen.dropStreams();
    screen.print(["· the connection dropped; trying again in 0.5s"]);
    screen.stream("m-5", "Cut off by a dropped connection, then streamed again.");
    screen.endStream("m-5", " #5");
    expect(terminal.lines).toEqual([
      "your Sylo: First half",
      "#2 you: sorry, go on",
      "your Sylo: … and the second. #3",
      "your Sylo: Cut off by a dropped connec",
      "· the connection dropped; trying again in 0.5s",
      "your Sylo: Cut off by a dropped connection, then streamed again. #5",
      "thinking ›",
    ]);
  });
});

describe("the prompt", () => {
  it("keeps the person's half-typed text under the lines printed above it, across a wrap, key by key", async () => {
    const { terminal, screen, taken, type } = open(20);
    screen.setPrompt("idle › ");
    screen.print(["sylo-chat"]);
    for (const key of "hey there, this wraps") {
      await type(key);
    }
    screen.print(["#1 your Sylo: Hello there!"]);
    expect(terminal.lines).toEqual(["sylo-chat", "#1 your Sylo: Hello there!", "idle › hey there, this wraps"]);
    expect(terminal.cursor).toEqual([4, 8]);
    screen.setPrompt("thinking › ");
    expect(terminal.lines.at(-1)).toBe("thinking › hey there, this wraps");
    await type("\r");
    expect(taken).toEqual(["hey there, this wraps"]);
    expect(terminal.lines).toEqual(["sylo-chat", "#1 your Sylo: Hello there!", "thinking ›"]);
    await type("\r");
    expect(terminal.lines).toEqual(["sylo-chat", "#1 your Sylo: Hello there!", "thinking ›"]);
  });

  it("stays put when the terminal is resized with nothing streaming", async () => {
    const { terminal, screen, type } = open(30);
    screen.setPrompt("idle › ");
    screen.print(["sylo-chat", "#1 your Sylo: a line long enough to wrap when narrow"]);
    await type("typed");
    terminal.resize(18);
    screen.print(["#2 your Sylo: after"]);
    expect(terminal.lines).toEqual(["sylo-chat", "#1 your Sylo: a line long enough to wrap when narrow", "#2 your Sylo: after", "idle › typed"]);
  });
});
