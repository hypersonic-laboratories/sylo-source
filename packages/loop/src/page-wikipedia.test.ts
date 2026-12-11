// biome-ignore-all lint/style/useNamingConvention: the service's own field names (content_urls, LicenseShortName, Artist).
// biome-ignore-all lint/security/noSecrets: addresses and file names, not secrets.
// A picture for a public page from Wikipedia, rule by rule: which pages are looked up (public kinds, never a person, a pet, the person's own page or
// their Sylo's, never one with a picture or one tried lately), what a request carries (the title alone, to two hosts), and when a summary is a
// confident match (a standard page, its title, a description that agrees with the kind, a JPEG thumbnail) and when it is not.

import { WEB_SOURCE_KINDS } from "@sylo/mepedia/article";
import { MAX_PICTURE_BYTES } from "@sylo/protocol/client/pictures";
import { describe, expect, it } from "vitest";
import {
  categoriesUrl,
  citedArticleTitle,
  citedMatch,
  confidentMatch,
  creditOf,
  electPictures,
  infoUrl,
  isAllowedAddress,
  PICTURE_KINDS,
  personByCategories,
  summaryUrl,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_WIDTHS,
  thumbnailUrl,
  titleKey,
} from "./page-wikipedia.ts";
import { isCredit, isPicture } from "./picture-store.ts";
import type { Page } from "./store.ts";

const NOW = Date.parse("2026-10-20T12:00:00Z");

function page(address: string, title: string, id = "pagelisbon0000000000001"): Page {
  return { id, address, title, article: `${title} is a page.[^n1]`, version: 1, by: "sylo", at: NOW, pins: [], conflicts: 0 } as Page;
}

