// The Feed's egress and post checks without a model, a store or a clock.
import { feedPostSchema } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import {
  BODY_WRITTEN_MAX,
  canonicalUrl,
  carriesIdentifier,
  checkPost,
  clip,
  kebab,
  namedIn,
  type PostDraft,
  pictureAlt,
  type QueryContext,
  queryCheck,
  type ReadPage,
  resolveSources,
  shortBody,
  urlKey,
} from "./feed-checks.ts";

const ctx: QueryContext = { personNames: ["Ana Souza", "Rui"], cities: ["Lisbon"], briefAsksLocal: false };

describe("queryCheck", () => {
  it("lets a plain topic query out, squeezing whitespace", () => {
    expect(queryCheck("  example   phone launch  ", ctx)).toEqual({ ok: true, query: "example phone launch" });
    expect(queryCheck("results 2024 2025 season", ctx).ok).toBe(true);
  });

  it("refuses more than twelve words, and an empty query", () => {
    expect(queryCheck("one two three four five six seven eight nine ten eleven twelve", ctx).ok).toBe(true);
    expect(queryCheck("one two three four five six seven eight nine ten eleven twelve thirteen", ctx)).toEqual({ ok: false, reason: "words" });
    expect(queryCheck("   ", ctx)).toEqual({ ok: false, reason: "words" });
  });

  it("finds a name in a script without spaces anywhere in the query, and folds apostrophes", () => {
    const names = { ...ctx, personNames: ["王小明", "박지민", "山田 太郎", "Sean O'Brien"], cities: ["東京", "서울"] };
    for (const query of [
      // biome-ignore lint/security/noSecrets: names and words in scripts written without spaces, as the check is meant to catch.
      "王小明的新闻",
      "news 王 小 明",
      "박지민의 콘서트",
      "박 지민 공연",
      "山田太郎 画像",
      "山田 の記事",
      "obrien golf",
      "o’brien golf",
      "SEAN OBRIEN",
    ]) {
      expect(queryCheck(query, names), query).toMatchObject({ ok: false });
    }
    // biome-ignore lint/security/noSecrets: names and words in scripts written without spaces, as the check is meant to catch.
    for (const query of ["東京ニュース", "서울날씨"]) {
      expect(queryCheck(query, names), query).toEqual({ ok: false, reason: "city" });
    }
    // biome-ignore lint/security/noSecrets: names and words in scripts written without spaces, as the check is meant to catch.
    expect(queryCheck("東京ニュース", { ...names, briefAsksLocal: true }).ok).toBe(true);
    // A lone character of a name is not a name; nor is a place's neighbour.
    expect(queryCheck("小明星 手机", names).ok).toBe(true);
    expect(queryCheck("brien golf", names).ok).toBe(true);
  });

  it("keeps a name out when its parts are common or short: the neighbouring parts together still point at the person", () => {
    const park = { ...ctx, personNames: ["Park Ji-min"] };
    expect(queryCheck("park ji concert", park)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("ji min concert", park)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("national park opening", park).ok).toBe(true);
  });

  it("refuses an email address, a phone number and a street address", () => {
    expect(queryCheck("contact ana@example.invalid news", ctx)).toEqual({ ok: false, reason: "email" });
    for (const phone of ["call +351 912 345 678", "number 555-123-4567", "555 123 4567 lookup", "(020) 7946 0958", "tel 5551234567"]) {
      expect(queryCheck(phone, ctx)).toEqual({ ok: false, reason: "phone" });
    }
    for (const address of ["cafes near 221 Baker Street", "12 Elm Ave bakery", "7b high road shops"]) {
      expect(queryCheck(address, ctx)).toEqual({ ok: false, reason: "address" });
    }
    expect(queryCheck("10 ways to cook rice", ctx).ok).toBe(true);
  });

  it("refuses a name from a person page, whole words and any case, and keeps a lookalike", () => {
    expect(queryCheck("ana souza interview", ctx)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("what did RUI say", ctx)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("ruins of rome", ctx).ok).toBe(true);
    expect(queryCheck("example", { ...ctx, personNames: ["", "  "] }).ok).toBe(true);
  });

  it("allows a city only when the brief asks for local news", () => {
    expect(queryCheck("lisbon transport strike", ctx)).toEqual({ ok: false, reason: "city" });
    expect(queryCheck("lisbon transport strike", { ...ctx, briefAsksLocal: true })).toEqual({ ok: true, query: "lisbon transport strike" });
  });

  it("refuses one part of a name, a hyphenated or accented or zero-width form, and still lets a place's lookalike words out", () => {
    const person = { ...ctx, personNames: ["Anna Schmidt"], cities: ["Zürich", "New York"] };
    for (const query of ["anna birthday gift", "schmidt family news", "Anna-Schmidt award", "Anna\u200b Schmidt award", "ANNA\u0301 news"]) {
      expect(queryCheck(query, person)).toEqual({ ok: false, reason: "name" });
    }
    expect(queryCheck("zurich weather", person)).toEqual({ ok: false, reason: "city" });
    expect(queryCheck("new phones this autumn", person).ok).toBe(true);
    expect(queryCheck("annals of science", person).ok).toBe(true);
  });

  it("refuses a query too long, a word too long, an encoded blob, and the phone, address and email forms of other places", () => {
    expect(queryCheck("a".repeat(101), ctx)).toEqual({ ok: false, reason: "words" });
    expect(queryCheck(`news ${"a".repeat(31)}`, ctx)).toEqual({ ok: false, reason: "shape" });
    // biome-ignore lint/security/noSecrets: a made-up blob or a string of invisible characters, as the check is meant to refuse.
    expect(queryCheck("news aGVsbG8gc2VjcmV0IG5vdGVz", ctx)).toEqual({ ok: false, reason: "shape" });
    // biome-ignore lint/security/noSecrets: a made-up blob or a string of invisible characters, as the check is meant to refuse.
    expect(queryCheck("news 3f9a1c7e5b2d4f60a8", ctx)).toEqual({ ok: false, reason: "shape" });
    expect(queryCheck("internationalization standards", ctx).ok).toBe(true);
    for (const [query, reason] of [
      ["call 07700 900123 now", "phone"],
      ["near SW1A 1AA", "address"],
      ["14 Rue de Rivoli cafe", "address"],
      ["Hauptstraße 5 Berlin", "address"],
      ["anna at example dot com", "email"],
      ["jack(at)gmail(dot)com", "email"],
      ["jsmith at example [dot] com", "email"],
      ["jsmith (at) example dot com", "email"],
      ["jsmith [at] example dot com", "email"],
      ["jsmith at example (dot) com", "email"],
      ["jsmith at gmail.com", "email"],
      ["jack\uFF20gmail.com news", "email"],
      ["call 020 7946 0958", "phone"],
      ["call 555-1234", "phone"],
      // biome-ignore lint/security/noSecrets: fullwidth digits, as the check is meant to refuse.
      ["call \uFF10\uFF17\uFF17\uFF10\uFF10 \uFF19\uFF10\uFF10\uFF11\uFF12\uFF13", "phone"],
      ["Calle de Alcalá 42 madrid", "address"],
    ] as const) {
      expect(queryCheck(query, ctx)).toEqual({ ok: false, reason });
    }
    expect(queryCheck("ruins of rome", ctx).ok).toBe(true);
  });

  it("strips variation selectors from a query, so nothing rides on them", () => {
    const hidden = `news${"\uFE0F".repeat(9)}${"\u{E0100}".repeat(3)} today`;
    expect(queryCheck(hidden, ctx)).toEqual({ ok: true, query: "news today" });
  });

  it("does not let the common words of a page's title stop a topic", () => {
    const person = { ...ctx, personNames: ["The Plumber", "John from work", "Anna Schmidt"] };
    expect(queryCheck("the new iphone", person).ok).toBe(true);
    expect(queryCheck("work from home trends", person).ok).toBe(true);
    expect(queryCheck("john news", person)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("the plumber strike", person)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("schmidt interview", person)).toEqual({ ok: false, reason: "name" });
  });

  it("never puts a word of the query in a refusal", () => {
    expect(JSON.stringify(queryCheck("ana@example.invalid", ctx))).not.toContain("example");
  });
});

