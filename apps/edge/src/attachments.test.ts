// The desk that takes a person's pictures and files (client protocol, rules 546 to 575), over a plain store in a Durable Object's storage and a fake
// image engine: the parts of an upload, what is kept, every refusal in the order the protocol checks them, what a read answers and
// what is booked against the account's day.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { writeZip } from "@sylo/bundle/zip";
import { ATTACH_TRANSFORM_USD } from "@sylo/loop/attachment-image";
import type { AttachmentStore, NewAttachment } from "@sylo/loop/attachment-store";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  ATTACH_BODY_A_MINUTE,
  ATTACH_LIMITS,
  ATTACH_MINOR,
  ATTACH_PART_BYTES,
  ATTACH_PART_IDLE_MS,
  ATTACH_UNSENT_MS,
  cutAttachment,
  MAX_ATTACH_PARTS,
} from "@sylo/protocol/client/attachments";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { AttachGetFrame, AttachPutFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { AttachmentDesk, type AttachmentDeskHost } from "./attachments.ts";
import { fakeImages } from "./images.ts";
import type { LogEvent } from "./log.ts";
import { PlainStore } from "./plain-store.ts";
import { KEPT_TOTALS, type KeptTotals, notHere, type Service, whenOffered } from "./services/services.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;

interface World {
  readonly desk: AttachmentDesk;
  readonly store: AttachmentStore;
  readonly heard: ServerFrame[];
  readonly socket: WebSocket;
  readonly spent: number[];
  readonly logs: { readonly event: string; readonly fields: unknown }[];
  readonly flags: { ready: boolean; allows: boolean; rekeys: number; now: number };
  readonly engine: ReturnType<typeof fakeImages>;
  readonly storage: DurableObjectStorage;
  /** Waits for the work the desk queued behind the frames. */
  settle(): Promise<void>;
  /** The latest answer on the connection, taken off. */
  last(): ServerFrame | undefined;
}

async function inWorld(
  use: (world: World) => Promise<void>,
  options: {
    images?: ReturnType<typeof fakeImages> | undefined;
    wrap?: (store: AttachmentStore) => AttachmentStore;
    /** What the place holds the person to, as `Services.keptTotals` gives it: the cloud's unless a test says. */
    totals?: Service<KeptTotals>;
    /** The Drive's room for a growing save, as `FilesDesk.growthRoom` answers it: none where the place has no such quota. */
    driveRoom?: AttachmentDeskHost["driveRoom"];
    /** Whether the Sylo is in a mode with pod bundles. */
    bundles?: boolean;
  } = {},
): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`attach-${crypto.randomUUID()}`)), async (_instance, state) => {
    const totals = options.totals ?? KEPT_TOTALS;
    const plain = new PlainStore(state.storage, "local", totals);
    const store = options.wrap === undefined ? plain.attachments : options.wrap(plain.attachments);
    const heard: ServerFrame[] = [];
    const pending: Promise<unknown>[] = [];
    const spent: number[] = [];
    const logs: World["logs"] = [];
    const flags = { ready: true, allows: true, rekeys: 0, now: Date.UTC(2026, 9, 19, 9) };
    const engine = options.images ?? fakeImages();
    const host: AttachmentDeskHost = {
      store,
      now: () => flags.now,
      ready: () => flags.ready,
      images: engine,
      room: whenOffered(totals)?.attachmentBytes,
      ...(options.driveRoom === undefined ? {} : { driveRoom: options.driveRoom }),
      bundles: () => options.bundles ?? false,
      spend: {
        allows: () => flags.allows,
        record: (usd) => {
          spent.push(usd);
        },
      },
      sendTo: (_socket, frame) => {
        // every frame the desk sends must be one the codec writes for a connection of this minor
        encodeServerFrame(frame, ATTACH_MINOR);
        heard.push(frame);
      },
      rekey: () => {
        flags.rekeys += 1;
      },
      failed: (error) => {
        throw error;
      },
      later: (work) => {
        pending.push(work);
      },
      log: (event: LogEvent, fields) => {
        logs.push({ event, fields });
      },
    };
    const desk = new AttachmentDesk(host);
    const socket = {} as WebSocket;
    await use({
      desk,
      store,
      heard,
      socket,
      spent,
      logs,
      flags,
      engine,
      storage: state.storage,
      settle: async () => {
        while (pending.length > 0) {
          await Promise.all(pending.splice(0));
        }
      },
      last: () => heard.pop(),
    });
  });
}