const LISBON = {
  type: "standard",
  title: "Lisbon",
  description: "Capital and largest city of Portugal",
  thumbnail: {
    source:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f2/Lisboa_-_Portugal_%2852597836992%29.jpg/330px-Lisboa_-_Portugal_%2852597836992%29.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail",
  },
  content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Lisbon" } },
};
const BEATLES = {
  type: "standard",
  title: "The Beatles",
  description: "English rock band (1960–1970)",
  thumbnail: { source: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/42/Beatles_1963.jpg/330px-Beatles_1963.jpg" },
  content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/The_Beatles" } },
};

describe("which pages are given a picture", () => {
  it("elects a public page of a kind anyone may look up, once, and nothing of a person, a pet, the person or their Sylo", () => {
    const pages = [
      page("place/lisbon", "Lisbon", "pagelisbon0000000000001"),
      page("org/the-beatles", "The Beatles", "pagebeatles000000000001"),
      page("person/ana", "Ana", "pageana0000000000000001"),
      page("pet/rex", "Rex", "pagerex0000000000000001"),
      page("person/you", "You", "pageyou000000000000001"),
      page("project/the-move", "The move", "pageproject00000000001"),
      page("decision/quit", "Quit", "pagedecision0000000001"),
    ];
    const elected = electPictures(pages, [], new Set(), new Set(), []);
    expect(elected.map((one) => one.title).toSorted()).toEqual(["Lisbon", "The Beatles"]);
    expect(PICTURE_KINDS).not.toContain("person");
    expect(PICTURE_KINDS).not.toContain("pet");
    // the kinds a web source may be cited on, no more: an event is the person's own and its title never leaves (finding 2)
    expect(PICTURE_KINDS).toEqual(WEB_SOURCE_KINDS);
    expect(PICTURE_KINDS).not.toContain("event");
    expect(electPictures([page("event/the-wedding", "The wedding", "pageevent00000000000001")], [], new Set(), new Set(), [])).toEqual([]);
  });

  it("passes over your Sylo's page and the Sylo and Pod articles every Mepedia starts with, though they are concepts", () => {
    const pages = [
      page("concept/your-sylo", "Your Sylo", "pagesylo0000000000001"),
      page("concept/sylo-product", "Sylo (product)", "pagesyloguide0000001"),
      // the one made before it was titled apart from a person's own Sylo
      page("concept/sylo", "Sylo", "pagesyloold00000000001"),
      page("concept/pod", "Pod", "pagepod00000000000001"),
      page("concept/minimalism", "Minimalism", "pageminimalism0000001"),
    ];
    expect(electPictures(pages, [], new Set(), new Set(), []).map((one) => one.title)).toEqual(["Minimalism"]);
  });

  it("passes over a page that holds a picture, one tried lately, a left-out topic, and a name that is the person's own or a being's", () => {
    const pages = [
      page("place/lisbon", "Lisbon", "pagelisbon0000000000001"),
      page("org/acme", "Acme", "pageacme0000000000000001"),
      page("place/moms-flat", "Mom's flat", "pagemoms000000000000001"),
      page("place/ana-beach", "Ana Beach", "pageanabeach00000000001"),
      page("org/lumen", "Lumen", "pagelumen00000000000001"),
      page("work/dune", "Dune", "pagedune00000000000001"),
    ];
    const elected = electPictures(pages, ["Lumen"], new Set(["pagelisbon0000000000001"]), new Set(["pageacme0000000000000001"]), ["Ana"]);
    expect(elected.map((one) => one.title)).toEqual(["Dune"]);
  });
});

describe("what a request carries", () => {
  it("is the title alone, on Wikipedia's host, with spaces as underscores and every other mark encoded", () => {
    expect(summaryUrl("The Beatles")).toBe("https://en.wikipedia.org/api/rest_v1/page/summary/The_Beatles");
    expect(summaryUrl("AC/DC & Co?#")).toBe("https://en.wikipedia.org/api/rest_v1/page/summary/AC%2FDC_%26_Co%3F%23");
    expect(summaryUrl("   ")).toBeUndefined();
    expect(summaryUrl("x".repeat(121))).toBeUndefined();
  });

  it("goes to the two hosts only, over https, with no credentials or port, on every hop", () => {
    expect(isAllowedAddress("https://en.wikipedia.org/api/rest_v1/page/summary/Lisbon")).toBe(true);
    expect(isAllowedAddress("https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/F.jpg/250px-F.jpg")).toBe(true);
    for (const refused of [
      "http://en.wikipedia.org/x",
      "https://en.wikipedia.org.evil.example/x",
      "https://evil.example/en.wikipedia.org",
      "https://user:pw@en.wikipedia.org/x",
      "https://en.wikipedia.org:8443/x",
      "https://thumb.wikimedia.org/x",
      "https://commons.wikimedia.org/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(isAllowedAddress(refused), refused).toBe(false);
    }
  });

  it("asks for a thumbnail the summary named, at another width, on the upload host, without its query, and only a JPEG's thumbnail path", () => {
    const named = LISBON.thumbnail.source;
    expect(thumbnailUrl(named, 250)).toEqual({
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/f/f2/Lisboa_-_Portugal_%2852597836992%29.jpg/250px-Lisboa_-_Portugal_%2852597836992%29.jpg",
      file: "Lisboa_-_Portugal_(52597836992).jpg",
    });
    expect(THUMBNAIL_WIDTHS).toEqual([250, 120]);
    // a file smaller than the thumbnail asked for is named as itself (a single's cover): the same file is asked for at the width on the thumb path
    expect(
      thumbnailUrl(
        "https://upload.wikimedia.org/wikipedia/en/e/ea/Semi-Charmed_Life.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail_unscaled",
        250,
      ),
    ).toEqual({
      url: "https://upload.wikimedia.org/wikipedia/en/thumb/e/ea/Semi-Charmed_Life.jpg/250px-Semi-Charmed_Life.jpg",
      file: "Semi-Charmed_Life.jpg",
    });
    for (const refused of [
      "https://thumb.wikimedia.org/wikipedia/en/thumb/f/f8/Guinness_logo_dark_text.svg/330px-Guinness_logo_dark_text.svg.png",
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Original.png",
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Original.jpg/extra",
      "https://upload.wikimedia.org/wikipedia/other/a/ab/Original.jpg",
      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/One.jpg/250px-Other.jpg",
      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/../../../etc/One.jpg/250px-One.jpg",
      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/One.jpg/250px-One.jpg#x",
      "https://evil.example/wikipedia/commons/thumb/a/ab/One.jpg/250px-One.jpg",
      "http://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/One.jpg/250px-One.jpg",
      "https://upload.wikimedia.org:444/wikipedia/commons/thumb/a/ab/One.jpg/250px-One.jpg",
    ]) {
      expect(thumbnailUrl(refused, 250), refused).toBeUndefined();
    }
  });

  it("reads no more of a thumbnail than the cleaner takes (finding 7)", () => {
    expect(THUMBNAIL_MAX_BYTES).toBe(MAX_PICTURE_BYTES);
    expect(THUMBNAIL_MAX_BYTES).toBe(32_768);
  });

  it("asks for a file's licence by its name alone", () => {
    expect(infoUrl("Soju.jpg")).toBe(
      "https://en.wikipedia.org/w/api.php?action=query&titles=File%3ASoju.jpg&prop=imageinfo&iiprop=extmetadata&iiextmetadatafilter=LicenseShortName%7CArtist&format=json&formatversion=2",
    );
    expect(infoUrl("A b&c=d.jpg")).toContain("titles=File%3AA_b%26c%3Dd.jpg&");
    expect(infoUrl("")).toBeUndefined();
    // `|` separates titles in the service's query, and these can't be in a file's name (finding 4)
    for (const bad of ["A.jpg|Other.jpg", "A#b.jpg", "A<b>.jpg", "A[b].jpg", "A{b}.jpg"]) {
      expect(infoUrl(bad), bad).toBeUndefined();
    }
  });
});

describe("a confident match", () => {
  it("is a standard page with the page's title, a description that agrees with its kind, and a JPEG thumbnail", () => {
    expect(confidentMatch(LISBON, { title: "Lisbon", kind: "place" })).toMatchObject({ page: "https://en.wikipedia.org/wiki/Lisbon" });
    expect(confidentMatch(BEATLES, { title: "The Beatles", kind: "org" })).toMatchObject({ page: "https://en.wikipedia.org/wiki/The_Beatles" });
    // spellings of one name: case, a leading "the", marks
    expect(confidentMatch(BEATLES, { title: "the beatles", kind: "org" })).toBeDefined();
    expect(confidentMatch(BEATLES, { title: "Beatles", kind: "org" })).toBeDefined();
  });

  it("is refused for a disambiguation page, a page with another title, a kind the description does not agree with, and a description of a person", () => {
    const refuse = (summary: unknown, title: string, kind: string) => expect(confidentMatch(summary, { title, kind }), `${title} ${kind}`).toBeUndefined();
    refuse({ ...LISBON, type: "disambiguation", title: "Mercury", description: "Topics referred to by the same term" }, "Mercury", "place");
    refuse({ ...LISBON, type: "disambiguation" }, "Lisbon", "place");
    refuse({ ...LISBON, description: "Topics referred to by the same term" }, "Lisbon", "place");
    refuse({ ...LISBON, type: "no-extract" }, "Lisbon", "place");
    refuse(LISBON, "Lisbon, Ohio", "place");
    refuse(LISBON, "Porto", "place");
    // the city is not an organisation, a work or an event
    refuse(LISBON, "Lisbon", "org");
    refuse(LISBON, "Lisbon", "work");
    // a kind that is not one a picture is looked up for (an event is the person's own, never looked up) is none, whatever the description says
    refuse({ ...LISBON, title: "The war", description: "Armed conflict, a war" }, "The war", "event");
    // a person with a place's name
    refuse({ ...LISBON, title: "Jordan", description: "American basketball player (born 1963)" }, "Jordan", "place");
    refuse({ ...LISBON, title: "Jordan", description: "American basketball player (born 1963)" }, "Jordan", "concept");
    refuse({ ...LISBON, title: "Rex", description: "Dog breed" }, "Rex", "interest");
    // nothing to draw
    refuse({ ...LISBON, thumbnail: undefined }, "Lisbon", "place");
    refuse({ ...LISBON, thumbnail: null }, "Lisbon", "place");
    refuse({ ...LISBON, thumbnail: { source: "https://evil.example/a.jpg" } }, "Lisbon", "place");
    refuse({ ...LISBON, content_urls: { desktop: { page: "https://evil.example/wiki/Lisbon" } } }, "Lisbon", "place");
    refuse({ ...LISBON, content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/A](https://evil.example)" } } }, "Lisbon", "place");
    refuse({ ...LISBON, description: "" }, "Lisbon", "place");
    for (const bad of [null, undefined, "Lisbon", 7, []]) {
      refuse(bad, "Lisbon", "place");
    }
  });

  it("is refused for a person's description whatever the page's kind: a place, an organisation or a work named like a person (finding 1)", () => {
    const refuse = (title: string, kind: string, description: string) =>
      expect(confidentMatch({ ...LISBON, title, description }, { title, kind }), `${title} ${kind}: ${description}`).toBeUndefined();
    // "city" passes a place's words, "party" an organisation's and "television" a work's, but each describes a man
    refuse("Eric Adams", "place", "Mayor of New York City from 2022 to 2025");
    refuse("Eric Adams", "org", "American politician, member of the Democratic Party");
    refuse("Eric Adams", "work", "American television host and talk show personality");
    refuse("Eric Adams", "place", "American politician and former police officer, city mayor");
    refuse("Jordan", "place", "Basketball legend and city icon (born 1963)");
    refuse("Jordan", "place", "Old city figure (b. 1963)");
    refuse("Jordan", "place", "Old city figure (d. 2020)");
    refuse("Jordan", "place", "City 1963 births");
    refuse("Jordan", "place", "Famous city figure (1960–2020)");
    refuse("Jordan", "place", "Famous city figure (1960-2020)");
    refuse("Jordan", "concept", "Notable figure (1960—2020)");
    // the same for the kinds without words
    refuse("Eric Adams", "interest", "Mayor of New York City");
  });

  it("is refused for the descriptions Wikipedia gives its officeholders and public figures, for the kinds that look like theirs (security re-verify N1)", () => {
    const refuse = (title: string, kind: string, description: string) =>
      expect(confidentMatch({ ...LISBON, title, description }, { title, kind }), `${title} ${kind}: ${description}`).toBeUndefined();
    for (const kind of ["place", "org", "interest", "concept"]) {
      refuse("Pope Francis", kind, "Head of the Catholic Church from 2013 to 2025 and a church");
      refuse("Xi Jinping", kind, "Leader of China since 2012, a country party and a nation");
      refuse("Justin Welby", kind, "Archbishop of Canterbury from 2013 to 2025");
    }
    refuse("Hugh Hefner", "org", "American magazine publisher (1926–2017)");
    refuse("Hugh Hefner", "work", "American magazine publisher (1926–2017)");
    refuse("Anna Nicole Smith", "work", "American television personality (1967–2007)");
    refuse("Jane Goodall", "interest", "English primatologist and conservationist");
    refuse("Moses", "concept", "Hebrew prophet and lawgiver of a nation");
    refuse("Abraham", "concept", "Patriarch of the Abrahamic religions, a people");
    // a run of years after a group's or a work's noun is a run, not a life
    expect(confidentMatch({ ...BEATLES, description: "English rock band (1960–1970)" }, { title: "The Beatles", kind: "org" })).toBeDefined();
    // whatever kind your Sylo files a band under (it filed the Beatles as an interest in a real run)
    for (const kind of ["org", "interest", "concept"]) {
      expect(confidentMatch(BEATLES, { title: "The Beatles", kind }), kind).toBeDefined();
    }
    expect(confidentMatch(BEATLES, { title: "The Beatles", kind: "place" })).toBeUndefined();
  });

  it("still takes a band's or a series' years, and a place that uses a word like host or player", () => {
    expect(confidentMatch(BEATLES, { title: "The Beatles", kind: "org" })).toBeDefined();
    const series = { ...LISBON, title: "The Wire", description: "American crime drama television series (2002–2008)" };
    expect(confidentMatch(series, { title: "The Wire", kind: "work" })).toBeDefined();
    const host = { ...LISBON, title: "Rio", description: "Host city of the 2016 Olympic Games, a city in Brazil" };
    expect(confidentMatch(host, { title: "Rio", kind: "place" })).toBeDefined();
    const kpop = { ...LISBON, title: "BTS", description: "South Korean boy band" };
    expect(confidentMatch(kpop, { title: "BTS", kind: "org" })).toBeDefined();
  });

  it("is made of the PNG or SVG a logo comes as: none, since only a JPEG is taken", () => {
    const guinness = {
      type: "standard",
      title: "Guinness",
      description: "Irish brand of beer",
      thumbnail: { source: "https://thumb.wikimedia.org/wikipedia/en/thumb/f/f8/Guinness_logo_dark_text.svg/330px-Guinness_logo_dark_text.svg.png" },
      content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Guinness" } },
    };
    expect(confidentMatch(guinness, { title: "Guinness", kind: "interest" })).toBeUndefined();
  });

  it("tells two spellings of one title alike", () => {
    expect(titleKey("The Beatles")).toBe(titleKey("beatles"));
    expect(titleKey("A.C. Milan")).toBe(titleKey("A C Milan"));
  });
});

describe("an article a document cites", () => {
  it("is named by an https address on English Wikipedia's /wiki/ path and by nothing else", () => {
    expect(citedArticleTitle("https://en.wikipedia.org/wiki/Semi-Charmed_Life")).toBe("Semi-Charmed Life");
    expect(citedArticleTitle("https://en.wikipedia.org/wiki/Heat_pump#History")).toBe("Heat pump");
    expect(citedArticleTitle("https://en.wikipedia.org/wiki/Se%CC%81mi")).toBeDefined();
    for (const no of [
      "http://en.wikipedia.org/wiki/Heat_pump",
      "https://fr.wikipedia.org/wiki/Pompe",
      "https://en.wikipedia.org.evil.example/wiki/Heat_pump",
      "https://en.wikipedia.org:8443/wiki/Heat_pump",
      "https://user@en.wikipedia.org/wiki/Heat_pump",
      "https://en.wikipedia.org/w/index.php?title=Heat_pump",
      "https://en.wikipedia.org/wiki/Special:Random",
      "https://en.wikipedia.org/wiki/File:Pump.jpg",
      "https://en.wikipedia.org/wiki/Talk:Heat_pump",
      "https://en.wikipedia.org/wiki/",
      "https://en.wikipedia.org/wiki/%E0%A4%A",
      "not an address",
    ]) {
      expect(citedArticleTitle(no), no).toBeUndefined();
    }
  });

  it("matches the summary of the article by its title, with no kind to agree with, and never a person's or a disambiguation page", () => {
    const SONG = {
      ...LISBON,
      title: "Semi-Charmed Life",
      description: "1997 single by Third Eye Blind",
      content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Semi-Charmed_Life" } },
    };
    expect(citedMatch(SONG, "Semi-Charmed Life")).toMatchObject({ page: "https://en.wikipedia.org/wiki/Semi-Charmed_Life" });
    expect(citedMatch(SONG, "Semi Charmed Life")).toBeDefined();
    expect(citedMatch(SONG, "Something else")).toBeUndefined();
    expect(citedMatch({ ...SONG, description: "American singer (born 1965)" }, "Semi-Charmed Life")).toBeUndefined();
    expect(citedMatch({ ...SONG, type: "disambiguation" }, "Semi-Charmed Life")).toBeUndefined();
    expect(citedMatch({ ...SONG, thumbnail: null }, "Semi-Charmed Life")).toBeUndefined();
    expect(citedMatch(null, "Semi-Charmed Life")).toBeUndefined();
  });
});

describe("an article's categories", () => {
  const answer = (title: string, categories?: readonly string[]) => ({
    batchcomplete: true,
    query: { pages: [{ pageid: 1, ns: 0, title, ...(categories === undefined ? {} : { categories: categories.map((name) => ({ ns: 14, title: name })) }) }] },
  });

  it("asks for the title alone, and for none that can't be asked about alone", () => {
    expect(categoriesUrl("Pope Francis")).toBe(
      "https://en.wikipedia.org/w/api.php?action=query&titles=Pope_Francis&prop=categories&cllimit=max&format=json&formatversion=2",
    );
    for (const bad of ["", "A|B", "A#B", "A<b>", "A[b]", "A{b}", "x".repeat(121), "A\u0000B"]) {
      expect(categoriesUrl(bad), bad).toBeUndefined();
    }
  });

  it("tells a person's page by the categories only a person's page is in", () => {
    for (const category of [
      "Category:Living people",
      "Category:Possibly living people",
      "Category:1926 births",
      "Category:2017 deaths",
      "Category:5 BC births",
      "Category:Missing people",
    ]) {
      expect(personByCategories(answer("Pope Francis", ["Category:Popes", category]), "Pope Francis"), category).toBe("person");
    }
    expect(personByCategories(answer("Lisbon", ["Category:Cities in Portugal", "Category:Articles with short description"]), "Lisbon")).toBe("not");
    expect(personByCategories(answer("Lisbon"), "lisbon")).toBe("not");
    expect(personByCategories(answer("Pope Francis", ["Category:Living people"]), "Pope_Francis")).toBe("person");
  });

  it("is unsure, so no picture, of an answer for another page, a cut or odd one", () => {
    expect(personByCategories(answer("Someone else", []), "Lisbon")).toBe("unsure");
    expect(personByCategories({ ...answer("Lisbon", []), continue: { clcontinue: "x" } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [{ title: "Lisbon", missing: true }] } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [] } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [{ title: "Lisbon", special: true }] } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [answer("Lisbon", []).query.pages[0], answer("Lisbon", []).query.pages[0]] } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [{ title: "Lisbon", categories: [{ nope: 1 }] }] } }, "Lisbon")).toBe("unsure");
    expect(personByCategories({ query: { pages: [{ title: "Lisbon", categories: "x" }] } }, "Lisbon")).toBe("unsure");
    for (const bad of [null, undefined, "x", 7, []]) {
      expect(personByCategories(bad, "Lisbon")).toBe("unsure");
    }
  });
});

