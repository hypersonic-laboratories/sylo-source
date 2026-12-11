// The pool's sources read from fixtures shaped like the real ones: an outlet's RSS, an Atom feed, Techmeme, Hacker News and Google News.
import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { FEEDS, type Feed, GNEWS_JOBS, holdOf, outletOf, parseFeed, parseHn, parseTechmeme, plainOf, pollFeed, storyUrl } from "./news-pool-fetch.ts";

const NOW = Date.UTC(2026, 9, 24, 21, 0);
const feed = (extra: Partial<Feed> = {}): Feed => ({
  id: "t",
  url: "https://feeds.example.com/rss.xml",
  kind: "rss",
  outlet: "Example Times",
  topic: "technology",
  ...extra,
});

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Example</title>
<item>
  <title><![CDATA[Block unveils Dessa, a voice system &amp; more]]></title>
  <link>https://www.example.com/tech/block-dessa?utm_source=rss</link>
  <description><![CDATA[<p>Block said on Saturday it built <b>Dessa</b>, a voice system. It talks.</p>]]></description>
  <pubDate>Sat, 24 Oct 2026 20:30:00 +0000</pubDate>
  <media:content url="https://cdn.example.com/dessa.jpg" medium="image" width="800"/>
</item>
<item>
  <title>No address here</title>
  <link>http://insecure.example.com/x</link>
  <description>skipped: not https</description>
</item>
<item>
  <title>   </title>
  <link>https://www.example.com/blank</link>
</item>
<item>
  <title>A story with a picture only in its markup</title>
  <link>https://www.example.com/tech/second</link>
  <description><![CDATA[<img src="https://cdn.example.com/second.png" /> Second story text goes here.]]></description>
  <pubDate>Sat, 24 Oct 2099 20:30:00 +0000</pubDate>
</item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
<entry>
  <title>Atom headline</title>
  <link rel="alternate" href="https://www.example.org/atom-1"/>
  <link rel="enclosure" href="https://www.example.org/enclosure"/>
  <updated>2026-10-24T19:00:00Z</updated>
  <summary type="html">&lt;p&gt;The atom summary &amp;amp; more.&lt;/p&gt;</summary>
</entry>
</feed>`;

const TECHMEME = `<?xml version="1.0"?><rss version="2.0"><channel><title>Techmeme</title>
<item>
  <title>Outside of tech there has been no payoff to US companies for using AI (Torsten Slok/Apollo)</title>
  <link>https://www.techmeme.com/261024/p9#a261024p9</link>
  <description><![CDATA[<A HREF="https://www.apollo.com/wealth/insights/no-signs-of-ai-payoff"><IMG SRC="http://www.techmeme.com/261024/i9.jpg"></A>
<P><A HREF="https://www.techmeme.com/261024/p9#a261024p9" TITLE="Techmeme permalink">x</A> Torsten Slok / <A HREF="https://www.apollo.com/">Apollo</A>:<BR>
<SPAN><B><A HREF="https://www.apollo.com/wealth/insights/no-signs-of-ai-payoff">Outside of tech there has been no financial payoff to companies for using AI</A></B></SPAN>&nbsp; &mdash;&nbsp; Despite massive investments, the technology has delivered zero payoff outside of tech.</P>]]></description>
  <pubDate>Sat, 24 Oct 2026 13:30:01 -0400</pubDate>
