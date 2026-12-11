// The lead picture a story's page names in its head, for the shared pool: what is kept and what is passed over.
import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { keptAddress, leadPicture } from "./news-pool-pictures.ts";

const PAGE = "https://www.example.com/news/story-one";
const metaOf = (property: string, content: string): string => `<meta property="${property}" content="${content}">`;
const headOf = (tags: string): string => `<html><head><title>x</title>${tags}</head><body><img src="https://cdn.example.com/in-body.jpg"></body></html>`;

describe("the lead picture a page names", () => {
  it("prefers Open Graph, then the Twitter card, then a link, and is not held to the page's own site", () => {
    const og =
      '<meta property="og:image" content="https://images.example.net/lead.jpg"><meta name="twitter:image" content="https://images.example.net/card.jpg">';
    expect(leadPicture(headOf(og), PAGE)).toBe("https://images.example.net/lead.jpg");
    expect(leadPicture(headOf('<meta name="twitter:image" content="https://images.example.net/card.jpg">'), PAGE)).toBe("https://images.example.net/card.jpg");
    expect(leadPicture(headOf('<link rel="image_src" href="https://images.example.net/linked.jpg">'), PAGE)).toBe("https://images.example.net/linked.jpg");
    expect(
      leadPicture(
        headOf(
          '<meta property="og:image:secure_url" content="https://images.example.net/secure.jpg"><meta property="og:image" content="https://images.example.net/plain.jpg">',
        ),
        PAGE,
      ),
    ).toBe("https://images.example.net/secure.jpg");
  });

  it("reads attributes in any order and quote, entities in the address, and an address given relative to the page", () => {
    expect(leadPicture(headOf("<meta content='/img/a.jpg?x=1&amp;y=2' property='og:image'>"), PAGE)).toBe("https://www.example.com/img/a.jpg?x=1&y=2");
  });

  it("has none when the head ends first: a picture in the body is not the lead", () => {
    expect(
      leadPicture('<html><head><title>x</title></head><body><meta property="og:image" content="https://cdn.example.com/body.jpg"></body></html>', PAGE),
    ).toBeUndefined();
    expect(leadPicture(headOf(""), PAGE)).toBeUndefined();
  });

  it("passes over a picture declared too small for a card, and goes on to the Twitter card", () => {
    const small = metaOf("og:image", "https://cdn.example.com/a.jpg") + metaOf("og:image:width", "120") + metaOf("og:image:height", "90");
    expect(leadPicture(headOf(small), PAGE)).toBeUndefined();
    expect(leadPicture(headOf(`${small}<meta name="twitter:image" content="https://cdn.example.com/b.jpg">`), PAGE)).toBe("https://cdn.example.com/b.jpg");
    const big = metaOf("og:image", "https://cdn.example.com/a.jpg") + metaOf("og:image:width", "1200") + metaOf("og:image:height", "630");
    expect(leadPicture(headOf(big), PAGE)).toBe("https://cdn.example.com/a.jpg");
  });

  it("keeps nothing unsafe or unlikely to be the story's: not http, not a private name or address, not credentials, not a logo or an icon", () => {
    for (const address of [
      "http://cdn.example.com/a.jpg",
      "https://localhost/a.jpg",
      "https://intranet/a.jpg",
      "https://127.0.0.1/a.jpg",
      "https://10.0.0.5/a.jpg",
      "https://192.168.1.1/a.jpg",
      "https://[::1]/a.jpg",
      "https://169.254.169.254/latest/meta-data",
      "https://printer.local/a.jpg",
      `https://user:${"pass"}@cdn.example.com/a.jpg`,
      "https://cdn.example.com:8443/a.jpg",
      "https://1.2.3.4/a.jpg",
      "https://[2606:4700::1111]/a.jpg",
      "https://cdn.example.com/a.jpg&quot;&gt;&lt;b&gt;",
      "https://cdn.example.com/a.jpg<b>",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "//cdn.example.com/a.jpg?dummy=http",
      "https://cdn.example.com/static/site-logo.png",
      "https://cdn.example.com/favicon.ico",
      "https://cdn.example.com/art.svg",
      "https://cdn.example.com/default-share.jpg",
      `https://cdn.example.com/${"a".repeat(2100)}.jpg`,
    ]) {
      const kept = keptAddress(address, PAGE);
      expect(kept === undefined || kept === "https://cdn.example.com/a.jpg?dummy=http", address).toBe(true);
    }
    expect(keptAddress("//cdn.example.com/a.jpg", PAGE)).toBe("https://cdn.example.com/a.jpg");
    // what is kept is what a person's copy accepts of it (`checkImageUrl`): the same address, without its fragment
    expect(keptAddress("https://cdn.example.com/a.jpg#top", PAGE)).toBe("https://cdn.example.com/a.jpg");
  });

  it("is not made slow by a head of unclosed tags", () => {
    const started = Date.now();
    leadPicture(`<head>${"<meta ".repeat(40_000)}`, PAGE);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  // The attribute scan once began a match at every letter of a name and backtracked over the whole run: 150,000 letters in one tag took about 25 seconds, in a
  // Durable Object that answers no one meanwhile. Every shape below is a head well under the read cap at its largest. A wall-clock bound on one call
  // measures the runner's load, so growth is the ratio of a size and ten times it: linear reads about 1, a scan that backtracks over the run reads in the tens.
  it("is not made slow by one long tag: a run of letters, quotes, spaces or equals signs", () => {
    const shapes: Record<string, (n: number) => string> = {
      "a run of letters": (n) => `<meta ${"a".repeat(n)}>`,
      "a run of letters, then an equals sign": (n) => `<meta ${"a".repeat(n)}=`,
      "a run of letters with no end of tag": (n) => `<link ${"a".repeat(n)}`,
      "a name and a very long run of spaces": (n) => `<meta a${" ".repeat(n)}=`,
      "names with no value": (n) => `<meta ${"a ".repeat(n / 2)}>`,
      "opening quotes never closed": (n) => `<meta ${' a="'.repeat(n / 5)}>`,
      "single quotes never closed": (n) => `<meta ${" a='".repeat(n / 5)}>`,
      "equals signs": (n) => `<meta ${"a=".repeat(n / 2)}>`,
      "an unclosed end of head": (n) => `</head${" ".repeat(n)}`,
    };
    for (const [shape, tag] of Object.entries(shapes)) {
      const { small, large, ratio } = growth((n) => {
        const html = `<head>${tag(n)}`;
        return () => void leadPicture(html, PAGE);
      }, 5_000);
      expect(ratio, `${shape}: 5,000 characters ten times over took ${small} ms, 50,000 took ${large} ms`).toBeLessThan(4);
    }
  }, 20_000);

  it("still reads the attributes of a tag whose names and values are long but bounded", () => {
    const name = "d".repeat(60);
    const tag = `<meta ${name}="x" property="og:image" content="https://cdn.example.com/${"p".repeat(1500)}.jpg">`;
    expect(leadPicture(headOf(tag), PAGE)).toBe(`https://cdn.example.com/${"p".repeat(1500)}.jpg`);
  });
});