function png(width: number, height: number, size = 3000): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function parts(opId: string, attach: string, bytes: Uint8Array, name: string, mime: string): AttachPutFrame[] {
  const cut = cutAttachment(bytes) as string[];
  return cut.map((data, index) => ({
    type: "attach_put",
    opId: `${opId}-${index + 1}`,
    attach,
    total: bytes.length,
    part: index + 1,
    parts: cut.length,
    name,
    mime,
    data,
  }));
}

async function upload(world: World, attach: string, bytes: Uint8Array, name: string, mime: string): Promise<ServerFrame | undefined> {
  for (const frame of parts(`op-${attach}`, attach, bytes, name, mime)) {
    await world.desk.put(world.socket, frame);
    await world.settle();
  }
  return world.heard.at(-1);
}

const words = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A small file to keep, as the desk keeps one, for a put straight to the store. */
const aFile = (id: string): NewAttachment => ({ ref: { id, kind: "file", name: `${id}.txt`, mime: "text/plain", size: 5 }, main: words("words"), at: 1 });

/** The store, but for what it says the person holds. */
function withUsage(store: AttachmentStore, usage: AttachmentStore["usage"]): AttachmentStore {
  return new Proxy(store, {
    get: (target, name) => {
      if (name === "usage") {
        return usage;
      }
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("an upload", () => {
  it("is taken a part at a time, and a picture is kept as a still WebP of at most 1568 pixels with a thumbnail, booked as two transforms", async () => {
    await inWorld(async (world) => {
      const picture = png(4000, 3000, ATTACH_PART_BYTES + 500);
      const done = await upload(world, "pic-1", picture, "beach.png", "image/png");
      expect(world.heard.map((frame) => (frame.type === "attach_result" ? `${frame.outcome}${frame.received ?? ""}` : frame.type))).toEqual(["part1", "done"]);
      expect(done).toMatchObject({
        type: "attach_result",
        attach: "pic-1",
        outcome: "done",
        kind: "image",
        mime: "image/webp",
        size: picture.length,
        w: 1568,
        h: 1176,
      });
      expect(await world.store.refs(["pic-1"])).toEqual([
        { id: "pic-1", kind: "image", name: "beach.png", mime: "image/webp", size: picture.length, w: 1568, h: 1176 },
      ]);
      expect((await world.store.part("pic-1", "main"))?.length).toBeGreaterThan(0);
      expect((await world.store.part("pic-1", "thumb"))?.length).toBeGreaterThan(0);
      // two billed transforms (the kept picture and its thumbnail), each asked of the account's day first
      expect(world.spent).toEqual([ATTACH_TRANSFORM_USD, ATTACH_TRANSFORM_USD]);
      expect(world.logs.map((log) => log.event)).toEqual(["attach.kept"]);
      // what is logged is a count and a size, never a name
      expect(JSON.stringify(world.logs)).not.toContain("beach");
    });
  });

  it("books a picture an engine on the person's own computer makes at what it costs there, which is nothing, still asking the day first", async () => {
    await inWorld(
      async (world) => {
        const done = await upload(world, "pic-home", png(4000, 3000), "beach.png", "image/png");
        expect(done).toMatchObject({ type: "attach_result", outcome: "done", kind: "image" });
        expect(world.spent).toEqual([0, 0]);
      },
      { images: Object.assign(fakeImages(), { transformUsd: 0 }) },
    );
  });

  it("keeps a file as it was sent with the words it was read as, and the type its bytes show, not the name's", async () => {
    await inWorld(async (world) => {
      const done = await upload(world, "file-1", words("Revenue grew twelve percent.\nMargins held."), "notes.txt", "image/png");
      expect(done).toMatchObject({ type: "attach_result", outcome: "done", kind: "file", mime: "text/plain" });
      expect(await world.store.part("file-1", "text")).toBe("Revenue grew twelve percent.\nMargins held.");
      expect(await world.store.part("file-1", "main")).toEqual(words("Revenue grew twelve percent.\nMargins held."));
      expect(world.spent).toEqual([]);
    });
  });

  it("answers a part again without keeping it twice, and a whole upload again as what was kept, counted once", async () => {
    await inWorld(async (world) => {
      const bytes = new Uint8Array(ATTACH_PART_BYTES * 2 + 10).fill(65);
      const cut = parts("op", "file-1", bytes, "big.txt", "text/plain");
      await world.desk.put(world.socket, cut[0] as AttachPutFrame);
      await world.desk.put(world.socket, cut[0] as AttachPutFrame);
      await world.desk.put(world.socket, cut[1] as AttachPutFrame);
      await world.desk.put(world.socket, cut[2] as AttachPutFrame);
      await world.settle();
      expect(world.heard.map((frame) => (frame.type === "attach_result" ? `${frame.outcome}${frame.received ?? ""}` : frame.type))).toEqual([
        "part1",
        "part1",
        "part2",
        "done",
      ]);
      // the answer was lost: all of it is sent again
      for (const frame of cut) {
        await world.desk.put(world.socket, frame);
        await world.settle();
      }
      expect(world.heard.at(-1)).toMatchObject({ outcome: "done", kind: "file", size: bytes.length });
      expect((await world.store.usage()).count).toBe(1);
      expect(world.logs.filter((log) => log.event === "attach.kept")).toHaveLength(1);
    });
  });

  // Rule 568: an `attach_put` is answered once per `opId`; a part sent again after the answer was lost is answered as it was.
  it("answers the last part sent again after its done was lost done once more, under its own opId", async () => {
    await inWorld(async (world) => {
      const bytes = new Uint8Array(ATTACH_PART_BYTES + 10).fill(65);
      const cut = parts("op", "file-2", bytes, "big.txt", "text/plain");
      for (const frame of cut) {
        await world.desk.put(world.socket, frame);
        await world.settle();
      }
      const done = world.heard.at(-1);
      expect(done).toMatchObject({ opId: "op-2", outcome: "done" });
      await world.desk.put(world.socket, cut[1] as AttachPutFrame);
      await world.settle();
      expect(world.heard.at(-1)).toEqual(done);
      // a part of an upload let go is still refused, as is a last part naming another file under the id
      await world.desk.put(world.socket, { ...(cut[1] as AttachPutFrame), opId: "op-x", name: "other.txt" });
      expect(world.heard.at(-1)).toMatchObject({ opId: "op-x", outcome: "refused", code: "refused" });
    });
  });

  it("refuses with no keys first, and asks the person's devices for a session", async () => {
    await inWorld(async (world) => {
      world.flags.ready = false;
      const [first] = parts("op", "file-1", words("hello"), "a.txt", "text/plain");
      await world.desk.put(world.socket, first as AttachPutFrame);
      expect(world.heard).toEqual([{ type: "attach_result", opId: "op-1", attach: "file-1", outcome: "refused", code: "no_keys" }]);
      expect(world.flags.rekeys).toBe(1);
      expect((await world.store.usage()).count).toBe(0);
    });
  });

  it("keeps a zip whose root holds sylo.json as an app bundle, unread, named .sylo or .zip, only where bundles are on", async () => {
    const bundle = await writeZip({ "sylo.json": words('{"kind":"app"}'), "view/index.html": words("<p>hi</p>") });
    const Mime = "application/vnd.sylo.bundle+zip";
    for (const [name, mime] of [
      ["x.sylo", "application/octet-stream"],
      ["x.zip", "application/zip"],
    ] as const) {
      await inWorld(
        async (world) => {
          expect(await upload(world, "b1", bundle, name, mime)).toMatchObject({ outcome: "done", kind: "file", mime: Mime });
          expect(await world.store.part("b1", "text")).toBeUndefined();
          expect((await world.store.part("b1", "main"))?.length).toBe(bundle.length);
        },
        { bundles: true },
      );
    }
    await inWorld(async (world) => {
      expect(await upload(world, "b2", bundle, "x.sylo", "application/octet-stream")).toMatchObject({ outcome: "refused", code: "not_allowed_type" });
    });
    await inWorld(
      async (world) => {
        const other = await writeZip({ "notes/readme.txt": words("hello"), "a.bin": new Uint8Array(300).map((_, at) => (at * 7) % 256) });
        expect(await upload(world, "b3", other, "x.zip", "application/zip")).toMatchObject({ outcome: "refused", code: "not_allowed_type" });
      },
      { bundles: true },
    );
  });

  it("refuses what it can't use: a type it doesn't take, a picture that won't open, no engine, an engine that fails", async () => {
    await inWorld(async (world) => {
      expect(
        await upload(
          world,
          "a",
          new Uint8Array(500).map((_, at) => (at * 7) % 256),
          "blob.bin",
          "application/octet-stream",
        ),
      ).toMatchObject({
        outcome: "refused",
        code: "not_allowed_type",
      });
      // a page is kept as its words, never as markup
      expect(await upload(world, "b", words("<p>Hello <b>there</b></p><script>1</script>"), "page.html", "text/html")).toMatchObject({
        outcome: "done",
      });
      expect(await world.store.part("b", "text")).toBe("Hello there");
      expect(await world.store.refs(["a"])).toEqual([]);
    });
    await inWorld(
      async (world) => {
        expect(await upload(world, "c", png(100, 100), "x.png", "image/png")).toMatchObject({ outcome: "refused", code: "unreadable" });
      },
      { images: fakeImages({ failInfo: true }) },
    );
    await inWorld(
      async (world) => {
        expect(await upload(world, "d", png(100, 100), "x.png", "image/png")).toMatchObject({ outcome: "refused", code: "unreadable" });
      },
      { images: fakeImages({ failTransform: true }) },
    );
    await inWorld(async (world) => {
      expect(await upload(world, "e", png(30_000, 30_000), "huge.png", "image/png")).toMatchObject({ outcome: "refused", code: "unreadable" });
    });
  });

  it("refuses a picture as day_limit once the account's day of paid work is spent, and books nothing", async () => {
    await inWorld(async (world) => {
      world.flags.allows = false;
      expect(await upload(world, "p", png(800, 600), "x.png", "image/png")).toMatchObject({ outcome: "refused", code: "day_limit" });
      expect(world.spent).toEqual([]);
      expect(world.engine.transforms).toEqual([]);
    });
  });

  it("refuses a fifth at once as busy, and one with parts missing, out of order or changed as refused", async () => {
    await inWorld(async (world) => {
      const big = new Uint8Array(ATTACH_PART_BYTES * 2).fill(66);
      for (const attach of ["one", "two", "three", "four", "five"]) {
        const [first] = parts(`op-${attach}`, attach, big, "big.txt", "text/plain");
        await world.desk.put(world.socket, first as AttachPutFrame);
      }
      expect(world.heard.map((frame) => (frame.type === "attach_result" ? (frame.code ?? frame.outcome) : frame.type))).toEqual([
        "part",
        "part",
        "part",
        "part",
        "busy",
      ]);
      // a part that skips one drops the upload; so does a part whose total changed
      const [, second] = parts("op-one", "one", big, "big.txt", "text/plain");
      await world.desk.put(world.socket, { ...(second as AttachPutFrame), name: "other.txt" });
      expect(world.heard.at(-1)).toMatchObject({ outcome: "refused", code: "refused" });
      const [, secondTwo] = parts("op-two", "two", big, "big.txt", "text/plain");
      await world.desk.put(world.socket, secondTwo as AttachPutFrame);
      await world.settle();
      expect(world.heard.at(-1)).toMatchObject({ outcome: "done" });
      // a part with the wrong number of bytes
      const [firstSix] = parts("op-six", "six", big, "big.txt", "text/plain");
      await world.desk.put(world.socket, { ...(firstSix as AttachPutFrame), data: (firstSix as AttachPutFrame).data.slice(0, 40) });
      expect(world.heard.at(-1)).toMatchObject({ outcome: "refused", code: "refused" });
    });
  });

  it("takes several uploads in side by side, their parts interleaved, and keeps each as its own whole", async () => {
    await inWorld(async (world) => {
      const files = ["a", "b", "c", "d"].map((attach, i) => ({ attach, bytes: new Uint8Array(ATTACH_PART_BYTES * 3 + i + 1).fill(70 + i) }));
      const cuts = files.map((each) => parts(`op-${each.attach}`, each.attach, each.bytes, `${each.attach}.txt`, "text/plain"));
      // round after round: every upload's next part goes before any upload's last
      for (let part = 0; part < 4; part++) {
        for (const cut of cuts) {
          await world.desk.put(world.socket, cut[part] as AttachPutFrame);
        }
      }
      await world.settle();
      const answers = world.heard.filter((frame) => frame.type === "attach_result");
      expect(answers).toHaveLength(16);
      expect(
        answers
          .filter((frame) => frame.outcome === "done")
          .map((frame) => frame.attach)
          .sort(),
      ).toEqual(["a", "b", "c", "d"]);
      expect(answers.every((frame) => frame.outcome !== "refused")).toBe(true);
      const kept = await world.store.refs(["a", "b", "c", "d"]);
      expect(kept.map((ref) => [ref.id, ref.size]).sort()).toEqual(files.map((each) => [each.attach, each.bytes.length]));
    });
  });

  it("is busy for an upload that would take the bytes held at once past the budget", async () => {
    await inWorld(async (world) => {
      const budget = ATTACH_LIMITS.atOnceBytes;
      const wide = (attach: string, size: number) => parts(`op-${attach}`, attach, new Uint8Array(size).fill(65), `${attach}.txt`, "text/plain");
      // Only the first part of each is sent, naming the whole file's size: the budget counts the sizes the uploads name.
      const big = (attach: string) => ({ ...(wide(attach, 70_000)[0] as AttachPutFrame), total: 40 * 1024 * 1024, parts: 640 });
      expect(budget).toBeLessThan(3 * 40 * 1024 * 1024);
      await world.desk.put(world.socket, big("big1"));
      await world.desk.put(world.socket, big("big2"));
      await world.desk.put(world.socket, big("big3"));
      expect(world.heard.map((frame) => (frame.type === "attach_result" ? (frame.code ?? frame.outcome) : frame.type))).toEqual(["part", "part", "busy"]);
    });
  });

  it("answers a first part again, while the upload is still being checked, as busy, and does not let the first one's end drop a later upload of the id", async () => {
    await inWorld(async (world) => {
      const [only] = parts("op-a", "one", words("Remember the milk."), "milk.txt", "text/plain");
      await world.desk.put(world.socket, only as AttachPutFrame);
      // still being checked: the same first part again is not a new upload
      await world.desk.put(world.socket, { ...(only as AttachPutFrame), opId: "op-b-1" });
      expect(world.heard.at(-1)).toMatchObject({ opId: "op-b-1", outcome: "refused", code: "busy" });
      await world.settle();
      expect(world.heard.at(-1)).toMatchObject({ opId: "op-a-1", outcome: "done" });
      const kept = (await world.store.usage()).bytes;
      // once it is kept, the same attachment again is answered as what was kept, and counted once
      await world.desk.put(world.socket, { ...(only as AttachPutFrame), opId: "op-c-1" });
      await world.settle();
      expect(world.heard.at(-1)).toMatchObject({ opId: "op-c-1", outcome: "done", kind: "file" });
      expect((await world.store.usage()).bytes).toBe(kept);
    });
  });

  it("keeps an upload begun again of an id whose earlier one finished after it, as far as the next part", async () => {
    await inWorld(async (world) => {
      const big = new Uint8Array(ATTACH_PART_BYTES * 2).fill(66);
      const [first, second] = parts("op", "one", big, "big.txt", "text/plain");
      await world.desk.put(world.socket, first as AttachPutFrame);
      await world.desk.put(world.socket, { ...(first as AttachPutFrame), opId: "op-again-1" });
      expect(world.heard.at(-1)).toMatchObject({ opId: "op-again-1", outcome: "part", received: 1 });
      await world.desk.put(world.socket, second as AttachPutFrame);
      await world.settle();
      expect(world.heard.at(-1)).toMatchObject({ outcome: "done" });
    });
  });

  it("lets go of an upload left unfinished for two minutes, so its next part is refused", async () => {
    await inWorld(async (world) => {
      const big = new Uint8Array(ATTACH_PART_BYTES * 2).fill(66);
      const [first, second] = parts("op", "one", big, "big.txt", "text/plain");
      await world.desk.put(world.socket, first as AttachPutFrame);
      world.flags.now += ATTACH_PART_IDLE_MS + 1;
      await world.desk.put(world.socket, second as AttachPutFrame);
      expect(world.heard.at(-1)).toMatchObject({ outcome: "refused", code: "refused" });
    });
  });
});

describe("the limits", () => {
  it("has no day count: more than forty in a day are all kept, and a day's bytes past 60 MiB are not refused", async () => {
    await inWorld(async (world) => {
      for (let n = 0; n < 45; n++) {
        expect(await upload(world, `f${n}`, words(`file number ${n}`), "a.txt", "text/plain")).toMatchObject({ outcome: "done" });
      }
      const nineMiB = new Uint8Array(9 * 1024 * 1024).fill(97);
      for (let n = 0; n < 7; n++) {
        for (const frame of parts(`op${n}`, `big${n}`, nineMiB, "big.txt", "text/plain")) {
          await world.desk.put(world.socket, frame);
          await world.settle();
        }
        expect(world.heard.at(-1)).toMatchObject({ outcome: "done" });
      }
    });
  }, 60_000);

  it("refuses an upload that would pass the person's 250 MiB as quota", async () => {
    await inWorld(
      async (world) => {
        expect(await upload(world, "f", words("small"), "a.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "quota" });
      },
      {
        wrap: (store) => withUsage(store, async () => ({ count: 9, bytes: ATTACH_LIMITS.perPersonBytes - 2 })),
      },
    );
  });

  it("keeps attachments past 250 MiB where the place's own disk is the limit, as at a home, and refuses the same in the cloud", async () => {
    const past = async (world: World): Promise<ServerFrame | undefined> => {
      expect(await upload(world, "f", words("small"), "a.txt", "text/plain")).toMatchObject({ outcome: "done" });
      world.storage.sql.exec("UPDATE attachments SET bytes = ?", ATTACH_LIMITS.perPersonBytes);
      return upload(world, "g", words("other"), "b.txt", "text/plain");
    };
    await inWorld(async (world) => {
      expect(await past(world)).toMatchObject({ outcome: "refused", code: "quota" });
      // The store holds the line itself too, for a put that passed the desk's look.
      await expect(world.store.put(aFile("h"))).rejects.toMatchObject({ code: "quota" });
    });
    await inWorld(
      async (world) => {
        expect(await past(world)).toMatchObject({ outcome: "done", kind: "file" });
        await world.store.put(aFile("h"));
        expect((await world.store.usage()).bytes).toBeGreaterThan(ATTACH_LIMITS.perPersonBytes);
      },
      { totals: notHere("home") },
    );
  });

  // Rule 549: one that was kept is answered `done` once more, as it was.
  it("answers a kept attachment sent again done, as it was, and keeps nothing more", async () => {
    await inWorld(async (world) => {
      expect(await upload(world, "f1", words("file number 1"), "a.txt", "text/plain")).toMatchObject({ outcome: "done" });
      expect(await upload(world, "f1", words("file number 1"), "a.txt", "text/plain")).toMatchObject({ outcome: "done", kind: "file" });
      expect(world.logs.filter((log) => log.event === "attach.kept")).toHaveLength(1);
    });
  });

  it("answers a kept picture sent again done once the account's day of paid work is spent, transforming nothing again", async () => {
    await inWorld(async (world) => {
      const { opId: _, ...kept } = (await upload(world, "pic", png(800, 600), "photo.png", "image/png")) as ServerFrame & { opId: string };
      expect(kept).toMatchObject({ outcome: "done", kind: "image" });
      const spent = world.spent.length;
      world.flags.allows = false;
      expect(await upload(world, "pic", png(800, 600), "photo.png", "image/png")).toEqual({ ...kept, opId: "op-pic-1" });
      expect(world.spent).toHaveLength(spent);
    });
  });

  it("answers a kept attachment sent again done when the person's 250 MiB is reached", async () => {
    let full = false;
    await inWorld(
      async (world) => {
        expect(await upload(world, "f", words("small"), "a.txt", "text/plain")).toMatchObject({ outcome: "done" });
        full = true;
        expect(await upload(world, "f", words("small"), "a.txt", "text/plain")).toMatchObject({ outcome: "done" });
        expect(await upload(world, "g", words("other"), "a.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "quota" });
      },
      {
        wrap: (store) => withUsage(store, async () => (full ? { count: 9, bytes: ATTACH_LIMITS.perPersonBytes - 2 } : store.usage())),
      },
    );
  });

  it("attach.refused-when-drive-full: an upload is refused quota when the Drive has no room for its two copies, and kept where it has or where there is no such quota", async () => {
    const asked: (readonly [number, number])[] = [];
    let full = true;
    const driveRoom: AttachmentDeskHost["driveRoom"] = async (total, backend) => {
      asked.push([total, backend]);
      return full ? "full" : "ok";
    };
    await inWorld(
      async (world) => {
        const file = words("small file");
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "quota" });
        // Kept twice, in the chat and in the Drive: asked for twice the bytes in all, and the bytes alone for the backend's own count.
        expect(asked).toEqual([[2 * file.length, file.length]]);
        expect((await world.store.usage()).bytes).toBe(0);
        // The same upload once the Drive has room is kept.
        full = false;
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "done", kind: "file" });
        // Asked again at the end, when what it is made of is known.
        expect(asked).toHaveLength(3);
      },
      { driveRoom },
    );
    // Where the place has no Drive quota (no hook) the upload is kept whatever.
    await inWorld(async (world) => {
      expect(await upload(world, "f", words("small file"), "a.txt", "text/plain")).toMatchObject({ outcome: "done", kind: "file" });
    });
  });

  it("attach.refused-when-drive-unreachable: an upload is refused unavailable, not quota, while no count of the Drive can be taken, at the first part and at the end, and kept once one can", async () => {
    let room: "ok" | "full" | "unreachable" = "unreachable";
    const driveRoom: AttachmentDeskHost["driveRoom"] = async () => room;
    await inWorld(
      async (world) => {
        const file = words("small file");
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "unavailable" });
        expect((await world.store.usage()).bytes).toBe(0);
        // A count can be taken again: kept.
        room = "ok";
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "done", kind: "file" });
      },
      { driveRoom },
    );
    // The first part passed and the count failed after it, at the end once what it is made of is known: still the attachment alone is refused, and in the same words.
    let calls = 0;
    await inWorld(
      async (world) => {
        expect(await upload(world, "g", words("another file"), "b.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "unavailable" });
        expect(calls).toBe(2);
        expect(world.logs.some((log) => log.event === "attach.refused" && (log.fields as { code?: string }).code === "unavailable")).toBe(true);
        expect((await world.store.usage()).bytes).toBe(0);
      },
      {
        driveRoom: async () => {
          calls += 1;
          return calls === 1 ? "ok" : "unreachable";
        },
      },
    );
  });

  it("attach.refused-by-real-cost: the Drive is asked what the two copies take once the attachment is read, not its raw size twice", async () => {
    const file = words("a".repeat(2000));
    let room = 6000;
    const asked: (readonly [number, number])[] = [];
    const driveRoom: AttachmentDeskHost["driveRoom"] = async (total, backend) => {
      asked.push([total, backend]);
      return total <= room ? "ok" : "full";
    };
    await inWorld(
      async (world) => {
        // Twice its raw size fits (4000 of 6000), the two copies as they are kept (the text part as well, sealed, with the record) do not.
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "quota" });
        expect(asked[0]).toEqual([2 * file.length, file.length]);
        const [real, backend] = asked[1] ?? [0, 0];
        expect(real).toBeGreaterThan(6000);
        expect(real).toBeGreaterThanOrEqual(2 * file.length + 2 * file.length + 2 * 261);
        expect(backend).toBeGreaterThan(file.length * 2);
        expect((await world.store.usage()).bytes).toBe(0);
        expect(world.logs.some((log) => log.event === "attach.refused" && (log.fields as { code?: string }).code === "quota")).toBe(true);
        // Room for what it really takes: kept.
        room = real;
        expect(await upload(world, "f", file, "a.txt", "text/plain")).toMatchObject({ outcome: "done", kind: "file" });
        expect((await world.store.usage()).bytes).toBe(2 * file.length);
        // One byte less is not.
        room = real - 1;
        expect(await upload(world, "g", file, "b.txt", "text/plain")).toMatchObject({ outcome: "refused", code: "quota" });
      },
      { driveRoom },
    );
  });

  it("has a frame count for the largest file", () => {
    expect(MAX_ATTACH_PARTS).toBe(1600);
  });
});

