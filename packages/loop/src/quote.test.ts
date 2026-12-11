// Replies that quote a message (the client protocol, rule 261), as the loop reads and writes them. The cases mirror the app's
// `features/chat/reply.test.ts`, so the two sides keep agreeing on the shape.
import { describe, expect, test } from "vitest";
import { bodyOf, holdsWords, isReferenceQuote, QUOTE_MAX, quoteOf, quotes, quotesMessage, splitQuoted, withoutTaskReference, withQuote } from "./quote.ts";

describe("a reply's quote", () => {
  test("quotes a short message whole, on one line, without its Markdown", () => {
    expect(quoteOf("I found **4 flights**.\n\nTAP 1331 is my pick.")).toBe("I found 4 flights. TAP 1331 is my pick.");
  });

  test("cuts a long one at a word, with an ellipsis", () => {
    const quote = quoteOf(`${"word ".repeat(80)}end`);
    expect(quote.length).toBeLessThanOrEqual(QUOTE_MAX + 1);
    expect(quote.endsWith("word…")).toBe(true);
  });

  test("quotes a reply by its own words, never the quote it carries", () => {
    expect(quoteOf("> is it friday?\n\nYes, at 10.")).toBe("Yes, at 10.");
  });
});

describe("withQuote and splitQuoted", () => {
  test("write the quote above the words, and read it back apart from them", () => {
    const sent = withQuote("I found 4 flights that skip the overnight leg.", "Which one is cheapest?");
    expect(sent).toBe("> I found 4 flights that skip the overnight leg.\n\nWhich one is cheapest?");
    expect(splitQuoted(sent)).toEqual({ quote: "I found 4 flights that skip the overnight leg.", body: "Which one is cheapest?" });
    expect(splitQuoted("> one\n> two\n\nok")).toEqual({ quote: "one\ntwo", body: "ok" });
  });

  test("read a message with no quote, or only a quote, as plain words", () => {
    for (const text of ["Plan a weekend in Lisbon", "> just a quote", "> a quote\n\n   ", "words\n> later\n\nmore"]) {
      expect(splitQuoted(text)).toEqual({ quote: undefined, body: text });
      expect(bodyOf(text)).toBe(text);
    }
  });
});

describe("finding the message a quote or a few words name", () => {
  test("a quote names the message whose own words it opens, whatever their Markdown, case or quotation marks", () => {
    expect(quotes("I found two flights: the 9:05…", "I found **two** flights: the 9:05 and the 13:40.")).toBe(true);
    expect(quotes("he said “ok”", 'He said "ok" then left.')).toBe(true);
    expect(quotes("the 9:05", "I found two flights: the 9:05 and the 13:40.")).toBe(false);
    expect(quotes("", "anything")).toBe(false);
    // A reply's quote isn't its words: quoting the quote names the message quoted first, not the reply.
    expect(quotes("is it friday?", "> is it friday?\n\nYes.")).toBe(false);
  });

  test("a few words name a message that holds them anywhere in its own words", () => {
    expect(holdsWords("Is the **dentist** on Friday?", "dentist on friday")).toBe(true);
    expect(holdsWords("Is the dentist on Friday?", "Dentist on Saturday")).toBe(false);
    expect(holdsWords("> the dentist\n\nYes.", "dentist")).toBe(false);
    expect(holdsWords("anything", "   ")).toBe(false);
  });
});

describe("the message a quote names", () => {
  const long = `${"Want me to install it and set it up the way you like? ".repeat(6)}Say yes.`;

  test("is the one whose whole words a quote without an ellipsis is, and the one a cut quote opens", () => {
    expect(quotesMessage(quoteOf("**Not there.** Want me to install it?"), "**Not there.** Want me to install it?")).toBe(true);
    expect(quotesMessage("Not there.", "Not there. Want me to install it?")).toBe(false);
    expect(quotesMessage("N", "Not there.")).toBe(false);
    expect(quoteOf(long).endsWith("…")).toBe(true);
    expect(quotesMessage(quoteOf(long), long)).toBe(true);
    expect(quotesMessage(quoteOf(long), `${long} And more.`)).toBe(true);
    expect(quotesMessage("…", long)).toBe(false);
  });

  test("is read through the quote a message opens with, as its own words are", () => {
    expect(quotesMessage("Booked for 8.", "> Which table?\n\nBooked for 8.")).toBe(true);
  });
});

describe("a reference chip's line", () => {
  // the app's `referenceQuote`: "About this <kind>: <label>" for these kinds; a reply's own quote is the message's words
  test("is told by its shape, for every kind of thing the app builds it for", () => {
    for (const noun of ["fact", "routine", "idea", "post", "task", "document", "hub item"]) {
      expect(isReferenceQuote(`About this ${noun}: Fix the build`)).toBe(true);
    }
    expect(isReferenceQuote("Nope, no cowsay on this machine. Want me to install it?")).toBe(false);
    expect(isReferenceQuote("About this: nothing")).toBe(false);
  });
});

describe("a run's mail", () => {
  test("holds the words of a reply aimed at it without the line that says which task it is about", () => {
    expect(withoutTaskReference("> About this task: Log into Wise\n\ncontinue with this")).toBe("continue with this");
    expect(withoutTaskReference("> About this task: Log into Wise\n\nabout this task: x")).toBe("about this task: x");
  });

  test("keeps a chip about anything else, which the task read before", () => {
    expect(withoutTaskReference("> About this document: Q3 plan\n\nsummarise it")).toBe("> About this document: Q3 plan\n\nsummarise it");
    expect(withoutTaskReference("> About this task: a\n> About this fact: b\n\nhi")).toBe("> About this task: a\n> About this fact: b\n\nhi");
  });

  test("keeps a reply's own quote and a message with none as they are", () => {
    expect(withoutTaskReference("> Booked for 8.\n\nthanks")).toBe("> Booked for 8.\n\nthanks");
    expect(withoutTaskReference("continue")).toBe("continue");
    expect(withoutTaskReference("> About this task: Log into Wise")).toBe("> About this task: Log into Wise");
  });
});
