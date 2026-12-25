import { describe, expect, it } from "vitest";
import {
  announcedText,
  plainText,
  QUOTE_MAX,
  quotedHead,
  quoteOf,
  replyInput,
  selectedPart,
  splitReply,
  syloBubbleLabel,
  whoseQuote,
  whoseQuoteBefore,
  withReply,
} from "./reply";

describe("a reply's quote", () => {
  it("quotes a short message whole, on one line, without its Markdown", () => {
    expect(quoteOf("I found **4 flights**.\n\nTAP 1331 is my pick.")).toBe("I found 4 flights. TAP 1331 is my pick.");
  });

  it("cuts a long one at a word, with an ellipsis", () => {
    const quote = quoteOf(`${"word ".repeat(80)}end`);
    expect(quote.length).toBeLessThanOrEqual(QUOTE_MAX + 1);
    expect(quote.endsWith("word…")).toBe(true);
  });
});

describe("withReply and splitReply", () => {
  it("send the quote above your words, and read it back apart from them", () => {
    const sent = withReply("Which one is cheapest?", "I found 4 flights that skip the overnight leg.");
    expect(sent).toBe("> I found 4 flights that skip the overnight leg.\n\nWhich one is cheapest?");
    expect(splitReply(sent)).toEqual({ quote: "I found 4 flights that skip the overnight leg.", body: "Which one is cheapest?" });
  });

  it("keep a quote of several lines", () => {
    expect(splitReply("> one\n> two\n\nok")).toEqual({ quote: "one\ntwo", body: "ok" });
  });

  it("read a message with no quote, or only a quote, as plain words", () => {
    for (const text of ["Plan a weekend in Lisbon", "> just a quote", "> a quote\n\n   ", "words\n> later\n\nmore"]) {
      expect(splitReply(text)).toEqual({ quote: null, body: text });
    }
  });
});

