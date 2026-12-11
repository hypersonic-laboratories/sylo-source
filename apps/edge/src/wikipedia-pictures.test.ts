// biome-ignore-all lint/style/useNamingConvention: the service's own field names (content_urls, LicenseShortName, Artist) and its headers.
// biome-ignore-all lint/security/noSecrets: addresses and file names, not secrets.
// The pictures of new public pages from Wikipedia, in workerd, through the real guarded fetch over a scripted network: a page about a place or a band
// gets the summary's thumbnail, made again by the picture cleaner, sealed beside the page with its credit; a disambiguation page, a title that is not the
// page's, a thumbnail that is no JPEG, a file with no licence and a picture too big to read are no picture, and the miss is not looked up again for a month;
// nothing is asked for a person, a pet or the person's own page; a picture the person picked is never replaced, even one picked while a lookup went; no
// count of a day holds lookups back, and a 429 rests them; and no request leaves for any host but Wikipedia's two, on any hop, however a page answers.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { guardedFetch, type PlatformResponse } from "@sylo/cli/guarded-fetch";
import { PICTURE_MISS_MS, PICTURES_A_PASS } from "@sylo/loop/page-wikipedia";
import type { PictureCredit } from "@sylo/loop/picture-store";
import type { KeepingRead, NoteStore, NoteSubject, PageStore } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { PICTURE_RETRY_MS, WikipediaPictures, type WikipediaPicturesHost } from "./wikipedia-pictures.ts";
import { WikipediaRest } from "./wikipedia-rest.ts";

const AT = Date.UTC(2026, 9, 20, 9, 0, 0);
const DAY = 24 * 60 * 60_000;

// A 16 by 16 baseline JPEG, as another encoder than the server's wrote it.
const THUMBNAIL = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDz+x0Lp8ldNYaF0+SulsNC6fJXT2OhdPkrTF5r5i4fzvbU/9k=",
  ),
  (letter) => letter.charCodeAt(0),
);

const encoder = new TextEncoder();
const NAMED = (file: string, width = 330) =>
  `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${file}/${width}px-${file}?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail`;

