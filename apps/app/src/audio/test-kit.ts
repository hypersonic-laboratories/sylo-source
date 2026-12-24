import { sha256 } from "@/core/platform/sha256";
import type { MusicTrack, TrackSource } from "./types";
import type { HeldStore } from "./window";

export const MIB = 1024 * 1024;

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A song whose bytes are `size` copies of its number, and a record that names them truthfully. */
export function song(n: number, over: Partial<MusicTrack> = {}): MusicTrack & { readonly bytes: Uint8Array } {
  const size = over.sizeBytes ?? 1000;
  const bytes = new Uint8Array(size).fill(n % 256);
  return {
    id: `t${n}`,
    title: `Song ${n}`,
    artist: `Artist ${n}`,
    albumTitle: `Album ${n}`,
    artworkUrl: `https://example.com/art/${n}.jpg`,
    durationMs: 180_000,
    sizeBytes: size,
    sha256: hex(sha256(bytes)),
    bytes,
    ...over,
  };
}

/** A source that answers from the songs it was given, one fetch at a time, and records what was asked. */
export function fakeSource(
  songs: readonly (MusicTrack & { readonly bytes: Uint8Array })[],
): TrackSource & { readonly asked: string[]; concurrent: number; peak: number; gate?: Promise<void> } {
  const source = {
    asked: [] as string[],
    concurrent: 0,
    peak: 0,
    gate: undefined as Promise<void> | undefined,
    async fetch(track: MusicTrack): Promise<Uint8Array> {
      source.asked.push(track.id);
      source.concurrent += 1;
      source.peak = Math.max(source.peak, source.concurrent);
      try {
        if (source.gate !== undefined) {
          await source.gate;
        }
        const found = songs.find((each) => each.id === track.id);
        if (!found) {
          throw new Error("not_found");
        }
        return found.bytes;
      } finally {
        source.concurrent -= 1;
      }
    },
  };
  return source;
}

/** A held store in memory: `files` is what is on the device now. */
export function fakeStore(): HeldStore & { readonly files: Map<string, string> } {
  let n = 0;
  const files = new Map<string, string>();
  return {
    files,
    put: (track) => {
      n += 1;
      const address = `file:///cache/music/${n}-${track.id}.mp3`;
      files.set(address, track.id);
      return address;
    },
    remove: (address) => {
      files.delete(address);
    },
    removeAll: () => files.clear(),
  };
}

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

/** A backend that records what it was told and lets a test play the platform's part: statuses in, the calls out. */
export function fakeBackend(): import("./engine-core").AudioBackend & {
  readonly calls: string[];
  status(status: import("./engine-core").BackendStatus): void;
} {
  let listener: ((status: import("./engine-core").BackendStatus) => void) | undefined;
  const calls: string[] = [];
  return {
    calls,
    status: (status) => listener?.(status),
    applyMode: () => calls.push("mode"),
    activateLockScreen: (meta) => calls.push(`activate:${meta.title}`),
    replace: () => calls.push("replace"),
    updateLockScreenMetadata: (meta) => calls.push(`meta:${meta.title}`),
    cover: () => undefined,
    picture: (uri) => uri,
    play: () => calls.push("play"),
    pause: () => calls.push("pause"),
    seek: (ms) => calls.push(`seek:${ms}`),
    unload: () => calls.push("unload"),
    onStatus: (next) => {
      listener = next;
      return () => {};
    },
    onRemote: () => () => {},
    release: () => calls.push("release"),
  };
}

export const quietPresence: import("./engine-core").EnginePresence = {
  keep: () => () => {},
  subscribe: () => () => {},
  isHidden: () => false,
  isAway: () => false,
};
