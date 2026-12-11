// A message sent with a picture draws the picture in the bubble at the press of Send, from the copy the composer held (never the computer's), and the landed row keeps
// that copy until it has its own: the swap asks for nothing and draws the same picture.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepSent, resetDesk } from "@/features/chat/attachments/desk";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { blockKeyOf } from "./outbox";
import type { Row } from "./rows";
import { keepCopies, withCopies } from "./sentCopies";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport } from "./transport";
import { type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const PICTURE = { id: "att-1", kind: "image" as const, name: "cat.png", mime: "image/png", size: 1234 };
const LOCAL = "blob:local-cat";
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;

function Screen({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport });
  return null;
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  root.flush();
};

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  resetDesk();
  keepSent([{ ref: PICTURE, preview: LOCAL }]);
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 2 }, (_, i) => blockN(i)) });
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("a send with a picture", () => {
  it("shows the picture in the pending bubble at once, from the local copy", async () => {
    // the computer never answers: the row is the pending one the whole time
    const never = () => new Promise<never>(() => undefined);
    root.render(createElement(Screen, { transport: createTransport(mac.link, never) }));
    await settle();
    void last?.send("look", ["att-1"]);
    await settle();
    const row = last?.rows.find((r) => r.kind === "user" && r.pending) as Extract<Row, { kind: "user" }> | undefined;
    expect(row?.atts).toEqual([{ name: "cat.png", contentType: "image/png", bytes: 1234, uri: LOCAL }]);
  });

  it("the landed row borrows the local copy until it has its own, only when the count matches", () => {
    keepCopies("req-1", [{ name: "cat.png", uri: LOCAL }]);
    const landed: Row = { kind: "user", id: "b1", text: "look", key: blockKeyOf("req-1"), atts: [{ name: "Image", ref: { id: "m.1.0.image" } }] };
    const other: Row = {
      kind: "user",
      id: "b2",
      text: "x",
      key: blockKeyOf("req-1"),
      atts: [
        { name: "a", ref: { id: "1" } },
        { name: "b", ref: { id: "2" } },
      ],
    };
    const [a, b] = withCopies([landed, other]) as Extract<Row, { kind: "user" }>[];
    expect(a?.atts?.[0]).toEqual({ name: "Image", ref: { id: "m.1.0.image" }, uri: LOCAL });
    expect(b?.atts).toBe(other.atts);
  });
});
