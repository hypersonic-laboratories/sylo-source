// A picture a Code session asks for whole (remote_blob) reaches the phone's Code app when the Sylo runs on the person's computer: the bytes come down the home
// channel as binary, not only the JSON around them. A bar stuck at 0% is this test failing.
import { encodeDataPart } from "@sylo/protocol/data-plane";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { chat, stopChats } from "@/core/home/test-chat";
import { FakeRelay, HomeWorld } from "@/core/home/test-home";
import { createTransport } from "./transport";
import type { DataFrame } from "./wire";

afterEach(stopChats);

describe("a whole file on the data plane, over a home channel", () => {
  it("resolves a picture the Code app asks for whole (remote_blob) with the bytes of the computer's file, not a bar stuck at 0%", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    const opens: { chan: number }[] = [];
    const transport = createTransport(
      {
        send: (frame) => {
          if (frame.type === "data_open" && frame.kind === "remote_blob") {
            opens.push(frame as { chan: number });
          }
          return true;
        },
        onFrame: (listener) => opened.connection.onDataFrame((frame) => listener(frame as DataFrame)),
        onBinary: (listener) => opened.connection.onDataPart(listener),
        takesStream: () => true,
        hostIds: () => ["host-1"],
      },
      async () => ({ state: "written" }),
    );
    const seen: string[] = [];
    const asked = transport.blob({ hostId: "host-1", session: "s0" }, { id: "path:~/a/pic.png" }, (read, total) => seen.push(`${read}/${total}`));
    await vi.waitFor(() => expect(opens.length).toBe(1));
    const chan = opens[0]?.chan ?? 0;
    const picture = Uint8Array.from({ length: 200_000 }, (_, at) => at % 241);
    relay.sayText(JSON.stringify({ v: 1, type: "data_ok", chan, bytes: picture.length, mediaType: "image/png" }));
    relay.sayBinary(encodeDataPart({ chan, part: 1, last: false, bytes: picture.subarray(0, 100_000) }));
    relay.sayBinary(encodeDataPart({ chan, part: 2, last: true, bytes: picture.subarray(100_000) }));
    const got = await asked;
    expect(got.ok && Array.from(got.bytes)).toEqual(Array.from(picture));
    expect(seen.at(-1)).toBe("200000/200000");
    transport.dispose();
  });
});
