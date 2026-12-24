import type { MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";

import { song } from "@/audio/test-kit";
import type { MusicTrack as PlayerTrack } from "@/audio/types";
import type { State } from "./data/store";
import { onSongsGone } from "./left";

const tracks = (...ids: string[]): State["tracks"] => Object.fromEntries(ids.map((id) => [id, { id } as MusicTrack]));

function rig(queue: readonly PlayerTrack[]) {
  let hear: (state: State) => void = () => {};
  const gone: string[][] = [];
  onSongsGone(
    {
      subscribe: (listener) => {
        hear = listener;
        return () => {};
      },
    },
    (isGone) => gone.push(queue.filter(isGone).map((track) => track.id)),
  );
  return { gone, say: (status: State["status"], held: State["tracks"]) => hear({ status, tracks: held } as State) };
}

describe("the songs that left the library", () => {
  it("are told to the player once the library is read to its end, also those that went while the device was away", () => {
    const r = rig([song(1), song(2), song(3)]);
    r.say("loading", tracks("t1"));
    expect(r.gone).toEqual([]);
    r.say("ready", tracks("t1", "t2", "t3"));
    expect(r.gone.at(-1)).toEqual([]);
    // moved into Locked: the desk's `music_gone`
    r.say("ready", tracks("t1", "t3"));
    expect(r.gone.at(-1)).toEqual(["t2"]);
    // away and back: read again a page at a time
    const before = r.gone.length;
    r.say("loading", tracks("t1"));
    expect(r.gone).toHaveLength(before);
    r.say("ready", tracks("t1"));
    expect(r.gone.at(-1)).toEqual(["t2", "t3"]);
  });

  it("are of Music, or a file of the library played from elsewhere; a clip of a chat and a file that was never a song stay", () => {
    const origin = { app: "drive", href: "/drive" } as const;
    const r = rig([
      song(1, { origin, source: { kind: "file", id: "t1" } }),
      song(2, { origin, source: { kind: "file", id: "t2" } }),
      song(3, { origin: { app: "chat", href: "/" }, source: { kind: "attachment", id: "t3" } }),
    ]);
    r.say("ready", tracks("t1"));
    expect(r.gone.at(-1)).toEqual([]);
    r.say("ready", tracks());
    expect(r.gone.at(-1)).toEqual(["t1"]);
  });
});
