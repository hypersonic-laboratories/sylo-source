// biome-ignore-all lint/security/noSecrets: page addresses and replies written out, which only look random.
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { committedText, ReplyWriter } from "./reply.ts";
import { ROUND_TWO_REPLIES } from "./reply-sources.fixtures.ts";
import {
  addressKey,
  holdFrom,
  type PageSeen,
  pagesOf,
  readSources,
  SOURCES_MOST,
  sourceBlockAt,
  sourcesTrailer,
  withoutSourceBlock,
  withoutSourcesTrailer,
  writtenAddresses,
} from "./reply-sources.ts";
import type { SyloMessage } from "./store.ts";

const page = (url: string, title: string, read = true): PageSeen => ({ url, title, host: new URL(url).hostname.replace(/^www\./u, ""), read });
const NODE = page("https://nodejs.org/en/download", "Node.js Download", true);
const SEAHAWKS = page("https://www.seahawks.com/news/recap", "Seahawks recap", true);
const ESPN = page("https://www.espn.com/nfl/game/_/gameId/1", "Game recap - ESPN", true);
const LINKS = /\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/gu;
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** `text` without the links a citation takes whole (the model's own, at a sentence's end), which the words rule reads as gone. */
const withoutEndLinks = (text: string): string =>
  text.replace(/(?:\s*(?:per|via|from|see|on|at|in|by|:|—|-)\s*)?\[[^\]\n]*\]\(https?:\/\/[^)\s]+\)(?=[ \t)]*(?:[.!?…]|\n|$))/giu, "");

/** The pages a fixture's own links name, as the work would have read them. */
function seenIn(text: string): PageSeen[] {
  return [...text.matchAll(LINKS)].map((match) => page(match[2] ?? "", match[1] ?? "", true));
}