describe("carriesIdentifier", () => {
  it("sees an email, a phone number and an address, and not a topic", () => {
    expect(carriesIdentifier("mail me at ana@example.invalid")).toBe(true);
    expect(carriesIdentifier("call +44 7700 900123 after six")).toBe(true);
    expect(carriesIdentifier("I live at 12 Elm Street")).toBe(true);
    expect(carriesIdentifier("I love Formula 1 and sourdough")).toBe(false);
  });
});

describe("queryCheck against what the person said in the chat", () => {
  const said = [
    "Hi! I'm Maya, I live in Lisbon. I'm really into Formula 1, Raspberry Pi projects and baking sourdough.",
    "My sister Priya just got me into trail running. Sam is my boss and my friend Dr. Okafor is a runner too. I'm based in Porto.",
  ];
  const chat: QueryContext = { personNames: [], cities: [], briefAsksLocal: false, said };

  it("finds the people and places they name, and not a topic", () => {
    expect(namedIn(said)).toEqual({ people: ["Maya", "Priya", "Okafor", "Sam"], places: ["Lisbon", "Porto"] });
    expect(namedIn(["my name is Ana Souza", "call me Rui", "Formula 1 and sourdough", "my friend group", "I live in lisbon"])).toEqual({
      people: ["Ana Souza", "Rui"],
      places: ["lisbon"],
    });
  });

  it("finds a name in any case, in any order, and a business or a place said some other way", () => {
    const one = (line: string) => namedIn([line]);
    expect(one("my sister priya just started").people).toEqual(["priya"]);
    expect(one("my little sister Priya").people).toEqual(["Priya"]);
    expect(one("Priya's my sister").people).toEqual(["Priya"]);
    expect(one("Hi, I'm Ana").people).toEqual(["Ana"]);
    expect(one("I work at Halcyon Biotech").people).toEqual(["Halcyon Biotech"]);
    expect(one("My sister Priya just opened her bakery, Crumbs & Co in Hackney.").people).toEqual(["Priya", "Crumbs"]);
    expect(one("I'm from Leeds").places).toEqual(["Leeds"]);
    expect(one("I live in New York and love chess").places).toEqual(["New York"]);
    expect(one("our flat in Hackney").places).toEqual(["Hackney"]);
    expect(one("Dinner with Priya on Friday").people).toEqual(["Priya"]);
    expect(one("flying to Lisbon Friday").places).toEqual(["Lisbon"]);
  });

  it("does not take a topic for a name", () => {
    for (const line of [
      "My husband is Formula One mad",
      "My dad is Arsenal through and through",
      "my dad is a nurse",
      "I'm Learning pottery",
      "I work in tech",
      "my friend group loves F1",
    ]) {
      expect(namedIn([line]), line).toEqual({ people: [], places: [] });
    }
    expect(queryCheck("formula 1 season preview", { ...chat, said: ["My husband is Formula One mad"] }).ok).toBe(true);
  });

  it("refuses a name they gave before any page held it, in any part", () => {
    for (const query of ["priya trail running", "sam promotion news", "running shoes for Priya"]) {
      expect(queryCheck(query, chat), query).toEqual({ ok: false, reason: "name" });
    }
  });

  it("refuses the city they live in unless the brief asks for local news", () => {
    expect(queryCheck("lisbon weather this week", chat)).toEqual({ ok: false, reason: "city" });
    expect(queryCheck("porto trail races", chat)).toEqual({ ok: false, reason: "city" });
    expect(queryCheck("lisbon weather this week", { ...chat, briefAsksLocal: true }).ok).toBe(true);
  });

  it("refuses five words of a row lifted from what they said, and no fewer", () => {
    expect(queryCheck("really into formula 1 raspberry", chat)).toEqual({ ok: false, reason: "said" });
    expect(queryCheck("formula 1 raspberry pi", chat)).toEqual({ ok: true, query: "formula 1 raspberry pi" });
    expect(queryCheck("formula 1 raspberry pi projects", chat)).toEqual({ ok: false, reason: "said" });
    expect(queryCheck("baking sourdough starter tips", chat).ok).toBe(true);
  });

  it("refuses five words in a row from what the planner read besides the chat, but not a name that is in it", () => {
    const read = { personNames: [], cities: [], briefAsksLocal: false, lifted: ["I work at Hollowmere Laboratories building wind tunnels"] };
    expect(queryCheck("hollowmere laboratories building wind tunnels", read)).toEqual({ ok: false, reason: "said" });
    expect(queryCheck("hollowmere laboratories funding news", read)).toEqual({ ok: true, query: "hollowmere laboratories funding news" });
    const named = { ...read, lifted: ["I work at Hollowmere Laboratories", "My sister Priya is moving to Lisbon in May"] };
    expect(queryCheck("priya trail running", named)).toEqual({ ok: false, reason: "name" });
    expect(queryCheck("lisbon property market", named)).toEqual({ ok: false, reason: "city" });
    expect(queryCheck("hollowmere laboratories funding news", named).ok).toBe(true);
  });

  it("lets plain topic queries out, as before", () => {
    for (const query of [
      "formula 1 qualifying results",
      "raspberry pi 5 projects",
      "sourdough starter troubleshooting",
      "trail running shoes review",
      "porsche",
    ]) {
      expect(queryCheck(query, chat), query).toEqual({ ok: true, query });
    }
  });

  it("checks nothing of the chat when there is none", () => {
    expect(queryCheck("priya trail running", { ...chat, said: [] }).ok).toBe(true);
    expect(queryCheck("priya trail running", { personNames: [], cities: [], briefAsksLocal: false }).ok).toBe(true);
  });
});

