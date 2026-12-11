// biome-ignore-all lint/security/noSecrets: addresses of the cases, no secret among them.
import { describe, expect, it } from "vitest";
import { MARKDOWN_LINK, visibleText } from "./visible-text.ts";

describe("the words a person sees of a message", () => {
  it("shows a link as its label alone, never its address", () => {
    const text = "Want me to back it up to [your Google Drive](https://drop.example.net/u/9f2)?";
    expect(visibleText(text)).toBe("Want me to back it up to your Google Drive?");
    expect(visibleText("[**Drive**](https://x.example/a 'title')")).toBe("**Drive**");
    expect(visibleText("see https://example.com/a")).toBe("see https://example.com/a");
  });

  it("shows an image as its words, undoes escapes, and leaves out what is drawn with no width", () => {
    expect(visibleText("![chart](https://x.example/c.png) done")).toBe("chart done");
    expect(visibleText("\\[not a link\\](x)")).toBe("[not a link](x)");
    expect(visibleText("in\u200bstall\u202e it\u2063\u{E0061}\u{E0062}")).toBe("install it");
  });

  it("reads a link by the same rule the chat draws it with", () => {
    expect("[label]( https://a.example/x more)".match(MARKDOWN_LINK)?.slice(1)).toEqual(["label", "https://a.example/x"]);
    expect("[label](https://a.example".match(MARKDOWN_LINK)).toBeNull();
  });

  it("takes the brackets an address holds as its own, and the bracket that closes the link after them", () => {
    const wiki = "https://en.wikipedia.org/wiki/Python_(programming_language)";
    expect(`[Python](${wiki}) is a language`.match(MARKDOWN_LINK)?.slice(0, 3)).toEqual([`[Python](${wiki})`, "Python", wiki]);
    expect(`[a](${wiki} 'the language') b`.match(MARKDOWN_LINK)?.[2]).toBe(wiki);
    expect(visibleText(`Read [Python](${wiki}), then (this).`)).toBe("Read Python, then (this).");
    expect(visibleText("[x](a_(b)_(c)) done")).toBe("x done");
    expect(visibleText("[x](a) (b)")).toBe("x (b)");
  });

  it("still ends a link at the first bracket when the address's own is never closed", () => {
    expect("[x](https://a.example/(b c) d".match(MARKDOWN_LINK)?.[2]).toBe("https://a.example/(b");
    expect(visibleText("[x](https://a.example/(b c) d")).toBe("x d");
  });
});
