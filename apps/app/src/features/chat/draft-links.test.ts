import { describe, expect, it } from "vitest";

import { type DraftPart, draftParts, hasLink } from "./draft-links";

const links = (text: string) =>
  draftParts(text)
    .filter((p) => p.link)
    .map((p) => p.text);
const joined = (parts: DraftPart[]) => parts.map((p) => p.text).join("");

describe("the web addresses in what is being written", () => {
  it("cuts the words so that joined they are exactly what was typed, links marked in place", () => {
    const text = "look at https://example.com/a and\nhttps://example.org/b, then https://example.com/a again";
    const parts = draftParts(text);
    expect(joined(parts)).toBe(text);
    expect(links(text)).toEqual(["https://example.com/a", "https://example.org/b", "https://example.com/a"]);
    expect(parts[0]).toEqual({ text: "look at ", link: false });
  });

  it("reads the owner's own example whole: localhost, a port, and another address in the query", () => {
    const url = "http://localhost:4890/?scene=a&api=http://localhost:5010&dev=0";
    expect(draftParts(`open ${url} now`)).toEqual([
      { text: "open ", link: false },
      { text: url, link: true },
      { text: " now", link: false },
    ]);
    expect(links("http://192.168.1.20:3000/a?b=c")).toEqual(["http://192.168.1.20:3000/a?b=c"]);
  });

  it("keeps a written [label](address) as one link, the raw words and not the label", () => {
    const text = "see [the docs](https://example.net/docs) now";
    expect(joined(draftParts(text))).toBe(text);
    expect(links(text)).toEqual(["[the docs](https://example.net/docs)"]);
  });

  it("leaves the trailing stop and a closing bracket the address never opened out of the link", () => {
    expect(links("see (https://example.com/a_b), and https://example.org/x.")).toEqual(["https://example.com/a_b", "https://example.org/x"]);
    expect(links("(https://en.wikipedia.org/wiki/Python_(programming_language))")).toEqual(["https://en.wikipedia.org/wiki/Python_(programming_language)"]);
  });

  it("takes a bare site as a link, and a phone number or a mail address for words", () => {
    expect(links("try example.com/menu")).toEqual(["example.com/menu"]);
    expect(hasLink(draftParts("call 555-123-4567 or mail ana@example.com"))).toBe(false);
  });

  it("is no link for plain words, an empty field, or a scheme with nothing after it yet", () => {
    expect(draftParts("just words")).toEqual([{ text: "just words", link: false }]);
    expect(draftParts("")).toEqual([]);
    expect(hasLink(draftParts("see https://"))).toBe(false);
  });
});
