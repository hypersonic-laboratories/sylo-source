// The songs your Sylo makes, in workerd, over a real Files desk and a scripted maker: the order of the steps, the caps and what a refusal gives back, two takes, keeping one,
// the screen's own work, retention (the delete after the save, retried at every wake), and what a restart leaves.
import { CommandError } from "@sylo/cli/command";
import type { MusicMakeFrame } from "@sylo/protocol/client/music";
import { MUSIC_TAKES_PER_DAY } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";
import { fakeMp3, MusicError, musicCost } from "../model/music-make.ts";
import { FORGETS_PER_WAKE, MADE_FOLDER, type MusicMakeInput, SCREEN_WORK } from "./desk.ts";
import { inMusic, keepCopy, type MusicWorld } from "./desk-world.ts";
import { MUSIC_TABLES } from "./store.ts";

const SONG: MusicMakeInput = { prompt: "marmalade skies over a quiet harbour", seconds: 150, takes: 2 };
const ONE: MusicMakeInput = { ...SONG, takes: 1 };
let counter = 0;
const ask = (): string => `ask${String(++counter).padStart(19, "0")}`;
const never = () => new AbortController().signal;
const codeOf = async (task: Promise<unknown>): Promise<string> => {
  try {
    await task;
    return "ok";
  } catch (error) {
    return error instanceof CommandError ? error.error.code : "threw";
  }
};
const screenFrame = (over: Partial<MusicMakeFrame> = {}): MusicMakeFrame => ({
  type: "music_make",
  ask: ask(),
  prompt: "harbour lights",
  length: 150,
  takes: 2,
  ...over,
});
const result = (world: MusicWorld, ref?: string) => world.sent.findLast((frame) => frame.type === "music_result" && (ref === undefined || frame.ref === ref));
function stored(world: MusicWorld): string {
  const rows = MUSIC_TABLES.flatMap((table) => world.world.storage.sql.exec(`SELECT * FROM ${table}`).toArray());
  const kv = [...world.world.storage.kv.list()].map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [
    ...rows.map((row) =>
      Object.values(row)
        .map((value) => (value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value) : String(value)))
        .join("|"),
    ),
    ...kv,
  ].join("\n");
}
const deferred = () => {
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
};

describe("the order of the steps", () => {
  it("builds the maker once per request with that request's work's own books, never at construction", async () => {
    await inMusic(async (world) => {
      expect(world.guards).toEqual([]);
      await world.music.make(world.work("turn:a"), ONE, never());
      await world.music.make(world.work("turn:b"), ONE, never());
      expect(world.guards.length).toBeGreaterThanOrEqual(2);
      expect(world.guards[0]).toBe(world.produced[0]);
      expect(world.guards[1]).toBe(world.produced[1]);
      expect(world.guards[0]).not.toBe(world.guards[1]);
    });
  });

  it("refuses a plan the provider would refuse before it takes anything", async () => {
    await inMusic(async (world) => {
      const bad: MusicMakeInput = { lyrics: "la la la", instrumental: true, seconds: 150, takes: 2 };
      expect(await codeOf(world.music.make(world.work("turn:a"), bad, never()))).toBe("invalid_flag_value");
      expect(world.guards).toEqual([]);
      expect(world.limit.held).toEqual([]);
      // The day and the place are whole: eight real requests of two takes still make.
      for (let n = 0; n < MUSIC_TAKES_PER_DAY / 2; n++) {
        expect(await codeOf(world.music.make(world.work(`turn:r${n}`), SONG, never()))).toBe("ok");
      }
    });
  });

  it("gives the day and the place back for a refusal before the request left: sixteen of them, then a real song", async () => {
    await inMusic(async (world) => {
      world.limit.value = "week";
      for (let n = 0; n < MUSIC_TAKES_PER_DAY; n++) {
        expect(await codeOf(world.music.make(world.work("turn:same"), SONG, never()))).toBe("limit_reached");
      }
      world.limit.value = undefined;
      expect(await codeOf(world.music.make(world.work("turn:same"), SONG, never()))).toBe("ok");
      expect(world.requests).toHaveLength(2);
    });
  });

  it("asks Files for room first: no room, no request, and the day is whole", async () => {
    await inMusic(async (world) => {
      world.world.listed = false;
      expect(await codeOf(world.music.make(world.work("turn:a"), SONG, never()))).toBe("unavailable");
      expect(world.order).not.toContain("make 1");
      world.world.listed = true;
      for (let n = 0; n < MUSIC_TAKES_PER_DAY / 2; n++) {
        expect(await codeOf(world.music.make(world.work(`turn:r${n}`), SONG, never()))).toBe("ok");
      }
    });
  });

  it("holds the takes on their way against the week", async () => {
    await inMusic(async (world) => {
      const gate = deferred();
      world.script.made = async (request, _signal, call) => {
        await gate.wait;
        return { bytes: new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]), costUsd: 0.38, seconds: request.seconds, songId: `s${call}` };
      };
      const first = world.music.make(world.work("turn:a"), SONG, never());
      await Promise.resolve();
      const second = world.music.make(world.work("turn:b"), ONE, never());
      await new Promise((resolve) => setTimeout(resolve, 20));
      const price = musicCost(150);
      expect(world.limit.held[0]?.usd).toBeCloseTo(2 * price);
      expect(world.limit.held[1]?.usd).toBeCloseTo(3 * price);
      expect(world.limit.held[1]?.calls).toBe(3);
      gate.release();
      await Promise.all([first, second]);
    });
  });
});

