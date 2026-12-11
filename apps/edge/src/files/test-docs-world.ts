// The tests' world for the move of documents into `core` blobs (`docs-move.test.ts`, `../sylo.test.ts`): the Files world (a real sealed store in a real object's storage, the
// test backend, real keys) with a `DocsMove` over it, a clock the move reads, the faults a test injects, and a way to seed documents, pictures and thumbnails.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { drawId } from "../ids.ts";
import { DocsMove, type DocsStep } from "./docs-move.ts";
import { shownUsed } from "./files-desk.ts";
import { inWorld, type World, type WorldOptions } from "./test-files-world.ts";

export interface DocsRig {
  readonly world: World;
  readonly move: DocsMove;
  readonly clock: { at: number };
  /** The words the move told the backend, in order. */
  readonly tells: ("blobs" | "object")[];
  /** What the move logged: event and fields. */
  readonly logged: { readonly event: string; readonly fields: Record<string, unknown> }[];
  /** Faults: the next this many reads of a blob throw, as a crash after the put and before the row names the blob would; `afterPut` stops the object just after a put landed. */
  readonly faults: { getBlob: number; putBlob: number; afterPut: number };
  /** What a test runs at a given point of a step: `beforeVerify` runs when a row's blob was put and answered, and its read-back (the verify) has not begun. */
  readonly hooks: { beforeVerify: (() => Promise<void>) | undefined };
  /** The blobs of `core` the backend holds. */
  coreBlobs(): number;
  /** A move over the same storage and backend, as the object makes it again after it was evicted. */
  again(): DocsMove;
  /** Makes `count` documents (every third a picture, every other with a thumbnail), answering their ids. */
  seed(count: number, options?: { readonly sizes?: readonly number[] }): Promise<string[]>;
  /** What the person reads as used: the backend's count less what it counts of the documents' move, and what only the object holds (`shownUsed`). */
  used(): Promise<number>;
  /** Steps until the move says nothing more is due now (at most `limit` steps), answering what it ended on. */
  settle(move?: DocsMove, limit?: number): Promise<DocsStep>;
}

export interface DocsRigOptions extends WorldOptions {
  readonly enabled?: boolean;
}

const encoder = new TextEncoder();

/** The `at`th seeded item: every third a picture, every other one with a thumbnail, of the size `sizes` gives it. */
async function seedOne(world: World, at: number, now: number, sizes: readonly number[]): Promise<string> {
  const id = `d${drawId()}`;
  const picture = at % 3 === 2;
  const bytes = sizes[at % sizes.length] as number;
  // A picture's body is its image in base64; a document's is its words.
  const text = picture
    ? encodeBase64url(new Uint8Array(bytes).map((_, index) => (index * 7 + at) % 251))
    : `document ${at} ${"words ".repeat(Math.ceil(bytes / 6))}`.slice(0, bytes);
  await world.store.artifacts.create({
    id,
    title: `title ${at}`,
    text,
    state: "ready",
    now: now + at,
    outside: false,
    ...(picture ? { picture: { width: 8, height: 8 } } : {}),
  });
  if (at % 2 === 0) {
    const stored = await world.store.artifactThumbs.put(id, {
      of: "1",
      r: 1,
      mime: "image/jpeg",
      w: 8,
      h: 8,
      bytes: encoder.encode(`thumb ${at} ${"p".repeat(200 + (at % 5) * 100)}`),
    });
    if (stored !== "stored") {
      throw new Error(`the thumbnail was ${stored}`);
    }
  }
  return id;
}

export async function inDocsWorld(use: (rig: DocsRig) => Promise<void>, options: DocsRigOptions = {}): Promise<void> {
  await inWorld(async (world) => {
    const clock = { at: Date.UTC(2026, 10, 12, 12) };
    const tells: ("blobs" | "object")[] = [];
    const logged: { event: string; fields: Record<string, unknown> }[] = [];
    const faults = { getBlob: 0, putBlob: 0, afterPut: 0 };
    const hooks: { beforeVerify: (() => Promise<void>) | undefined } = { beforeVerify: undefined };
    const backend = {
      putBlob: async (...args: Parameters<typeof world.host.backend.putBlob>) => {
        if (faults.putBlob > 0) {
          faults.putBlob -= 1;
          return { ok: false as const, status: 503, code: "unavailable" as const };
        }
        const answer = await world.host.backend.putBlob(...args);
        if (faults.afterPut > 0) {
          faults.afterPut -= 1;
          throw new Error("the object stopped");
        }
        return answer;
      },
      getBlob: async (...args: Parameters<typeof world.host.backend.getBlob>) => {
        await hooks.beforeVerify?.();
        if (faults.getBlob > 0) {
          faults.getBlob -= 1;
          throw new Error("the object stopped");
        }
        return world.host.backend.getBlob(...args);
      },
      deleteBlob: (...args: Parameters<typeof world.host.backend.deleteBlob>) => world.host.backend.deleteBlob(...args),
    };
    const make = (): DocsMove =>
      new DocsMove({
        storage: world.storage,
        enabled: options.enabled ?? true,
        now: () => clock.at,
        intent: () => world.host.anyIntent(),
        backend,
        tell: async (docs) => {
          tells.push(docs);
          return (await world.reach.setRoom(0, undefined, docs)).ok;
        },
        seal: (ctx, plaintext) => world.keys.seal(ctx, plaintext),
        open: (ctx, envelope) => world.keys.open(ctx, envelope),
        rows: world.rows,
        store: world.store.docsAccess,
        log: (event, fields) => logged.push({ event, fields: { ...fields } }),
      });
    const move = make();
    world.store.bindDocs({ state: () => move.state(), read: (blob) => move.read(blob), changed: () => undefined });
    const settle = async (mover: DocsMove = move, limit = 400): Promise<DocsStep> => {
      let last: DocsStep = "more";
      for (let step = 0; step < limit && last === "more"; step++) {
        last = await mover.step();
      }
      return last;
    };
    await use({
      world,
      move,
      clock,
      tells,
      logged,
      faults,
      hooks,
      coreBlobs: () => [...world.backend.blobs.values()].filter((blob) => blob.scope === "core").length,
      again: make,
      settle,
      used: async () => {
        const intent = await world.host.anyIntent();
        if (intent === undefined) {
          throw new Error("no intent");
        }
        const answer = await world.host.backend.usage?.(intent);
        if (answer === undefined || !answer.ok) {
          throw new Error("no usage");
        }
        return shownUsed(answer.body.used, world.rows.docsBackend(), world.rows.localBytes());
      },
      seed: async (count, seeding = {}) => {
        const ids: string[] = [];
        for (let at = 0; at < count; at++) {
          ids.push(await seedOne(world, at, clock.at, seeding.sizes ?? [300, 1_500, 5_000, 9_000]));
        }
        return ids;
      },
    });
  }, options);
}