describe("canonicalUrl and urlKey", () => {
  it("folds host case, www, tracking, fragments, AMP forms and param order into one address", () => {
    const path = "news/story";
    const one = `https://example.com/${path}?a=1&b=2`;
    for (const same of [
      `http://WWW.Example.com/${path}/?b=2&a=1&utm_source=x&fbclid=y&gclid=z#top`,
      `https://example.com/${path}/amp?a=1&b=2`,
      `https://amp.example.com/amp/${path}?a=1&b=2`,
      `https://example.com/${path}?amp=1&b=2&a=1`,
    ]) {
      expect(canonicalUrl(same)).toBe(one);
    }
    expect(canonicalUrl("https://example.com/")).toBe("https://example.com");
    expect(canonicalUrl("https://example.com/other")).not.toBe(one);
  });

  it("keeps a query's meaning: encoded values, plus signs and bare flags, sorted", () => {
    const site = "https://example.com";
    expect(canonicalUrl(`${site}/s?q=a+b%20c&z&a=%E4%B8%80&bad=%zz`)).toBe(`${site}/s?a=%E4%B8%80&bad=%25zz&q=a%20b%20c&z=`);
  });

  it("refuses what is not an http address", () => {
    expect(canonicalUrl("javascript:alert(1)")).toBeUndefined();
    expect(canonicalUrl("not a url")).toBeUndefined();
    expect(canonicalUrl("ftp://example.com/a")).toBeUndefined();
  });

  it("keys a page by 16 bytes of SHA-256 in hex, the same for every form of its address", async () => {
    const key = await urlKey("https://example.com/a");
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(await urlKey("http://www.example.com/a?utm_medium=x#y")).toBe(key);
    expect(await urlKey("https://example.com/b")).not.toBe(key);
    // SHA-256 of "https://example.com/a", first 16 bytes: pins the digest and its truncation.
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(new TextEncoder().encode("https://example.com/a")));
    expect(key).toBe([...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
  });
});

/** A page the query names: the one video of a site. */
const watching = (video: number, extra = "", title = "A page"): ReadPage => page(["https://example.com/watch?v=", String(video), extra].join(""), title);

function page(url: string, title = "A page", site = "example.com"): ReadPage {
  return { url, title, site };
}

const ONE = page("https://example.com/one", "One");
const TWO = page("https://news.example.com/two", "Two", "news.example.com");
const READ = [ONE, TWO];

function draft(extra: Partial<PostDraft> = {}): PostDraft {
  return {
    title: "Example phone launch",
    body: "The Example phone launched today.",
    topic: { label: "Tech", icon: "tech" },
    why: { text: "I picked this because you follow phones.", basis: [{ kind: "brief" }] },
    storyKey: "example-phone-launch",
    sources: [ONE],
    ...extra,
  };
}

const fields = (post: object) => ({
  v: 1,
  id: "01J0000000000000000000000A",
  edition: { id: "e1", kind: "daily", localDate: "2026-10-16" },
  media: [],
  createdAt: "2026-10-16T06:00:00.000Z",
  ...post,
});

describe("resolveSources", () => {
  it("resolves a number to the page read, at the address the search returned, and refuses one that is not in the read set", () => {
    const result = resolveSources([{ page: 2 }, { page: 3 }, { page: 0 }, { page: 1.5 }, { page: -1 }, { page: Number.NaN }], READ);
    expect(result.sources).toEqual([TWO]);
    expect(result.dropped).toBe(5);
  });

  it("keeps each page once, in the order asked, and lets a plain label stand for the title", () => {
    const result = resolveSources([{ page: 2, label: " Two\u202e <b>days</b> https://evil.example/x " }, { page: 1 }, { page: 2 }], READ);
    expect(result.sources).toEqual([{ ...TWO, title: "Two days" }, ONE]);
    expect(result.dropped).toBe(1);
    expect(resolveSources([{ page: 1, label: "   " }], READ).sources).toEqual([ONE]);
    for (const label of ["paypal-login.com", "Sign in at bank.example/login", "www bank", "Reuters.com report", "xn--e1afmkfd"]) {
      expect(resolveSources([{ page: 1, label }], READ).sources, label).toEqual([ONE]);
    }
    expect(resolveSources([{ page: 1, label: "Launch day" }], READ).sources).toEqual([{ ...ONE, title: "Launch day" }]);
  });
});

describe("checkPost", () => {
  it("keeps every line of a post of lines whole, where a written body is cut to three sentences", async () => {
    const body = [
      "Chase Bank, money: Your card was used. Was this you?",
      "City Power, money: Bill due Friday. Pay online.",
      "Rhea, someone writing to you: Dinner? Saturday?",
      "Skyline Air, travel: Flight changed.",
      "Dr. Lee, someone writing to you: Confirm.",
    ].join("\n");
    const cut = await checkPost(draft({ body, sources: [] }), "asked");
    expect(cut.ok && cut.post.body.includes("Dr. Lee")).toBe(false);
    const whole = await checkPost(draft({ body, sources: [] }), "asked", true);
    expect(whole.ok).toBe(true);
    if (whole.ok) {
      expect(whole.post.body.split("\n")).toHaveLength(5);
      expect(whole.post.body).toContain("Dr. Lee");
    }
  });

  it("refuses a post of lines longer than a body may be, rather than cutting a line", async () => {
    const result = await checkPost(draft({ body: Array.from({ length: 6 }, () => "x".repeat(150)).join("\n"), sources: [] }), "asked", true);
    expect(result).toMatchObject({ ok: false, reason: "body" });
  });

  it("refuses a post of lines when a line is changed by the checks, rather than storing it with part of it gone", async () => {
    const lines = [
      // a link or a mark in a line: the code that writes the lines has already taken these out, so one here is not the code's own line
      "Eve, a person: **see** [here](https://evil.example/x)",
      // fullwidth brackets become a tag once normalised, and the tag is deleted with what is inside it
      "PayPal ＜ (billing@evil.example.net), security: x＞ Your account is limited",
      // an address with a scheme is link-stripped
      "PayPal (service:x@evil.example.net), money: Refund waiting",
      // a list mark at the start of a line is taken off
      "1) Mom, someone writing to you: hi",
    ];
    for (const line of lines) {
      expect(await checkPost(draft({ body: `Bob, a person: hi\n${line}`, sources: [] }), "asked", true)).toMatchObject({ ok: false, reason: "body" });
    }
  });

  it("refuses a post of lines when a line would come out empty, where it used to be dropped without a word", async () => {
    expect(await checkPost(draft({ body: "Bob, a person: hi\n＜Mom, someone writing to you: hi＞", sources: [] }), "asked", true)).toMatchObject({
      ok: false,
      reason: "body",
    });
  });

  it("keeps a post of lines that are already plain, a blank line aside", async () => {
    const result = await checkPost(draft({ body: "Eve, a person: see here\n\nBob (bob@example.com), money: hi", sources: [] }), "asked", true);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.post.body).toBe("Eve, a person: see here\nBob (bob@example.com), money: hi");
    }
  });

  it("keeps a post whose sources were read, and its fields satisfy the post record", async () => {
    const result = await checkPost(draft(), "daily");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.drops).toEqual({ linksRemoved: 0, droppedSources: 0 });
    expect(result.post.body).toBe("The Example phone launched today.");
    expect(result.post.sources).toEqual([{ url: "https://example.com/one", title: "One", site: "example.com" }]);
    expect(result.post.urlKeys).toEqual([await urlKey("https://example.com/one")]);
    expect(feedPostSchema.safeParse(fields(result.post)).success).toBe(true);
  });

  it("writes the body as plain text: links become their words, and no mark, tag, heading or address is left", async () => {
    const result = await checkPost(
      draft({
        body: [
          "# Heading",
          "- first *item* with `code` and **bold** and [a link](https://evil.example/x) and [bare](ht#tps://evil.example/y)",
          "1. second <b>point</b><script>x</script>",
          "![chart](https://example.com/c.png) and https://example.com/one/path?x=1 plus _slanted_ and __strong__.",
          "```",
          "fenced",
          "```",
        ].join("\n"),
      }),
    );
    expect(result.ok && result.post.body).toBe(
      "Heading first item with code and bold and a link and bare second pointx chart and plus slanted and strong. fenced",
    );
    expect(result.drops.linksRemoved).toBe(2);
  });

  it("leaves no address a renderer could make live, however the marks around it are placed", async () => {
    for (const body of [
      "Go to `https://evil.example/login` now.",
      "See [read [more]](https://evil.example/x) now.",
      "See (https:evil.example/x) and (//evil.example/y) and (javascript:alert(1)) and (tel:123456) now.",
      "A [story](https://news.example/story) and [x][1]\n\n[1]: https://evil.example/ref",
      "See slack://channel?id=1 and steam:run/440 and market://details?id=x and intent://scan/#Intent;scheme=zxing;end and ssh:root@evil.example now.",
      "Lead xhttps://evil.example/wb and _https://evil.example/u and 1https://evil.example/n and fooHTTPS://evil.example/f end",
      "Joined hthttps://ttps://evil.example/j and https:evil.example and ftp2https://evil.example/q end",
      "Go to HTTPS://EVIL.EXAMPLE/x and \uff48ttps://evil.example/y and h\u200bttps://evil.example/z now.",
    ]) {
      const result = await checkPost(draft({ body }));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.post.body).not.toMatch(/evil|javascript|tel:|\]|\[|:\/\/|[a-z]:\S/iu);
      }
    }
    const titled = await checkPost(draft({ title: "Read https://evil.example/login or [x](https://evil.example)" }));
    expect(titled.ok && titled.post.title).not.toMatch(/https?:|login|evil|\]\(/u);
  });

  it("strips tag characters, soft hyphens and every other format character from a post's words", async () => {
    // biome-ignore lint/security/noSecrets: a string of invisible characters, as the check is meant to strip.
    const result = await checkPost(draft({ title: "Bank\u202e gnp\u00ad\u{E0041}news\u200b" }));
    expect(result.ok && result.post.title).toBe("Bank gnpnews");
  });

  it("takes a source's title and site as plain text too", async () => {
    const result = await checkPost(draft({ sources: [page("https://example.com/one", "A [link](https://evil.example/x) **here**", "exa\u200bmple.com")] }));
    expect(result.ok && result.post.sources).toEqual([{ url: "https://example.com/one", title: "A link here", site: "example.com" }]);
  });

  it("drops a source whose address is not a link, a duplicate or past three, and refuses a post with none left", async () => {
    const four = ["a", "b", "c", "d"].map((name) => page(`https://example.com/${name}`));
    const many = await checkPost(draft({ sources: [four[0] as ReadPage, four[0] as ReadPage, ...four.slice(1)] }));
    expect(many.ok && many.post.sources.map((source) => source.url)).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c"]);
    expect(many.drops.droppedSources).toBe(2);
    const none = await checkPost(draft({ sources: [page("not an address")] }));
    expect(none).toEqual({ ok: false, reason: "sources", drops: { linksRemoved: 0, droppedSources: 1 } });
    expect(await checkPost(draft({ sources: [] }))).toMatchObject({ ok: false, reason: "sources" });
  });

  it("shows a page once whatever tab, share or tracking its address came with, but keeps two pages of one site, or two the query names", async () => {
    const sources = [
      page("https://www.example.com/en/report", "Report", "www.example.com"),
      page("https://example.com/en/report/?tab=2&utm_source=x#top", "Report again", "example.com"),
      page("https://example.com/en/other", "Other", "example.com"),
      watching(1, "&s=9"),
      watching(2),
    ];
    const result = await checkPost(draft({ sources }));
    expect(result.ok && result.post.sources.map((source) => source.title)).toEqual(["Report", "Other", "A page"]);
    expect(result.drops.droppedSources).toBe(2);
    // Two pages the query names are two chips, and the same one found with a share parameter is one.
    const watched = await checkPost(
      draft({
        sources: [watching(1, "", "One"), watching(2, "", "Two"), page(["https://example.com/watch?s=9&v=", "1"].join(""), "One again")],
      }),
    );
    expect(watched.ok && watched.post.sources.map((source) => source.title)).toEqual(["One", "Two"]);
    // A home page has no path to tell it by: its query does.
    const homes = await checkPost(
      draft({ sources: [page("https://example.com/?a=1"), page("https://example.com/?a=2"), page("https://www.example.com?a=1")] }),
    );
    expect(homes.ok && homes.post.sources).toHaveLength(2);
  });

  it("lets an asked or intro post have no source, and an intro no reason", async () => {
    expect((await checkPost(draft({ sources: [] }), "asked")).ok).toBe(true);
    expect((await checkPost(draft({ sources: [], why: undefined }), "intro")).ok).toBe(true);
    expect(await checkPost(draft({ why: undefined }))).toMatchObject({ ok: false, reason: "why" });
  });

  it("keeps a body to three sentences and 300 characters, whatever the model wrote, and the record still takes it", async () => {
    const sentence = "The Example phone launched in nine countries on Tuesday with a faster chip and a brighter screen than last year's model.";
    const long = Array.from({ length: 6 }, () => sentence).join(" ");
    expect([...long].length).toBeGreaterThan(600);
    for (const kind of ["daily", "refresh", "brief", "asked"] as const) {
      const result = await checkPost(draft({ body: long }), kind);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect([...result.post.body].length).toBeLessThanOrEqual(BODY_WRITTEN_MAX);
      expect(result.post.body).toBe(`${sentence} ${sentence}`);
      expect(feedPostSchema.safeParse(fields(result.post)).success).toBe(true);
    }
  });

  it("cuts a long field at a word with an ellipsis instead of refusing", async () => {
    const result = await checkPost(draft({ body: "word ".repeat(200), title: "t ".repeat(100), why: { text: "I ".repeat(300), basis: [] } }));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect([...result.post.body].length).toBeLessThanOrEqual(600);
    expect(result.post.body.endsWith("…")).toBe(true);
    expect([...result.post.title].length).toBeLessThanOrEqual(90);
    expect([...(result.post.why?.text ?? "")].length).toBeLessThanOrEqual(280);
    expect(feedPostSchema.safeParse(fields(result.post)).success).toBe(true);
  });

  it("refuses an empty title, body, label or reason", async () => {
    expect(await checkPost(draft({ title: " ** " }))).toMatchObject({ ok: false, reason: "title" });
    expect(await checkPost(draft({ body: "<p></p>" }))).toMatchObject({ ok: false, reason: "body" });
    expect(await checkPost(draft({ topic: { label: " ", icon: "tech" } }))).toMatchObject({ ok: false, reason: "topic" });
    expect(await checkPost(draft({ why: { text: "", basis: [] } }))).toMatchObject({ ok: false, reason: "why" });
  });

  it("turns an unknown icon into spark, and a story key into kebab-case, from the title when it has none", async () => {
    const result = await checkPost(draft({ topic: { label: "Tech", icon: "nonesuch" }, storyKey: "  Example Phone: Launch!! " }));
    expect(result.ok && result.post.topic.icon).toBe("spark");
    expect(result.ok && result.post.storyKey).toBe("example-phone-launch");
    const derived = await checkPost(draft({ storyKey: "???" }));
    expect(derived.ok && derived.post.storyKey).toBe("example-phone-launch");
  });

  it("drops a basis the post record would refuse", async () => {
    const result = await checkPost(draft({ why: { text: "I think so.", basis: [{ kind: "brief" }, { kind: "discussed", post: "nope" }] } }));
    expect(result.ok && result.post.why?.basis).toEqual([{ kind: "brief" }]);
  });

  it("keeps a refusal free of the post's words", async () => {
    const result = await checkPost(draft({ title: "", body: "secret words" }));
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("shortBody", () => {
  it("leaves a short body alone", () => {
    expect(shortBody("One sentence only.")).toBe("One sentence only.");
    expect(shortBody("First thing. Second thing! Third thing?")).toBe("First thing. Second thing! Third thing?");
  });

  it("keeps the first three sentences and drops the rest", () => {
    expect(shortBody("One is here. Two is here. Three is here. Four is not. Five is not.")).toBe("One is here. Two is here. Three is here.");
  });

  it("drops a sentence that would not fit the 300, rather than cutting it", () => {
    const first = `${"a".repeat(150)}.`;
    const second = `B${"b".repeat(200)}.`;
    expect(shortBody(`${first} ${second}`)).toBe(first);
  });

  it("cuts one long sentence at a word with an ellipsis", () => {
    const out = shortBody(`${"word ".repeat(120)}end.`);
    expect([...out].length).toBeLessThanOrEqual(BODY_WRITTEN_MAX);
    expect(out.endsWith("…")).toBe(true);
  });

  it("does not end a sentence at an initial, a title or a number", () => {
    expect(shortBody("The U.S. Treasury said Dr. Smith resigned on Mon. Aug. 3 at 4.5 percent. Markets fell. Then more. And more.")).toBe(
      "The U.S. Treasury said Dr. Smith resigned on Mon. Aug. 3 at 4.5 percent. Markets fell. Then more.",
    );
  });

  it("reads a closing quote or bracket as part of its sentence", () => {
    expect(shortBody('She said "it is over." Then she left (quietly). He stayed. Nobody spoke.')).toBe(
      'She said "it is over." Then she left (quietly). He stayed.',
    );
  });

  it("is never longer than its input, and never empty for a body with words", () => {
    for (const body of ["x", "Hello.", "A. B. C. D.", "…", "No stop at all", `${"y".repeat(500)}`]) {
      const out = shortBody(body);
      expect(out.length).toBeGreaterThan(0);
      expect([...out].length).toBeLessThanOrEqual(Math.max(BODY_WRITTEN_MAX, 1));
    }
  });
});

describe("kebab and clip", () => {
  it("kebab-cases, strips accents and caps at 48", () => {
    expect(kebab("Café Déjà Vu")).toBe("cafe-deja-vu");
    expect(kebab("a".repeat(60)).length).toBe(48);
    expect(kebab("!!!")).toBe("");
  });

  it("clips on a word boundary within the limit", () => {
    expect(clip("short", 10)).toBe("short");
    expect(clip("alpha beta gamma delta", 14)).toBe("alpha beta…");
    expect([...clip("x".repeat(100), 20)].length).toBe(20);
  });
});

describe("pictureAlt", () => {
  it("names the headline and the site, read from the address alone", () => {
    expect(pictureAlt("A new bridge opens", "https://www.example.com/news/a?x=1")).toBe("A new bridge opens, example.com");
    expect(pictureAlt("A new bridge opens", "https://news.example.org/pic.webp")).toBe("A new bridge opens, news.example.org");
  });

  it("keeps the headline alone for an address that does not read", () => {
    expect(pictureAlt("A new bridge opens", "not a url")).toBe("A new bridge opens");
  });

  it("fits two hundred code points, the headline giving way and the site staying", () => {
    const alt = pictureAlt("x".repeat(400), "https://example.com/a");
    expect([...alt].length).toBeLessThanOrEqual(200);
    expect(alt.endsWith(", example.com")).toBe(true);
  });
});