</item>
<item><title>Only a permalink</title><link>https://www.techmeme.com/261024/p1</link><description>nothing to follow</description></item>
</channel></rss>`;

const HN = JSON.stringify({
  hits: [
    { title: "Show HN: a tiny database", url: "https://example.dev/tiny-db", created_at_i: Math.floor(NOW / 1000) - 3600, points: 300 },
    { title: "Ask HN: no link", url: null },
    { title: "Second", url: "http://insecure.example.dev/x" },
    { title: "Third", url: "https://www.example.net/third", created_at_i: Math.floor(NOW / 1000) - 60 },
  ],
});

const GOOGLE = `<rss><channel>
<item><title>Block unveils Dessa - The Verge</title><link>https://news.google.com/rss/articles/CBMiabc?oc=5</link><pubDate>Sat, 24 Oct 2026 20:45:00 GMT</pubDate><description>&lt;a href="x"&gt;Block unveils Dessa&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font&gt;The Verge&lt;/font&gt;</description><source url="https://www.theverge.com">The Verge</source></item>
</channel></rss>`;

describe("reading text", () => {
  it("makes plain words of markup and entities, once and for all", () => {
    // biome-ignore lint/security/noSecrets: markup and entities, not a secret.
    expect(plainOf("<p>Fish &amp;amp; chips &#8217;n&#x27;</p><script>alert(1)</script>", 100)).toBe("Fish & chips ’n'");
    expect(plainOf("a".repeat(50), 10)).toHaveLength(10);
  });
});

describe("an outlet's feed", () => {
  const stories = parseFeed(RSS, feed(), NOW);

  it("takes an item with a headline and an https address, and nothing else", () => {
    expect(stories.map((story) => story.title)).toEqual(["Block unveils Dessa, a voice system & more", "A story with a picture only in its markup"]);
    expect(stories[0]).toMatchObject({
      url: "https://www.example.com/tech/block-dessa?utm_source=rss",
      description: "Block said on Saturday it built Dessa, a voice system. It talks.",
      source: "Example Times",
      publishedAt: Date.UTC(2026, 9, 24, 20, 30),
      image: "https://cdn.example.com/dessa.jpg",
      topic: "technology",
      kind: "rss",
    });
  });

  it("finds a picture in the item's markup, and never dates a story from the future", () => {
    expect(stories[1]?.image).toBe("https://cdn.example.com/second.png");
    expect(stories[1]?.publishedAt).toBe(NOW);
  });

  it("reads an Atom entry, with its alternate link and its escaped summary", () => {
    expect(parseFeed(ATOM, feed({ outlet: "Example Org" }), NOW)).toEqual([
      {
        url: "https://www.example.org/atom-1",
        title: "Atom headline",
        description: "The atom summary & more.",
        source: "Example Org",
        publishedAt: Date.UTC(2026, 9, 24, 19, 0),
        image: undefined,
        topic: "technology",
        kind: "rss",
      },
    ]);
  });

  it("reads nothing out of a document that is no feed", () => {
    expect(parseFeed("<html><body>not a feed</body></html>", feed(), NOW)).toEqual([]);
    expect(parseFeed("", feed(), NOW)).toEqual([]);
  });

  it("reads at most a hundred items of a body, so a body of thousands costs a bounded amount", () => {
    const item = (at: number) => `<item><title>Story ${at}</title><link>https://www.example.com/s/${at}</link></item>`;
    const body = `<rss><channel>${Array.from({ length: 1000 }, (_, at) => item(at)).join("")}</channel></rss>`;
    const read = parseFeed(body, feed(), NOW);
    expect(read).toHaveLength(100);
    expect(read[0]?.title).toBe("Story 0");
  });

  it("does not scan a body of opening tags with no close behind them once for each tag", () => {
    const unclosed = `<rss><channel>${"<item><title>x".repeat(60_000)}</channel></rss>`;
    const began = performance.now();
    expect(parseFeed(unclosed, feed(), NOW)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(1000);
    // what is closed before the unclosed tags is still read
    const mixed = `<rss><channel><item><title>Kept</title><link>https://www.example.com/kept</link></item>${"<item><title>x".repeat(60_000)}</channel></rss>`;
    expect(parseFeed(mixed, feed(), NOW).map((each) => each.title)).toEqual(["Kept"]);
  });

  it("does not scan to the end for each opening tag that has attributes and no end of its own, or for any markup in a post", () => {
    const slow = (body: string): number => {
      const began = performance.now();
      parseFeed(body, feed(), NOW);
      return performance.now() - began;
    };
    // one late close behind many openings that never end: each start would otherwise scan to it and fail
    expect(slow(`<rss><channel>${"<item a".repeat(60_000)}</item></channel></rss>`)).toBeLessThan(1000);
    expect(slow(`<feed>${"<entry x".repeat(60_000)}</entry></feed>`)).toBeLessThan(1000);
    // and the same inside one item
    expect(slow(`<rss><item>${"<title>".repeat(60_000)}</title></item></rss>`)).toBeLessThan(1000);
    for (const markup of ["<script>", "<style>", "<![CDATA[", "<", "<p a"]) {
      const began = performance.now();
      plainOf(markup.repeat(60_000), 600);
      expect(performance.now() - began).toBeLessThan(1000);
    }
  });
});