describe("a credit", () => {
  const SOJU = { page: "https://en.wikipedia.org/wiki/Soju", file: "Soju.jpg" };
  const Info = {
    batchcomplete: true,
    query: {
      pages: [
        {
          title: "File:Soju.jpg",
          imageinfo: [{ extmetadata: { LicenseShortName: { value: "CC BY 2.0" }, Artist: { value: '<a href="https://example.com/u">Jane  Doe</a>' } } }],
        },
      ],
    },
  };

  it("holds the licence and the author as plain text, the author's markup taken out", () => {
    const credit = creditOf(Info, { page: "https://en.wikipedia.org/wiki/Soju", file: "Soju.jpg" });
    expect(credit).toEqual({ page: "https://en.wikipedia.org/wiki/Soju", licence: "CC BY 2.0", author: "Jane Doe" });
    expect(credit !== undefined && isCredit(credit)).toBe(true);
  });

  it("is none for a file with no licence named, and keeps no author a file does not name", () => {
    expect(creditOf({ query: { pages: [{ title: "File:Soju.jpg", imageinfo: [{ extmetadata: {} }] }] } }, SOJU)).toBeUndefined();
    expect(creditOf(null, SOJU)).toBeUndefined();
    const bare = creditOf(
      { query: { pages: [{ title: "File:Soju.jpg", imageinfo: [{ extmetadata: { LicenseShortName: { value: "Public domain" } } }] }] } },
      SOJU,
    );
    expect(bare).toEqual({ page: "https://en.wikipedia.org/wiki/Soju", licence: "Public domain" });
  });

  it("is none when the page the service answers is not the file's own: a name with `|` named two files (finding 4)", () => {
    const other = { query: { pages: [{ title: "File:Other.jpg", imageinfo: [{ extmetadata: { LicenseShortName: { value: "CC0" } } }] }] } };
    expect(creditOf(other, SOJU)).toBeUndefined();
    expect(creditOf({ query: { pages: [...other.query.pages, ...Info.query.pages] } }, SOJU)).toBeUndefined();
    expect(creditOf({ query: { pages: [{ ...other.query.pages[0], title: "Soju.jpg" }] } }, { ...SOJU, file: "Soju.jpg" })).toBeUndefined();
    // the service spells a title with spaces and a capital first letter
    const spaced = { query: { pages: [{ title: "File:A file.jpg", imageinfo: [{ extmetadata: { LicenseShortName: { value: "CC0" } } }] }] } };
    expect(creditOf(spaced, { page: SOJU.page, file: "a_file.jpg" })).toMatchObject({ licence: "CC0" });
  });

  it("is kept with a picture only when it is one a store may hold", () => {
    const picture = { key: "pagelisbon000000000001", bytes: new Uint8Array([1]), at: 1 };
    expect(isPicture({ ...picture, credit: { page: "https://en.wikipedia.org/wiki/Lisbon", licence: "CC BY-SA 4.0" } })).toBe(true);
    expect(isPicture({ ...picture, credit: { page: "https://evil.example/wiki/Lisbon", licence: "CC BY-SA 4.0" } })).toBe(false);
    expect(isPicture({ ...picture, credit: { page: "https://en.wikipedia.org/wiki/Lisbon", licence: "a|b" } })).toBe(false);
    expect(isPicture({ ...picture, credit: { page: "https://en.wikipedia.org/wiki/Lisbon", licence: "x".repeat(61) } })).toBe(false);
    expect(isPicture(picture)).toBe(true);
    // an address that could close a Markdown link is not one (security re-verify N4)
    for (const address of [
      "https://en.wikipedia.org/wiki/A](https://evil.example)",
      "https://en.wikipedia.org/wiki/A[b",
      "https://en.wikipedia.org/wiki/A|b",
    ]) {
      expect(isPicture({ ...picture, credit: { page: address, licence: "CC0" } }), address).toBe(false);
    }
    expect(isPicture({ ...picture, credit: { page: "https://en.wikipedia.org/wiki/Mercury_(planet)", licence: "CC0" } })).toBe(true);
  });
});