describe("two takes, kept", () => {
  it("makes each take its own file in Music/Made by your Sylo and its own sealed track, and a take that fails leaves the other", async () => {
    await inMusic(async (world) => {
      world.script.made = async (request, _signal, call) => {
        if (call === 2) {
          throw new MusicError("refused", { status: 422 });
        }
        return { bytes: (await import("../model/music-make.ts")).fakeMp3(4), costUsd: 0.38, seconds: request.seconds, songId: `s${call}` };
      };
      const made = await world.music.make(world.work("turn:a"), SONG, never());
      expect(made.takes.map((take) => take.state)).toEqual(["ready", "failed"]);
      expect(made.takes[1]?.code).toBe("refused");
      const track = made.takes[0]?.track ?? "";
      const info = await world.files.filesFor({ key: "run:i", owners: () => true }).info(track);
      expect(info?.path).toBe(MADE_FOLDER);
      expect(info?.media).toBe("audio/mpeg");
      world.music.list({} as WebSocket, { type: "music_list", requestId: "l1" });
      const page = world.sent.findLast((frame) => frame.type === "music_page");
      expect(page?.type === "music_page" ? page.tracks.map((each) => [each.source, each.made?.take, each.made?.job]) : []).toEqual([["made", 1, made.job]]);
      expect(stored(world)).not.toContain("marmalade");
    });
  });

  it("lands two tracks with take 1 and 2, and keeping one trashes the other's file and so its track", async () => {
    await inMusic(async (world) => {
      const made = await world.music.make(world.work("turn:a"), SONG, never());
      expect(made.takes.map((take) => take.state)).toEqual(["ready", "ready"]);
      world.music.list({} as WebSocket, { type: "music_list", requestId: "l1" });
      const before = world.sent.findLast((frame) => frame.type === "music_page");
      expect(before?.type === "music_page" ? before.tracks.map((each) => each.made?.take).sort() : []).toEqual([1, 2]);
      await world.music.keepTake({} as WebSocket, { type: "music_keep_take", opId: "k1", job: made.job, take: 2 });
      expect(result(world, "k1")).toMatchObject({ outcome: "done" });
      world.music.list({} as WebSocket, { type: "music_list", requestId: "l2" });
      const after = world.sent.findLast((frame) => frame.type === "music_page");
      expect(after?.type === "music_page" ? after.tracks.map((each) => each.made?.take) : []).toEqual([2]);
      const gone = await world.files.filesFor({ key: "run:i", owners: () => true }).info(made.takes[0]?.track ?? "");
      expect(gone).toBeUndefined();
    });
  });
});

