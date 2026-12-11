// A browser task's page still as this terminal's dev device opens it, in the crypto core: sealed under the account's `conversation` keys and the
// still's own context, it opens into the page's host and its JPEG, and nothing else opens: another task's or moment's context, another account's
// keys, or a picture that isn't a JPEG of the size its frame says.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { MAX_STILL_WIDTH, packStill, stillContext } from "@sylo/protocol/client/thumbs";
import { describe, expect, it } from "vitest";
import { SigningDevice } from "./device.ts";
import { DevStillOpener, type StillEvent } from "./stills.ts";

const AT = Date.UTC(2026, 9, 29, 12, 0, 0);
const TAKEN = AT + 60_000;

/** The smallest JPEG `isJpegOfSize` takes: its start, one frame header naming its size, and its end. */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
}

/** A dev device whose account starts with it, in a core instance of its own. */
async function device(): Promise<SigningDevice> {
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "local" });
  const dev = crypto.createDevDevice();
  const genesis = dev.genesis({ at: AT, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: AT })) });
  if (!genesis.ok) {
    throw new Error(genesis.code);
  }
  const opened = crypto.openChain({ heads: [genesis.head], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return new SigningDevice({ crypto, device: dev, chain: opened.chain, now: () => TAKEN });
}

/** A page still of `picture` on `host`, sealed as your Sylo seals one: under the account's `conversation` keys and the still's context. */
function still(
  signing: SigningDevice,
  picture: Uint8Array,
  frame: { readonly runId: string; readonly at: number; readonly w: number; readonly h: number },
): StillEvent {
  const packed = packStill("www.example.com", picture);
  if (packed === undefined) {
    throw new Error("the still doesn't pack");
  }
  const sealed = signing.device.seal({ chain: signing.chain, scope: "conversation", ctx: stillContext(frame.runId, frame.at), plaintext: packed, now: TAKEN });
  if (!sealed.ok) {
    throw new Error(sealed.code);
  }
  return { kind: "still", ...frame, sealed: sealed.envelope };
}

describe("a page still", () => {
  it("opens with the dev device's conversation keys into the page's host and its JPEG", async () => {
    const signing = await device();
    const picture = jpeg(768, 1200);
    const opened = new DevStillOpener(signing).open(still(signing, picture, { runId: "task-1", at: TAKEN, w: 768, h: 1200 }));
    expect(opened).toEqual({ host: "www.example.com", jpeg: picture });
  });

  it("opens nothing under another task's or another moment's context, or with another account's keys", async () => {
    const signing = await device();
    const sealed = still(signing, jpeg(768, 1200), { runId: "task-1", at: TAKEN, w: 768, h: 1200 });
    const opener = new DevStillOpener(signing);
    expect(opener.open({ ...sealed, runId: "task-2" })).toBeUndefined();
    expect(opener.open({ ...sealed, at: TAKEN + 1 })).toBeUndefined();
    expect(new DevStillOpener(await device()).open(sealed)).toBeUndefined();
  });

  it("opens nothing that isn't a JPEG of the size its frame says, nor a frame past a still's limits", async () => {
    const signing = await device();
    const opener = new DevStillOpener(signing);
    expect(opener.open(still(signing, jpeg(768, 1200), { runId: "task-1", at: TAKEN, w: 700, h: 1200 }))).toBeUndefined();
    expect(
      opener.open(still(signing, new TextEncoder().encode("<html>not a picture</html>"), { runId: "task-1", at: TAKEN, w: 768, h: 1200 })),
    ).toBeUndefined();
    const wide = MAX_STILL_WIDTH + 1;
    expect(opener.open(still(signing, jpeg(wide, 100), { runId: "task-1", at: TAKEN, w: wide, h: 100 }))).toBeUndefined();
  });
});