describe("an outlet's picture for a card", () => {
  const withBlock = (inner: string): string =>
    `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><title>A headline</title><link>https://www.example.com/a</link>${inner}</item></channel></rss>`;
  const imageOfBlock = (inner: string): string | undefined => parseFeed(withBlock(inner), feed(), NOW)[0]?.image;

  it("takes the width nearest a card's among those wide enough, not the first or the smallest", () => {
    const sizes = [140, 460, 700].map((width) => `<media:content width="${width}" url="https://i.example.com/p.jpg?width=${width}"/>`).join("");
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    expect(imageOfBlock(sizes)).toBe("https://i.example.com/p.jpg?width=700");
    expect(imageOfBlock('<media:content width="1800" medium="image" url="https://i.example.com/big.jpg"/>')).toBe("https://i.example.com/big.jpg");
  });

  it("asks BBC for its own 800 pixel file where the feed gives the 240 pixel thumbnail", () => {
    const thumb = '<media:thumbnail width="240" height="135" url="https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/eab1/live/a6b7.jpg"/>';
    expect(imageOfBlock(thumb)).toBe("https://ichef.bbci.co.uk/ace/standard/800/cpsprodpb/eab1/live/a6b7.jpg");
  });

  it("offers no picture when every one the feed names is declared too small, so the page is asked for its own", () => {
    expect(imageOfBlock('<media:thumbnail width="144" height="81" url="https://i.example.com/tiny.jpg"/>')).toBeUndefined();
  });

  it("takes a thumbnail that says no width, a logo is never one, and a feed's picture on http is dropped", () => {
    expect(imageOfBlock('<media:thumbnail url="https://i.example.com/p.jpg"/>')).toBe("https://i.example.com/p.jpg");
    expect(imageOfBlock('<media:thumbnail url="https://i.example.com/static/logo.png"/>')).toBeUndefined();
    expect(imageOfBlock('<media:content medium="image" url="http://i.example.com/p.jpg"/>')).toBeUndefined();
  });

  it("holds a feed's picture address to the rules a page's is: no markup, no port, no private name, no bare address, no credentials", () => {
    const named = (url: string): string | undefined => imageOfBlock(`<media:content medium="image" width="800" url="${url}"/>`);
    expect(named("https://cdn.example.com/a.jpg&quot;&gt;&lt;b&gt;")).toBeUndefined();
    expect(named("https://cdn.example.com/a.jpg&lt;script&gt;")).toBeUndefined();
    expect(named("https://cdn.example.com:8443/a.jpg")).toBeUndefined();
    expect(named("https://127.0.0.1/a.jpg")).toBeUndefined();
    expect(named("https://1.2.3.4/a.jpg")).toBeUndefined();
    expect(named("https://printer.local/a.jpg")).toBeUndefined();
    expect(named("https://intranet/a.jpg")).toBeUndefined();
    expect(named(`https://user:${"pw"}@cdn.example.com/a.jpg`)).toBeUndefined();
    expect(named("/relative/a.jpg")).toBeUndefined();
    expect(named("https://cdn.example.com/a.jpg?x=1&amp;y=2")).toBe("https://cdn.example.com/a.jpg?x=1&y=2");
    // the same rules for an image in an item's markup
    const body = (src: string): string | undefined => imageOfBlock(`<description><![CDATA[<img src="${src}">]]></description>`);
    expect(body("https://cdn.example.com:8443/a.jpg")).toBeUndefined();
    expect(body("https://10.0.0.5/a.jpg")).toBeUndefined();
    expect(body("https://cdn.example.com/a.jpg")).toBe("https://cdn.example.com/a.jpg");
    // and an address no copy can use is no picture: the next one the feed offers is taken instead
    expect(
      imageOfBlock('<media:content width="900" url="https://cdn.example.com:8443/a.jpg"/><media:content width="700" url="https://cdn.example.com/b.jpg"/>'),
    ).toBe("https://cdn.example.com/b.jpg");
  });

  it("takes no picture from markup that is only quoted in a CDATA section, and one from markup that is escaped outside it", () => {
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    const sample = '<description><![CDATA[<p>Write &lt;img src="https://tracker.example.org/p.jpg"&gt; in your markup.</p>]]></description>';
    expect(imageOfBlock(sample)).toBeUndefined();
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    expect(imageOfBlock('<description>&lt;img src="https://cdn.example.com/escaped.jpg"&gt; an escaped feed</description>')).toBe(
      "https://cdn.example.com/escaped.jpg",
    );
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    expect(imageOfBlock('<description><![CDATA[<img src="https://cdn.example.com/real.jpg">]]></description>')).toBe("https://cdn.example.com/real.jpg");
    // a section never closed is text
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    expect(imageOfBlock('<description><![CDATA[<img src="https://cdn.example.com/open.jpg"></description>')).toBe("https://cdn.example.com/open.jpg");
  });

  // A wall-clock bound on one call measures the runner's load, so growth is the ratio of a size and ten times it: linear reads about 1, a scan that
  // backtracks over the run reads in the tens.
  it("is not made slow by a body of unclosed sections, long runs or unclosed tags", () => {
    const shapes: Record<string, (n: number) => string> = {
      "unclosed CDATA": (n) => `<description>${"<![CDATA[".repeat(n / 10)}</description>`,
      "a run of letters in an image": (n) => `<description><img ${"a".repeat(n)}></description>`,
      "a long run of spaces after src": (n) => `<description><img src${" ".repeat(n)}></description>`,
      "unclosed images": (n) => `<description>${"<img ".repeat(n / 5)}</description>`,
      "unclosed media": (n) => `${"<media:content ".repeat(n / 15)}`,
      "letters in a media tag": (n) => `<media:content ${"a".repeat(n)}>`,
      "escaped images": (n) => `<description>${"&lt;img ".repeat(n / 10)}</description>`,
    };
    for (const [shape, inner] of Object.entries(shapes)) {
      const { small, large, ratio } = growth((n) => {
        const block = inner(n);
        return () => void imageOfBlock(block);
      }, 5_000);
      expect(ratio, `${shape}: 5,000 characters ten times over took ${small} ms, 50,000 took ${large} ms`).toBeLessThan(4);
    }
  }, 20_000);

  it("finds a picture in whichever body carries one: a bare summary does not hide the content", () => {
    const atom = `<feed><entry><title>Atom headline</title><link rel="alternate" href="https://www.example.org/a"/>
      <summary type="html"><![CDATA[Words only.]]></summary>
      <content type="html"><![CDATA[<figure><img alt="x" width="30" height="30" src="https://i.example.com/icon-ish.png"><img src="https://i.example.com/lead.jpg?quality=90&#038;strip=all" /></figure>]]></content></entry></feed>`;
    // biome-ignore lint/security/noSecrets: an address, not a secret.
    expect(parseFeed(atom, feed(), NOW)[0]?.image).toBe("https://i.example.com/lead.jpg?quality=90&strip=all");
  });
});

