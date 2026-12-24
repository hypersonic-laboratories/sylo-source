// The tests' music desk: a real Files desk and sealed store in a real object's storage (`files/test-files-world.ts`), a music desk over them, and a maker whose
// requests, answers and deletes a test scripts at the maker's boundary.

import type { ImageEngine } from "@sylo/loop/feed-image-check";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { PersonBooker } from "../account-spend.ts";
import { FilesDesk } from "../files/files-desk.ts";
import { inWorld, type World, type WorldOptions } from "../files/test-files-world.ts";
import { fakeMp3, type MadeSong, type MusicMaker, type MusicRequest, type MusicSpend } from "../model/music-make.ts";
import type { SpendGuard } from "../model/spend.ts";
import { MusicDesk, type MusicDeskHost, type MusicWork } from "./desk.ts";

export interface Script {
  /** Called for each take's request; the default answers a good song of the asked length. */
  made?: (request: MusicRequest, signal: AbortSignal | undefined, call: number) => Promise<MadeSong>;
  /** The answer to each delete, in order; the last repeats. */
  forgets: ("gone" | "again")[];
  /** Files' save rejects instead of answering. */
  saveThrows?: boolean;
  /** Files has no room for a take: its answer to the room check is `full`. */
  noRoom?: boolean;
  /** The engine covers are made small with; none unless a test gives one, and then no cover is looked for. */
  images?: ImageEngine;
  /** Runs before Files opens a file the desk asked for. */
  opening?: (id: string) => Promise<void>;
  /** This song's file still waits for a key. */
  waiting?: (id: string) => boolean;
  /** Keeping this song's cover throws. */
  keepThrows?: (id: string) => boolean;
  /** The account's day has no room. */
  dayFull?: boolean;
}

export interface MusicWorld {
  readonly world: World;
  readonly music: MusicDesk;
  readonly files: FilesDesk;
  readonly told: ServerFrame[];
  readonly sent: ServerFrame[];
  /** The order the maker's requests and deletes and Files' saves happened in. */
  readonly order: string[];
  /** The guards the desk's maker was built with, and the ones the works handed out as their `books("music")`. */
  readonly guards: SpendGuard[];
  readonly produced: SpendGuard[];
  readonly logs: string[];
  readonly booked: { usd: number; calls: number }[];
  readonly script: Script;
  readonly requests: MusicRequest[];
  readonly forgot: string[];
  /** The ids the desk asked Files to open, which is how many lookups an add made. */
  readonly opened: string[];
  limit: ReturnType<typeof limitOf>;
  clock: number;
  sentCount: number;
  /** A music desk built again over the same storage and Files, as the object after it was evicted and woke. */
  restart(): MusicDesk;
  work(key: string): MusicWork;
  /** What the desk reported as failed. */
  readonly failures: unknown[];
  /** Waits for the work the desk left for later (the covers). */
  settled(): Promise<void>;
}

export const limitOf = (): { value: "week" | "day" | undefined; held: ({ usd: number; calls: number } | undefined)[] } => ({ value: undefined, held: [] });

const song = (request: MusicRequest, call: number): MadeSong => ({
  bytes: fakeMp3(Math.min(request.seconds, 4)),
  costUsd: 0.38,
  seconds: request.seconds,
  songId: `song${call}`,
});

