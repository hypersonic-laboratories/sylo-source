// The pictures desk in workerd, over the plaintext store and the fake image engine: a picture is made, kept in the library as an item of kind picture
// with its size for an excerpt, hangs under the next message, is booked in Sparks through the account's ledger, and is refused cleanly when the week's
// Sparks, the day, the day's count or the work's few are used up. Nothing it logs holds the prompt.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import { MAX_ARTIFACTS, readPictureSize } from "@sylo/protocol/client/artifacts";
import type { MessageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { SpendLimit } from "./account-spend.ts";
import { ArtifactDesk } from "./artifacts.ts";
import { ImageDesk, type PictureWork } from "./image-desk.ts";
import { fakeImages } from "./images.ts";
import { ESTIMATE_PICTURE_USD, PictureError, type PictureMaker, type PictureRequest, type PictureSpend } from "./model/picture-make.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { sparksOf } from "./sparks.ts";
import { testRunGuard } from "./test-guards.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const PROMPT = "a hedgehog reading a newspaper, zanzibar";
const COST = 0.0336;
const NOW = Date.UTC(2026, 9, 26, 12);

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(3000);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/** The desk as the tests reach it: a work without guards, which are the world's own (what the guards are handed is what `booked` holds). */
interface TestDesk {
  picturesFor(work: Omit<PictureWork, "books">, meter?: PictureSpend, conversation?: boolean): ReturnType<ImageDesk["picturesFor"]>;
}

interface World {
  readonly desk: TestDesk;
  readonly artifacts: ArtifactDesk;
  readonly store: PlainStore;
  readonly asked: PictureRequest[];
  readonly booked: [number, number | undefined][];
  readonly told: ServerFrame[];
  readonly lines: [string, unknown][];
  readonly state: {
    limit: SpendLimit | undefined;
    room: number | undefined;
    /** Whether the Drive's one room question (`FilesDesk.growthRoom`, beside the item caps) says "full". */
    driveFull?: boolean;
    fail: PictureError | undefined;
    early: unknown;
    priced: (() => void) | undefined;
    now: number;
  };
}

async function inWorld(use: (world: World) => Promise<void>, options: { engine?: boolean; maker?: boolean; sourceSide?: number } = {}): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`images-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const held: World["state"] = { limit: undefined, room: undefined, fail: undefined, early: undefined, priced: undefined, now: NOW };
    const asked: PictureRequest[] = [];
    const booked: [number, number | undefined][] = [];
    const told: ServerFrame[] = [];
    const lines: [string, unknown][] = [];
    // The sealed store asks the Drive's one room question beside its own caps in `room` (library-thumbs.test.ts runs that against a real desk); here the answer is set.
    const driven = new Proxy(store.artifacts, {
      get: (target, prop) => {
        const value: unknown = Reflect.get(target, prop, target);
        if (prop === "room") {
          return async (bytes: number, items: number) => held.driveFull !== true && (await target.room(bytes, items));
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const artifacts = new ArtifactDesk({
      store: driven,
      now: () => held.now,
      ready: () => true,
      ops: new Allowance(100),
      broadcast: (frame) => void told.push(frame),
      sendTo: () => undefined,
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    const maker: PictureMaker = {
      sourcesMax: 4,
      ...(options.sourceSide === undefined ? {} : { sourceSide: options.sourceSide }),
      make: async (request) => {
        asked.push(request);
        if (held.early !== undefined) {
          throw held.early;
        }
        if (held.fail !== undefined) {
          throw held.fail;
        }
        booked.push([COST, 1]);
        held.priced?.();
        return { bytes: png(1024, 1024), costUsd: COST };
      },
    };
    const guard = testRunGuard((usd, calls) => void booked.push([usd, calls]));
    const real = new ImageDesk({
      artifacts,
      maker: () => (options.maker === false ? undefined : maker),
      engine: options.engine === false ? undefined : fakeImages(),
      ledger: {
        limit: (flying) => held.limit ?? (held.room !== undefined && (flying?.usd ?? 0) >= held.room ? "week" : undefined),
      },
      attached: async (id) => (id === "att-1" ? { mimeType: "image/webp", bytes: new Uint8Array([1, 2, 3]) } : undefined),
      log: (name, fields) => void lines.push([name, fields]),
    });
    const desk: TestDesk = { picturesFor: (work, meter, conversation) => real.picturesFor({ ...work, books: () => guard }, meter, conversation) };
    await use({ desk, artifacts, store, asked, booked, told, lines, state: held });
  });
}

const turn = (owners = true, key = "turn:t1") => ({ key, thread: () => undefined, owners: () => owners, outside: () => false });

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

function message(seq: number, turnId = "t1"): MessageFrame {
  return { type: "message", seq, at: NOW, from: "sylo", text: "Here.", messageId: `m${seq}`, turn: turnId };
}

describe("making a picture", () => {
  it("keeps it as a library item of kind picture, its size for an excerpt, and books the cost and the fee of the transform", async () => {
    await inWorld(async (world) => {
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT, shape: "wide" }, new AbortController().signal);
      expect(made.id).toHaveLength(22);
      expect(world.asked).toEqual([{ prompt: PROMPT, shape: "wide" }]);
      const [ref] = await world.store.artifacts.refs([made.id]);
      expect(ref).toMatchObject({ kind: "picture", format: "webp", title: PROMPT, state: "ready", version: 1, kept: false });
      expect(readPictureSize(ref?.excerpt ?? "")).toEqual({ width: made.width, height: made.height });
      const held = await world.store.artifacts.get(made.id);
      expect(held?.text).toMatch(/^[A-Za-z0-9+/]+=*$/u);
      expect(world.told).toEqual([{ type: "artifact", artifact: ref }]);
      // the provider's price once, then each transform of the engine: the picture and its thumbnail
      expect(world.booked.map(([usd]) => usd)).toEqual([COST, 0.0005, 0.0005]);
      expect(sparksOf(COST)).toBe(8_400_000);
    });
  });

  it("finds a full Library before anything is made or paid for, lets go of nothing, and works again once the person has deleted something", async () => {
    await inWorld(async (world) => {
      for (let n = 1; n <= MAX_ARTIFACTS; n++) {
        await world.store.artifacts.create({
          outside: false,
          id: `doc${String(n).padStart(19, "0")}`,
          title: `Note ${n}`,
          text: "a",
          state: "ready",
          now: NOW + n,
        });
      }
      const error = await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal));
      expect(error).toMatchObject({ code: "drive_full", message: "The person's Drive is full." });
      // the picture service was never asked, nothing was booked, and the day's place was given back
      expect(world.asked).toEqual([]);
      expect(world.booked).toEqual([]);
      expect(await world.store.artifacts.usage()).toMatchObject({ count: MAX_ARTIFACTS });
      expect(await world.store.artifacts.remove(`doc${String(1).padStart(19, "0")}`)).toBe(true);
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      expect(made.id).toHaveLength(22);
      expect(world.asked).toHaveLength(1);
    });
  });

  it("picture.full-before-paid: a full Drive (the Drive's one room question) refuses a picture before the service is asked or anything is booked, and the same ask works where it has room", async () => {
    await inWorld(async (world) => {
      world.state.driveFull = true;
      const error = await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal));
      expect(error).toMatchObject({ code: "drive_full", message: "The person's Drive is full." });
      expect(world.asked).toEqual([]);
      expect(world.booked).toEqual([]);
      expect(await world.store.artifacts.usage()).toMatchObject({ count: 0 });
      world.state.driveFull = false;
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      expect(made.id).toHaveLength(22);
      expect(world.asked).toHaveLength(1);
    });
  });

  it("hangs under the first message the work commits, as a document does", async () => {
    await inWorld(async (world) => {
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      const carried = world.artifacts.cardsFor(message(7));
      expect(carried.type === "message" && carried.from === "sylo" ? carried.artifacts?.map((ref) => [ref.id, ref.kind, ref.seq]) : undefined).toEqual([
        [made.id, "picture", 7],
      ]);
    });
  });

  it("is not a document: sylo doc neither lists, reads nor revises it", async () => {
    await inWorld(async (world) => {
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      const documents = world.artifacts.documentsFor(turn());
      expect(await documents.list(10)).toEqual([]);
      expect(await documents.read(made.id)).toBeUndefined();
      expect((await refusal(documents.write({ id: made.id, text: "x", append: false, more: false }))).code).toBe("not_found");
    });
  });

  it("changes a picture of the library, sending its bytes with the prompt", async () => {
    await inWorld(async (world) => {
      const first = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      await world.desk.picturesFor(turn(), undefined, true).make({ prompt: "make it night", from: first.id }, new AbortController().signal);
      expect(world.asked[1]?.sources?.[0]?.mimeType).toBe("image/webp");
      expect(world.asked[1]?.sources?.[0]?.bytes.length).toBeGreaterThan(0);
    });
  });

  it("makes one picture from several: each id in the order given, the same one once", async () => {
    await inWorld(async (world) => {
      const first = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      await world.desk
        .picturesFor(turn(), undefined, true)
        .make({ prompt: "image 1 in the room of image 2", from: `${first.id},att-1,#${first.id}` }, new AbortController().signal);
      expect(world.asked[1]?.sources).toHaveLength(2);
      expect(world.asked[1]?.sources?.[1]?.bytes).toEqual(new Uint8Array([1, 2, 3]));
    });
  });

  it("refuses more pictures than the model takes, before anything is sent, and gives the place in the day back", async () => {
    await inWorld(async (world) => {
      const refused = await refusal(world.desk.picturesFor(turn(), undefined, true).make({ prompt: "x", from: "att-1,a,b,c,d" }, new AbortController().signal));
      expect(refused.code).toBe("invalid_flag_value");
      expect(world.asked).toEqual([]);
      expect(world.booked).toEqual([]);
    });
  });

  it("shrinks each picture given to the side the model takes, counting each shrink", async () => {
    await inWorld(
      async (world) => {
        await world.desk.picturesFor(turn(), undefined, true).make({ prompt: "x", from: "att-1" }, new AbortController().signal);
        expect(world.asked[0]?.sources).toHaveLength(1);
        expect(world.booked.filter(([, calls]) => calls === 1).length).toBeGreaterThanOrEqual(1);
      },
      { sourceSide: 511 },
    );
  });

  it("changes a picture the person attached only in a turn of their own, and says so for any other", async () => {
    await inWorld(async (world) => {
      await world.desk.picturesFor(turn(true), undefined, true).make({ prompt: "make it night", from: "att-1" }, new AbortController().signal);
      expect(world.asked[0]?.sources?.[0]?.bytes).toEqual(new Uint8Array([1, 2, 3]));
      expect(
        (await refusal(world.desk.picturesFor(turn(true), undefined, true).make({ prompt: "x", from: "att-none" }, new AbortController().signal))).code,
      ).toBe("not_found");
      expect((await refusal(world.desk.picturesFor(turn(false, "run:r1")).make({ prompt: "x", from: "att-1" }, new AbortController().signal))).code).toBe(
        "not_allowed",
      );
    });
  });
});

