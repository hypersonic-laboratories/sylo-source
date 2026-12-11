// The clips desk in workerd, over the plaintext store and the fake image engine: a clip is made, kept as a file of the person's in the folder Clips, booked in Sparks
// under Video through the account's ledger and shown in the Sparks breakdown, and is refused cleanly when the week's Sparks, the day, the day's count or the work's few
// are used up. Nothing it logs holds the prompt, and every line says the route is not zero retention.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { FileSave, Files } from "@sylo/cli/context";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import type { SparksCategory } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { AccountSpend, type AccountSpendHost, type SpendLimit } from "./account-spend.ts";
import { ArtifactDesk } from "./artifacts.ts";
import type { FilesWork } from "./files/files-desk.ts";
import { ImageDesk, type PictureWork } from "./image-desk.ts";
import { fakeImages } from "./images.ts";
import type { Log } from "./log.ts";
import type { SpendGuard } from "./model/spend.ts";
import { VideoError, type VideoFetch, type VideoMaker, type VideoRequest, type VideoSpend, videoMakerFromEnv } from "./model/video-make.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { sparksOf } from "./sparks.ts";
import { testRunGuard } from "./test-guards.ts";
import { CLIPS_FOLDER, clipName, VideoDesk, type VideoWork } from "./video-desk.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const PROMPT = "a paper boat on a rainy street, zanzibar";
const COST = 0.4;
const NOW = Date.UTC(2026, 9, 28, 12);
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3]);

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(3000);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/** The desks as the tests reach them: a work without guards, which are the world's own, and the Files the clip is kept in, which the desk makes the work's place in. */
interface TestVideos {
  videosFor(work: Omit<VideoWork, "books">, files: Files | undefined, meter?: VideoSpend, conversation?: boolean): ReturnType<VideoDesk["videosFor"]>;
}
interface TestPictures {
  picturesFor(work: Omit<PictureWork, "books">): ReturnType<ImageDesk["picturesFor"]>;
}

interface World {
  readonly desk: TestVideos;
  /** The desk itself, for a test that hands it a work of its own. */
  readonly raw: VideoDesk;
  readonly pictures: TestPictures;
  readonly saved: FileSave[];
  readonly files: Files;
  readonly asked: VideoRequest[];
  readonly booked: [number, number | undefined][];
  readonly lines: [string, unknown][];
  readonly state: {
    limit: SpendLimit | undefined;
    fail: unknown;
    keep: boolean;
    now: number;
    room: "ok" | "task_cap" | "full" | "waiting_full" | "unavailable";
    rooms: number[];
  };
}

