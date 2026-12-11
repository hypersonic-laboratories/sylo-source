// Capabilities on the server (client protocol, rule 10), in workerd: a hello that names them is answered with the ones the server knows, a hello that names
// none is answered as it always was, and a connection keeps what it settled in its attachment, across hibernation, within the 2 KiB an attachment may hold.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CAP_NAMES, CAPS_MINOR, MAX_HELLO_CAPS } from "@sylo/protocol/client/caps";
import { MAX_CHANNEL } from "@sylo/protocol/data-plane";
import { describe, expect, it } from "vitest";
import { type KeptChannel, MAX_KEPT_CHANNELS } from "./remote-stream.ts";
import {
  acceptedAtOf,
  addSigner,
  channelsOf,
  dropHelloClient,
  helloClientOf,
  setAccepted,
  setActsFirst,
  setAwaitingSync,
  setCaps,
  setChallenged,
  setChannels,
  setChatsLive,
  setCountry,
  setHelloClient,
  setHelloZone,
  setHidden,
  setHomeBack,
  setMachine,
  setPhase,
  setScheme,
  setStore,
  setThumbs,
  speechOf,
} from "./sockets.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

/** A socket that keeps its attachment as a hibernating one does: serialized out and read back as a copy. */
function hibernating(): { readonly socket: WebSocket; readonly stored: () => unknown } {
  let kept: unknown;
  const socket = {
    serializeAttachment(value: unknown) {
      kept = JSON.parse(JSON.stringify(value));
    },
    deserializeAttachment: () => (kept === undefined ? null : JSON.parse(JSON.stringify(kept))),
  } as unknown as WebSocket;
  return { socket, stored: () => kept };
}

/**
 * A socket that refuses an attachment past 2 KiB, read as its JSON, as `setChannels` expects the runtime to: workerd here takes one of 2100 bytes, so a
 * test of what fits needs one that holds to the limit.
 */
function limited(): { readonly socket: WebSocket; readonly stored: () => unknown } {
  let kept: unknown;
  const socket = {
    serializeAttachment(value: unknown) {
      if (bytesOf(value) > 2048) {
        throw new Error("the attachment is over 2048 bytes");
      }
      kept = JSON.parse(JSON.stringify(value));
    },
    deserializeAttachment: () => (kept === undefined ? null : JSON.parse(JSON.stringify(kept))),
  } as unknown as WebSocket;
  return { socket, stored: () => kept };
}

function bytesOf(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

describe("a hello with caps", () => {
  it("is answered with the names the server knows, sorted, and the others ignored", async () => {
    const device = await connect("caps known");
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["tapped", "no_such_cap"] });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR, caps: ["tapped"] }]);
  });

  it("never tells the person's own device guest_view, which only a guest's login is told", async () => {
    const device = await connect("caps own device");
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["guest_view", "tapped"] });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR, caps: ["tapped"] }]);
  });

  it("is answered with an empty list when the server knew none of them", async () => {
    const device = await connect("caps unknown");
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["no_such_cap"] });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR, caps: [] }]);
  });

  it("is answered as it always was when it carries no caps", async () => {
    const device = await connect("caps none");
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is ignored on a connection below CAPS_MINOR, whose welcome has no member for it", async () => {
    const device = await connect("caps old minor");
    device.send({ type: "hello", minor: CAPS_MINOR - 1, afterSeq: 0, caps: ["tapped"] });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR - 1, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is refused when malformed, as a frame the connection cannot read", async () => {
    const device = await connect("caps bad");
    device.sendText(JSON.stringify({ v: 1, type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["Tapped"] }));
    const [refusal] = await device.take(1);
    expect(refusal).toMatchObject({ type: "error", code: "invalid_frame" });
  });
});

describe("drive-mine.production-off: the person's own folders and uploads", () => {
  const asked = ["drive_folders", "drive_locked", "tapped"];

  it("are said in the welcome on a deployment that serves them", async () => {
    const device = await connect("caps drive local");
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: asked });
    expect(await device.take(1)).toEqual([
      {
        type: "welcome",
        minor: CAPS_MINOR,
        latestSeq: 0,
        serverMinor: SERVER_MINOR,
        caps: ["drive_folders", "drive_locked", "tapped"],
      },
    ]);
  });

  it("are not said in production, so their frames stay unknown there", async () => {
    const name = "caps drive production";
    const device = await connect(name);
    const was = await runInDurableObject(syloStub(env, name), async (instance) => {
      const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
      const before = mutable.env.SYLO_ENV;
      mutable.env = { ...mutable.env, SYLO_ENV: "production" };
      return before;
    });
    try {
      device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: asked });
      expect(await device.take(1)).toEqual([{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR, caps: ["tapped"] }]);
    } finally {
      await runInDurableObject(syloStub(env, name), async (instance) => {
        const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
        mutable.env = { ...mutable.env, ...(was === undefined ? {} : { SYLO_ENV: was }) };
      });
    }
  });
});

