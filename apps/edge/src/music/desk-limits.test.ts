// A refusal at a limit says which one (client protocol, capability music_limit): the desk answers every make, add and playlist refusal with its own limit, from the
// real cause of each, and a take the guard stopped says so in its job. The caps that are large in life are small here, so each can be reached.
import { CommandError } from "@sylo/cli/command";
import type { MusicMakeFrame } from "@sylo/protocol/client/music";
import { describe, expect, it, vi } from "vitest";
import { MusicError } from "../model/music-make.ts";
import type { MusicRefusal } from "./desk.ts";
import { inMusic, keepCopy, type MusicWorld } from "./desk-world.ts";

const caps = vi.hoisted(() => ({ tracks: 5000, playlists: 500, songs: 5000 }));
vi.mock("@sylo/protocol/client/music", async (original) => {
  const real = await original<typeof import("@sylo/protocol/client/music")>();
  const shrunk = { ...real };
  // read on every use, so one test shrinks a cap and puts it back
  for (const [name, key] of [
    ["MAX_TRACKS", "tracks"],
    ["MAX_PLAYLISTS", "playlists"],
    ["MAX_PLAYLIST_TRACKS", "songs"],
  ] as const) {
    Object.defineProperty(shrunk, name, { enumerable: true, get: () => caps[key] });
  }
  return shrunk;
});

let counter = 0;
const ask = (): string => `lim${String(++counter).padStart(19, "0")}`;
const never = () => new AbortController().signal;
const frame = (over: Partial<MusicMakeFrame> = {}): MusicMakeFrame => ({
  type: "music_make",
  ask: ask(),
  prompt: "harbour lights",
  length: 150,
  takes: 1,
  ...over,
});
const result = (world: MusicWorld, ref: string) => world.sent.findLast((each) => each.type === "music_result" && each.ref === ref);
const made = async (world: MusicWorld, over: Partial<MusicMakeFrame> = {}) => {
  const one = frame(over);
  await world.music.makeFrame({} as WebSocket, one);
  return result(world, one.ask);
};
const refusedWith = (limit: string) => ({ outcome: "refused", code: "limit_reached", limit });
const failure = async (task: Promise<unknown>): Promise<{ code?: string; limit?: string | undefined }> => {
  try {
    await task;
    return {};
  } catch (error) {
    return error instanceof CommandError ? { code: error.error.code, limit: (error as { limit?: string }).limit } : {};
  }
};

describe("a make refused at a limit, from the screen", () => {
  it("says takes_day for the 17th take, with the library and the week open", async () => {
    await inMusic(async (world) => {
      for (let n = 0; n < 8; n++) {
        expect(await made(world, { takes: 2 })).toMatchObject({ outcome: "done" });
      }
      expect(await made(world)).toMatchObject(refusedWith("takes_day"));
    });
  });

  it("says sparks_week when the week's Sparks are used, and account_day when the account's day of paid work is", async () => {
    await inMusic(async (world) => {
      world.limit.value = "week";
      expect(await made(world)).toMatchObject(refusedWith("sparks_week"));
      world.limit.value = "day";
      expect(await made(world)).toMatchObject(refusedWith("account_day"));
      world.limit.value = undefined;
      expect(await made(world)).toMatchObject({ outcome: "done" });
    });
  });

  it("says library_full when the library holds its most", async () => {
    await inMusic(async (world) => {
      caps.tracks = 0;
      try {
        expect(await made(world)).toMatchObject(refusedWith("library_full"));
      } finally {
        caps.tracks = 5000;
      }
    });
  });

  it("says storage_full when Files has no room for the song", async () => {
    await inMusic(async (world) => {
      world.script.noRoom = true;
      expect(await made(world)).toMatchObject(refusedWith("storage_full"));
    });
  });

  it("says in_flight when two makes are already on their way", async () => {
    await inMusic(async (world) => {
      let release: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      world.script.made = async (request, _signal, call) => {
        await wait;
        return { bytes: (await import("../model/music-make.ts")).fakeMp3(4), costUsd: 0.38, seconds: request.seconds, songId: `s${call}` };
      };
      const running = [world.music.makeFrame({} as WebSocket, frame()), world.music.makeFrame({} as WebSocket, frame())];
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await made(world)).toMatchObject(refusedWith("in_flight"));
      release();
      await Promise.all(running);
    });
  });
});

describe("a refusal at a limit, at the other doors", () => {
  it("says library_full for an add past the most", async () => {
    await inMusic(async (world) => {
      const file = await keepCopy(world, "Fresh.mp3");
      caps.tracks = 0;
      try {
        const op = ask();
        await world.music.add({} as WebSocket, { type: "music_add", opId: op, files: [file] });
        expect(result(world, op)).toMatchObject(refusedWith("library_full"));
      } finally {
        caps.tracks = 5000;
      }
    });
  });

  it("says playlists_full for a new playlist past the most, and playlist_songs through the commands for a playlist past its most", async () => {
    await inMusic(async (world) => {
      const song = await keepCopy(world, "Mix one.mp3");
      await world.music.add({} as WebSocket, { type: "music_add", opId: ask(), files: [song] });
      caps.playlists = 0;
      try {
        const op = ask();
        world.music.playlistPut({} as WebSocket, { type: "playlist_put", opId: op, name: "Rainy", tracks: [] });
        expect(result(world, op)).toMatchObject(refusedWith("playlists_full"));
        expect(await failure(world.music.commandsFor(world.work("turn:p")).playlist({ name: "Sunny", add: [], remove: [] }))).toEqual({
          code: "limit_reached",
          limit: "playlists_full",
        });
      } finally {
        caps.playlists = 500;
      }
      caps.songs = 0;
      try {
        expect(await failure(world.music.commandsFor(world.work("turn:q")).playlist({ name: "Long", add: [song], remove: [] }))).toEqual({
          code: "limit_reached",
          limit: "playlist_songs",
        });
      } finally {
        caps.songs = 5000;
      }
    });
  });
});

describe("a take the guard stopped", () => {
  it("fails with limit_reached and account_day in its job, and the commands' door says the same", async () => {
    await inMusic(async (world) => {
      world.script.made = async () => {
        throw new MusicError("day_limit");
      };
      await world.music.makeFrame({} as WebSocket, frame());
      const job = world.told.findLast((each) => each.type === "music_job" && each.state === "failed");
      expect(job?.type === "music_job" ? job.takes[0] : undefined).toMatchObject({ state: "failed", code: "limit_reached", limit: "account_day" });
      expect(await failure(world.music.commandsFor(world.work("turn:g")).make({ prompt: "harbour lights", seconds: 150, takes: 1 }, never()))).toEqual({
        code: "limit_reached",
        limit: "account_day",
      });
    });
  });
});

describe("the desk's refusal type", () => {
  it("does not compile a limit_reached that does not say which", () => {
    // @ts-expect-error a `limit_reached` with no `limit` is not a refusal the desk can answer
    const bare: MusicRefusal = { code: "limit_reached" };
    const named: MusicRefusal = { code: "limit_reached", limit: "takes_day" };
    expect([bare.code, named.code]).toEqual(["limit_reached", "limit_reached"]);
  });
});