export async function inMusic(use: (world: MusicWorld) => Promise<void>, options: WorldOptions = {}): Promise<void> {
  await inWorld(
    async (world) => {
      const told: ServerFrame[] = [];
      const sent: ServerFrame[] = [];
      const order: string[] = [];
      const guards: SpendGuard[] = [];
      const produced: SpendGuard[] = [];
      const logs: string[] = [];
      const booked: { usd: number; calls: number }[] = [];
      const requests: MusicRequest[] = [];
      const forgot: string[] = [];
      const opened: string[] = [];
      const script: Script = { forgets: ["gone"] };
      let calls = 0;
      const ledger = limitOf();
      // The Files desk the music desk reaches is told of the file's going, as the object's is.
      const holder: { music?: MusicDesk } = {};
      const left: Promise<void>[] = [];
      const failures: unknown[] = [];
      const files = new FilesDesk({
        ...world.host,
        fileGone: (id, why, beside) => holder.music?.fileGone(id, why, beside),
        besideFile: (id) => holder.music?.songOf(id),
      });
      const saved = files.filesFor.bind(files);
      const state = { clock: Date.UTC(2026, 10, 27, 12), sentCount: 0 };
      const maker: MusicMaker = {
        async make(request, signal) {
          calls += 1;
          order.push(`make ${calls}`);
          requests.push(request);
          return script.made === undefined ? song(request, calls) : script.made(request, signal, calls);
        },
        async forget(id) {
          order.push(`forget ${id}`);
          forgot.push(id);
          const answers = script.forgets;
          return answers[Math.min(forgot.length - 1, answers.length - 1)] ?? "gone";
        },
      };
      const person = ((category: string) => ({
        allows: () => script.dayFull !== true,
        record: (usd: number, count = 1) => booked.push({ usd, calls: count }),
        category,
      })) as unknown as PersonBooker;
      const host = (): MusicDeskHost => ({
        storage: world.storage,
        keys: world.keys,
        copies: world.store.copies,
        files: () => ({
          filesFor: (work) => {
            const own = saved(work);
            return {
              ...own,
              room: async (bytes, pending) => (script.noRoom === true ? "full" : own.room(bytes, pending)),
              open: async (id) => {
                opened.push(id);
                await script.opening?.(id);
                return own.open(id);
              },
              save: async (file) => {
                order.push("save");
                if (script.saveThrows === true) {
                  throw new Error("storage down");
                }
                return own.save(file);
              },
            };
          },
          trashFiles: (ids) => files.trashFiles(ids),
          coverRoom: async (id) => (script.waiting?.(id) === true ? "waiting" : files.coverRoom(id)),
          holdsNow: (id, digest) => files.holdsNow(id, digest),
          isLocked: (id) => files.isLocked(id),
          keepCover: (id, digest, cover) => {
            if (script.keepThrows?.(id) === true) {
              throw new Error("storage down");
            }
            return files.keepCover(id, digest, cover);
          },
          workEnded: (key) => files.workEnded(key),
        }),
        musicMaker: (_meter: MusicSpend | undefined, guard: SpendGuard) => {
          guards.push(guard);
          return maker;
        },
        ledger: {
          limit: (held) => {
            ledger.held.push(held);
            return ledger.value;
          },
        },
        own: () => person,
        images: () => script.images,
        later: (work) => {
          left.push(work);
        },
        failed: (error) => failures.push(error),
        log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields)}`),
        now: () => state.clock,
        broadcast: (frame) => told.push(frame),
        sendTo: (_socket, frame) => sent.push(frame),
        rekey: () => undefined,
        sent: () => {
          state.sentCount += 1;
        },
      });
      const music = new MusicDesk(host());
      holder.music = music;
      const api: MusicWorld = {
        world,
        music,
        files,
        told,
        sent,
        order,
        guards,
        produced,
        logs,
        booked,
        script,
        requests,
        forgot,
        opened,
        limit: ledger,
        get clock() {
          return state.clock;
        },
        set clock(value: number) {
          state.clock = value;
        },
        get sentCount() {
          return state.sentCount;
        },
        restart: () => {
          const again = new MusicDesk(host());
          holder.music = again;
          return again;
        },
        failures,
        settled: async () => {
          await Promise.all(left.splice(0));
        },
        work: (key) => ({
          key,
          thread: () => undefined,
          owners: () => true,
          outside: () => false,
          books: ((category: string) => {
            const guard = person(category as never);
            produced.push(guard as unknown as SpendGuard);
            return guard;
          }) as unknown as MusicWork["books"],
        }),
      };
      await use(api);
      await Promise.all(left);
    },
    { folders: true, trash: true, ...options },
  );
}

/** A song's bytes under a name, saved as a file of the person's the way an upload is: the id the music desk adds. The name is also in the bytes, so two names are two songs. */
export async function keepSong(world: MusicWorld, name: string, seconds = 4): Promise<string> {
  const body = fakeMp3(seconds);
  const named = new TextEncoder().encode(name);
  const bytes = new Uint8Array(body.length + named.length);
  bytes.set(body);
  bytes.set(named, body.length);
  return keepBytes(world, name, bytes);
}

/** The same bytes under another name: a second file of the one song, as a copy or a second upload of one pick makes. */
export async function keepCopy(world: MusicWorld, name: string, seconds = 4): Promise<string> {
  return keepBytes(world, name, fakeMp3(seconds));
}

/** A PNG by its first bytes and declared size, then `seed`: what an engine measures, and nothing a decoder would draw. */
export const pngOf = (side: number, seed = 0): Uint8Array =>
  Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, side >> 8, side & 255, 0, 0, side >> 8, side & 255, seed);

/** A song whose tag holds `cover` as its picture (an ID3v2.4 `APIC` frame). */
export async function keepWithCover(world: MusicWorld, name: string, cover: Uint8Array): Promise<string> {
  const syncsafe = (n: number): number[] => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
  const frame = [...new TextEncoder().encode("\0image/png\0\u0003\0"), ...cover];
  const tag = [...new TextEncoder().encode("APIC"), ...syncsafe(frame.length), 0, 0, ...frame];
  const header = [...new TextEncoder().encode("ID3"), 4, 0, 0, ...syncsafe(tag.length)];
  return keepBytes(world, name, Uint8Array.from([...header, ...tag, ...fakeMp3(4).subarray(10)]));
}

async function keepBytes(world: MusicWorld, name: string, bytes: Uint8Array): Promise<string> {
  const saved = await world.files
    .filesFor({ key: `run:seed-${name}`, owners: () => true })
    .save({ bytes, name, media: "audio/mpeg", source: { kind: "output" }, path: "Music" });
  if (!saved.ok) {
    throw new Error(`not kept: ${saved.why}`);
  }
  return saved.entry.id;
}
