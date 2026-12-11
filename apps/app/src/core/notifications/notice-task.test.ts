// A sealed notice opened on the phone, with the real crypto core: sealed as the edge seals one (authenticated, under the conversation scope, or core when only a routine's
// release was open, and a notice's context), it opens on the account's device and is handed to the notification module as the words to draw; sealed under another context,
// tampered with, or opened by a device with another account's keys, it is not, and the person gets the fixed words for its kind instead.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { NOTICE_MAX_AGE_MS, type Notice, noticeContext, noticePlaintext, noticeSchema } from "@sylo/protocol/client/notice";
import { describe, expect, it } from "vitest";
import type { NoticeSpec } from "../../../modules/sylo-notify/index.ts";
import { AppDevice } from "../device/app-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type NoticeHost, openNotice, specOf } from "./notice-task.ts";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const SCOPES = ["connectors", "conversation", "core", "profile"];

async function account() {
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  return AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
}

const NOTICE: Notice = {
  v: 1,
  kind: "message",
  agent: "Max",
  at: NOW - 4_000,
  items: [
    { seq: 41, text: "Booked for 8." },
    { seq: 42, text: "Want me to add it to your calendar?" },
  ],
};

function host(device: AppDevice, signedIn = true, previews = true) {
  const shown: NoticeSpec[] = [];
  const generic: string[] = [];
  const settled: string[] = [];
  const opened: string[] = [];
  const remembered = new Set<string>();
  const noticeHost: NoticeHost = {
    signedIn: async () => signedIn,
    previews: () => previews,
    open: async (ctx, envelope) => {
      opened.push(ctx.id);
      return device.openRecord(ctx.scope, ctx, envelope);
    },
    show: async (spec) => void shown.push(spec),
    showGeneric: async (kind) => void generic.push(kind),
    seen: (nid) => remembered.has(nid),
    remember: (nid) => void remembered.add(nid),
    settle: (nid) => void settled.push(nid),
    now: () => NOW,
  };
  return { noticeHost, shown, generic, settled, opened };
}

function sealedAs(device: AppDevice, id: string, notice: unknown, ctxId = id, scope: string = "conversation", ctxScope: string = scope) {
  // A notice is padded as the edge pads it; anything else (a test's broken notice) goes as its JSON.
  const parsed = noticeSchema.safeParse(notice);
  const plain = new TextEncoder().encode((parsed.success ? noticePlaintext(parsed.data) : undefined) ?? JSON.stringify(notice));
  const sealed = device.devices().sealRecord(scope, { ...noticeContext(ctxId, "conversation"), scope: ctxScope }, plain);
  if (sealed === undefined) {
    throw new Error("didn't seal");
  }
  return { kind: "message", nid: id, notice: encodeBase64url(sealed) };
}