describe("a picture the person attached", () => {
  it("is changed by a work that is not the person's own turn", async () => {
    await inWorld(async (world) => {
      const task = turn(false, "run:r1");
      await world.desk.picturesFor(task, undefined, true).make({ prompt: "make it night", from: "att-1" }, new AbortController().signal);
      expect(world.asked.at(-1)?.sources?.[0]?.bytes).toEqual(new Uint8Array([1, 2, 3]));
    });
  });
});

describe("what stops a picture", () => {
  it("sends nothing and says so in the person's words once the week's Sparks are used up, and again for the day", async () => {
    await inWorld(async (world) => {
      world.state.limit = "week";
      const week = await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal));
      expect(week.code).toBe("limit_reached");
      expect(week.message).toContain("Sparks");
      world.state.limit = "day";
      expect((await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("limit_reached");
      expect(world.asked).toEqual([]);
      expect(world.booked).toEqual([]);
    });
  });

  it("holds pictures asked for together against the Sparks left, so many at once on a nearly empty balance do not overshoot", async () => {
    await inWorld(async (world) => {
      // room for the first and, counted as spent at its estimate, one more; the rest of the burst is refused before anything is sent
      world.state.room = ESTIMATE_PICTURE_USD * 1.5;
      const signal = new AbortController().signal;
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, n) => world.desk.picturesFor(turn(true, `turn:burst${n}`)).make({ prompt: PROMPT }, signal)),
      );
      expect(results.filter((each) => each.status === "fulfilled")).toHaveLength(2);
      expect(world.asked).toHaveLength(2);
      const refused = results.filter((each) => each.status === "rejected");
      expect(refused).toHaveLength(6);
      for (const each of refused) {
        expect(each.reason).toBeInstanceOf(CommandError);
      }
    });
  });

  it("lets a task change only a picture it made itself, even when it reads the person's sensitive facts", async () => {
    await inWorld(async (world) => {
      const person = await world.desk.picturesFor(turn(true, "turn:t1"), undefined, true).make({ prompt: PROMPT }, new AbortController().signal);
      // A task the person started from their conversation reads sensitive facts (`owners` true), and still is not the conversation.
      const task = { key: "run:r1", runId: "r1", thread: () => undefined, owners: () => true, outside: () => false };
      expect((await refusal(world.desk.picturesFor(task).make({ prompt: "x", from: person.id }, new AbortController().signal))).code).toBe("not_allowed");
      expect((await refusal(world.desk.picturesFor(task).make({ prompt: "x", from: "att-1" }, new AbortController().signal))).code).toBe("not_allowed");
      const mine = await world.desk.picturesFor(task).make({ prompt: PROMPT }, new AbortController().signal);
      await world.desk.picturesFor(task).make({ prompt: "make it night", from: mine.id }, new AbortController().signal);
      expect(world.asked).toHaveLength(3);
    });
  });

  it("holds no count of pictures to a day: thirty across turns, runs and routines are all made", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 30; index += 1) {
        await world.desk.picturesFor(turn(true, `turn:t${index}`)).make({ prompt: PROMPT }, new AbortController().signal);
      }
      expect(world.asked).toHaveLength(30);
    });
  });

  it("tells a service that did not draw as a refusal, and leaves nothing counted against a later picture", async () => {
    await inWorld(async (world) => {
      for (const code of ["unavailable", "busy", "refused"] as const) {
        world.state.fail = new PictureError(code);
        await refusal(world.desk.picturesFor(turn(true, `turn:${code}`)).make({ prompt: PROMPT }, new AbortController().signal));
      }
      world.state.fail = new PictureError("refused", { booked: true });
      await refusal(world.desk.picturesFor(turn(true, "turn:held")).make({ prompt: PROMPT }, new AbortController().signal));
      world.state.fail = undefined;
      await world.desk.picturesFor(turn(true, "turn:ok")).make({ prompt: PROMPT }, new AbortController().signal);
      expect(world.asked).toHaveLength(5);
    });
  });

  it("keeps a picture whose price took the account to its limit, since it was paid for, and counts its transform", async () => {
    await inWorld(async (world) => {
      world.state.priced = () => {
        world.state.limit = "day";
      };
      const made = await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      expect(made.id).toHaveLength(22);
      expect(world.booked.map(([usd]) => usd)).toEqual([COST, 0.0005, 0.0005]);
    });
  });

  it("tells a request that left and got no whole answer, whether it was stopped, timed out or lost in transport", async () => {
    await inWorld(async (world) => {
      const stop = new AbortController();
      stop.abort(new DOMException("stopped", "AbortError"));
      world.state.fail = new PictureError("lost", { cause: stop.signal.reason });
      expect(
        await world.desk
          .picturesFor(turn(true, "turn:stopped"))
          .make({ prompt: PROMPT }, stop.signal)
          .catch((reason: unknown) => reason),
      ).toBe(stop.signal.reason);
      for (const key of ["timeout", "transport"]) {
        world.state.fail = new PictureError("lost", { cause: new DOMException("gone", "TimeoutError") });
        const lost = await refusal(world.desk.picturesFor(turn(true, `turn:${key}`)).make({ prompt: PROMPT }, new AbortController().signal));
        expect(lost.code).toBe("unavailable");
      }
      expect(world.asked).toHaveLength(3);
    });
  });

  it("rethrows a stop that came before the request left, however many are asked", async () => {
    await inWorld(async (world) => {
      const stop = new AbortController();
      stop.abort(new DOMException("stopped", "AbortError"));
      world.state.early = stop.signal.reason;
      for (let index = 0; index < 4; index += 1) {
        expect(
          await world.desk
            .picturesFor(turn(true, `turn:early${index}`))
            .make({ prompt: PROMPT }, stop.signal)
            .catch((reason: unknown) => reason),
        ).toBe(stop.signal.reason);
      }
    });
  });

  it("says a refused prompt is the words' fault, and that the service is down when it is", async () => {
    await inWorld(async (world) => {
      world.state.fail = new PictureError("refused");
      expect((await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("invalid_flag_value");
      world.state.fail = new PictureError("unavailable");
      expect((await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("unavailable");
    });
  });

  it("is unavailable without a key or without the image engine, and asks nothing", async () => {
    await inWorld(
      async (world) => {
        expect((await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("unavailable");
        expect(world.asked).toEqual([]);
      },
      { maker: false },
    );
    await inWorld(
      async (world) => {
        expect((await refusal(world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal))).code).toBe("unavailable");
        expect(world.asked).toEqual([]);
      },
      { engine: false },
    );
  });
});

describe("what is logged", () => {
  it("names counts, sizes and dollars, never a word of the prompt", async () => {
    await inWorld(async (world) => {
      await world.desk.picturesFor(turn()).make({ prompt: PROMPT }, new AbortController().signal);
      const written = world.lines.find(([name]) => name === "picture.made");
      expect(written?.[1]).toMatchObject({ usd: COST, sparks: 8_400_000, edit: false });
      expect(JSON.stringify(world.lines)).not.toContain("zanzibar");
    });
  });
});