async function inWorld(use: (world: World) => Promise<void>, options: { maker?: boolean; size?: { width: number; height: number } } = {}): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`videos-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const held: World["state"] = { limit: undefined, fail: undefined, keep: true, now: NOW, room: "ok", rooms: [] };
    const asked: VideoRequest[] = [];
    const booked: [number, number | undefined][] = [];
    const lines: [string, unknown][] = [];
    const saved: FileSave[] = [];
    const artifacts = new ArtifactDesk({
      store: store.artifacts,
      now: () => held.now,
      ready: () => true,
      ops: new Allowance(100),
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    // The maker books what the clip cost on the guard it is handed, as the real one does once the clip is paid for.
    const makerFor = (spend: SpendGuard): VideoMaker => ({
      make: async (request) => {
        asked.push(request);
        if (held.fail !== undefined) {
          throw held.fail;
        }
        spend.record(COST, 1);
        return { bytes: MP4, costUsd: COST, seconds: 5 };
      },
    });
    const files = {
      room: async (_bytes: number, pending: number) => {
        held.rooms.push(pending);
        return held.room;
      },
      save: async (file: FileSave) => {
        if (!held.keep) {
          return { ok: false, why: "full" } as const;
        }
        saved.push(file);
        return { ok: true, entry: { id: "fAAAAAAAAAAAAAAAAAAAA1", name: file.name, media: file.media, size: file.bytes.length, waiting: false } } as never;
      },
    } as unknown as Files;
    const fake = fakeImages();
    // The fake measures only the formats it declares, not the WebP a picture is kept as: here it reports the size the test names.
    const engine = options.size === undefined ? fake : ({ ...fake, info: async () => ({ format: "image/webp", ...options.size }) } as ImageEngine);
    const common = {
      artifacts,
      engine,
      attached: async (id: string) => (id === "att-1" ? { mimeType: "image/webp", bytes: png(1600, 900) } : undefined),
      log: ((name, fields) => void lines.push([name, fields])) as Log,
    };
    const guard = testRunGuard((usd, calls) => void booked.push([usd, calls]));
    const real = new VideoDesk({
      ...common,
      videoMaker: (_meter, spend) => (options.maker === false ? undefined : makerFor(spend)),
      videoLedger: { limit: () => held.limit },
    });
    const realPictures = new ImageDesk({
      ...common,
      engine: fake,
      maker: () => ({ sourcesMax: 4, make: async () => ({ bytes: png(1024, 1024), costUsd: 0.04 }) }),
      ledger: { limit: () => undefined },
    });
    const desk: TestVideos = {
      videosFor: (work, kept, meter, conversation) =>
        real.videosFor({ ...work, books: () => guard }, kept === undefined ? undefined : { filesFor: () => kept }, meter, conversation),
    };
    const pictures: TestPictures = {
      picturesFor: (work) => realPictures.picturesFor({ ...work, books: () => testRunGuard() }),
    };
    await use({ desk, raw: real, pictures, saved, files, asked, booked, lines, state: held });
  });
}

const turn = (owners = true, key = "turn:t1") => ({ key, thread: () => undefined, owners: () => owners, outside: () => false });

/** The work as a world with the account's ledger gives it: the guards are the ledger's own, as the object's are. */
const booking = (spend: AccountSpend, work: ReturnType<typeof turn>): VideoWork => ({ ...work, books: spend.booker(undefined) });

async function refusal(call: Promise<unknown>): Promise<CommandError["error"]> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof CommandError)) {
    throw new Error(`not refused: ${String(error)}`);
  }
  return error.error;
}

describe("making a clip", () => {
  it("keeps it as an mp4 file of the person's in the folder Clips and says what it is called without the prompt in the log", async () => {
    await inWorld(async (world) => {
      const made = await world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT, shape: "tall" }, new AbortController().signal);
      expect(made).toEqual({ id: "fAAAAAAAAAAAAAAAAAAAA1", seconds: 5 });
      expect(world.asked).toEqual([{ prompt: PROMPT, shape: "tall" }]);
      expect(world.saved).toHaveLength(1);
      expect(world.saved[0]).toMatchObject({ media: "video/mp4", source: { kind: "output" }, path: CLIPS_FOLDER });
      expect(world.saved[0]?.name).toMatch(/\.mp4$/u);
      expect(world.saved[0]?.bytes).toEqual(MP4);
      const logged = JSON.stringify(world.lines);
      expect(logged).not.toContain("zanzibar");
      expect(world.lines.find(([name]) => name === "video.made")?.[1]).toMatchObject({ usd: COST, sparks: sparksOf(COST), retained: true, fromPicture: false });
    });
  });

  it("keeps the clip under the very work it was made and booked in: the Files are made from that work, with its app, and the cost goes through its own guards", async () => {
    await inWorld(async (world) => {
      const made: FilesWork[] = [];
      const spent: [string, number][] = [];
      const work: VideoWork = {
        ...turn(),
        app: "recipes",
        books: (category: SparksCategory) => testRunGuard((usd) => void spent.push([category, usd])),
      };
      const files = {
        filesFor: (given: FilesWork) => {
          made.push(given);
          return world.files;
        },
      };
      await world.raw.videosFor(work, files).make({ prompt: PROMPT }, new AbortController().signal);
      // One work: the files desk is handed the work itself, so the clip is kept as the app's, and nothing was booked but through the work's guards.
      expect(made).toHaveLength(1);
      expect(made[0]).toBe(work);
      expect(made[0]?.app).toBe("recipes");
      expect(spent).toEqual([["video", COST]]);
      expect(world.booked).toEqual([]);
    });
  });

  it("brings a picture of the library to life, with the clip in the picture's proportions", async () => {
    await inWorld(
      async (world) => {
        const picture = await world.pictures.picturesFor(turn()).make({ prompt: "a dog" }, new AbortController().signal);
        await world.desk
          .videosFor(turn(), world.files, undefined, true)
          .make({ prompt: "the dog wags its tail", from: picture.id, shape: "wide" }, new AbortController().signal);
        expect(world.asked[0]?.source?.mimeType).toBe("image/webp");
        expect(world.asked[0]?.source?.bytes.length).toBeGreaterThan(0);
        expect(world.asked[0]?.shape).toBe("tall");
      },
      { size: { width: 600, height: 900 } },
    );
  });

  it("brings a picture the person attached to life only in a turn of their own, and says so for any other or for none", async () => {
    await inWorld(async (world) => {
      await world.desk.videosFor(turn(true), world.files, undefined, true).make({ prompt: "x", from: "att-1" }, new AbortController().signal);
      expect(world.asked[0]?.source).toBeDefined();
      expect(
        (await refusal(world.desk.videosFor(turn(true), world.files, undefined, true).make({ prompt: "x", from: "att-none" }, new AbortController().signal)))
          .code,
      ).toBe("not_found");
      expect(
        (await refusal(world.desk.videosFor(turn(false, "run:r1"), world.files).make({ prompt: "x", from: "att-1" }, new AbortController().signal))).code,
      ).toBe("not_allowed");
      expect(world.asked).toHaveLength(1);
    });
  });

  it("passes the look along", async () => {
    await inWorld(async (world) => {
      await world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT, style: "anime" }, new AbortController().signal);
      expect(world.asked[0]?.style).toBe("anime");
    });
  });

  it("says clips can't be made where there is no key or no Files, and sends nothing", async () => {
    await inWorld(
      async (world) => {
        expect((await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("unavailable");
        expect(world.asked).toEqual([]);
      },
      { maker: false },
    );
    await inWorld(async (world) => {
      expect((await refusal(world.desk.videosFor(turn(), undefined).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("unavailable");
      expect(world.asked).toEqual([]);
    });
  });

  it("says so when a clip was made but cannot be kept, and still counts it", async () => {
    await inWorld(async (world) => {
      world.state.keep = false;
      const refused = await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      expect(refused.message).toContain("can't be kept");
      expect(world.lines.some(([name]) => name === "video.unkept")).toBe(true);
    });
  });

  it("names a file by the words, with no slash or control character, and a default for none", () => {
    expect(clipName("a/b\\c\nd")).toMatch(/^a b c d\.mp4$/u);
    expect(clipName("   ")).toBe("Clip.mp4");
    expect(clipName("x".repeat(500)).length).toBeLessThanOrEqual(64);
  });
});

describe("what stops a clip", () => {
  it("sends nothing and says so in the person's words once the week's Sparks are used up, and again for the day", async () => {
    await inWorld(async (world) => {
      world.state.limit = "week";
      const week = await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      expect(week.code).toBe("limit_reached");
      expect(week.message).toContain("Sparks");
      world.state.limit = "day";
      expect((await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("limit_reached");
      expect(world.asked).toEqual([]);
      expect(world.saved).toEqual([]);
    });
  });

  it("holds no count of clips to a day: more than four across turns and runs are made, the Sparks bounding them", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 6; index += 1) {
        await world.desk.videosFor(turn(true, `turn:t${index}`), world.files).make({ prompt: PROMPT }, new AbortController().signal);
      }
      expect(world.asked).toHaveLength(6);
    });
  });

  it("tells a service that did not make a clip as a refusal, whether or not it may have billed one", async () => {
    await inWorld(async (world) => {
      for (const code of ["unavailable", "busy", "refused"] as const) {
        world.state.fail = new VideoError(code);
        await refusal(world.desk.videosFor(turn(true, `turn:${code}`), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      }
      for (const error of [new VideoError("lost", { booked: true }), new VideoError("none", { booked: true })]) {
        world.state.fail = error;
        await refusal(world.desk.videosFor(turn(true, `turn:${error.code}`), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      }
      world.state.fail = undefined;
      await world.desk.videosFor(turn(true, "turn:ok"), world.files).make({ prompt: PROMPT }, new AbortController().signal);
    });
  });

  it("logs the provider's status number with a refusal, and nothing else of the answer", async () => {
    await inWorld(async (world) => {
      world.state.fail = new VideoError("unavailable", { status: 404, cause: new Error("zanzibar") });
      await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      expect(world.lines.find(([name]) => name === "video.refused")?.[1]).toEqual({ code: "unavailable", status: 404 });
      expect(JSON.stringify(world.lines)).not.toContain("zanzibar");
    });
  });

  it("tells a refusal in fixed words that hold nothing of the prompt, and rethrows the caller's own stop as it was", async () => {
    await inWorld(async (world) => {
      world.state.fail = new VideoError("refused", { cause: new Error("zanzibar") });
      const refused = await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal));
      expect(refused.code).toBe("invalid_flag_value");
      expect(JSON.stringify(refused)).not.toContain("zanzibar");
      const stop = new AbortController();
      stop.abort();
      const reason = new Error("stopped");
      world.state.fail = new VideoError("lost", { cause: reason, booked: true });
      const error = await world.desk
        .videosFor(turn(true, "turn:stop"), world.files)
        .make({ prompt: PROMPT }, stop.signal)
        .catch((caught: unknown) => caught);
      expect(error).toBe(reason);
    });
  });
});

describe("Files' room", () => {
  // The clip is paid for by the provider before Files is asked to keep it, so a clip Files is sure to refuse must never be made.
  it.each(["task_cap", "full", "waiting_full", "unavailable"] as const)(
    "makes no clip and spends nothing when Files has no room (%s), and says not to try again",
    async (room) => {
      await inWorld(async (world) => {
        world.state.room = room;
        const error = await refusal(world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal));
        expect(world.asked).toEqual([]);
        expect(world.booked).toEqual([]);
        expect(world.saved).toEqual([]);
        expect(`${error.message} ${error.hint ?? ""}`).not.toMatch(/try again if/iu);
        expect(error.hint).toMatch(/do not try again/iu);
        // the places were given back: with room, the same turn makes its two clips
        world.state.room = "ok";
        await world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal);
        await world.desk.videosFor(turn(), world.files).make({ prompt: PROMPT }, new AbortController().signal);
        expect(world.asked).toHaveLength(2);
      });
    },
  );

  it("asks Files before the maker runs, naming the other clips of the work on their way", async () => {
    await inWorld(async (world) => {
      const files = world.desk.videosFor(turn(), world.files);
      await Promise.all([files.make({ prompt: PROMPT }, new AbortController().signal), files.make({ prompt: PROMPT }, new AbortController().signal)]);
      expect(world.state.rooms).toEqual([0, 1]);
    });
  });
});

describe("Sparks", () => {
  // The real maker over a scripted provider, booking through the account's real ledger under Video: the week's Sparks and the breakdown the person sees.
  it("a clip is booked under Video, and the breakdown shows it with the Sparks it cost", async () => {
    const values = new Map<string, unknown>();
    const spend = new AccountSpend({
      storage: {
        kv: { get: (key: string) => values.get(key), put: (key: string, value: unknown) => void values.set(key, value) },
      } as unknown as AccountSpendHost["storage"],
      now: () => NOW,
      ceiling: () => ({ usd: 5, calls: 100 }),
      plan: () => ({ id: "free", sparksPerWeek: sparksOf(1) }),
      log: () => undefined,
      alert: () => undefined,
    });
    const send: VideoFetch = async (url, init) => {
      if (init.method === "POST") {
        return Response.json({ id: "job-1", status: "pending" });
      }
      return url.includes("/content") ? new Response(MP4) : Response.json({ id: "job-1", status: "completed", usage: { cost: COST } });
    };
    await runInDurableObject(persons.get(persons.idFromName(`videos-sparks-${crypto.randomUUID()}`)), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const artifacts = new ArtifactDesk({
        store: store.artifacts,
        now: () => NOW,
        ready: () => true,
        ops: new Allowance(100),
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      });
      const files = {
        room: async () => "ok",
        save: async (file: FileSave) =>
          ({ ok: true, entry: { id: "fAAAAAAAAAAAAAAAAAAAA1", name: file.name, media: file.media, size: file.bytes.length, waiting: false } }) as never,
      } as unknown as Files;
      const desk = new VideoDesk({
        artifacts,
        videoMaker: (meter, guard) => videoMakerFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: "sk-or-test-key" }, send, meter, guard, 1),
        engine: undefined,
        videoLedger: { limit: () => spend.limit() },
        attached: async () => undefined,
        log: () => undefined,
      });
      await desk.videosFor(booking(spend, turn()), { filesFor: () => files }).make({ prompt: PROMPT }, new AbortController().signal);
      expect(spend.breakdown()).toEqual([{ category: "video", sparks: sparksOf(COST) }]);
      expect(spend.sparks().used).toBe(sparksOf(COST));
      expect(spend.today()).toMatchObject({ usd: COST, calls: 1 });
      // 40 cents of a one dollar week: the clip takes two fifths of it
      expect(sparksOf(COST) / sparksOf(1)).toBeCloseTo(0.4, 5);
      // a second clip would go over the week's Sparks only once the week is used; here the week still has room, and the third is refused on Sparks
      await desk.videosFor(booking(spend, turn(true, "turn:t2")), { filesFor: () => files }).make({ prompt: PROMPT }, new AbortController().signal);
      await desk.videosFor(booking(spend, turn(true, "turn:t3")), { filesFor: () => files }).make({ prompt: PROMPT }, new AbortController().signal);
      expect(spend.limit()).toBe("week");
      expect(
        (await refusal(desk.videosFor(booking(spend, turn(true, "turn:t4")), { filesFor: () => files }).make({ prompt: PROMPT }, new AbortController().signal)))
          .message,
      ).toContain("Sparks");
    });
  });
  // Clips take a minute and are booked when they finish, so clips begun together all see the same room unless the ones on their way are counted.
  it("holds clips begun together to what is left of the week, counting the ones still on their way", async () => {
    const values = new Map<string, unknown>();
    const spend = new AccountSpend({
      storage: {
        kv: { get: (key: string) => values.get(key), put: (key: string, value: unknown) => void values.set(key, value) },
      } as unknown as AccountSpendHost["storage"],
      now: () => NOW,
      ceiling: () => ({ usd: 5, calls: 100 }),
      plan: () => ({ id: "free", sparksPerWeek: sparksOf(1) }),
      log: () => undefined,
      alert: () => undefined,
    });
    // 70 cents of the dollar are spent: 30 cents are left, room for one clip (they may end a clip over, never two)
    spend.record(0.7, 1, "chat");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: VideoFetch = async (url, init) => {
      if (init.method === "POST") {
        await gate;
        return Response.json({ id: "job-1", status: "pending" });
      }
      return url.includes("/content") ? new Response(MP4) : Response.json({ id: "job-1", status: "completed", usage: { cost: COST } });
    };
    await runInDurableObject(persons.get(persons.idFromName(`videos-flying-${crypto.randomUUID()}`)), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const artifacts = new ArtifactDesk({
        store: store.artifacts,
        now: () => NOW,
        ready: () => true,
        ops: new Allowance(100),
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      });
      const files = {
        room: async () => "ok",
        save: async (file: FileSave) =>
          ({ ok: true, entry: { id: "fAAAAAAAAAAAAAAAAAAAA1", name: file.name, media: file.media, size: file.bytes.length, waiting: false } }) as never,
      } as unknown as Files;
      const desk = new VideoDesk({
        artifacts,
        videoMaker: (meter, guard) => videoMakerFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: "sk-or-test-key" }, send, meter, guard, 1),
        engine: undefined,
        videoLedger: { limit: (held) => spend.limit(held) },
        attached: async () => undefined,
        log: () => undefined,
      });
      const signal = new AbortController().signal;
      // three works begin a clip at once, none booked yet: the first goes, the others are refused on the week's Sparks
      const first = desk.videosFor(booking(spend, turn(true, "turn:a")), { filesFor: () => files }).make({ prompt: PROMPT }, signal);
      const second = refusal(desk.videosFor(booking(spend, turn(true, "turn:b")), { filesFor: () => files }).make({ prompt: PROMPT }, signal));
      const third = refusal(desk.videosFor(booking(spend, turn(true, "turn:c")), { filesFor: () => files }).make({ prompt: PROMPT }, signal));
      expect((await second).message).toContain("Sparks");
      expect((await third).message).toContain("Sparks");
      release();
      await first;
      expect(spend.breakdown().find((each) => each.category === "video")?.sparks).toBe(sparksOf(COST));
      // the clip is booked and no longer on its way: the week is now over, and the next is refused for that
      expect(spend.limit()).toBe("week");
      expect(
        (await refusal(desk.videosFor(booking(spend, turn(true, "turn:d")), { filesFor: () => files }).make({ prompt: PROMPT }, signal))).message,
      ).toContain("Sparks");
    });
  });
});