function summary(title: string, description: string, file: string | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "standard",
    title,
    description,
    ...(file === undefined ? {} : { thumbnail: { source: NAMED(file) } }),
    content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${title.replaceAll(" ", "_")}` } },
    ...extra,
  };
}

const FILE_INFO = (licence: string | undefined, title = "File:Lisboa.jpg") => ({
  query: {
    pages: [
      {
        title,
        imageinfo: [{ extmetadata: licence === undefined ? {} : { LicenseShortName: { value: licence }, Artist: { value: "<b>Ana  Photographer</b>" } } }],
      },
    ],
  },
});

type Answer = {
  readonly status?: number;
  readonly type?: string;
  readonly body?: Uint8Array | string;
  readonly location?: string;
  readonly retryAfter?: string;
  readonly before?: () => Promise<undefined>;
};

/** A scripted network under the real guard: answers by address, and keeps every address it was asked for, redirects included. */
function network(answers: (url: URL) => Answer | undefined) {
  const asked: string[] = [];
  const fetch = guardedFetch({
    fetch: async (url): Promise<PlatformResponse> => {
      asked.push(url);
      const answer = answers(new URL(url)) ?? { status: 404 };
      await answer.before?.();
      const bytes = typeof answer.body === "string" ? encoder.encode(answer.body) : (answer.body ?? new Uint8Array());
      const headers: Record<string, string | undefined> = {
        "content-type": answer.type ?? "application/json; charset=utf-8",
        location: answer.location,
        "retry-after": answer.retryAfter,
      };
      return {
        status: answer.location === undefined ? (answer.status ?? 200) : 302,
        headers: { get: (name) => headers[name.toLowerCase()] ?? null },
        body: {
          getReader: () => {
            const chunks = [bytes];
            return {
              read: async () => {
                const value = chunks.shift();
                return value === undefined ? { done: true } : { done: false, value };
              },
              cancel: async () => undefined,
            };
          },
          cancel: async () => undefined,
        },
      };
    },
    timeout: (ms) => AbortSignal.timeout(ms),
  });
  return { fetch, asked };
}

/** A network that knows the given titles: their summary, the thumbnail the summary names at any width, and the file's licence. */
/** The service's answer for an article's categories: its title as the service spells it, and the categories given. */
const CATEGORIES = (title: string, categories: readonly string[] = ["Category:Cities in Portugal", "Category:Articles with short description"]) => ({
  query: { pages: [{ pageid: 1, ns: 0, title, categories: categories.map((name) => ({ ns: 14, title: name })) }] },
});

type Known = Record<string, { summary: Record<string, unknown>; licence?: string | undefined; categories?: readonly string[] }>;

/** The answer of the service's query API (`/w/api.php`): an article's categories, or a file's licence. */
function queryAnswer(url: URL, known: Known): Answer {
  const titles = url.searchParams.get("titles") ?? "";
  if (url.searchParams.get("prop") === "categories") {
    const asked = titles.replaceAll("_", " ");
    return { body: JSON.stringify(CATEGORIES(asked, known[asked]?.categories)) };
  }
  const file = titles.slice("File:".length);
  const found = Object.values(known).find((one) => (one.summary.thumbnail as { source: string } | undefined)?.source.includes(`/${file}/`));
  return { body: JSON.stringify(FILE_INFO(found?.licence, `File:${file.replaceAll("_", " ")}`)) };
}

function wikipedia(known: Known, thumbnail: Uint8Array = THUMBNAIL) {
  return network((url) => {
    if (url.hostname === "upload.wikimedia.org") {
      return { type: "image/jpeg", body: thumbnail };
    }
    if (url.hostname !== "en.wikipedia.org") {
      return undefined;
    }
    if (url.pathname.startsWith("/api/rest_v1/page/summary/")) {
      const found = known[decodeURIComponent(url.pathname.slice("/api/rest_v1/page/summary/".length)).replaceAll("_", " ")];
      return found === undefined ? { status: 404 } : { body: JSON.stringify(found.summary) };
    }
    return url.pathname === "/w/api.php" ? queryAnswer(url, known) : undefined;
  });
}

const LISBON = { summary: summary("Lisbon", "Capital and largest city of Portugal", "Lisboa.jpg"), licence: "CC BY-SA 4.0" };
const BEATLES = { summary: summary("The Beatles", "English rock band (1960–1970)", "Beatles.jpg"), licence: "Public domain" };

interface Rig {
  readonly desk: WikipediaPictures;
  readonly store: PlainStore;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly clock: { at: number };
  readonly logs: string[];
  readonly kept: { page: string; credit: PictureCredit; bytes: number }[];
  /** Page ids the store's list leaves out as a page that won't open is (the count still has them). */
  readonly hidden: Set<string>;
  /** The page ids `page_pictures_looked` holds. */
  readonly looked: () => string[];
  readonly setting: { read: KeepingRead };
  readonly state: { busy: boolean; locked: boolean };
  readonly sql: SqlStorage;
  /** Makes a page about a subject. */
  readonly page: (subject: NoteSubject) => Promise<string>;
}

/** The pages as the store lists them, less those `hidden` (a page that won't open is left out of the list, though the count has it). */
function hiding(pages: PageStore, hidden: ReadonlySet<string>): PageStore {
  return new Proxy(pages, {
    get(target, property) {
      const value = Reflect.get(target, property);
      if (property === "list") {
        return async (...args: Parameters<PageStore["list"]>) => (await target.list(...args)).filter((one) => !hidden.has(one.id));
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function withRig<T>(
  name: string,
  net: ReturnType<typeof network>,
  run: (rig: Rig) => Promise<T>,
  extra: Partial<WikipediaPicturesHost> = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const clock = { at: AT };
    const logs: string[] = [];
    const kept: Rig["kept"] = [];
    const flags: { busy: boolean; locked: boolean } = { busy: false, locked: false };
    const setting = { read: { state: "default" } as KeepingRead };
    const hidden = new Set<string>();
    const pages = hiding(store.pages, hidden);
    const desk = new WikipediaPictures({
      log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      notes: store.notes,
      pages,
      keeping: async () => setting.read,
      marker: () => "store-1",
      serialize: (task) => task(),
      fetch: () => net.fetch,
      pictures: {
        held: async () => {
          if (flags.locked) {
            throw new SealedStoreLocked();
          }
          return store.pictures.refs();
        },
        keep: async (key, clean, credit) => {
          const added = await store.pictures.add({ key, bytes: clean, at: clock.at, credit });
          if (added.outcome === "kept") {
            kept.push({ page: key, credit, bytes: clean.length });
          }
          return added;
        },
      },
      busy: () => flags.busy,
      failed: (error) => {
        throw error;
      },
      now: () => clock.at,
      ...extra,
    });
    const page = async (subject: NoteSubject): Promise<string> => {
      const note = (await store.notes.add(`Something about ${subject.name}`, AT, { outside: false, by: "sylo", about: [subject] })).id;
      const made = await store.pages.write({ subject }, `${subject.name} is a subject.[^n${note}]`, 0, { outside: false, by: "sylo" }, AT);
      if (made.outcome !== "done") {
        throw new Error("page not made");
      }
      return made.page.id;
    };
    const looked = () =>
      state.storage.sql
        .exec("SELECT page FROM page_pictures_looked")
        .toArray()
        .map((row) => String(row.page));
    return run({ desk, store, notes: store.notes, pages: store.pages, clock, logs, kept, looked, hidden, setting, state: flags, sql: state.storage.sql, page });
  });
}

const END = AT + 10 * 60_000;

describe("a picture for a public page from Wikipedia", () => {
  it("gives a place and a band the summary's thumbnail, made again by the cleaner, sealed beside the page with its credit, asking for the title alone", async () => {
    const net = wikipedia({ Lisbon: LISBON, "The Beatles": BEATLES });
    await withRig("wiki-found", net, async (rig) => {
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      const beatles = await rig.page({ name: "The Beatles", kind: "org" });
      expect(await rig.desk.pass(END)).toBe("done");
      expect(rig.kept.map((one) => one.page).toSorted()).toEqual([beatles, lisbon].toSorted());
      const picture = await rig.store.pictures.get(lisbon);
      expect(picture?.bytes.length).toBeGreaterThan(100);
      expect(picture?.bytes.slice(0, 3)).toEqual(Uint8Array.from([0xff, 0xd8, 0xff]));
      expect(picture?.credit).toEqual({ page: "https://en.wikipedia.org/wiki/Lisbon", licence: "CC BY-SA 4.0", author: "Ana Photographer" });
      // the cleaner's own encoder wrote it, not the thumbnail's: other bytes than were fetched
      expect(picture?.bytes).not.toEqual(THUMBNAIL);
      // four requests a page: the summary, the picture at 250 points and the article's categories, the file's licence; nothing of a note, and only the title in the first
      expect(net.asked).toHaveLength(8);
      expect(net.asked.filter((url) => url.includes("/summary/")).toSorted()).toEqual([
        "https://en.wikipedia.org/api/rest_v1/page/summary/Lisbon",
        "https://en.wikipedia.org/api/rest_v1/page/summary/The_Beatles",
      ]);
      expect(net.asked.filter((url) => url.startsWith("https://upload.wikimedia.org/")).every((url) => /\/250px-/u.test(url))).toBe(true);
      expect(net.asked.join("\n")).not.toMatch(/Something|subject|utm_/u);
      // the page is not looked at again
      net.asked.length = 0;
      rig.clock.at += 40 * DAY;
      await rig.desk.pass(END + 40 * DAY);
      expect(net.asked).toHaveLength(0);
      // a count and a duration, no word of a title or an address
      const line = rig.logs.map((entry) => JSON.parse(entry) as Record<string, unknown>).find((entry) => entry.event === "pages.wikipedia_pictures");
      expect(line).toMatchObject({ outcome: "done", elected: 2, lookups: 2, requests: 8, found: 2, missed: 0, failed: 0 });
      expect(rig.logs.join("\n")).not.toMatch(/Lisbon|Beatles|wikipedia\.org|wikimedia\.org/u);
    });
  });

  it("gives no picture for a disambiguation page, another title, a description of another kind or a person, and does not ask again for a month", async () => {
    const net = wikipedia({
      Mercury: { summary: { ...summary("Mercury", "Topics referred to by the same term", undefined), type: "disambiguation" } },
      Jordan: { summary: summary("Jordan", "American basketball player (born 1963)", "Jordan.jpg"), licence: "CC BY 2.0" },
      Porto: { summary: summary("Port wine", "Fortified wine from Portugal", "Port.jpg"), licence: "CC BY 2.0" },
      Dune: { summary: summary("Dune", "Capital and largest city of Portugal", "Dune.jpg"), licence: "CC BY 2.0" },
    });
    await withRig("wiki-refused", net, async (rig) => {
      for (const [name, kind] of [
        ["Mercury", "place"],
        ["Jordan", "concept"],
        ["Porto", "place"],
        ["Dune", "work"],
        ["Nowhere", "place"],
      ] as const) {
        await rig.page({ name, kind });
      }
      expect(await rig.desk.pass(END)).toBe("more");
      expect(await rig.desk.pass(END)).toBe("done");
      expect(rig.kept).toHaveLength(0);
      expect(net.asked).toHaveLength(5);
      // the letter stays: no request for a thumbnail, none for a licence
      expect(net.asked.every((url) => url.includes("/summary/"))).toBe(true);
      // not asked again within the month, asked again after it
      net.asked.length = 0;
      rig.clock.at += PICTURE_MISS_MS - DAY;
      await rig.desk.pass(END + PICTURE_MISS_MS);
      expect(net.asked).toHaveLength(0);
      rig.clock.at += 2 * DAY;
      await rig.desk.pass(END + PICTURE_MISS_MS + 2 * DAY);
      await rig.desk.pass(END + PICTURE_MISS_MS + 2 * DAY);
      expect(net.asked).toHaveLength(5);
    });
  });

  it("gives no picture for a thumbnail that is no JPEG, or a file with no licence", async () => {
    const png = {
      summary: {
        ...summary("Logo", "American company", undefined),
        thumbnail: { source: "https://thumb.wikimedia.org/wikipedia/en/thumb/f/f8/Logo.svg/330px-Logo.svg.png" },
      },
    };
    const net = wikipedia({ Unlicensed: { summary: summary("Unlicensed", "Capital city of Spain", "Unlicensed.jpg"), licence: undefined }, Logo: png });
    await withRig("wiki-unlicensed", net, async (rig) => {
      await rig.page({ name: "Unlicensed", kind: "place" });
      await rig.page({ name: "Logo", kind: "org" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
      expect(await rig.store.pictures.refs()).toHaveLength(0);
      // the logo's PNG is never requested
      expect(net.asked.filter((url) => url.includes("Logo"))).toHaveLength(1);
    });
  });

  it("gives no picture for bytes that are not a picture", async () => {
    const net = wikipedia(
      { Garbage: { summary: summary("Garbage", "Capital city of Spain", "Garbage.jpg"), licence: "CC0" } },
      encoder.encode("not a picture at all"),
    );
    await withRig("wiki-garbage", net, async (rig) => {
      await rig.page({ name: "Garbage", kind: "place" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
      expect(await rig.store.pictures.refs()).toHaveLength(0);
    });
  });

  it("asks nothing for a person, a pet, the person's own page, a project or a decision, whatever their names match", async () => {
    const net = wikipedia({ Lisbon: LISBON });
    await withRig("wiki-never", net, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "person" });
      await rig.page({ name: "Lisbon Rex", kind: "pet" });
      await rig.page({ name: "Lisbon move", kind: "project" });
      await rig.page({ name: "Lisbon trip", kind: "decision" });
      const walks = (await rig.store.notes.add("I like long walks", AT, { outside: false, by: "you" })).id;
      await rig.pages.write({ subject: "you" }, `You like long walks.[^n${walks}]`, 0, { outside: false, by: "you" }, AT);
      expect(await rig.desk.pass(END)).toBe("done");
      expect(net.asked).toHaveLength(0);
      expect(rig.kept).toHaveLength(0);
    });
  });

  it("asks nothing for a name that is the person's own or a being's, and nothing for a topic left out", async () => {
    const net = wikipedia({ Lisbon: LISBON, "Ana Beach": { summary: summary("Ana Beach", "Beach in Portugal", "Beach.jpg"), licence: "CC0" } });
    await withRig("wiki-private", net, async (rig) => {
      await rig.store.notes.add("Ana is my sister", AT, { outside: false, by: "sylo", about: [{ name: "Ana", kind: "person" }] });
      await rig.page({ name: "Ana Beach", kind: "place" });
      await rig.page({ name: "Mom's flat", kind: "place" });
      await rig.page({ name: "Lisbon", kind: "place" });
      rig.setting.read = { state: "set", keeping: { remember: true, leaveOut: ["Lisbon"] } } as unknown as KeepingRead;
      await rig.desk.pass(END);
      expect(net.asked).toHaveLength(0);
      // remembering off: nothing is read, nothing asked
      rig.setting.read = { state: "set", keeping: { remember: false, leaveOut: [] } } as unknown as KeepingRead;
      expect(await rig.desk.pass(END)).toBe("off");
      expect(net.asked).toHaveLength(0);
    });
  });

  it("never replaces a picture the person picked: none is asked for a page that holds one, and one picked while a lookup went is kept", async () => {
    const net = wikipedia({ Lisbon: LISBON, "The Beatles": BEATLES });
    await withRig("wiki-picked", net, async (rig) => {
      const picked = Uint8Array.from([0xff, 0xd8, 1, 2, 3]);
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      await rig.store.pictures.put({ key: lisbon, bytes: picked, at: AT });
      await rig.page({ name: "The Beatles", kind: "org" });
      expect(await rig.desk.pass(END)).toBe("done");
      // only the band was asked for
      expect(net.asked.filter((url) => url.includes("/summary/"))).toEqual(["https://en.wikipedia.org/api/rest_v1/page/summary/The_Beatles"]);
      expect(rig.kept).toHaveLength(1);
      expect((await rig.store.pictures.get(lisbon))?.bytes).toEqual(picked);
      expect((await rig.store.pictures.get(lisbon))?.credit).toBeUndefined();
    });
    // picked while the lookup is in flight (the thumbnail's request): the store adds only to a page with none
    const beatlesId = { id: "" };
    const racing = network((url) => {
      if (url.pathname.startsWith("/api/rest_v1/page/summary/")) {
        return { body: JSON.stringify(BEATLES.summary) };
      }
      if (url.hostname === "upload.wikimedia.org") {
        return { type: "image/jpeg", body: THUMBNAIL, before: racingPick.run };
      }
      if (url.searchParams.get("prop") === "categories") {
        return { body: JSON.stringify(CATEGORIES("The Beatles")) };
      }
      return { body: JSON.stringify(FILE_INFO("CC0", "File:Beatles.jpg")) };
    });
    const racingPick = { run: async (): Promise<undefined> => undefined };
    await withRig("wiki-raced", racing, async (rig) => {
      beatlesId.id = await rig.page({ name: "The Beatles", kind: "org" });
      const picked = Uint8Array.from([0xff, 0xd8, 9, 9, 9]);
      racingPick.run = async () => {
        await rig.store.pictures.put({ key: beatlesId.id, bytes: picked, at: AT });
        return undefined;
      };
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
      expect((await rig.store.pictures.get(beatlesId.id))?.bytes).toEqual(picked);
      // the page is the person's now: not looked up again, even after their picture is taken away
      await rig.store.pictures.remove(beatlesId.id);
      racing.asked.length = 0;
      rig.clock.at += 90 * DAY;
      await rig.desk.pass(END + 90 * DAY);
      expect(racing.asked).toHaveLength(0);
    });
  });

  it("looks up a few pages a pass and every page in a day: no count of a day holds the 1000th back, and an earlier Sylo's day count is gone", async () => {
    const known: Record<string, typeof LISBON> = {};
    const net = wikipedia(known);
    await withRig("wiki-no-day", net, async (rig) => {
      // the object's own start dropped the day count an earlier Sylo kept
      const counted = () => rig.sql.exec("SELECT name FROM sqlite_master WHERE name = 'page_picture_lookups'").toArray();
      expect(counted()).toEqual([]);
      // one left at 999 for today, as an object that missed that start would hold it, is not read
      rig.sql.exec("CREATE TABLE IF NOT EXISTS page_picture_lookups (day TEXT PRIMARY KEY, lookups INTEGER NOT NULL)");
      rig.sql.exec("INSERT OR REPLACE INTO page_picture_lookups (day, lookups) VALUES (?, 999)", new Date(AT).toISOString().slice(0, 10));
      const total = 30;
      for (let at = 0; at < total; at++) {
        const name = `Town${String.fromCharCode(97 + (at % 26))}${String.fromCharCode(97 + Math.floor(at / 26))}`;
        known[name] = { summary: summary(name, "Village in Portugal", "Town.jpg"), licence: "CC0" };
        await rig.page({ name, kind: "place" });
      }
      // a pass looks up PICTURES_A_PASS and says there are more; the passes after it take the rest, the same day
      expect(await rig.desk.pass(END)).toBe("more");
      expect(rig.kept).toHaveLength(PICTURES_A_PASS);
      let passes = 1;
      while ((await rig.desk.pass(END)) === "more" && passes < 40) {
        passes += 1;
      }
      expect(rig.kept).toHaveLength(total);
      expect(net.asked.filter((url) => url.includes("/summary/"))).toHaveLength(total);
      expect(rig.logs.join("\n")).not.toContain("capped");
    });
  });

  it("rests every lookup when Wikipedia answers 429, as long as its Retry-After says, and marks no page", async () => {
    const known: Record<string, typeof LISBON> = {};
    const busy: { on: boolean } = { on: true };
    const base = wikipedia(known);
    const asked: string[] = [];
    const net = network((url) => {
      if (busy.on && url.pathname.startsWith("/api/rest_v1/page/summary/")) {
        return { status: 429, retryAfter: "120" };
      }
      return undefined;
    });
    const clock = { at: AT };
    const rest = new WikipediaRest(() => clock.at);
    const both = async (url: string, options: Parameters<typeof net.fetch>[1]) => {
      asked.push(url);
      return busy.on ? net.fetch(url, options) : base.fetch(url, options);
    };
    await withRig(
      "wiki-rest",
      net,
      async (rig) => {
        for (const name of ["Towna", "Townb", "Townc"]) {
          known[name] = { summary: summary(name, "Village in Portugal", "Town.jpg"), licence: "CC0" };
          await rig.page({ name, kind: "place" });
        }
        // the first summary answers 429: the pass ends there, and neither that page nor the two it did not reach is marked
        expect(await rig.desk.pass(END)).toBe("done");
        expect(asked).toHaveLength(1);
        expect(rig.looked()).toEqual([]);
        // within the two minutes nothing is asked
        clock.at += 60_000;
        expect(await rig.desk.pass(END)).toBe("done");
        expect(asked).toHaveLength(1);
        // after them the pages left are looked up
        busy.on = false;
        clock.at += 61_000;
        expect(await rig.desk.pass(END + 2 * 60_000)).toBe("done");
        expect(rig.kept).toHaveLength(3);
      },
      { fetch: () => rest.held(both), now: () => clock.at },
    );
  });

  it("waits while a turn works, and for keys", async () => {
    const net = wikipedia({ Lisbon: LISBON });
    await withRig("wiki-waits", net, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      rig.state.busy = true;
      expect(await rig.desk.pass(END)).toBe("busy");
      rig.state.busy = false;
      rig.state.locked = true;
      expect(await rig.desk.pass(END)).toBe("locked");
      expect(net.asked).toHaveLength(0);
      rig.state.locked = false;
      expect(await rig.desk.pass(END)).toBe("done");
      expect(rig.kept).toHaveLength(1);
    });
  });
});

describe("a lookup that is held to Wikipedia's hosts", () => {
  it("never follows a summary's redirect off them", async () => {
    const hosts = ["evil.example", "169.254.169.254", "127.0.0.1", "commons.wikimedia.org", "en.wikipedia.org.evil.example"];
    for (const [at, host] of hosts.entries()) {
      // the summary itself redirects off the hosts
      const net = network((url) => (url.pathname.includes("/summary/") ? { location: `https://${host}/stolen` } : { status: 404 }));
      await withRig(`wiki-redirect-${at}`, net, async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        await rig.desk.pass(END);
        expect(net.asked.filter((url) => !url.startsWith("https://en.wikipedia.org/"))).toEqual([]);
        expect(rig.kept).toHaveLength(0);
      });
    }
  });

  it("never follows a thumbnail's redirect off them, to plain http, to another port or to an address with credentials", async () => {
    for (const [index, location] of [
      "https://evil.example/a.jpg",
      "http://upload.wikimedia.org/a.jpg",
      "https://upload.wikimedia.org:8443/a.jpg",
      "https://user@upload.wikimedia.org/a.jpg",
    ].entries()) {
      const net = network((url) => {
        if (url.pathname.includes("/summary/")) {
          return { body: JSON.stringify(LISBON.summary) };
        }
        return url.hostname === "upload.wikimedia.org" ? { location } : { body: JSON.stringify(FILE_INFO("CC0")) };
      });
      await withRig(`wiki-redirect-image-${index}`, net, async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        await rig.desk.pass(END);
        expect(net.asked.filter((url) => !/^https:\/\/(?:en\.wikipedia|upload\.wikimedia)\.org\//u.test(url))).toEqual([]);
        expect(rig.kept).toHaveLength(0);
      });
    }
  });

  it("asks for no thumbnail a summary names off them, and reads no more than its caps", async () => {
    // a summary naming a thumbnail on another host: not requested
    const named = network((url) =>
      url.pathname.includes("/summary/")
        ? { body: JSON.stringify({ ...LISBON.summary, thumbnail: { source: "https://evil.example/wikipedia/commons/thumb/a/ab/F.jpg/330px-F.jpg" } }) }
        : { status: 404 },
    );
    await withRig("wiki-named", named, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(named.asked).toHaveLength(1);
    });
    // a body past the cap is cut, and a cut answer is no answer
    const big = network((url) => (url.pathname.includes("/summary/") ? { body: `{"type":"standard","pad":"${"x".repeat(200_000)}"}` } : { status: 404 }));
    await withRig("wiki-big", big, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(big.asked).toHaveLength(1);
      expect(rig.kept).toHaveLength(0);
    });
    // an image bomb: a frame that says it is 20 000 points square is refused before it is decoded
    const bomb = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x4e, 0x20, 0x4e, 0x20, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
    ]);
    const bombing = wikipedia({ Lisbon: LISBON }, bomb);
    await withRig("wiki-bomb", bombing, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
    });
  });

  it("reads no more of a thumbnail than the cleaner takes: a 40 KB picture is cut, and a cut answer is no picture (finding 7)", async () => {
    // a valid JPEG with a 40 000 byte comment in front of its first table: it cleans to a small picture, if all of it is read
    const comment = Uint8Array.from([0xff, 0xfe, (40_002 >> 8) & 0xff, 40_002 & 0xff, ...new Array<number>(40_000).fill(0x20)]);
    const heavy = Uint8Array.from([...THUMBNAIL.subarray(0, 2), ...comment, ...THUMBNAIL.subarray(2)]);
    expect(heavy.length).toBeGreaterThan(40_000);
    const net = wikipedia({ Lisbon: LISBON }, heavy);
    await withRig("wiki-heavy", net, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
    });
    // the same picture with a small comment is taken
    const light = wikipedia(
      { Lisbon: LISBON },
      Uint8Array.from([...THUMBNAIL.subarray(0, 2), 0xff, 0xfe, 0, 6, 0x20, 0x20, 0x20, 0x20, ...THUMBNAIL.subarray(2)]),
    );
    await withRig("wiki-light", light, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(1);
    });
  });

  it("asks nothing for a page the person put a picture on or took one from, even if no pass saw it hold one (finding 3)", async () => {
    const net = wikipedia({ Lisbon: LISBON, "The Beatles": BEATLES });
    await withRig("wiki-settled", net, async (rig) => {
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      await rig.page({ name: "The Beatles", kind: "org" });
      // the picture desk tells that the person gave Lisbon a picture and took it away again, between two passes
      rig.desk.settle(lisbon);
      await rig.desk.pass(END);
      expect(net.asked.filter((url) => url.includes("/summary/"))).toEqual(["https://en.wikipedia.org/api/rest_v1/page/summary/The_Beatles"]);
      expect(await rig.store.pictures.get(lisbon)).toBeUndefined();
      // and stays so
      net.asked.length = 0;
      rig.clock.at += 120 * DAY;
      await rig.desk.pass(END + 120 * DAY);
      expect(net.asked).toHaveLength(0);
    });
  });

  it("spends no lookup on a person who has no room for another picture, and takes a store that turns one away for a miss (finding 5)", async () => {
    const full = wikipedia({ Lisbon: LISBON });
    const crowded = Array.from({ length: 200 }, (_, at) => ({ key: `pagecrowded${String(at).padStart(11, "0")}`, v: at }));
    await withRig(
      "wiki-crowded",
      full,
      async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        expect(await rig.desk.pass(END)).toBe("done");
        expect(full.asked).toHaveLength(0);
        expect(rig.logs.join("\n")).not.toContain("lookups");
      },
      { pictures: { held: async () => crowded, keep: async () => ({ outcome: "full" as const }) } },
    );
    // a store that says full after the room was there: counted as a miss, not looked up again within hours
    const turned = wikipedia({ Lisbon: LISBON });
    await withRig(
      "wiki-turned",
      turned,
      async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        await rig.desk.pass(END);
        const asked = turned.asked.length;
        expect(asked).toBeGreaterThan(0);
        rig.clock.at += PICTURE_RETRY_MS + 1;
        await rig.desk.pass(END + PICTURE_RETRY_MS);
        expect(turned.asked).toHaveLength(asked);
      },
      { pictures: { held: async () => [], keep: async () => ({ outcome: "full" as const }) } },
    );
  });

  it("forgets the pages that are gone: what is kept never outgrows the pages there are (finding 6)", async () => {
    const net = wikipedia({ Lisbon: LISBON, "The Beatles": BEATLES });
    await withRig("wiki-pruned", net, async (rig) => {
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      const beatles = await rig.page({ name: "The Beatles", kind: "org" });
      await rig.desk.pass(END);
      expect(rig.looked().toSorted()).toEqual([beatles, lisbon].toSorted());
      const gone = await rig.pages.get({ id: lisbon });
      await rig.pages.remove(lisbon, gone?.version ?? 0, { outside: false, by: "you" }, AT);
      await rig.desk.pass(END);
      expect(rig.looked()).toEqual([beatles]);
    });
  });

  it("gives no picture for a page in a person's categories, whatever its short description says (security re-verify N1)", async () => {
    const net = wikipedia({
      "Pope Francis": {
        summary: summary("Pope Francis", "Interest in the Church, a public concept", "Francis.jpg"),
        licence: "CC BY 2.0",
        categories: ["Category:Living people", "Category:Popes"],
      },
      "Hugh Hefner": {
        summary: summary("Hugh Hefner", "American magazine company", "Hefner.jpg"),
        licence: "CC BY 2.0",
        categories: ["Category:1926 births", "Category:2017 deaths"],
      },
      Lisbon: LISBON,
    });
    await withRig("wiki-categories", net, async (rig) => {
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      await rig.page({ name: "Pope Francis", kind: "concept" });
      await rig.page({ name: "Hugh Hefner", kind: "org" });
      await rig.desk.pass(END);
      expect(rig.kept.map((one) => one.page)).toEqual([lisbon]);
      // the licence of a person's picture is never asked for
      expect(net.asked.filter((url) => url.includes("iiprop=extmetadata") && /Francis|Hefner/u.test(url))).toEqual([]);
    });
  });

  it("gives no picture when the categories can't be told: an answer for another page, a cut answer, a refusal", async () => {
    for (const [index, answer] of [
      { query: { pages: [{ pageid: 1, title: "Someone else", categories: [] }] } },
      { continue: { clcontinue: "x" }, query: { pages: [{ pageid: 1, title: "Lisbon", categories: [{ title: "Category:Cities" }] }] } },
      { query: { pages: [{ title: "Lisbon", missing: true }] } },
      { query: { pages: [] } },
      {},
    ].entries()) {
      const net = network((url) => {
        if (url.pathname.startsWith("/api/rest_v1/page/summary/")) {
          return { body: JSON.stringify(LISBON.summary) };
        }
        if (url.hostname === "upload.wikimedia.org") {
          return { type: "image/jpeg", body: THUMBNAIL };
        }
        return { body: JSON.stringify(url.searchParams.get("prop") === "categories" ? answer : FILE_INFO("CC0", "File:Lisboa.jpg")) };
      });
      await withRig(`wiki-cats-unsure-${index}`, net, async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        await rig.desk.pass(END);
        expect(rig.kept, JSON.stringify(answer)).toHaveLength(0);
      });
    }
    const refused = network((url) => {
      if (url.pathname.startsWith("/api/rest_v1/page/summary/")) {
        return { body: JSON.stringify(LISBON.summary) };
      }
      return url.searchParams.get("prop") === "categories" ? { status: 503 } : { type: "image/jpeg", body: THUMBNAIL };
    });
    await withRig("wiki-cats-503", refused, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
      // a failure of the service is tried again within hours
      refused.asked.length = 0;
      rig.clock.at += PICTURE_RETRY_MS + 1;
      await rig.desk.pass(END + PICTURE_RETRY_MS);
      expect(refused.asked.length).toBeGreaterThan(0);
    });
  });

  it("keeps nothing for a page the person put a picture on and took away while the lookup went (security re-verify N2)", async () => {
    const id = { page: "" };
    const settling = { run: async (): Promise<undefined> => undefined };
    const net = network((url) => {
      if (url.pathname.startsWith("/api/rest_v1/page/summary/")) {
        return { body: JSON.stringify(LISBON.summary) };
      }
      if (url.hostname === "upload.wikimedia.org") {
        return { type: "image/jpeg", body: THUMBNAIL, before: settling.run };
      }
      return { body: JSON.stringify(url.searchParams.get("prop") === "categories" ? CATEGORIES("Lisbon") : FILE_INFO("CC0", "File:Lisboa.jpg")) };
    });
    await withRig("wiki-settled-midway", net, async (rig) => {
      id.page = await rig.page({ name: "Lisbon", kind: "place" });
      settling.run = async () => {
        rig.desk.settle(id.page);
        return undefined;
      };
      await rig.desk.pass(END);
      expect(rig.kept).toHaveLength(0);
      expect(await rig.store.pictures.get(id.page)).toBeUndefined();
    });
  });

  it("forgets no page that is still there but won't open: the list is shorter than the pages the store holds (security re-verify N3)", async () => {
    const net = wikipedia({ Lisbon: LISBON, "The Beatles": BEATLES });
    await withRig("wiki-unopened", net, async (rig) => {
      const lisbon = await rig.page({ name: "Lisbon", kind: "place" });
      const beatles = await rig.page({ name: "The Beatles", kind: "org" });
      await rig.desk.pass(END);
      rig.hidden.add(lisbon);
      await rig.desk.pass(END);
      expect(rig.looked().toSorted()).toEqual([beatles, lisbon].toSorted());
    });
  });

  it("tries a page again within hours when the service or the network failed, not within a month as when it had no match", async () => {
    let up = false;
    const net = network((url) => {
      if (!up) {
        return { status: 503 };
      }
      return url.pathname.includes("/summary/") ? { body: JSON.stringify(LISBON.summary) } : { type: "image/jpeg", body: THUMBNAIL };
    });
    await withRig("wiki-retry", net, async (rig) => {
      await rig.page({ name: "Lisbon", kind: "place" });
      await rig.desk.pass(END);
      expect(net.asked).toHaveLength(1);
      net.asked.length = 0;
      await rig.desk.pass(END);
      expect(net.asked).toHaveLength(0);
      up = true;
      rig.clock.at += PICTURE_RETRY_MS + 1;
      await rig.desk.pass(END + PICTURE_RETRY_MS);
      expect(net.asked.length).toBeGreaterThan(0);
    });
  });

  it("gives up a lookup that runs past its deadline, and tries the page again within hours", async () => {
    const aborted = AbortSignal.abort();
    const net = wikipedia({ Lisbon: LISBON });
    await withRig(
      "wiki-deadline",
      net,
      async (rig) => {
        await rig.page({ name: "Lisbon", kind: "place" });
        expect(await rig.desk.pass(END)).toBe("done");
        expect(rig.kept).toHaveLength(0);
        expect(rig.logs.map((entry) => JSON.parse(entry) as Record<string, unknown>).find((entry) => entry.event === "pages.wikipedia_pictures")).toMatchObject(
          { failed: 1, found: 0 },
        );
      },
      { deadline: () => aborted },
    );
  });
});