describe("the words never lose a word, and a citation goes only as a whole", () => {
  test("a link in the words is its visible text, whatever the words around it", () => {
    expect(readSources("Per [the docs](https://example.com/d), first, then check [the api](https://example.com/a) for limits.", [])).toBe(
      "Per the docs, first, then check the api for limits.",
    );
    expect(readSources("[Only](https://example.com/x)", [])).toBe("Only");
  });

  test("a parenthetical that is only links goes whole with its brackets and the space before it, and no mark is left", () => {
    expect(readSources("Descale it only with their kit, not vinegar ([Nespresso guide](https://example.com/g)). Then rinse.", [])).toBe(
      "Descale it only with their kit, not vinegar. Then rinse.",
    );
    expect(readSources("It is so ([Wiki](https://example.com/w), [Other](https://example.com/o)): the end.", [])).toBe("It is so: the end.");
    expect(readSources("It is so (see [Wiki](https://example.com/w)) today.", [])).toBe("It is so today.");
  });

  test("a parenthetical that names pages the work saw goes, one that does not stays", () => {
    expect(readSources("Install the current LTS (nodejs.org download, release notes) and restart.", [NODE])).toBe("Install the current LTS and restart.");
    expect(readSources("They won 24 to 17 (Seahawks.com, ESPN).", [SEAHAWKS, ESPN])).toBe("They won 24 to 17.");
    expect(readSources("They won 24 to 17 (ESPN and Seahawks.com) last night.", [SEAHAWKS, ESPN])).toBe("They won 24 to 17 last night.");
    // a name the work never saw is words
    expect(readSources("They won 24 to 17 (Seahawks.com, ESPN).", [])).toBe("They won 24 to 17 (Seahawks.com, ESPN).");
    expect(readSources("Charge the case (about 7 seconds) first.", [NODE])).toBe("Charge the case (about 7 seconds) first.");
    expect(readSources("Stop at the end (release notes) soon.", [NODE])).toBe("Stop at the end (release notes) soon.");
  });

  test("a long or nested parenthesis is content", () => {
    const long = `(${"nodejs.org, ".repeat(20)}nodejs.org)`;
    expect(readSources(`Fine ${long} end.`, [NODE])).toBe(`Fine ${long} end.`);
    expect(readSources("Fine (a (nodejs.org) b) end.", [NODE])).toBe("Fine (a b) end.");
  });

  test("code is left as written", () => {
    expect(readSources("Run `echo [x](https://example.com/a)` (nodejs.org) now", [NODE])).toBe("Run `echo [x](https://example.com/a)` now");
    expect(readSources("```\n[x](https://example.com/a) (nodejs.org)\n```", [NODE])).toBe("```\n[x](https://example.com/a) (nodejs.org)\n```");
  });

  test("an image, a mail link and an internal address are left to their own rules", () => {
    expect(readSources("a ![alt](https://example.com/a.png) b [mail](mailto:a@example.com)", [])).toBe(
      "a ![alt](https://example.com/a.png) b [mail](mailto:a@example.com)",
    );
  });

  test("the round-two replies come out with no link, no address and no debris, and only citation words are gone", () => {
    for (const [name, text] of Object.entries(ROUND_TWO_REPLIES)) {
      const seen = seenIn(text);
      const out = withoutSourceBlock(readSources(text, seen));
      expect(out, name).not.toMatch(/\]\(|https?:|:\.|\(\.| \.|\(\)/u);
      // the words that went are only those of a link-only parenthetical
      const cited = [...text.matchAll(/\((?:\[[^\]\n]*\]\(https?:\/\/[^)\s]+\)[,; ]*)+\)/gu)].flatMap((match) =>
        wordsOf(match[0].replace(/\]\([^)]*\)/gu, "]")),
      );
      const kept = [...wordsOf(out)];
      const lost = wordsOf(
        withoutEndLinks(text)
          .replace(LINKS, "$1")
          .replace(/\(https?:[^)]*\)/gu, ""),
      ).filter((word) => {
        const at = kept.indexOf(word);
        if (at === -1) {
          return true;
        }
        kept.splice(at, 1);
        return false;
      });
      const allowed = [...cited];
      for (const word of lost) {
        const at = allowed.indexOf(word);
        expect(at, `${name}: lost "${word}"`).not.toBe(-1);
        allowed.splice(at, 1);
      }
    }
  });

  test("the descale reply reads as its steps, with its guide's words in place", () => {
    const text = ROUND_TWO_REPLIES["2-0"] as string;
    const out = readSources(text, seenIn(text));
    expect(out).not.toContain("](");
    expect(out).toContain("(no vinegar)");
  });
});

describe("a closing source block a model wrote goes whole, never all of the reply", () => {
  test("a Sources paragraph, a heading with a list of links, and a closing list of links", () => {
    expect(withoutSourceBlock("The answer is yes.\n\n[A](https://example.com/a), [B](https://example.com/b)")).toBe("The answer is yes.");
    expect(withoutSourceBlock("The answer is yes.\n\n**Sources**\n\n- [A](https://example.com/a)\n- [B](https://example.com/b)")).toBe("The answer is yes.");
    expect(withoutSourceBlock("The answer is yes.\n\n- [A](https://example.com/a)\n- [B](https://example.com/b)")).toBe("The answer is yes.");
  });

  test("a link with words around it, a lone link and a reply of only links stay", () => {
    expect(withoutSourceBlock("Book here: [Reserve](https://example.com/r)")).toBe("Book here: [Reserve](https://example.com/r)");
    expect(withoutSourceBlock("Yes.\n\n[Reserve](https://example.com/r)")).toBe("Yes.\n\n[Reserve](https://example.com/r)");
    expect(withoutSourceBlock("[A](https://example.com/a), [B](https://example.com/b)")).toBe("[A](https://example.com/a), [B](https://example.com/b)");
    expect(withoutSourceBlock("Yes.\n\n- [A](https://example.com/a) is best because it is cheap\n- [B](https://example.com/b)")).toContain("is best");
  });

  test("a block still being written is held, one that turned into words is not", () => {
    expect(sourceBlockAt("Yes it is.\n\nSour", false)).toBe(12);
    expect(sourceBlockAt("Yes it is.\n\n[A](https://exa", false)).toBe(12);
    expect(sourceBlockAt("Yes it is.\n\nSo the answer is that", false)).toBeUndefined();
  });
});

