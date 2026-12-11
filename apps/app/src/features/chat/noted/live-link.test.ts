// The app's one holder of Chat's receipts (./live-link) reads whether "Remembered" shows from the app's one live holder of the
// person's setting, the one the session links to its chat, and from nowhere on the device. Held here with both real holders: the
// receipts' holder is the module's own, made as the app makes it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { PretendSylo } from "../../mepedia/noted/pretend";

vi.mock("@/core/platform/random", () => {
  let ids = 0;
  return { newId: () => `id-${++ids}` };
});
// the app's own link modules, by the names the module under test imports them by
vi.mock("@/features/mepedia/keeping/live-link", () => import("../../mepedia/keeping/live-link"));
vi.mock("@/features/mepedia/noted/live-link", async () => {
  // the notes' holder as the app makes it, but for handing a file over, which needs a device
  const { LiveNoted } = await import("../../mepedia/noted/live");
  let ids = 0;
  return { liveNoted: new LiveNoted({ newId: () => `put-${++ids}`, handOver: async () => "shared" as const }) };
});

const { liveReceipts } = await import("./live-link");
const { liveKeeping, linkKeeping } = await import("../../mepedia/keeping/live-link");

async function session(say: boolean) {
  const sylo = new PretendSylo({ now: () => Date.now(), keeping: { say } });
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

test("the app's receipts go by the app's one live setting: off there is off here, as it changes, and on again once the session ends", async () => {
  // no session: nothing read, so nothing is hidden
  expect(liveReceipts.saysRemembered).toBe(true);
  const t = await session(false);
  const unlink = linkKeeping(t.chat);
  expect(liveKeeping.says).toBe(false);
  expect(liveReceipts.saysRemembered).toBe(false);
  // turned on from another device
  t.sylo.elsewhereSets({ say: true });
  expect(liveReceipts.saysRemembered).toBe(true);
  t.sylo.elsewhereSets({ say: false });
  expect(liveReceipts.saysRemembered).toBe(false);
  // the session ends: the next person's receipts are not hidden by this one's setting
  unlink();
  expect(liveReceipts.saysRemembered).toBe(true);
});