describe("the aggregators", () => {
  it("takes Techmeme's story from the page it links to, with its place on the page", () => {
    const stories = parseTechmeme(TECHMEME, feed({ kind: "techmeme", outlet: "Techmeme" }), NOW);
    expect(stories).toEqual([
      {
        url: "https://www.apollo.com/wealth/insights/no-signs-of-ai-payoff",
        title: "Outside of tech there has been no financial payoff to companies for using AI",
        description: "Despite massive investments, the technology has delivered zero payoff outside of tech.",
        source: "apollo.com",
        publishedAt: Date.UTC(2026, 9, 24, 17, 30, 1),
        topic: "technology",
        kind: "techmeme",
        rank: 1,
      },
    ]);
  });

  it("takes Hacker News's front page in its order, skipping a post with no https link", () => {
    const stories = parseHn(HN, feed({ kind: "hn", outlet: "Hacker News" }), NOW);
    expect(stories.map((story) => [story.title, story.rank, story.source])).toEqual([
      ["Show HN: a tiny database", 1, "example.dev"],
      ["Third", 4, "example.net"],
    ]);
    expect(parseHn("{ not json", feed({ kind: "hn" }), NOW)).toEqual([]);
  });

  it("takes Google News's top stories as signals with the publisher named, not as pages to cite", () => {
    const [story] = parseFeed(GOOGLE, feed({ kind: "google", outlet: "Google News", topic: "general" }), NOW);
    expect(story).toMatchObject({ title: "Block unveils Dessa", source: "The Verge", kind: "google", rank: 1 });
    expect(story?.url).toContain("news.google.com");
  });
});

