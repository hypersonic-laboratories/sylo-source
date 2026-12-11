// The app's one live holder of "What Sylo keeps" and its link to the session's chat (./live-link), as the session links it
// (session/owner.ts: `useEffect(() => (chat ? linkKeeping(chat) : undefined), [chat])`). One account's setting must never
// show under another's session: linking another chat lets go of the first one's, and the unlink a session's effect returns lets go
// of its own chat alone, however late it runs.
import type { KeepingSetting } from "@sylo/protocol/client/keeping";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { PretendSylo } from "../noted/pretend";

// the one thing the link needs of the platform: ids for the changes it sends
vi.mock("@/core/platform/random", () => {
  let ids = 0;
  return { newId: () => `id-${++ids}` };
});

const { liveKeeping, linkKeeping } = await import("./live-link");

const HERS: KeepingSetting = { remember: false, say: false, leaveOut: ["my ex", "salary"] };
const HIS: KeepingSetting = { remember: true, say: true, leaveOut: ["health"] };

async function session(keeping: KeepingSetting) {
  const sylo = new PretendSylo({ now: () => Date.now(), keeping });
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  sylo.latest?.open();
  return { sylo, chat };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
});

afterEach(() => {
  liveKeeping.unlink();
  vi.useRealTimers();
});

test("the session's link shows that session's setting, and its unlink lets go of every word of it", async () => {
  const hers = await session(HERS);
  const unlink = linkKeeping(hers.chat);
  expect(liveKeeping.getState()).toMatchObject({ status: "ready", shown: { setting: HERS } });
  expect(liveKeeping.says).toBe(false);
  unlink();
  expect(liveKeeping.getState()).toEqual({ status: "loading" });
  expect(liveKeeping.says).toBe(true);
  expect(JSON.stringify(liveKeeping.getState())).not.toMatch(/my ex|salary/);
});

test("another account's session takes the place of the first, and the first one's late unlink lets go of nothing of the second's", async () => {
  const hers = await session(HERS);
  const his = await session(HIS);
  const unlinkHers = linkKeeping(hers.chat);
  const drawn = liveKeeping.getState().shown;
  // the next session is linked before the first one's effect has cleaned up
  const unlinkHis = linkKeeping(his.chat);
  expect(liveKeeping.getState()).toMatchObject({ status: "ready", shown: { setting: HIS } });
  expect(JSON.stringify(liveKeeping.getState())).not.toMatch(/my ex|salary/);
  // a press drawn under her session changes nothing of his, and sends nothing on either connection
  if (drawn !== undefined) liveKeeping.does.change(drawn, { kind: "allow", topic: "salary" });
  expect([...hers.sylo.askedKeeping, ...his.sylo.askedKeeping]).toEqual([]);
  unlinkHers();
  expect(liveKeeping.getState()).toMatchObject({ status: "ready", shown: { setting: HIS } });
  // a change of his goes to his Sylo alone
  const shown = liveKeeping.getState().shown;
  if (shown !== undefined) liveKeeping.does.change(shown, { kind: "say", on: false });
  expect(his.sylo.askedKeeping).toHaveLength(1);
  expect(hers.sylo.askedKeeping).toEqual([]);
  unlinkHis();
  expect(liveKeeping.getState()).toEqual({ status: "loading" });
});