describe("what waits while it streams", () => {
  test("an open parenthetical waits with the space before it, and trailing spaces wait", () => {
    expect(holdFrom("It is so (nodejs")).toBe(8);
    expect(holdFrom("It is so ")).toBe(8);
    expect(holdFrom("It is so (done) and")).toBeUndefined();
    expect(holdFrom("It is so (see [guide](https://example.com/g")).toBe(8);
    expect(holdFrom("It is so\n(note")).toBe(9);
  });

  test("a parenthetical past the hold, or one a line ends, is content", () => {
    expect(holdFrom(`It is so (${"a".repeat(130)}`)).toBeUndefined();
    expect(holdFrom("It is so (and then\nmore")).toBeUndefined();
  });
});

describe("the sources code adds", () => {
  const A = page("https://example.com/a", "Page A", true);
  const B = page("https://example.com/b", "Page B", true);
  const C = page("https://www.example.com/c/#frag", "Page C", false);
  const D = page("https://example.com/d", "Page D", false);

  test("the pages read, in the order read, an address the model wrote only moving a read page first; a page listed and not read is no source while any was read", () => {
    expect(sourcesTrailer(["https://example.com/b", "https://example.com/c"], [A, B, C, D])).toBe(
      "\n\n[Page B](https://example.com/b), [Page A](https://example.com/a)",
    );
    expect(sourcesTrailer([], [A, B, C, D])).toBe("\n\n[Page A](https://example.com/a), [Page B](https://example.com/b)");
  });

  test("with nothing read, the first three pages the searches listed, in the order listed, whatever the model wrote", () => {
    const listed = ["a", "b", "c", "d", "e"].map((name) => page(`https://example.com/${name}`, `Page ${name}`, false));
    expect(sourcesTrailer([], listed)).toBe("\n\n[Page a](https://example.com/a), [Page b](https://example.com/b), [Page c](https://example.com/c)");
    expect(sourcesTrailer(["https://example.com/e", "https://example.com/c"], listed)).toBe(
      "\n\n[Page c](https://example.com/c), [Page a](https://example.com/a), [Page b](https://example.com/b)",
    );
  });

  test("an address the model wrote that the work never saw is not a source", () => {
    expect(sourcesTrailer(["https://invented.example.com/x", "https://example.com/b"], [A, B])).toBe(
      "\n\n[Page B](https://example.com/b), [Page A](https://example.com/a)",
    );
    expect(sourcesTrailer(["https://invented.example.com/x"], [])).toBe("");
  });

  test("one each by normalized address, at most eight, titles escaped and cut, none when nothing was seen", () => {
    const same = [page("https://example.com/a/", "Again", true), page("http://www.example.com/a#x", "And again", true)];
    expect(sourcesTrailer([], [A, ...same])).toBe("\n\n[Page A](https://example.com/a)");
    const many = Array.from({ length: 12 }, (_, at) => page(`https://example.com/p${at}`, `P${at}`, true));
    expect(sourcesTrailer([], many).split("](").length - 1).toBe(SOURCES_MOST);
    expect(sourcesTrailer([], [page("https://example.com/t", "A [b] (c) d", true)])).toBe("\n\n[A \\[b\\] \\(c\\) d](https://example.com/t)");
    expect(sourcesTrailer([], [page("https://example.com/t", "x".repeat(200), true)]).length).toBeLessThan(140);
    expect(sourcesTrailer([], [page("https://example.com/t", "", true)])).toBe("\n\n[example.com](https://example.com/t)");
    expect(sourcesTrailer(["https://example.com/a"], [])).toBe("");
  });

  test("pages of one host under one title are one source, at the last address read, where the first one was", () => {
    const search = (query: string) => page(`https://www.opentable.com/s?term=${query}`, "Restaurants in Reno | OpenTable", true);
    const menu = page("https://www.opentable.com/r/lulous-reno", "Lulou's - Reno | OpenTable", true);
    const other = page("https://www.yelp.com/search?term=reno", "Restaurants in Reno | OpenTable", true);
    expect(sourcesTrailer([], [search("a"), menu, search("b"), search("c"), other])).toBe(
      "\n\n[Restaurants in Reno | OpenTable](https://www.opentable.com/s?term=c), [Lulou's - Reno | OpenTable](https://www.opentable.com/r/lulous-reno), [Restaurants in Reno | OpenTable](https://www.yelp.com/search?term=reno)",
    );
    // An address the model wrote of any of them moves the one source to the front.
    expect(sourcesTrailer(["https://www.opentable.com/s?term=a"], [menu, search("a"), search("b")])).toBe(
      "\n\n[Restaurants in Reno | OpenTable](https://www.opentable.com/s?term=b), [Lulou's - Reno | OpenTable](https://www.opentable.com/r/lulous-reno)",
    );
    // Pages with no title are told apart by their address.
    expect(sourcesTrailer([], [page("https://example.com/x", "", true), page("https://example.com/y", "", true)])).toBe(
      "\n\n[example.com](https://example.com/x), [example.com](https://example.com/y)",
    );
  });

  test("a page's address with parentheses or spaces cannot close its link", () => {
    expect(sourcesTrailer([], [page("https://example.com/a_(b)", "T", true)])).toBe("\n\n[T](https://example.com/a_%28b%29)");
  });

  test("the address key ignores scheme, www, a trailing slash and the fragment, and only http and https count", () => {
    expect(addressKey("http://www.Example.com/a/#x")).toBe(addressKey("https://example.com/a"));
    expect(addressKey("mailto:a@example.com")).toBeUndefined();
    expect(writtenAddresses("see https://example.com/a, and [x](https://example.com/b). `https://example.com/c`")).toEqual([
      "https://example.com/a",
      "https://example.com/b",
    ]);
  });

  test("the trailer a code wrote is cut from a past message, a paragraph the model wrote in the middle is not", () => {
    const text = `Yes.${sourcesTrailer([], [A, B])}`;
    expect(withoutSourcesTrailer(text)).toBe("Yes.");
    expect(withoutSourcesTrailer("Yes.\n\nSources: ask the clerk\n\nMore.")).toBe("Yes.\n\nSources: ask the clerk\n\nMore.");
  });
});