describe("a read", () => {
  async function kept(world: World): Promise<void> {
    await upload(world, "pic", png(800, 600), "a.png", "image/png");
    await upload(world, "doc", words("Some words of the file."), "a.txt", "text/plain");
    world.heard.length = 0;
  }
  const get = (ids: string[], view: AttachGetFrame["view"]): AttachGetFrame => ({ type: "attach_get", ids, view });

  it("answers each id on its own in the order asked: a picture's thumbnail or kept picture, a file's words, and gone for an id it doesn't hold", async () => {
    await inWorld(async (world) => {
      await kept(world);
      await world.desk.get(world.socket, get(["doc", "nope"], "text"));
      expect(world.heard).toEqual([
        { type: "attach_body", id: "doc", view: "text", text: "Some words of the file." },
        { type: "attach_body", id: "nope", view: "text", gone: true },
      ]);
      world.heard.length = 0;
      await world.desk.get(world.socket, get(["pic"], "thumb"));
      await world.desk.get(world.socket, get(["pic"], "full"));
      const [thumb, full] = world.heard;
      expect(thumb).toMatchObject({ type: "attach_body", id: "pic", view: "thumb", mime: "image/webp" });
      expect(full).toMatchObject({ type: "attach_body", id: "pic", view: "full", mime: "image/webp" });
      const data = (thumb as Extract<ServerFrame, { type: "attach_body" }>).data ?? "";
      expect(decodeBase64url(data)).toEqual(await world.store.part("pic", "thumb"));
    });
  });

  it("says unavailable for the wrong view of an attachment, busy with no keys, and busy past 120 a minute", async () => {
    await inWorld(async (world) => {
      await kept(world);
      await world.desk.get(world.socket, get(["pic"], "text"));
      await world.desk.get(world.socket, get(["doc"], "thumb"));
      expect(world.heard).toEqual([
        { type: "attach_body", id: "pic", view: "text", unavailable: true },
        { type: "attach_body", id: "doc", view: "thumb", unavailable: true },
      ]);
      world.heard.length = 0;
      world.flags.ready = false;
      await world.desk.get(world.socket, get(["pic"], "full"));
      expect(world.heard).toEqual([{ type: "attach_body", id: "pic", view: "full", busy: true }]);
      expect(world.flags.rekeys).toBe(1);
      world.flags.ready = true;
      world.heard.length = 0;
      const busy = {} as WebSocket;
      for (let n = 0; n < ATTACH_BODY_A_MINUTE + 1; n++) {
        await world.desk.get(busy, get(["pic"], "thumb"));
      }
      expect(world.heard.filter((frame) => frame.type === "attach_body" && frame.busy === true)).toHaveLength(1);
      // another connection has its own allowance
      world.heard.length = 0;
      await world.desk.get({} as WebSocket, get(["pic"], "thumb"));
      expect(world.heard[0]).toMatchObject({ mime: "image/webp" });
    });
  });
});