describe("polling a feed", () => {
  it("sends back what the feed said last time, and takes a 304 as nothing new", async () => {
    const seen: Headers[] = [];
    const send = async (_url: string, init: RequestInit): Promise<Response> => {
      seen.push(new Headers(init.headers));
      return new Response(null, { status: 304 });
    };
    const answer = await pollFeed(feed(), { etag: '"abc"', modified: "Sat, 24 Oct 2026 20:00:00 GMT" }, send, new AbortController().signal, () => NOW);
    expect(answer).toMatchObject({ unchanged: true, stories: [] });
    expect(seen[0]?.get("if-none-match")).toBe('"abc"');
    expect(seen[0]?.get("if-modified-since")).toBe("Sat, 24 Oct 2026 20:00:00 GMT");
  });

  it("keeps the new marks of an answered feed, and throws on a refusal", async () => {
    const ok = async (): Promise<Response> => new Response(RSS, { headers: { etag: '"def"' } });
    expect(await pollFeed(feed(), {}, ok, new AbortController().signal, () => NOW)).toMatchObject({ unchanged: false, mark: { etag: '"def"' } });
    const refused = async (): Promise<Response> => new Response("no", { status: 429 });
    await expect(pollFeed(feed(), {}, refused, new AbortController().signal, () => NOW)).rejects.toThrow("feed answered 429");
  });
});

describe("what the pool polls", () => {
  it("is eight categories and a seed list of broad topics for GNews, with phrases quoted", () => {
    const top = GNEWS_JOBS.filter((job) => "category" in job);
    expect(top.map((job) => ("category" in job ? job.category : ""))).toEqual([
      "general",
      "world",
      "business",
      "technology",
      "science",
      "entertainment",
      "sports",
      "health",
    ]);
    const topics = GNEWS_JOBS.filter((job) => "query" in job);
    expect(topics.length).toBeGreaterThanOrEqual(25);
    expect(topics.find((job) => job.topic === "art market" && "query" in job)).toMatchObject({ query: '"art market"' });
    expect(new Set(GNEWS_JOBS.map((job) => job.id)).size).toBe(GNEWS_JOBS.length);
  });

  it("has outlets and aggregators on https, each once, and Techmeme, Hacker News and Google News among them", () => {
    expect(FEEDS.every((each) => each.url.startsWith("https://"))).toBe(true);
    expect(new Set(FEEDS.map((each) => each.id)).size).toBe(FEEDS.length);
    expect(FEEDS.map((each) => each.kind)).toEqual(expect.arrayContaining(["rss", "techmeme", "hn", "google"]));
  });

  it("knows one page and one publisher whatever the address's form", () => {
    // biome-ignore lint/security/noSecrets: addresses, not a secret.
    expect(storyUrl("https://www.example.com/a?utm_source=x&id=7")).toBe(storyUrl("https://example.com/a?id=7&utm_medium=y"));
    expect(outletOf("https://www.bbc.co.uk/news/x")).toBe("bbc.co.uk");
    expect(outletOf("https://news.bbc.co.uk/x")).toBe("bbc.co.uk");
    expect(outletOf("https://techcrunch.com/2026/x")).toBe("techcrunch.com");
    expect(outletOf("not a url")).toBe("");
  });
});

describe("whom an outlet's hold is kept against", () => {
  it("is the publisher, but the whole host where many tenants share it", () => {
    expect(holdOf("https://www.nytimes.com/a")).toBe("nytimes.com");
    expect(holdOf("https://news.bbc.co.uk/a")).toBe("bbc.co.uk");
    expect(holdOf("https://someone.github.io/a")).toBe("someone.github.io");
    expect(holdOf("https://writer.substack.com/p/x")).toBe("writer.substack.com");
    expect(holdOf("https://medium.com/@someone/x")).toBe("medium.com");
    expect(holdOf("https://blog.medium.com/x")).toBe("blog.medium.com");
    expect(holdOf("not an address")).toBe("");
  });
});
