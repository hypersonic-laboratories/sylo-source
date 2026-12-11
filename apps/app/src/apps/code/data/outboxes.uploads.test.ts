/** A message whose picture is not up never goes as words alone, and never sits at "Sending" with nothing behind it. */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepSent } from "@/features/chat/attachments/desk";
import type { Chip, Uploading } from "@/features/chat/attachments/staging";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { resetOutboxes } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type Transport } from "./transport";
import { releaseUploads } from "./uploads";
import { sendTo, type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const ID = "h1.s1";
const TARGET = { hostId: "h1", session: "s1" };
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;
let sent: { text: string; attached?: readonly string[] | undefined }[];

function Screen({ t }: { t: Transport }) {
  last = useThread(KEY, { transport: t });
  return null;
}
const transport = (): Transport =>
  createTransport(mac.link, async (_k, a) => {
    sent.push({ text: a.text, attached: a.attached });
    return { state: "written" };
  });
const chip = (): Chip => ({
  id: "c0",
  attach: "p0",
  name: "shot.png",
  mime: "image/png",
  size: 10,
  kind: "image",
  source: undefined,
  preview: "blob:shot",
  phase: "uploading",
  percent: 0,
});
/** One bundle by hand: `end` settles it with the given result, and its retry is another bundle of the same kind. */
function bundle(): { up: Uploading; end(refs: number, failed: number): void; retries: ReturnType<typeof bundle>[] } {
  let finish: (r: never) => void = () => undefined;
  const settled = new Promise<never>((done) => {
    finish = done as never;
  });
  const retries: ReturnType<typeof bundle>[] = [];
  const up: Uploading = {
    chips: [chip()],
    refs: () => [],
    onUp: () => () => undefined,
    settled: settled as never,
    release: () => {},
    retryFailed: () => {
      const next = bundle();
      retries.push(next);
      return next.up;
    },
  };
  return {
    up,
    retries,
    end(refs, failed) {
      keepSent([{ ref: { id: "p0", name: "shot.png", mime: "image/png", size: 10, kind: "image" }, preview: "blob:shot" }]);
      finish({ refs: refs > 0 ? [{ id: "p0", name: "shot.png", mime: "image/png", size: 10, kind: "image" }] : [], failed } as never);
    },
  };
}

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  resetOutboxes();
  root = hookRoot();
  mac = createFakeMac({ blocks: [blockN(0), blockN(1)] });
  sent = [];
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("pictures on a message on its way", () => {
  it("an uploading entry whose bundle is gone is refused with its words", async () => {
    root.render(createElement(Screen, { t: transport() }));
    await later(5);
    const b = bundle();
    const key = sendTo(ID, TARGET, "look", undefined, b.up);
    await later(5);
    releaseUploads(key);
    // any later write of the box makes the watcher look again
    sendTo(ID, TARGET, "next");
    await later(30);
    const row = last?.rows.find((r) => r.kind === "user" && r.pending && r.text === "look");
    expect(row).toMatchObject({ failed: true });
    expect(sent.map((s) => s.text)).not.toContain("look");
  });

  it("a failed picture never lets the words go alone", async () => {
    root.render(createElement(Screen, { t: transport() }));
    await later(5);
    const b = bundle();
    const key = sendTo(ID, TARGET, "look", undefined, b.up);
    b.end(0, 1);
    await later(30);
    expect(sent).toEqual([]);
    last?.retry(key);
    await later(10);
    expect(sent).toEqual([]);
    b.retries[0]?.end(1, 0);
    await later(40);
    expect(sent).toEqual([{ text: "look", attached: ["p0"] }]);
  });
});