describe("naming and letting go", () => {
  it("names a message's attachments all or none, and refers to them by what the store kept", async () => {
    await inWorld(async (world) => {
      await upload(world, "doc", words("words"), "a.txt", "text/plain");
      expect(await world.desk.claim(["doc", "missing"], "m-1")).toBeUndefined();
      expect(await world.desk.claim(["doc"], "m-1")).toMatchObject([{ id: "doc", kind: "file", name: "a.txt" }]);
      expect(await world.desk.claim(["doc"], "m-2")).toBeUndefined();
    });
  });

  it("lets go of attachments no message named within a day when keys come, and keeps the ones a message named", async () => {
    await inWorld(async (world) => {
      await upload(world, "unsent", words("one"), "a.txt", "text/plain");
      await upload(world, "sent", words("two"), "b.txt", "text/plain");
      await world.desk.claim(["sent"], "m-1");
      world.flags.now += ATTACH_UNSENT_MS + 1;
      world.desk.keysCame();
      await world.settle();
      expect(await world.store.refs(["unsent", "sent"])).toMatchObject([{ id: "sent" }]);
      expect(world.logs.at(-1)).toMatchObject({ event: "attach.pruned", fields: { count: 1 } });
    });
  });

  it("reads a kept picture and a file's words for the model, and a file's reader only in the person's own turn", async () => {
    await inWorld(async (world) => {
      await upload(world, "pic", png(800, 600), "a.png", "image/png");
      await upload(world, "doc", words("Some words."), "a.txt", "text/plain");
      expect(await world.desk.picture("pic")).toMatchObject({ mimeType: "image/webp" });
      expect(await world.desk.picture("doc")).toBeUndefined();
      expect(await world.desk.picture("nope")).toBeUndefined();
      expect(await world.desk.words("doc")).toBe("Some words.");
      expect(await world.desk.words("pic")).toBeUndefined();
      const reader = world.desk.readerFor(() => true);
      expect(await reader.read("doc")).toEqual({ entry: { id: "doc", name: "a.txt", kind: "file" }, text: "Some words." });
      expect(await reader.read("pic")).toMatchObject({ entry: { kind: "image" }, text: undefined });
      expect(await reader.read("nope")).toBeUndefined();
      await expect(world.desk.readerFor(() => false).read("doc")).rejects.toMatchObject({ error: { code: "not_allowed" } });
    });
  });

  it("gives an attached web page's markup and CSS as written beside its words, only in the person's own turn, and none for another file", async () => {
    await inWorld(async (world) => {
      const page = "<!doctype html>\r\n<style>h1 { color: #123 }</style>\r\n\r\n\r\n<h1>Sylo Dash</h1>\r\n";
      await upload(world, "page", words(page), "index.HTML", "text/html");
      await upload(world, "doc", words("<b>Some words.</b>"), "a.txt", "text/plain");
      await upload(world, "pic", png(800, 600), "a.html", "text/html");
      const reader = world.desk.readerFor(() => true);
      expect(await reader.source("page")).toBe(page.replaceAll("\r\n", "\n"));
      expect((await reader.read("page"))?.text).toBe("Sylo Dash");
      for (const id of ["doc", "pic", "nope"]) {
        expect(await reader.source(id)).toBeUndefined();
      }
      await expect(world.desk.readerFor(() => false).source("page")).rejects.toMatchObject({ error: { code: "not_allowed" } });
    });
  });
});