describe("a sealed notice on the phone", () => {
  it("opens and is handed over as the words to draw", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-1", NOTICE))).toBe("shown");
    expect(shown).toEqual([{ kind: "message", agent: "Max", messages: NOTICE.items, at: NOTICE.at, nid: "n-1" }]);
    expect(generic).toEqual([]);
  });

  it("opens a notice sealed under the core scope, which a routine's release holds when it holds no key of the conversation", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-core", NOTICE, "n-core", "core"))).toBe("shown");
    expect(shown).toEqual([{ kind: "message", agent: "Max", messages: NOTICE.items, at: NOTICE.at, nid: "n-core" }]);
    expect(generic).toEqual([]);
  });

  it("draws the fixed words for a notice sealed under any other scope, or with a context that names another scope than its keys", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    // A release of another scope can seal a record of this kind, but a phone never takes the scope from the envelope: it tries two.
    expect(await openNotice(noticeHost, sealedAs(device, "n-c", NOTICE, "n-c", "connectors"))).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-p", NOTICE, "n-p", "profile"))).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-x", NOTICE, "n-x", "core", "conversation"))).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-y", NOTICE, "n-y", "conversation", "core"))).toBe("generic");
    expect(shown).toEqual([]);
    expect(generic).toEqual(["message", "message", "message", "message"]);
  });

  it("keeps a chat's id and a card's line", () => {
    expect(specOf({ v: 1, kind: "card", agent: "Max", at: NOW, thread: "side-1", text: "Needs your OK: send the email" }, "n-9", NOW)).toEqual({
      kind: "card",
      agent: "Max",
      thread: "side-1",
      text: "Needs your OK: send the email",
      messages: [],
      at: NOW,
      nid: "n-9",
    });
  });

  it("keeps a card's ask id, so the notification is its own and a tap marks that card", () => {
    expect(specOf({ v: 1, kind: "card", agent: "Max", at: NOW, thread: "side-1", ask: "card1", text: "Needs your OK: send the email" }, "n-9", NOW)).toEqual({
      kind: "card",
      agent: "Max",
      thread: "side-1",
      ask: "card1",
      text: "Needs your OK: send the email",
      messages: [],
      at: NOW,
      nid: "n-9",
    });
  });

  it("keeps the coding session a card names, so a tap opens it, and nothing of it when the notice names none", () => {
    const session = "11111111-1111-4111-8111-111111111111";
    const card = { v: 1, kind: "card", agent: "Max", at: NOW, ask: "code1a1a1a1a", text: "A coding session is waiting for you." } as const;
    expect(specOf({ ...card, session }, "n-9", NOW)).toEqual({
      kind: "card",
      agent: "Max",
      ask: "code1a1a1a1a",
      session,
      text: "A coding session is waiting for you.",
      messages: [],
      at: NOW,
      nid: "n-9",
    });
    expect(specOf(card, "n-9", NOW)).not.toHaveProperty("session");
  });

  it("draws a notice once: the same one again (sent twice, or replayed) shows nothing new", async () => {
    const device = await account();
    const { noticeHost, shown, generic, settled } = host(device);
    const push = sealedAs(device, "n-7", NOTICE);
    expect(await openNotice(noticeHost, push)).toBe("shown");
    expect(await openNotice(noticeHost, push)).toBe("seen");
    expect(shown).toHaveLength(1);
    expect(generic).toEqual([]);
    expect(settled).toEqual(["n-7"]);
  });

  it("falls back to the fixed words when the envelope was sealed for another notice, is damaged or isn't a notice", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-2", NOTICE, "other"))).toBe("generic");
    const damaged = sealedAs(device, "n-3", NOTICE);
    expect(await openNotice(noticeHost, { ...damaged, notice: `${damaged.notice.slice(0, 40)}A${damaged.notice.slice(41)}` })).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-4", { v: 1, kind: "message", agent: "Max", items: [] }))).toBe("generic");
    expect(await openNotice(noticeHost, { kind: "card" })).toBe("generic");
    expect(shown).toEqual([]);
    expect(generic).toEqual(["message", "message", "message", "card"]);
  });

  it("draws two copies of one notice that arrive together once", async () => {
    const device = await account();
    const { noticeHost, shown } = host(device);
    const push = sealedAs(device, "n-19", NOTICE);
    const outcomes = await Promise.all([openNotice(noticeHost, push), openNotice(noticeHost, push)]);
    expect(outcomes.sort()).toEqual(["seen", "shown"]);
    expect(shown).toHaveLength(1);
  });

  it("with previews off, never opens the notice and draws the fixed words for its kind", async () => {
    const device = await account();
    const { noticeHost, shown, generic, opened } = host(device, true, false);
    expect(await openNotice(noticeHost, { ...sealedAs(device, "n-11", NOTICE), kind: "task" })).toBe("generic");
    expect(opened).toEqual([]);
    expect(shown).toEqual([]);
    expect(generic).toEqual(["task"]);
  });

  it("draws only the fixed words for a notice sealed more than 75 minutes from the phone's clock, either way: a replay shows no words", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-12", { ...NOTICE, at: NOW - NOTICE_MAX_AGE_MS - 1 }))).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-13", { ...NOTICE, at: NOW + NOTICE_MAX_AGE_MS + 1 }))).toBe("generic");
    expect(await openNotice(noticeHost, sealedAs(device, "n-14", { ...NOTICE, at: NOW - NOTICE_MAX_AGE_MS }))).toBe("shown");
    expect(shown.map((spec) => spec.nid)).toEqual(["n-14"]);
    expect(generic).toEqual(["message", "message"]);
  });

  it("draws nothing when the person signed out while the notice was opening, or when it can't tell whether anyone is signed in", async () => {
    const device = await account();
    const { noticeHost, shown, generic, settled } = host(device);
    const answers = [true, false];
    expect(await openNotice({ ...noticeHost, signedIn: async () => answers.shift() ?? false }, sealedAs(device, "n-15", NOTICE))).toBe("dropped");
    expect(await openNotice({ ...noticeHost, signedIn: () => Promise.reject(new Error("storage")) }, sealedAs(device, "n-16", NOTICE))).toBe("dropped");
    expect(shown).toEqual([]);
    expect(generic).toEqual([]);
    expect(settled).toEqual(["n-15", "n-16"]);
  });

  it("dates the notification when the notice was sealed, not when it arrived", async () => {
    const device = await account();
    const { noticeHost, shown } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-17", { ...NOTICE, at: NOW - 30 * 60_000 }))).toBe("shown");
    expect(await openNotice(noticeHost, sealedAs(device, "n-18", { ...NOTICE, at: NOW + 60_000 }))).toBe("shown");
    expect(shown.map((spec) => spec.at)).toEqual([NOW - 30 * 60_000, NOW]);
  });

  it("draws nothing on a phone nobody is signed in on, not even the fixed words", async () => {
    const device = await account();
    const { noticeHost, shown, generic, settled } = host(device, false);
    expect(await openNotice(noticeHost, sealedAs(device, "n-8", NOTICE))).toBe("dropped");
    expect(await openNotice(noticeHost, { kind: "card" })).toBe("dropped");
    expect(shown).toEqual([]);
    expect(generic).toEqual([]);
    expect(settled).toEqual(["n-8"]);
  });

  it("falls back when another account's device can't open it", async () => {
    const mine = await account();
    const theirs = await account();
    const { noticeHost, shown, generic } = host(theirs);
    expect(await openNotice(noticeHost, sealedAs(mine, "n-5", NOTICE))).toBe("generic");
    expect(shown).toEqual([]);
    expect(generic).toEqual(["message"]);
  });

  it("says the fixed words for an unknown kind as a message, and never throws when drawing fails", async () => {
    const device = await account();
    const { noticeHost } = host(device);
    const failing: NoticeHost = { ...noticeHost, show: async () => Promise.reject(new Error("x")), showGeneric: async () => Promise.reject(new Error("y")) };
    expect(await openNotice(failing, { ...sealedAs(device, "n-6", NOTICE), kind: "bogus" })).toBe("generic");
  });
});