describe("a connection's attachment", () => {
  it("round-trips the capabilities a hello settled, across a re-read, and reads none where the hello carried none", () => {
    const { socket, stored } = hibernating();
    setAccepted(socket, "client", SERVER_MINOR);
    expect(speechOf(socket)).toEqual({ minor: SERVER_MINOR, caps: new Set() });
    setCaps(socket, ["activity", "tapped"]);
    setPhase(socket, "open", CAPS_MINOR);
    expect(stored()).toMatchObject({ caps: [CAP_NAMES.indexOf("activity"), CAP_NAMES.indexOf("tapped")] });
    expect(speechOf(socket)).toEqual({ minor: CAPS_MINOR, caps: new Set(["activity", "tapped"]) });
    setCaps(socket, []);
    expect(speechOf(socket).caps).toEqual(new Set());
    expect(stored()).toHaveProperty("caps", []);
    setCaps(socket, undefined);
    expect(stored()).not.toHaveProperty("caps");
  });

  it("drops an index its version no longer names, and one that is not an index", () => {
    const { socket } = hibernating();
    socket.serializeAttachment({ phase: "open", role: "client", minor: CAPS_MINOR, caps: [0, 0, CAP_NAMES.length, -1, 1.5, "x", 2] });
    expect(speechOf(socket).caps).toEqual(new Set([CAP_NAMES[0], CAP_NAMES[2]]));
  });

  it("stays under 2 KiB with the most capabilities a hello may name and everything else a connection keeps", () => {
    const { socket, stored } = hibernating();
    setAccepted(socket, "companion", SERVER_MINOR, { grant: "G".repeat(43), kind: "browser", desktop: "macos", agent: { browser: "Chrome", system: "macOS" } });
    setChallenged(socket, { minor: CAPS_MINOR, challenge: "C".repeat(43), afterSeq: Number.MAX_SAFE_INTEGER, zone: "Z".repeat(64), locale: "L".repeat(35) });
    for (const signer of ["a", "b", "c", "d", "e"]) {
      addSigner(socket, signer.repeat(22));
    }
    setThumbs(socket, true);
    setHidden(socket, Number.MAX_SAFE_INTEGER);
    setStore(socket);
    setActsFirst(socket);
    setHomeBack(socket);
    setMachine(socket, "M".repeat(12));
    setScheme(socket, `sylo-${"s".repeat(24)}`);
    setChatsLive(socket);
    expect(MAX_HELLO_CAPS).toBe(160);
    // The 160 with the longest places in the list: the last ones.
    setCaps(socket, CAP_NAMES.slice(-MAX_HELLO_CAPS));
    const size = new TextEncoder().encode(JSON.stringify(stored())).length;
    expect(size, "the attachment's bytes").toBeLessThan(2048);
    expect(speechOf(socket).caps.size).toBe(MAX_HELLO_CAPS);
  });

  it("keeps as many of the longest data-plane channels with when a client's connection was accepted and its hello's client as without them", () => {
    const longest = (at: number): KeptChannel => ({
      chan: MAX_CHANNEL - at,
      kind: "session",
      hostId: "H".repeat(64),
      session: "0123abcd-0123-4567-89ab-0123456789ab",
      task: "T".repeat(64),
      hostChan: MAX_CHANNEL,
      waiting: true,
      have: { epoch: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER },
    });
    const measured = (members: "none" | "unproven" | "proven") => {
      const { socket, stored } = limited();
      setAccepted(socket, "client", SERVER_MINOR, { kind: "computer", desktop: "windows", agent: { browser: "Firefox", system: "ChromeOS" } });
      setCountry(socket, "ZZ");
      setHelloZone(socket, "Z".repeat(64));
      setHelloClient(socket, "terminal");
      setAwaitingSync(socket, Number.MAX_SAFE_INTEGER, CAPS_MINOR);
      for (const signer of ["a", "b", "c", "d", "e"]) {
        addSigner(socket, signer.repeat(22), "K".repeat(43));
      }
      setThumbs(socket, true);
      setHidden(socket, Number.MAX_SAFE_INTEGER);
      setStore(socket);
      setActsFirst(socket);
      setHomeBack(socket);
      setMachine(socket, "M".repeat(12));
      setScheme(socket, `sylo-${"s".repeat(24)}`);
      setChatsLive(socket);
      setCaps(socket, CAP_NAMES.slice(-MAX_HELLO_CAPS));
      if (members === "proven") {
        dropHelloClient(socket);
      } else if (members === "none") {
        const { acceptedAt: _, helloClient: __, ...before } = stored() as Record<string, unknown>;
        socket.serializeAttachment(before);
      }
      const bytes = bytesOf(stored());
      let kept = 0;
      while (
        kept < MAX_KEPT_CHANNELS &&
        setChannels(
          socket,
          Array.from({ length: kept + 1 }, (_, at) => longest(at)),
        )
      ) {
        kept += 1;
      }
      return { bytes, kept, withChannels: bytesOf(stored()), channels: channelsOf(socket).length, at: acceptedAtOf(socket), client: helloClientOf(socket) };
    };
    const [none, unproven, proven] = [measured("none"), measured("unproven"), measured("proven")];
    // biome-ignore lint/suspicious/noConsole: the bytes and the room left are the measurement, read off the run's output.
    console.log(
      `a client's attachment at its longest, in bytes of JSON of 2048: ${none.bytes} before the watch, ${unproven.bytes} unproven, ${proven.bytes} proven`,
    );
    const fits = [none, unproven, proven].map((each) => `${each.kept} channels in ${each.withChannels}`).join(", ");
    // biome-ignore lint/suspicious/noConsole: as above.
    console.log(`with the longest channels that fit, before the watch, unproven and proven: ${fits}`);
    expect(unproven.bytes, "the attachment's bytes before any channel").toBeLessThan(2048);
    expect([unproven.kept, proven.kept, unproven.channels]).toEqual([none.kept, none.kept, none.kept]);
    expect(unproven.withChannels, "the attachment's bytes with its channels").toBeLessThanOrEqual(2048);
    // The longest eight never fit beside everything else, with the watch's members or without: the next is refused, and the data plane says `busy`.
    expect(none.kept).toBeLessThan(MAX_KEPT_CHANNELS);
    expect([unproven.at !== undefined, unproven.client, proven.at !== undefined, proven.client]).toEqual([true, "terminal", true, undefined]);
  });
});
