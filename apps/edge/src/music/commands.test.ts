// `sylo music` over the same desk, in workerd: the commands' door adds, lists and makes in the work's name, each failure a `CommandError`, and the library the app shows follows.
import { CommandError } from "@sylo/cli/command";
import { describe, expect, it } from "vitest";
import { MusicError } from "../model/music-make.ts";
import { inMusic, keepSong } from "./desk-world.ts";

const never = () => new AbortController().signal;
const codeOf = async (task: Promise<unknown>): Promise<string> => {
  try {
    await task;
    return "ok";
  } catch (error) {
    return error instanceof CommandError ? error.error.code : "threw";
  }
};

describe("the commands' door", () => {
  it("makes a song through the work's own books and returns the tracks of the takes that were kept", async () => {
    await inMusic(async (world) => {
      const music = world.music.commandsFor(world.work("turn:a"));
      const made = await music.make({ prompt: "harbour lights", seconds: 150, takes: 2 }, never());
      expect(made.tracks).toHaveLength(2);
      expect(made.seconds).toBe(150);
      expect(world.produced.length).toBeGreaterThanOrEqual(1);
      const listed = await music.list({ limit: 20 });
      expect(listed.map((each) => each.id).sort()).toEqual([...made.tracks].sort());
    });
  });

  it("tells a request that came to nothing as a refusal, and a plan the service would not take before anything is spent", async () => {
    await inMusic(async (world) => {
      world.script.made = async () => {
        throw new MusicError("refused");
      };
      const music = world.music.commandsFor(world.work("turn:a"));
      expect(await codeOf(music.make({ prompt: "x", seconds: 60, takes: 1 }, never()))).toBe("refused");
      expect(await codeOf(music.make({ lyrics: "la", instrumental: true, seconds: 60, takes: 1 }, never()))).toBe("invalid_flag_value");
    });
  });

  it("adds files by id, counts what was not audio, and refuses a file that is not theirs with nothing added", async () => {
    await inMusic(async (world) => {
      const music = world.music.commandsFor(world.work("turn:a"));
      const song = await keepSong(world, "A.mp3");
      const note = await world.files
        .filesFor({ key: "run:t", owners: () => true })
        .save({ bytes: new TextEncoder().encode("hello"), name: "n.txt", media: "text/plain", source: { kind: "output" } });
      if (!note.ok) {
        throw new Error("not kept");
      }
      expect(await codeOf(music.add([song, `f${"A".repeat(21)}`]))).toBe("not_found");
      expect(await music.list({ limit: 20 })).toEqual([]);
      expect(await music.add([song, note.entry.id])).toEqual({ added: 1, notAudio: 1 });
      expect(await music.add([song])).toEqual({ added: 0, notAudio: 0 });
    });
  });

  it("lists by words without accents, by playlist, and favourites only, up to the limit", async () => {
    await inMusic(async (world) => {
      const music = world.music.commandsFor(world.work("turn:a"));
      const [a, b, c] = [await keepSong(world, "Café Rain.mp3"), await keepSong(world, "Plain.mp3"), await keepSong(world, "Third.mp3")] as [
        string,
        string,
        string,
      ];
      await music.add([a, b, c]);
      expect((await music.list({ query: "cafe", limit: 20 })).map((each) => each.id)).toEqual([a]);
      expect(await music.list({ limit: 2 })).toHaveLength(2);
      expect(await music.playlist({ name: "Rainy", add: [b, a], remove: [] })).toEqual({ name: "Rainy", count: 2 });
      expect((await music.list({ playlist: "rainy", limit: 20 })).map((each) => each.id)).toEqual([b, a]);
      expect(await codeOf(music.list({ playlist: "nope", limit: 20 }))).toBe("not_found");
      expect(await music.list({ favourites: true, limit: 20 })).toEqual([]);
    });
  });

  it("makes and changes a playlist, refusing a track that is not in Music and changing nothing", async () => {
    await inMusic(async (world) => {
      const music = world.music.commandsFor(world.work("turn:a"));
      const a = await keepSong(world, "A.mp3");
      await music.add([a]);
      expect(await codeOf(music.playlist({ name: "Mix", add: [`f${"B".repeat(21)}`], remove: [] }))).toBe("not_found");
      expect(await music.playlist({ name: "Mix", add: [a], remove: [] })).toEqual({ name: "Mix", count: 1 });
      expect(await music.playlist({ name: "mix", add: [a], remove: [] })).toEqual({ name: "Mix", count: 1 });
      expect(await music.playlist({ name: "Mix", add: [], remove: [a] })).toEqual({ name: "Mix", count: 0 });
    });
  });
});