describe("announcedText", () => {
  const block = 'root = Stack([c])\nc = Checklist("To do", ["Buy oat milk", "Call the plumber"])';

  it("reads a block as its plain text, in a fence or between tags, and never as its statements", () => {
    for (const [open, close] of [
      ["```sylo-ui", "```"],
      ["<sylo ui show>", "</sylo>"],
    ] as const) {
      const said = announcedText(`Two from you:\n${open}\n${block}\n${close}\nThat is 12 on your To Do.`);
      expect(said).not.toMatch(/root = Stack|Checklist\(|<\/?sylo|```/);
      expect(said).toContain("Buy oat milk");
      expect(said).toContain("That is 12 on your To Do.");
      expect(said).not.toContain("\n");
    }
  });
});

describe("plainText", () => {
  it("drops emphasis, code marks, headings, links and quote marks, and keeps list items as bullets", () => {
    expect(plainText("## Flights\n**TAP 1331** is `nonstop`, see [the fare](https://example.com).\n- one\n* two\n> said")).toBe(
      "Flights\nTAP 1331 is nonstop, see the fare.\n• one\n• two\nsaid",
    );
  });

  it("leaves words with underscores inside them alone", () => {
    expect(plainText("snake_case_name and a_b_c")).toBe("snake_case_name and a_b_c");
  });

  it('reads a link whose address holds a bracket pair as its label (the screen reader said "the docs)")', () => {
    const text = "Also [the docs](https://en.wikipedia.org/wiki/Python_(programming_language)) or [ab](https://example.com/a_b_(c)).";
    expect(plainText(text)).toBe("Also the docs or ab.");
    expect(syloBubbleLabel("Sylo", text)).toBe("Sylo: Also the docs or ab.");
    expect(
      announcedText(`${text}\n\n| Page | Link |\n| --- | --- |\n| Python | [Python docs](https://en.wikipedia.org/wiki/Python_(programming_language)) |`),
    ).toBe("Also the docs or ab. Page | Link Python | Python docs");
  });

  it("says a table cell's bare address as the screen shows it (no https://), while Copy and the quote keep it whole", () => {
    const table = "| Page | Link |\n| --- | --- |\n| Bare | https://example.com/bare_(x) |";
    expect(syloBubbleLabel("Sylo", table)).toBe("Sylo: Page | Link\nBare | example.com/bare_(x)");
    expect(announcedText(table)).toBe("Page | Link Bare | example.com/bare_(x)");
    expect(plainText(table)).toBe("Page | Link\nBare | https://example.com/bare_(x)");
  });
});

describe("your Sylo's replies (client protocol, rule 261)", () => {
  it("are read apart from their quote, the same way yours are", () => {
    expect(splitReply("> is the dentist on friday?\n\nYes, at 10.")).toEqual({ quote: "is the dentist on friday?", body: "Yes, at 10." });
  });

  it("know whose message they answer, the latest whose words the quote opens, a reply's own quote aside", () => {
    const earlier = [
      { who: "sylo" as const, text: "I found **two** flights: the 9:05 and the 13:40." },
      { who: "you" as const, text: "> I found two flights: the 9:05 and the 13:40.\n\nWhich is cheapest?" },
    ];
    expect(whoseQuote("Which is cheapest?", earlier)).toBe("you");
    expect(whoseQuote("I found two flights: the 9:05 and the 13:40.", earlier)).toBe("sylo");
    expect(whoseQuote(quoteOf(`${"word ".repeat(80)}end`), [{ who: "you", text: `${"word ".repeat(80)}end` }])).toBe("you");
    expect(whoseQuote("something never said", earlier)).toBeNull();
    expect(whoseQuote("", earlier)).toBeNull();
  });

  it("look only at the rows before their own, yours and your Sylo's", () => {
    const items = [
      { kind: "user", id: "a", text: "is it friday?" },
      { kind: "card", id: "b" },
      { kind: "assistant", id: "c", text: "> is it friday?\n\nYes." },
      { kind: "assistant", id: "d", text: "is it friday? asked twice" },
    ];
    expect(whoseQuoteBefore("is it friday?", items, "c")).toBe("you");
    expect(whoseQuoteBefore("is it friday?", items, "zz")).toBe("sylo");
  });

  it("say over the quote whom it answered, and to a screen reader what it answered", () => {
    expect(quotedHead("you", "Sylo", "sylo")).toBe("You replied to Sylo");
    expect(quotedHead("sylo", "Sylo", "you")).toBe("Sylo replied to you");
    expect(quotedHead("sylo", "Sylo", "sylo")).toBe("Sylo replied");
    expect(quotedHead("sylo", "Sylo", null)).toBe("Sylo replied");
    expect(syloBubbleLabel("Sylo", "> is it friday?\n\nYes, **at 10**.")).toBe("Sylo, replying to “is it friday?”: Yes, at 10.");
    expect(syloBubbleLabel("Sylo", "Yes, **at 10**.")).toBe("Sylo: Yes, at 10.");
  });
});

describe("a reply to the words selected in a message", () => {
  const text = "I found **two** flights:\n\n1. TAP 1331, 9:05\n2. Iberia 3100, 13:40";
  const message = { id: "s:m-1", who: "sylo" as const, text };

  it("quotes those words on one line, and keeps them as they were selected", () => {
    expect(replyInput(message, " TAP 1331, 9:05\n2. Iberia 3100 ")).toEqual({
      kind: "reply",
      label: "TAP 1331, 9:05 2. Iberia 3100",
      messageId: "s:m-1",
      who: "sylo",
      selected: "TAP 1331, 9:05\n2. Iberia 3100",
    });
  });

  it("reads no Markdown in them: they are what the screen drew", () => {
    expect(replyInput({ ...message, text: "Type `*args*` there" }, "*args*")?.label).toBe("*args*");
  });

  it("is an ordinary reply when nothing is selected, or all of it is", () => {
    const whole = replyInput(message);
    expect(whole).not.toHaveProperty("selected");
    for (const selected of ["", " \n", plainText(text), "I found two flights:\n1.\nTAP 1331, 9:05\n2.\nIberia 3100, 13:40"]) {
      expect(replyInput(message, selected)).toEqual(whole);
    }
  });

  it("shows a long selection cut, and sends one past the frame's limit as its start and its end", () => {
    const words = Array.from({ length: 400 }, (_, n) => `word${n}`).join(" ");
    const input = replyInput({ ...message, text: `Before. ${words} After.` }, words);
    expect(input?.label.length).toBeLessThanOrEqual(QUOTE_MAX + 1);
    expect(input?.label.endsWith("…")).toBe(true);
    expect(input?.selected?.length).toBeLessThanOrEqual(1024);
    expect(input?.selected).toMatch(/^word0 word1 .*….* word399$/);
  });

  it("never cuts an emoji in half", () => {
    const cut = selectedPart("a message", "👍".repeat(1000));
    expect(cut?.isWellFormed()).toBe(true);
    expect(cut).toMatch(/^(👍)+…(👍)+$/u);
    expect(replyInput(message, `a${"👍".repeat(1000)}`)?.label.isWellFormed()).toBe(true);
  });
});