describe("the caps", () => {
  it("holds no turn to a few of requests, and the day to sixteen takes", async () => {
    await inMusic(async (world) => {
      const work = world.work("turn:same");
      await world.music.make(work, ONE, never());
      await world.music.make(work, ONE, never());
      expect(await codeOf(world.music.make(work, ONE, never()))).toBe("ok");
      // three takes so far: six requests of two bring the day to fifteen,
      for (let n = 0; n < 6; n++) {
        expect(await codeOf(world.music.make(world.work(`turn:u${n}`), SONG, never()))).toBe("ok");
      }
      expect(await codeOf(world.music.make(world.work("turn:last"), SONG, never()))).toBe("limit_reached");
      expect(await codeOf(world.music.make(world.work("turn:last"), ONE, never()))).toBe("ok");
      expect(await codeOf(world.music.make(world.work("turn:last2"), ONE, never()))).toBe("limit_reached");
    });
  });

  it("counts a take that left toward the day whatever came back, across an object restart", async () => {
    await inMusic(async (world) => {
      world.script.made = async () => {
        throw new MusicError("refused", { status: 422 });
      };
      for (let n = 0; n < MUSIC_TAKES_PER_DAY / 2; n++) {
        await world.music.make(world.work(`turn:r${n}`), SONG, never());
      }
      const again = world.restart();
      expect(await codeOf(again.make(world.work("turn:late"), ONE, never()))).toBe("limit_reached");
      world.clock += 86_400_000;
      expect(await codeOf(again.make(world.work("turn:next"), ONE, never()))).toBe("ok");
    });
  });

  it("holds the screen to two requests at once, even with no gates, and a repeated ask makes nothing", async () => {
    await inMusic(async (world) => {
      const gate = deferred();
      world.script.made = async (request, _signal, call) => {
        await gate.wait;
        return { bytes: (await import("../model/music-make.ts")).fakeMp3(4), costUsd: 0.38, seconds: request.seconds, songId: `s${call}` };
      };
      const one = screenFrame({ takes: 1 });
      const running = [world.music.makeFrame({} as WebSocket, one), world.music.makeFrame({} as WebSocket, screenFrame({ takes: 1 }))];
      await new Promise((resolve) => setTimeout(resolve, 20));
      const third = screenFrame({ takes: 1 });
      await world.music.makeFrame({} as WebSocket, third);
      expect(result(world, third.ask)).toMatchObject({ outcome: "refused", code: "limit_reached" });
      await world.music.makeFrame({} as WebSocket, one);
      expect(result(world, one.ask)).toMatchObject({ outcome: "done" });
      gate.release();
      await Promise.all(running);
      expect(world.requests).toHaveLength(2);
      expect(world.told.filter((frame) => frame.type === "music_job" && frame.state === "ready").length).toBe(2);
      expect(world.guards.length).toBeGreaterThanOrEqual(2);
      expect(SCREEN_WORK).toBe("screen:music");
    });
  });

  it("refuses a plan the provider would refuse from the screen too, answering invalid", async () => {
    await inMusic(async (world) => {
      const { prompt: _prompt, ...rest } = screenFrame({ lyrics: "la la", instrumental: true });
      const bad: MusicMakeFrame = rest;
      await world.music.makeFrame({} as WebSocket, bad);
      expect(result(world, bad.ask)).toMatchObject({ outcome: "refused", code: "invalid" });
      expect(world.guards).toEqual([]);
    });
  });
});

describe("a take that does not reach Files, or leaves no id", () => {
  it("fails the take and settles the job when the save rejects, so a wake books nothing as lost", async () => {
    await inMusic(async (world) => {
      world.script.saveThrows = true;
      expect(await codeOf(world.music.make(world.work("turn:a"), ONE, never()))).toBe("ok");
      expect(world.logs.some((line) => line.startsWith("music.unkept"))).toBe(true);
      const settled = world.told.findLast((frame) => frame.type === "music_job");
      expect(settled).toMatchObject({ state: "failed" });
      await world.music.wake();
      expect(world.booked).toEqual([]);
      expect(world.logs.some((line) => line.startsWith("music.lost"))).toBe(false);
    });
  });

  it("logs a song with no id from the service, content-free", async () => {
    await inMusic(async (world) => {
      world.script.made = async (request) => ({ bytes: fakeMp3(4), costUsd: 0.38, seconds: request.seconds, songId: undefined });
      await world.music.make(world.work("turn:a"), ONE, never());
      expect(world.logs).toContain('music.unforgotten {"reason":"no_id"}');
    });
  });
});

describe("a take cut off before its request left", () => {
  it("gives the day's take back: sixteen of them, then a real song", async () => {
    await inMusic(async (world) => {
      world.script.made = async (_request, signal) => {
        throw signal?.reason ?? new Error("cut off");
      };
      for (let n = 0; n < MUSIC_TAKES_PER_DAY; n++) {
        const stopped = new AbortController();
        stopped.abort(new Error("cancelled"));
        expect(await codeOf(world.music.make(world.work(`turn:c${n}`), ONE, stopped.signal))).not.toBe("limit_reached");
      }
      world.script.made = async (request) => ({ bytes: fakeMp3(4), costUsd: 0.38, seconds: request.seconds, songId: "later" });
      expect(await codeOf(world.music.make(world.work("turn:same"), SONG, never()))).toBe("ok");
    });
  });
});