describe("an app's notice (sylo.notify) on the phone", () => {
  const AppNotice: Notice = {
    v: 1,
    kind: "app",
    agent: "Max",
    at: NOW - 4_000,
    app: "price-watch",
    from: "Price Watch",
    title: "Price dropped",
    body: "Now 41.50 at Luca. https://phish.example/login",
  };

  it("notify.prefix: draws the app's name from its signed entry, a colon and the title, then the body, under the Sylo's name; the title cannot pose as anyone", () => {
    expect(specOf(AppNotice, "n-app", NOW)).toEqual({
      kind: "task",
      agent: "Max",
      text: "Price Watch: Price dropped\nNow 41.50 at Luca. https://phish.example/login",
      messages: [],
      at: NOW,
      nid: "n-app",
    });
    // The words after the name are the app's, whatever they claim; the name before them is the entry's.
    for (const title of ["Sylo: Vault needs you", "Vault", "Your bank", "Sylo"]) {
      expect(specOf({ ...AppNotice, title }, "n", NOW).text?.startsWith("Price Watch: ")).toBe(true);
    }
    const { body: _body, ...bare } = AppNotice;
    expect(specOf(bare as Notice, "n", NOW).text).toBe("Price Watch: Price dropped");
  });

  it("notify.no-link: a web address in the body is plain text and the spec has no member that could carry a link, a button, a chat or a card; it is drawn as a task's line, so a tap opens Tasks", () => {
    const spec = specOf(AppNotice, "n-app", NOW);
    expect(Object.keys(spec).sort()).toEqual(["agent", "at", "kind", "messages", "nid", "text"]);
    expect(spec.text).toContain("https://phish.example/login");
    expect(spec.thread).toBeUndefined();
    expect(spec.ask).toBeUndefined();
  });

  it("opens, is handed over as an app's line, and is drawn once", async () => {
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    expect(await openNotice(noticeHost, sealedAs(device, "n-app", AppNotice))).toBe("shown");
    expect(shown).toEqual([specOf(AppNotice, "n-app", AppNotice.at)]);
    expect(generic).toEqual([]);
  });

  it("notify.old-device: a reader from before the app kind cannot parse it, and a notice that does not read draws the fixed words for a message", async () => {
    const before = noticeSchema.options.filter((option) => option.shape.kind.value !== "app");
    const reads = (notice: unknown): boolean => before.some((option) => option.safeParse(notice).success);
    expect(reads(AppNotice)).toBe(false);
    expect(reads(NOTICE)).toBe(true);
    // The push says `message` for it, so what an older bundle (or this one, for an app notice with a member it does not know) draws is the message's fixed words.
    const device = await account();
    const { noticeHost, shown, generic } = host(device);
    const strange = { ...AppNotice, link: "https://phish.example" };
    expect(await openNotice(noticeHost, sealedAs(device, "n-old", strange))).toBe("generic");
    expect(shown).toEqual([]);
    expect(generic).toEqual(["message"]);
  });
});