describe("the writer: one transform for the deltas and the frame, the trailer in the frame alone", () => {
  function lab(seen: () => readonly PageSeen[] | undefined): { writer: ReplyWriter; deltas: DeltaFrame[]; committed: SyloMessage[] } {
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
    const options = { dropsNonReplies: () => true, plainLinks: () => true };
    const pagesSeen = seen();
    return { writer: new ReplyWriter(target, pagesSeen === undefined ? options : { ...options, pagesSeen: () => seen() ?? [] }), deltas, committed };
  }

  async function run(text: string, seen: readonly PageSeen[] | undefined, size: number): Promise<{ streamed: string; committed: string }> {
    const { writer, deltas, committed } = lab(() => seen);
    for (let at = 0; at < text.length; at += size) {
      await writer.append(text.slice(at, at + size));
    }
    await writer.end(text, true);
    return { streamed: deltas.map((frame) => frame.text).join(""), committed: committed.map((message) => message.text).join("\n") };
  }

  const Samples: Record<string, { text: string; seen: PageSeen[] }> = {
    node: {
      text: "Install the current LTS (nodejs.org download, release notes) and restart.\n\nRun the installer [guide](https://nodejs.org/en/download) then check the version.",
      seen: [NODE],
    },
    teams: {
      text: "They won 24 to 17 (Seahawks.com, ESPN), a close game.\n\nNext week is away.\n\n[ESPN](https://www.espn.com/nfl/game/_/gameId/1)",
      seen: [SEAHAWKS, ESPN],
    },
    plain: { text: "Short answer: yes. See (about 7 seconds) for more.", seen: [NODE] },
  };

  test("every sample streams the same words the frame commits, whatever the chunks, and the trailer is the frame's alone", async () => {
    for (const [name, sample] of Object.entries(Samples)) {
      for (const size of [1, 3, 17, 1000]) {
        const { streamed, committed } = await run(sample.text, sample.seen, size);
        const trailer = sourcesTrailer(writtenAddresses(sample.text), sample.seen);
        expect(`${streamed.trimEnd()}${trailer}`, `${name} in ${size}`).toBe(committed);
      }
    }
  });

  test("every round-two reply streams as the frame commits it, in chunks of 1, 3 and 17", async () => {
    for (const [name, text] of Object.entries(ROUND_TWO_REPLIES)) {
      const seen = seenIn(text);
      const expected = await run(text, seen, 1000);
      for (const size of [1, 3, 17]) {
        const got = await run(text, seen, size);
        expect(got.committed, `${name} in ${size}`).toBe(expected.committed);
        expect(`${got.streamed.trimEnd()}${sourcesTrailer(writtenAddresses(text), seen)}`, `${name} in ${size}`).toBe(got.committed);
      }
      expect(expected.committed, name).not.toMatch(/\]\((?!https?:)|:\.|\(\.| \.|\(\)/u);
    }
  });

  test("the committed reply ends with the sources of the pages read, and the model's own source block is gone", async () => {
    const { committed } = await run(
      "Yes, it is legal.\n\nPenalty is a summons.\n\n[Law](https://example.com/law), [Invented](https://invented.example.com/x)",
      [page("https://example.com/law", "Open container law", true), page("https://example.com/other", "Other page", true)],
      5,
    );
    expect(committed).toBe(
      "Yes, it is legal.\n\nPenalty is a summons.\n\n[Open container law](https://example.com/law), [Other page](https://example.com/other)",
    );
    expect(committed).not.toContain("invented");
  });

  test("a reply with no page seen has no trailer, and a mode with no pagesSeen reads links as it did", async () => {
    const none = await run("Just words (nodejs.org).", [], 4);
    expect(none.committed).toBe("Just words (nodejs.org).");
    const off = await run("See [x](https://example.com/a) (nodejs.org).", undefined, 4);
    expect(off.committed).toBe("See [x](https://example.com/a) (nodejs.org).");
    expect(committedText("See [x](https://example.com/a) (nodejs.org).", true)).toBe("See [x](https://example.com/a) (nodejs.org).");
  });

  test("a reply that splits into messages has the trailer on the last one only", async () => {
    const { writer, committed } = lab(() => [NODE]);
    await writer.append("First part.");
    await writer.append("\n\n");
    await writer.end("First part.\n\nSecond part.", true);
    expect(committed.at(-1)?.text.endsWith("[Node.js Download](https://nodejs.org/en/download)")).toBe(true);
    expect(committed.slice(0, -1).every((message) => withoutSourcesTrailer(message.text) === message.text)).toBe(true);
  });

  // The eight sentences of the second failed round, as the model wrote them: a source name at the sentence's end, as the visible label of a link and as plain words.
  const Eight: { name: string; lead: string; label: string; url: string; title: string; clean: string }[] = [
    {
      name: "nespresso",
      lead: "Fill the tank with descaling liquid and set a 34 oz container under the spout",
      label: "Nespresso guide",
      url: "https://www.nespresso.com/guide",
      title: "Nespresso guide",
      clean: "Fill the tank with descaling liquid and set a 34 oz container under the spout.",
    },
    {
      name: "fluent",
      lead: "Use their solution rather than vinegar, and put something under the machine while it runs",
      label: "Fluent in Coffee",
      url: "https://fluentincoffee.com/descale",
      title: "Fluent in Coffee",
      clean: "Use their solution rather than vinegar, and put something under the machine while it runs.",
    },
    {
      name: "node",
      lead: "Both routes leave you with npm alongside",
      label: "Node.js download",
      url: "https://nodejs.org/en/download",
      title: "Node.js Download",
      clean: "Both routes leave you with npm alongside.",
    },
    {
      name: "seahawks",
      lead: "Sam Darnold is back at quarterback for tomorrow's game",
      label: "Seahawks schedule",
      url: "https://www.seahawks.com/schedule",
      title: "Seahawks schedule",
      clean: "Sam Darnold is back at quarterback for tomorrow's game.",
    },
    {
      name: "librarian",
      lead: "A paper bag is just concealment, not an exception",
      label: "Ask a Law Librarian",
      url: "https://lawlibrary.example.com/ask",
      title: "Ask a Law Librarian",
      clean: "A paper bag is just concealment, not an exception.",
    },
    {
      name: "cnewyork",
      lead: "Open containers draw a $50 fine",
      label: "CNEWYORK",
      url: "https://www.cnewyork.example.com/fines",
      title: "Fines | CNEWYORK",
      clean: "Open containers draw a $50 fine.",
    },
    {
      name: "wealthnorth",
      lead: "The dealer must show you residual value, rate and total in Ontario",
      label: "WealthNorth",
      url: "https://wealthnorth.example.com/lease",
      title: "Lease or buy",
      clean: "The dealer must show you residual value, rate and total in Ontario.",
    },
    {
      name: "scotiabank",
      lead: "Toronto insurance will likely cost more than the payment difference, whichever way you go",
      label: "Scotiabank",
      url: "https://www.scotiabank.example.com/auto",
      title: "Auto loans",
      clean: "Toronto insurance will likely cost more than the payment difference, whichever way you go.",
    },
  ];

  test("each round-two sentence loses its source name, as a link or as plain words, with no debris, in the words and on the stream", async () => {
    for (const each of Eight) {
      const seen = [page(each.url, each.title, true)];
      for (const [form, text] of [
        ["link", `${each.lead} [${each.label}](${each.url}).`],
        ["words", `${each.lead} per ${each.label}.`],
      ] as const) {
        expect(readSources(text, seen), `${each.name} as ${form}`).toBe(each.clean);
        for (const size of [1, 3, 17]) {
          const { streamed, committed } = await run(`${text}\n\nMore words follow here.`, seen, size);
          expect(streamed.trim(), `${each.name} as ${form} in ${size}`).toBe(`${each.clean}\n\nMore words follow here.`);
          expect(committed.startsWith(each.clean), `${each.name} as ${form} in ${size}`).toBe(true);
          expect(`${streamed}${withoutSourcesTrailer(committed)}`, each.name).not.toMatch(/\]\(|:\.|,\.| \.|\(\)/u);
        }
      }
    }
  });

  test("a name inside a sentence stays, a woven link keeps its words, a how-to's bare domain stays", () => {
    const seen = [SEAHAWKS, NODE];
    expect(readSources("It is a good year back for the Seahawks.", seen)).toBe("It is a good year back for the Seahawks.");
    // a bare name the sentence needs is never stripped, whatever it matches; an unlinked name with no connector is the accepted residual
    const nespresso = page("https://www.nespresso.com/guide", "Nespresso guide", true);
    expect(readSources("The best is Nespresso.", [nespresso])).toBe("The best is Nespresso.");
    expect(readSources("Sam is back for tomorrow's game Seahawks schedule.", [page("https://www.seahawks.com/schedule", "Seahawks schedule")])).toBe(
      "Sam is back for tomorrow's game Seahawks schedule.",
    );
    const moxy = page("https://www.moxy.example.com/rooms", "Moxy Hotels");
    const carbone = page("https://carbone.example.com/", "Carbone");
    expect(readSources("Book a room at Moxy.", [moxy, carbone])).toBe("Book a room at Moxy.");
    expect(readSources("Dinner at Carbone.", [moxy, carbone])).toBe("Dinner at Carbone.");
    expect(readSources("Book it at [Moxy](https://example.com/m).", [])).toBe("Book it at Moxy.");
    expect(readSources("Open it or see [the site](https://example.com).", [])).toBe("Open it or see the site.");
    expect(readSources("Install it as listed on nodejs.org.", [NODE])).toBe("Install it as listed.");
    expect(readSources("Install it as listed on Node's site.", [NODE])).toBe("Install it as listed.");
    expect(readSources("I tried twice, per the Nespresso guide.", [nespresso])).toBe("I tried twice.");
    expect(readSources("It runs alone — Nespresso guide.", [nespresso])).toBe("It runs alone.");
    expect(readSources("According to [Seahawks.com](https://www.seahawks.com/news/recap), they won.", seen)).toBe("According to Seahawks.com, they won.");
    expect(readSources("Go to nodejs.org/en/download and pick the LTS.", seen)).toBe("Go to nodejs.org/en/download and pick the LTS.");
    expect(readSources("Go to nodejs.org.", seen)).toBe("Go to nodejs.org.");
  });

  test("a run of links, a link alone in parentheses and a connector go whole, and a colon left at an end becomes a stop", () => {
    expect(
      readSources("They won 24 to 17, per [Seahawks](https://www.seahawks.com/news/recap) and [ESPN](https://www.espn.com/nfl/game/_/gameId/1).", []),
    ).toBe("They won 24 to 17.");
    expect(readSources("They won 24 to 17 ([ESPN](https://www.espn.com/nfl/game/_/gameId/1)) last night.", [])).toBe("They won 24 to 17 last night.");
    expect(readSources("Follow the steps: [guide](https://example.com/a)\n\nNext paragraph.", [])).toBe("Follow the steps.\n\nNext paragraph.");
    expect(readSources("Steps here — [guide](https://example.com/a).", [])).toBe("Steps here.");
  });

  test("keeping links turns citation removal off: links stay links, names at an end still go", () => {
    const text = "They are $98 [Allbirds](https://example.com/p).";
    expect(readSources(text, [], true)).toBe(text);
    expect(readSources(text, [], false)).toBe("They are $98.");
    expect(committedText(text, true, [], true)).toBe(text);
  });
});

describe("the pages a work saw are read from its own command results", () => {
  const result = (pages: unknown, isError = false) => ({ role: "toolResult", isError, details: { pages } });

  test("listed pages in order, then read pages, a read page moving to the end with its own title; an error's pages and a malformed record are no source", () => {
    const messages = [
      result([
        { url: "https://example.com/a", title: "A listed", read: false },
        { url: "https://example.com/b", title: "B listed", read: false },
      ]),
      result([{ url: "https://example.com/a", title: "A read", read: true }]),
      result([{ url: "https://example.com/never", title: "Failed", read: true }], true),
      result("not a list"),
      { role: "assistant", content: [] },
    ];
    expect(pagesOf(messages).map((each) => [each.url, each.title, each.read])).toEqual([
      ["https://example.com/b", "B listed", false],
      ["https://example.com/a", "A read", true],
    ]);
  });

  test("the same messages give the same pages after a restart: nothing is held beside them", () => {
    const messages = [result([{ url: "https://example.com/a", title: "A", read: true }])];
    expect(pagesOf(messages)).toEqual(pagesOf([...messages]));
    expect(pagesOf([])).toEqual([]);
  });
});