describe("retention", () => {
  it("asks the service to delete its copy only after the file is saved, once for each kept take", async () => {
    await inMusic(async (world) => {
      await world.music.make(world.work("turn:a"), SONG, never());
      const last = (prefix: string) => world.order.findLastIndex((step) => step.startsWith(prefix));
      expect(world.forgot.sort()).toEqual(["song1", "song2"]);
      expect(world.order.indexOf("forget song1")).toBeGreaterThan(last("save") - 1);
      expect(world.order.findIndex((step) => step.startsWith("forget"))).toBeGreaterThan(world.order.indexOf("save"));
      expect(stored(world)).not.toContain("music-job");
    });
  });

  it("keeps a failed delete's id, asks again at every wake, never drops it, and logs from the third failure", async () => {
    await inMusic(async (world) => {
      world.script.forgets = ["again", "again", "again", "again", "again", "again", "gone"];
      await world.music.make(world.work("turn:a"), ONE, never());
      expect(world.forgot).toEqual(["song1"]);
      for (let wake = 0; wake < 5; wake++) {
        await world.music.wake();
      }
      expect(world.forgot).toHaveLength(6);
      expect(stored(world)).toContain("song1");
      expect(world.logs.filter((line) => line.startsWith("music.unforgotten")).length).toBeGreaterThanOrEqual(3);
      await world.music.wake();
      expect(world.forgot).toHaveLength(7);
      expect(stored(world)).not.toContain("music-job");
      await world.music.wake();
      expect(world.forgot).toHaveLength(7);
    });
  });

  it("asks at most ten ids at a wake, so a backlog cannot hold one up", async () => {
    await inMusic(async (world) => {
      world.script.forgets = ["again"];
      for (let n = 0; n < 6; n++) {
        await world.music.make(world.work(`turn:b${n}`), SONG, never());
      }
      const before = world.forgot.length;
      expect(before).toBe(12);
      await world.music.wake();
      expect(world.forgot.length - before).toBe(FORGETS_PER_WAKE);
    });
  });
});

describe("a read from a device that was away", () => {
  it("tells a song still being made ahead of the first page, so the device learns which jobs ended while it was gone", async () => {
    await inMusic(async (world) => {
      world.script.made = () => new Promise(() => undefined);
      void world.music.make(world.work("turn:a"), SONG, never());
      await new Promise((resolve) => setTimeout(resolve, 30));
      world.sent.length = 0;
      world.music.list({} as WebSocket, { type: "music_list", requestId: "l1" });
      expect(world.sent.map((frame) => frame.type)).toEqual(["music_job", "music_page"]);
      world.sent.length = 0;
      world.music.list({} as WebSocket, { type: "music_list", requestId: "l2", cursor: "x" } as never);
      expect(world.sent.some((frame) => frame.type === "music_job")).toBe(false);
    });
  });
});

describe("a restart", () => {
  it("books a request it finds making as lost at its price, tells every device and keeps nothing of the words", async () => {
    await inMusic(async (world) => {
      world.script.made = () => new Promise(() => undefined);
      void world.music.make(world.work("turn:a"), SONG, never());
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(stored(world)).toContain("music-job");
      expect(stored(world)).not.toContain("marmalade");
      await world.restart().wake();
      expect(world.booked).toEqual([{ usd: 2 * musicCost(150), calls: 2 }]);
      const failed = world.told.findLast((frame) => frame.type === "music_job" && frame.state === "failed");
      expect(failed?.type === "music_job" ? failed.takes.map((take) => take.code) : []).toEqual(["lost", "lost"]);
      expect(world.logs.some((line) => line.startsWith("music.lost"))).toBe(true);
    });
  });
});

describe("the same bytes under two file ids", () => {
  const addFrame = (world: MusicWorld, files: string[]) => world.music.add({} as WebSocket, { type: "music_add", opId: ask(), files });
  const tracksOf = async (world: MusicWorld) => (await world.music.commandsFor(world.work("turn:dedupe")).list({ limit: 50 })).map((each) => each.id);

  it("adds one track, tells the kept one again and answers done, at the app's door", async () => {
    await inMusic(async (world) => {
      const first = await keepCopy(world, "Drive New.mp3");
      const copy = await keepCopy(world, "Drive New copy.mp3");
      expect(copy).not.toBe(first);
      await addFrame(world, [first]);
      world.told.length = 0;
      await addFrame(world, [copy]);
      expect(result(world)?.type === "music_result" && (result(world) as { outcome?: string }).outcome).toBe("done");
      expect(await tracksOf(world)).toEqual([first]);
      expect(world.told.some((frame) => frame.type === "music_track" && frame.track.id === first)).toBe(true);
    });
  });

  it("adds one track when both arrive in one add", async () => {
    await inMusic(async (world) => {
      const first = await keepCopy(world, "A.mp3");
      const copy = await keepCopy(world, "B.mp3");
      await addFrame(world, [first, copy]);
      expect(await tracksOf(world)).toHaveLength(1);
    });
  });

  it("adds one track at the commands' door too", async () => {
    await inMusic(async (world) => {
      const music = world.music.commandsFor(world.work("turn:dedupe"));
      const first = await keepCopy(world, "C.mp3");
      const copy = await keepCopy(world, "D.mp3");
      await music.add([first]);
      expect(await music.add([copy])).toEqual({ added: 0, notAudio: 0 });
      expect(await tracksOf(world)).toEqual([first]);
    });
  });
});
