import { describe, expect, test } from "vitest";

import type { ClipPlayer, MakePlayer, PlayerEvents } from "../voice/player";
import { CallPlayer } from "./player";

/** A platform player that records what it was told, and lets a test say what it hears. */
function fakeMake() {
  const told: string[] = [];
  let events: PlayerEvents | undefined;
  let made = 0;
  const make: MakePlayer = (clip, heard) => {
    made += 1;
    events = heard;
    told.push(`make ${clip.format} ${clip.bytes.length}`);
    const player: ClipPlayer = {
      play: () => told.push("play"),
      pause: () => told.push("pause"),
      seek: (ms) => told.push(`seek ${ms}`),
      setRate: () => undefined,
      dispose: () => told.push("dispose"),
    };
    return player;
  };
  return { make, told, events: () => events as PlayerEvents, made: () => made };
}

describe("the call player", () => {
  test("plays, pauses, follows the platform's clock, and plays again from the start once it ended", () => {
    const fake = fakeMake();
    let paused = 0;
    const player = new CallPlayer({ make: fake.make, pauseOthers: () => (paused += 1) });
    player.load(new Uint8Array(100), 10_000);
    expect(player.getView()).toEqual({ phase: "idle", positionMs: 0, durationMs: 10_000 });
    player.toggle();
    expect(fake.told).toEqual(["make wav 100", "play"]);
    expect(paused).toBe(1);
    fake.events().onProgress(4200);
    expect(player.getView()).toMatchObject({ phase: "playing", positionMs: 4200 });
    player.toggle();
    expect(player.getView().phase).toBe("paused");
    player.toggle();
    fake.events().onEnded();
    expect(player.getView()).toMatchObject({ phase: "idle", positionMs: 10_000 });
    player.toggle();
    expect(fake.told.slice(-2)).toEqual(["seek 0", "play"]);
    expect(fake.made()).toBe(1);
  });

  test("seeks within the recording, before it has played too", () => {
    const fake = fakeMake();
    const player = new CallPlayer({ make: fake.make });
    player.load(new Uint8Array(10), 8000);
    player.seek(12_000);
    expect(player.getView().positionMs).toBe(8000);
    player.seek(-5);
    expect(player.getView().positionMs).toBe(0);
    expect(fake.told).toEqual(["make wav 10", "seek 8000", "seek 0"]);
  });

  test("a new recording lets the old one go, and what the old player says after is dropped", () => {
    const fake = fakeMake();
    const player = new CallPlayer({ make: fake.make });
    player.load(new Uint8Array(10), 8000);
    player.toggle();
    const old = fake.events();
    player.load(new Uint8Array(20), 5000);
    expect(fake.told).toContain("dispose");
    old.onProgress(3000);
    old.onError();
    expect(player.getView()).toEqual({ phase: "idle", positionMs: 0, durationMs: 5000 });
  });

  test("a player that fails says so, and the next press makes another", () => {
    const fake = fakeMake();
    const player = new CallPlayer({ make: fake.make });
    player.load(new Uint8Array(10), 8000);
    player.toggle();
    fake.events().onError();
    expect(player.getView().phase).toBe("error");
    player.toggle();
    expect(fake.made()).toBe(2);
    player.dispose();
    expect(player.getView()).toEqual({ phase: "idle", positionMs: 0, durationMs: 0 });
  });
});
