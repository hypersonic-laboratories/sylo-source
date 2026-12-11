// The pictures of the person's Mepedia pages end to end in workerd (client protocol, rules 618 to 632): a device gives a page that is there a
// picture and every device is told; a connection that opens later, or after the object was evicted, is told which pictures there are and at which
// version, and asks for those it lacks; the file is kept with nothing in it but pixels; a page that is not there, a file that is not a picture, or
// too big, is refused to the sender alone; taking a picture away is told to all; a picture goes with its page, by whichever path the page goes; and
// the log holds no byte. Then the desk alone, where keys are lacking: the removal of a page waits for them and is never dropped.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { cleanPicture } from "@sylo/loop/picture-clean";
import type { PagePicture, PictureStore } from "@sylo/loop/picture-store";
import type { NoteSubject, Page } from "@sylo/loop/store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { PICTURES_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_PICTURE_BYTES, MAX_PICTURE_GET, MAX_PICTURES } from "@sylo/protocol/client/pictures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PictureDesk, type PictureDeskHost, personPicked } from "./page-pictures.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const WAIT_MS = 20_000;
const TEST_MS = 60_000;

// A 16 by 16 baseline JPEG, as another encoder than the server's wrote it, and the same with a place and a comment put in front of it.
const SENT = Uint8Array.from(
  atob(
    // biome-ignore lint/security/noSecrets: a picture's base64, not a secret.
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDz+x0Lp8ldNYaF0+SulsNC6fJXT2OhdPkrTF5r5i4fzvbU/9k=",
  ),
  (letter) => letter.charCodeAt(0),
);
const CLEAN = cleanPicture(SENT) ?? new Uint8Array();
const text = (words: string) => [...words].map((letter) => letter.charCodeAt(0));
function dirty(): Uint8Array {
  const exif = [...text("Exif\0\0"), ...text("GPS 37.7749 N 122.4194 W")];
  const comment = text("taken at the secret place");
  const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  return Uint8Array.from([0xff, 0xd8, ...seg(0xe1, exif), ...seg(0xfe, comment), ...SENT.subarray(2)]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function open(userId: string, minor = PICTURES_MINOR): Promise<Device> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  await device.drain();
  return device;
}

/** The pages the seed writes once the person has named their Sylo: the person's and their Sylo's, and the guide's Sylo (Product). */
const SEEDED_PAGES = 3;

/** A person whose own pages are there: the seed writes them once the person has named their Sylo. */
async function seeded(userId: string): Promise<Device> {
  const device = await open(userId);
  device.send({ type: "profile", name: "Auto", character: "hedgehog", personName: "Jack" });
  await device.until((frame) => frame.type === "profile", WAIT_MS);
  await vi.waitFor(async () => expect(await pagesOf(userId)).toHaveLength(SEEDED_PAGES), { timeout: WAIT_MS });
  return device;
}

const pagesOf = (userId: string) =>
  runInDurableObject(syloStub(env, userId), (_instance, state) => new PlainStore(state.storage, "local").pages.list({ limit: 5 }));
async function pageAt(userId: string, address: string): Promise<{ id: string; version: number }> {
  const page = (await pagesOf(userId)).find((each) => each.address === address);
  if (page === undefined) {
    throw new Error(`no page at ${address}`);
  }
  return { id: page.id, version: page.version };
}

type Picture = Extract<ServerFrame, { type: "picture" }>;
type Listing = Extract<ServerFrame, { type: "pictures" }>;
const pictures = (device: Device): Picture[] => device.arrivals.flatMap(({ frame }) => (frame.type === "picture" ? [frame] : []));
const listings = (device: Device): Listing[] => device.arrivals.flatMap(({ frame }) => (frame.type === "pictures" ? [frame] : []));
const held = (device: Device) => listings(device).at(-1)?.held ?? [];
const isGone = (key: string) => (frame: ServerFrame) => frame.type === "picture" && frame.key === key && frame.data === undefined && frame.code === undefined;
const isKept = (key: string) => (frame: ServerFrame) => frame.type === "picture" && frame.key === key && frame.data !== undefined;

describe("the pictures of the person's pages", () => {
  it(
    "keeps a picture with nothing in it but pixels, tells every connection, and lists it with its version for one that opens later",
    async () => {
      const lines: string[] = [];
      for (const level of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
      }
      const user = "pictures-keep";
      const first = await seeded(user);
      const second = await open(user);
      expect(held(second)).toEqual([]);
      first.send({ type: "picture_put", key: "you", data: encodeBase64url(dirty()) });
      const told = (await second.until(isKept("you"), WAIT_MS)).frame as Picture;
      expect(told).toEqual({ type: "picture", key: "you", version: expect.any(Number), data: encodeBase64url(CLEAN) });
      await first.until(isKept("you"), WAIT_MS);

      // a device that opens later, after the object was evicted, is told which there are and at which version, and no picture itself
      await abortAllDurableObjects();
      const later = await open(user);
      expect(held(later)).toEqual([{ key: "you", version: told.version }]);
      expect(pictures(later)).toEqual([]);
      // and asks for it
      later.send({ type: "picture_get", keys: ["you"] });
      const read = await later.until(isKept("you"), WAIT_MS);
      expect(read.frame).toEqual({ type: "picture", key: "you", version: told.version, data: encodeBase64url(CLEAN) });

      const logged = lines.join("\n");
      expect(logged).not.toContain("GPS");
      expect(logged).not.toContain("secret place");
      expect(logged).not.toContain(encodeBase64url(CLEAN));
    },
    TEST_MS,
  );

  it(
    "keeps one picture for each page and a newer version for the one it replaces",
    async () => {
      const user = "pictures-pages";
      const device = await seeded(user);
      const { id } = await pageAt(user, "concept/your-sylo");
      device.send({ type: "picture_put", key: "sylo", data: encodeBase64url(SENT) });
      device.send({ type: "picture_put", key: id, data: encodeBase64url(SENT) });
      device.send({ type: "picture_put", key: "sylo", data: encodeBase64url(dirty()) });
      await vi.waitFor(() => expect(pictures(device)).toHaveLength(3), { timeout: WAIT_MS });
      const [firstSylo, , secondSylo] = pictures(device);
      expect(secondSylo?.version).toBeGreaterThan(firstSylo?.version ?? Number.POSITIVE_INFINITY);
      const later = await open(user);
      expect(
        held(later)
          .map(({ key }) => key)
          .sort(),
      ).toEqual([id, "sylo"].sort());
      expect(held(later).find(({ key }) => key === "sylo")?.version).toBe(secondSylo?.version);
    },
    TEST_MS,
  );

  it(
    "refuses a page that is not there, what is not a picture, or is too big for a frame, to the sender alone",
    async () => {
      const user = "pictures-refuse";
      const sender = await open(user);
      const other = await open(user);
      // no page is there yet: the person has not named their Sylo
      sender.send({ type: "picture_put", key: "you", data: encodeBase64url(SENT) });
      expect((await sender.until((frame) => frame.type === "picture", WAIT_MS)).frame).toEqual({ type: "picture", key: "you", code: "no_page" });
      sender.send({ type: "picture_put", key: "AAAAAAAAAAAAAAAAAAAAAA", data: encodeBase64url(SENT) });
      await vi.waitFor(() => expect(pictures(sender).map((frame) => frame.code)).toEqual(["no_page", "no_page"]), { timeout: WAIT_MS });

      sender.send({ type: "profile", name: "Auto", character: "hedgehog", personName: "Jack" });
      await vi.waitFor(async () => expect(await pagesOf(user)).toHaveLength(SEEDED_PAGES), { timeout: WAIT_MS });
      sender.send({ type: "picture_put", key: "you", data: encodeBase64url(Uint8Array.from(text("this is not a picture"))) });
      // the largest a frame holds, and not a picture
      sender.send({ type: "picture_put", key: "you", data: encodeBase64url(new Uint8Array(MAX_PICTURE_BYTES)) });
      await vi.waitFor(() => expect(pictures(sender).map((frame) => frame.code)).toEqual(["no_page", "no_page", "invalid", "invalid"]), { timeout: WAIT_MS });
      // a frame past it is not one
      expect(() => sender.send({ type: "picture_put", key: "you", data: encodeBase64url(new Uint8Array(MAX_PICTURE_BYTES + 1)) })).toThrow("invalid_frame");
      await other.drain();
      expect(pictures(other)).toEqual([]);
      expect(held(await open(user))).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "gives each picture asked for to the asker alone, a page with none as none, and asks for no more than a frame holds",
    async () => {
      const user = "pictures-get";
      const device = await seeded(user);
      const other = await open(user);
      device.send({ type: "picture_put", key: "you", data: encodeBase64url(SENT) });
      const kept = (await device.until(isKept("you"), WAIT_MS)).frame as Picture;
      await other.until(isKept("you"), WAIT_MS);
      await other.drain();
      const asker = await open(user);
      asker.send({ type: "picture_get", keys: ["sylo", "you"] });
      await vi.waitFor(() => expect(pictures(asker)).toHaveLength(2), { timeout: WAIT_MS });
      expect(pictures(asker)).toEqual([
        { type: "picture", key: "sylo" },
        { type: "picture", key: "you", version: kept.version, data: encodeBase64url(CLEAN) },
      ]);
      const before = pictures(other).length;
      await other.drain();
      expect(pictures(other)).toHaveLength(before);
      const many = Array.from({ length: MAX_PICTURE_GET + 1 }, (_, each) => `${String(each).padStart(22, "A")}`);
      expect(() => asker.send({ type: "picture_get", keys: many })).toThrow("invalid_frame");
    },
    TEST_MS,
  );

  it(
    "tells every connection when a picture is taken away, and lists none after",
    async () => {
      const user = "pictures-remove";
      const first = await seeded(user);
      const second = await open(user);
      first.send({ type: "picture_put", key: "you", data: encodeBase64url(SENT) });
      await second.until(isKept("you"), WAIT_MS);
      first.send({ type: "picture_remove", key: "you" });
      const gone = await second.until(isGone("you"), WAIT_MS);
      expect(gone.frame).toEqual({ type: "picture", key: "you" });
      expect(held(await open(user))).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "is told to a connection below the minor that added pictures neither the picture nor the list",
    async () => {
      const user = "pictures-old";
      const old = await open(user, PICTURES_MINOR - 1);
      const device = await seeded(user);
      device.send({ type: "picture_put", key: "you", data: encodeBase64url(SENT) });
      await device.until(isKept("you"), WAIT_MS);
      await old.drain();
      expect(pictures(old)).toEqual([]);
      expect(listings(old)).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "takes a page's picture with the page when the person forgets it, whichever page it is",
    async () => {
      const user = "pictures-forget";
      const device = await seeded(user);
      const store = (await device.until((frame) => frame.type === "pages", WAIT_MS)).frame;
      if (store.type !== "pages") {
        throw new Error("no pages frame");
      }
      // the Sylo's page, whose picture is `sylo`, and the person's own, whose picture is `you`
      for (const [key, address] of [
        ["sylo", "concept/your-sylo"],
        ["you", "person/you"],
      ] as const) {
        const { id, version } = await pageAt(user, address);
        device.send({ type: "picture_put", key, data: encodeBase64url(SENT) });
        await device.until(isKept(key), WAIT_MS);
        device.send({ type: "page_remove", opId: `forget-${key}`, store: store.store, page: id, version });
        expect((await device.until(isGone(key), WAIT_MS)).frame).toEqual({ type: "picture", key });
      }
      expect(held(await open(user))).toEqual([]);
    },
    TEST_MS,
  );
});

// The desk alone, with a store that can be locked: where keys are lacking, a page's removal waits for them and is never dropped.
const PAGE_YOU = "pageyou0000000000000000";
const SOME_PAGE: Page = { id: PAGE_YOU } as Page;

function fakeHost(overrides: Partial<PictureDeskHost> = {}) {
  const kept = new Map<string, unknown>();
  const store = new Map<string, PagePicture>();
  const told: ServerFrame[] = [];
  const state = { pages: new Map<string, Page>([["person/you", SOME_PAGE]]), locked: false as boolean };
  const pictureStore: PictureStore = {
    put: async (picture) => {
      store.set(picture.key, picture);
      return { outcome: "kept", v: picture.at };
    },
    add: async (picture) => {
      if (store.has(picture.key)) {
        return { outcome: "present" };
      }
      store.set(picture.key, picture);
      return { outcome: "kept", v: picture.at };
    },
    refs: async () => [...store.values()].map(({ key, at }) => ({ key, v: at })),
    get: async (key) => store.get(key),
    remove: async (key) => store.delete(key),
  };
  const made: NoteSubject[] = [];
  const host: PictureDeskHost = {
    log: () => undefined,
    pictures: pictureStore,
    makePage: async (subject) => {
      made.push(subject);
      return subject.name === "Maya" ? "MMMMMMMMMMMMMMMMMMMMMM" : undefined;
    },
    pages: {
      get: async (which) => {
        if (state.locked) {
          throw new SealedStoreLocked();
        }
        return "address" in which ? state.pages.get(which.address) : [...state.pages.values()].find((page) => page.id === which.id);
      },
    },
    kept: { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) },
    now: () => 1000,
    ready: () => true,
    sendTo: () => undefined,
    broadcast: (frame) => void told.push(frame),
    rekey: () => undefined,
    ...overrides,
  };
  return { host, desk: new PictureDesk(host), kept, store, told, state, made };
}

const socket = {} as WebSocket;
const put = (desk: PictureDesk, key: string) => desk.put(socket, { type: "picture_put", key, data: encodeBase64url(SENT) });

const MAYA: NoteSubject = { name: "Maya", kind: "person" };
const addNote = (userId: string, words: string, about: readonly NoteSubject[]) =>
  runInDurableObject(syloStub(env, userId), (_instance, state) =>
    new PlainStore(state.storage, "local").notes.add(words, Date.now(), { outside: false, by: "you", about }),
  );

describe("a picture for a page your Sylo has not written yet", () => {
  it(
    "makes the page from the subject the moment a note names it, keeps the picture under the page's id, and keeps both for the next sign-in",
    async () => {
      const user = "pictures-subject";
      const device = await seeded(user);
      const other = await open(user);
      await addNote(user, "Maya is Jack's sister", [MAYA]);
      expect((await pagesOf(user)).some((each) => each.address === "person/maya")).toBe(false);
      device.send({ type: "picture_put", subject: MAYA, data: encodeBase64url(SENT) });
      const told = (await other.until((frame) => frame.type === "picture" && frame.data !== undefined && frame.key !== "you" && frame.key !== "sylo", WAIT_MS))
        .frame as Picture;
      const page = await pageAt(user, "person/maya");
      expect(told.key).toBe(page.id);
      expect(told.data).toBe(encodeBase64url(CLEAN));
      // the same subject again is the same page, with a newer version of its picture
      device.send({ type: "picture_put", subject: MAYA, data: encodeBase64url(SENT) });
      await vi.waitFor(() => expect(pictures(device).filter((frame) => frame.key === page.id && frame.data !== undefined)).toHaveLength(2), {
        timeout: WAIT_MS,
      });
      expect((await pagesOf(user)).filter((each) => each.address === "person/maya")).toHaveLength(1);

      await abortAllDurableObjects();
      const later = await open(user);
      expect(held(later).map((one) => one.key)).toEqual([page.id]);
    },
    TEST_MS,
  );

  it(
    "refuses a subject no note names, and a picture it can't read, and makes no page for either",
    async () => {
      const user = "pictures-subject-refused";
      const device = await seeded(user);
      device.send({ type: "picture_put", subject: MAYA, data: encodeBase64url(SENT) });
      const nobody = await device.until((frame) => frame.type === "picture" && frame.subject !== undefined, WAIT_MS);
      expect(nobody.frame).toEqual({ type: "picture", subject: MAYA, code: "no_page" });
      await addNote(user, "Maya is Jack's sister", [MAYA]);
      device.send({ type: "picture_put", subject: MAYA, data: encodeBase64url(Uint8Array.of(1, 2, 3, 4, 5)) });
      await vi.waitFor(() => expect(pictures(device).filter((frame) => frame.code === "invalid" && frame.subject !== undefined)).toHaveLength(1), {
        timeout: WAIT_MS,
      });
      expect((await pagesOf(user)).some((each) => each.address === "person/maya")).toBe(false);
    },
    TEST_MS,
  );
});

describe("a page rewritten while it holds a picture", () => {
  it(
    "keeps the page's id, so the picture stays listed, is not taken away and is still handed over",
    async () => {
      const user = "pictures-rewrite";
      const device = await seeded(user);
      const other = await open(user);
      await addNote(user, "Maya is Jack's sister", [MAYA]);
      device.send({ type: "picture_put", subject: MAYA, data: encodeBase64url(SENT) });
      const kept = (await other.until((frame) => frame.type === "picture" && frame.data !== undefined && frame.key !== "you" && frame.key !== "sylo", WAIT_MS))
        .frame as Picture;
      const before = await pageAt(user, "person/maya");
      expect(kept.key).toBe(before.id);
      const store = (await device.until((frame) => frame.type === "pages", WAIT_MS)).frame;
      if (store.type !== "pages") {
        throw new Error("no pages frame");
      }
      // the page is written twice over: each write changes the page in place and removes nothing
      for (const [opId, version, words] of [
        ["rewrite-1", before.version, "Maya is the person's sister."],
        ["rewrite-2", before.version + 1, "Maya is the person's younger sister."],
      ] as const) {
        device.send({ type: "page_edit", opId, store: store.store, page: before.id, version, article: words });
        const answered = await device.until((frame) => frame.type === "page_result" && frame.opId === opId, WAIT_MS);
        expect(answered.frame).toMatchObject({ outcome: "done", page: before.id });
      }
      expect(await pageAt(user, "person/maya")).toEqual({ id: before.id, version: before.version + 2 });
      await other.drain();
      expect(pictures(other).filter(isGone(before.id) as (frame: Picture) => boolean)).toEqual([]);
      const later = await open(user);
      expect(held(later)).toEqual([{ key: before.id, version: kept.version }]);
      later.send({ type: "picture_get", keys: [before.id] });
      expect((await later.until(isKept(before.id), WAIT_MS)).frame).toEqual({
        type: "picture",
        key: before.id,
        version: kept.version,
        data: encodeBase64url(CLEAN),
      });
    },
    TEST_MS,
  );
});

describe("a picture asked for by a subject that is your Sylo's own page, or when the person holds no more", () => {
  it(
    "is kept under sylo, the key the app shows it by, and makes no second page",
    async () => {
      const user = "pictures-subject-sylo";
      const device = await seeded(user);
      await addNote(user, "Your Sylo is a hedgehog", [{ name: "Your Sylo", kind: "concept" }]);
      const pagesBefore = (await pagesOf(user)).length;
      device.send({ type: "picture_put", subject: { name: "Your Sylo", kind: "concept" }, data: encodeBase64url(SENT) });
      const told = (await device.until((frame) => frame.type === "picture" && frame.data !== undefined, WAIT_MS)).frame as Picture;
      expect(told.key).toBe("sylo");
      expect((await pagesOf(user)).length).toBe(pagesBefore);
      const later = await open(user);
      expect(held(later).map(({ key }) => key)).toEqual(["sylo"]);
    },
    TEST_MS,
  );

  it("refuses with full, and makes no page, when the person holds as many pictures as they may", async () => {
    const refused: ServerFrame[] = [];
    const world = fakeHost({ sendTo: (_socket, frame) => void refused.push(frame) });
    for (let each = 0; each < MAX_PICTURES; each += 1) {
      const key = String(each).padStart(22, "A");
      world.store.set(key, { key, bytes: Uint8Array.of(1), at: each + 1 });
    }
    await world.desk.put(socket, { type: "picture_put", subject: MAYA, data: encodeBase64url(SENT) });
    expect(refused).toEqual([{ type: "picture", subject: MAYA, code: "full" }]);
    expect(world.made).toEqual([]);
  });
});

describe("a page removed where its keys are lacking", () => {
  it("is waited for, then checked once keys are held: gone takes the picture, there keeps it", async () => {
    const world = fakeHost();
    await put(world.desk, "you");
    expect(world.store.has("you")).toBe(true);
    // removed from inside a step, with no keys to read the page again
    world.state.locked = true;
    world.state.pages.delete("person/you");
    await world.desk.pageGone(PAGE_YOU);
    expect(world.store.has("you")).toBe(true);
    expect(world.told.filter((frame) => frame.type === "picture" && frame.data === undefined)).toEqual([]);
    // keys came: the page is gone, so the picture goes with it, told to all, and nothing waits any more
    world.state.locked = false;
    await world.desk.sweep();
    expect(world.store.has("you")).toBe(false);
    expect(world.told.at(-1)).toEqual({ type: "picture", key: "you" });
    const told = world.told.length;
    await world.desk.sweep();
    expect(world.told).toHaveLength(told);

    // the removal was undone after: the page is there, so its picture stays and nothing waits
    world.state.pages.set("person/you", SOME_PAGE);
    await put(world.desk, "you");
    world.state.locked = true;
    await world.desk.pageGone(PAGE_YOU);
    world.state.locked = false;
    await world.desk.sweep();
    expect(world.store.has("you")).toBe(true);
    await world.desk.pageGone(PAGE_YOU);
    expect(world.store.has("you")).toBe(true);
  });

  it("is let go of when the page had no picture, and reads nothing", async () => {
    const world = fakeHost();
    const read = vi.spyOn(world.host.pages, "get");
    await world.desk.pageGone("another0000000000000000");
    expect(read).not.toHaveBeenCalled();
    expect(world.kept.get("mepedia.pictures.gone") ?? []).toEqual([]);
  });

  it("maps a page's id to its picture by the id itself, and to `you` and `sylo` by the pages they were kept for", async () => {
    const world = fakeHost();
    const Other = "AAAAAAAAAAAAAAAAAAAAAA";
    world.state.pages.set("concept/other", { id: Other } as Page);
    await put(world.desk, Other);
    expect(world.store.has(Other)).toBe(true);
    world.state.pages.delete("concept/other");
    await world.desk.pageGone(Other);
    expect(world.store.has(Other)).toBe(false);
    // a page no key was remembered for has no picture of the two to lose
    await put(world.desk, "you");
    await world.desk.pageGone("unrelated000000000000000");
    expect(world.store.has("you")).toBe(true);
  });

  it("refuses a picture for a page that is not there", async () => {
    const sent: ServerFrame[] = [];
    const world = fakeHost({ sendTo: (_socket, frame) => void sent.push(frame) });
    await put(world.desk, "sylo");
    expect(sent).toEqual([{ type: "picture", key: "sylo", code: "no_page" }]);
    expect(world.store.size).toBe(0);
  });
});

describe("a picture fetched for a public page", () => {
  const Other = "AAAAAAAAAAAAAAAAAAAAAA";
  const Credit = { page: "https://en.wikipedia.org/wiki/Lisbon", licence: "CC BY-SA 4.0" };

  it("is kept beside the page with its credit and told to every device as a picked one is", async () => {
    const world = fakeHost();
    world.state.pages.set("place/lisbon", { id: Other, address: "place/lisbon" } as Page);
    expect(await world.desk.keepFetched(Other, CLEAN, Credit)).toMatchObject({ outcome: "kept" });
    expect(world.store.get(Other)).toMatchObject({ key: Other, credit: Credit });
    expect(world.told).toEqual([{ type: "picture", key: Other, version: 1000, data: encodeBase64url(CLEAN) }]);
    expect((await world.desk.held()).map((one) => one.key)).toEqual([Other]);
  });

  it("never replaces a picture the page holds: the person's own stays as it is, and nothing is told", async () => {
    const world = fakeHost();
    world.state.pages.set("place/lisbon", { id: Other, address: "place/lisbon" } as Page);
    await put(world.desk, Other);
    const picked = world.store.get(Other);
    world.told.length = 0;
    expect(await world.desk.keepFetched(Other, Uint8Array.from([0xff, 0xd8, 1]), Credit)).toEqual({ outcome: "present" });
    expect(world.store.get(Other)).toBe(picked);
    expect(world.store.get(Other)?.credit).toBeUndefined();
    expect(world.told).toEqual([]);
  });

  it("is refused for a page that is not there and for the person's own two pages, and waits for keys", async () => {
    const world = fakeHost();
    expect(await world.desk.keepFetched(Other, CLEAN, Credit)).toEqual({ outcome: "no_page" });
    world.state.pages.set("person/you", { id: Other, address: "person/you" } as Page);
    expect(await world.desk.keepFetched(Other, CLEAN, Credit)).toEqual({ outcome: "no_page" });
    world.state.pages.set("place/lisbon", { id: Other, address: "place/lisbon" } as Page);
    const locked = fakeHost({ ready: () => false });
    expect(await locked.desk.keepFetched(Other, CLEAN, Credit)).toEqual({ outcome: "no_keys" });
    expect(world.store.size).toBe(0);
    expect(world.told).toEqual([]);
  });

  it("is replaced by a picture the person picks after it, which carries no credit", async () => {
    const world = fakeHost();
    world.state.pages.set("place/lisbon", { id: Other, address: "place/lisbon" } as Page);
    await world.desk.keepFetched(Other, CLEAN, Credit);
    await put(world.desk, Other);
    expect(world.store.get(Other)?.credit).toBeUndefined();
  });

  it("tells the fetching pass when the person puts a picture on a page or takes it away, so none is fetched for the page after (finding 3)", async () => {
    const settled: string[] = [];
    const world = fakeHost({ settled: (page) => void settled.push(page) });
    world.state.pages.set("place/lisbon", { id: Other, address: "place/lisbon" } as Page);
    await put(world.desk, Other);
    expect(settled).toEqual([Other]);
    await world.desk.remove(socket, { type: "picture_remove", key: Other });
    expect(settled).toEqual([Other, Other]);
    // the person's own two pictures are not a public page's
    await world.desk.remove(socket, { type: "picture_remove", key: "you" });
    expect(settled).toEqual([Other, Other]);
    // a refused picture settles nothing
    await world.desk.put(socket, { type: "picture_put", key: Other, data: encodeBase64url(Uint8Array.from([1, 2, 3])) });
    expect(settled).toEqual([Other, Other]);
  });

  it("takes a picture for the person's choice only when it carries no credit, so a fetched one keeps no page (retiring)", async () => {
    const world = fakeHost();
    const picture = { bytes: SENT, at: 5 } as const;
    await world.host.pictures.put({ key: "pagepicked00000000000000", ...picture });
    await world.host.pictures.put({
      key: "pagefetched0000000000000",
      ...picture,
      credit: { page: "https://en.wikipedia.org/wiki/Lisbon", licence: "CC BY-SA 4.0" },
    });
    expect(await personPicked(world.host.pictures, "pagepicked00000000000000")).toBe(true);
    expect(await personPicked(world.host.pictures, "pagefetched0000000000000")).toBe(false);
    expect(await personPicked(world.host.pictures, "pagenone000000000000000")).toBe(false);
    // listed but unreadable, or unopenable for an epoch this session lacks: the page is kept, never removed on a guess
    const listed = { ...world.host.pictures, refs: async () => [{ key: "pagebroken0000000000000", v: 1 }], get: async () => undefined };
    expect(await personPicked(listed, "pagebroken0000000000000")).toBe(true);
    const wrong = {
      ...listed,
      get: async () => {
        throw new Error("wrong_recipient");
      },
    };
    expect(await personPicked(wrong, "pagebroken0000000000000")).toBe(true);
    const locked = {
      ...listed,
      get: async () => {
        throw new SealedStoreLocked();
      },
    };
    await expect(personPicked(locked, "pagebroken0000000000000")).rejects.toBeInstanceOf(SealedStoreLocked);
  });
});
