// The person's answer to a sign-in request lives as long as the request does (client protocol, rule 594). A seal lasts ten minutes, but the person's
// word is for the request: an answer given while the phone was away, however long, is sealed again from the same choice when the phone is back, for
// that one request, and goes once. It carries to no other request: a decline, a take-over or another device's answer while away leaves nothing, and a
// new task, or a repeat after a finished sign-in, needs a fresh tap.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, HOST_KEY_MINOR, type ServerFrame, type SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const MINUTE = 60_000;
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";
const FILL = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => index));
const DAY = 86_400_000;

async function setup(minor?: number) {
  const clock = { now: NOW };
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys = fakeVaultKeys(account, {});
  let id = 0;
  const vault = new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => clock.now,
    newId: () => {
      id += 1;
      return encodeBase64url(new Uint8Array(16).fill(id));
    },
  });
  const saved = await vault.addLogin({ origin: ORIGIN }, { username: "ana@example.com", password: "correct horse battery staple", title: "Example" });
  const chat = sessionChat(clock, minor);
  const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => undefined });
  const filler = fakeFiller();
  const runKey = encodeBase64url(filler.key("run-7"));
  const request = (requestId: string, more: Partial<SigninFrame> = {}): SigninFrame & { key: string } => ({
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: FILL,
    key: runKey,
    origin: ORIGIN,
    top: TOP,
    field: "password",
    username: true,
    expires: NOW + DAY,
    ...more,
  });
  /** A new launch of the app after a kill: a fresh session and core on the same Vault, offline, with the replies the old one kept taken back. */
  const relaunch = (kept: unknown) => {
    const fresh = sessionChat(clock);
    fresh.disconnect();
    const launch = new SigninCore({ chat: fresh.chat, vault, now: () => clock.now, later: () => () => undefined });
    fresh.restore(JSON.parse(JSON.stringify(kept)));
    return { fresh, launch };
  };
  /** Whether the box would open this answer's seal now: for the request's fill, origin and page, before its time. */
  const opens = (frame: ClientFrame | undefined): boolean => {
    if (frame?.type !== "signin_answer") {
      return false;
    }
    const sealed = decodeBase64url(frame.sealed);
    return (
      sealed !== undefined &&
      filler.open(sealed, {
        key: decodeKey(runKey),
        fill: Uint8Array.from({ length: 16 }, (_, index) => index),
        origin: ORIGIN,
        top: TOP,
        field: "password",
        now: clock.now,
      }).ok
    );
  };
  return { clock, core, vault, keys, chat, request, relaunch, opens, filler, loginId: saved.ok ? saved.login.id : "" };
}

const decodeKey = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();

const answers = (sent: readonly ClientFrame[]): ClientFrame[] => sent.filter((frame) => frame.type === "signin_answer");
const start: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in to the shop", at: NOW - 60_000, thread: "side-1", kind: "browser" };

describe("an answer given while the phone is away, however long", () => {
  it.each([
    ["30 seconds", 30_000],
    ["4 minutes", 4 * MINUTE],
    ["12 minutes", 12 * MINUTE],
    ["25 minutes", 25 * MINUTE],
  ])("the app is killed for %s: on return the one tap signs in once, from a seal the box opens, with no second card and no new check", async (_name, away) => {
    const { clock, core, chat, request, loginId, keys, relaunch, opens } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    expect(keys.prompts).toHaveLength(1);
    expect(answers(chat.sent)).toEqual([]);
    const kept = chat.kept();
    const first = decodeClientFrame(kept["req-1"]?.wire ?? "");
    core.dispose();
    clock.now += away;
    const { fresh, launch } = relaunch(kept);
    // the card is drawn as sent from what was kept, before the connection says anything
    expect(launch.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    fresh.connect(start, request("req-1"));
    const sent = answers(fresh.sent);
    expect(sent).toHaveLength(1);
    // the box opens what was sent, whatever the wait: the first seal alone would be refused past ten minutes
    expect(opens(sent[0])).toBe(true);
    if (away >= 10 * MINUTE && first.ok && first.frame.type === "signin_answer") {
      expect(opens(first.frame)).toBe(false);
      expect(sent[0]).not.toEqual(first.frame);
    }
    expect(launch.getSnapshot().map((card) => card.requestId)).toEqual(["req-1"]);
    expect(launch.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(keys.prompts).toHaveLength(1);
    // it goes once: the sync after it settles and the filled frame add no second answer
    fresh.feed({ ...request("req-1"), state: "filling", mine: true }, { ...request("req-1"), state: "filled", mine: true });
    expect(answers(fresh.sent)).toHaveLength(1);
    expect(launch.card("req-1")?.phase).toBe("filled");
  });

  it("the app stays open for 12 minutes offline: the same, from the session that took the tap", async () => {
    const { clock, core, chat, request, loginId, keys, opens } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    clock.now += 12 * MINUTE;
    chat.connect(start, request("req-1"));
    expect(answers(chat.sent)).toHaveLength(1);
    expect(opens(answers(chat.sent)[0])).toBe(true);
    expect(keys.prompts).toHaveLength(1);
    expect(core.card("req-1")).toMatchObject({ phase: "sent" });
  });

  it("sends a seal that is still good as it is, and seals nothing again", async () => {
    const { clock, core, chat, request, loginId, keys } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    const first = decodeClientFrame(chat.kept()["req-1"]?.wire ?? "");
    const sealedBefore = keys.fillsSealed.length;
    clock.now += 4 * MINUTE;
    chat.connect(start, request("req-1"));
    expect(answers(chat.sent)).toEqual([first.ok ? first.frame : undefined]);
    expect(keys.fillsSealed).toHaveLength(sealedBefore);
  });

  it("waits for the Vault to open when it is shut on return, and sends nothing stale meanwhile", async () => {
    const { clock, core, chat, request, loginId, vault, relaunch } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    const kept = chat.kept();
    clock.now += 12 * MINUTE;
    const shut = new VaultCore({
      keys: async () => undefined,
      records: vaultRecords(fakeVaultBackend(fakeAccount(1)).target),
      target: fakeVaultBackend(fakeAccount(1)).target,
      store: memoryStore(),
      now: () => clock.now,
      newId: () => encodeBase64url(new Uint8Array(16).fill(1)),
    });
    expect(vault).toBeDefined();
    const fresh = sessionChat(clock);
    fresh.disconnect();
    const launch = new SigninCore({ chat: fresh.chat, vault: shut, now: () => clock.now, later: () => () => undefined });
    fresh.restore(JSON.parse(JSON.stringify(kept)));
    fresh.connect(start, request("req-1"));
    expect(answers(fresh.sent)).toEqual([]);
    expect(launch.card("req-1")).toMatchObject({ phase: "sent" });
    expect(relaunch).toBeDefined();
  });
});

describe("a launch whose Vault is still being read when the connection returns", () => {
  it("waits for the logins to be read, sends nothing stale meanwhile, and seals once they are", async () => {
    const { clock, core, chat, request, loginId, vault, keys, opens } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    const kept = chat.kept();
    core.dispose();
    clock.now += 12 * MINUTE;
    // the same account on a new launch: its keys are held at once, its logins come after the backend answers
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    let counted = 0;
    const first = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => clock.now,
      newId: () => {
        counted += 1;
        return encodeBase64url(new Uint8Array(16).fill(counted));
      },
    });
    expect(vault).toBeDefined();
    const saved = await first.addLogin({ origin: ORIGIN }, { username: "ana@example.com", password: "correct horse battery staple", title: "Example" });
    // the same login under the same id as the first launch made it
    expect(saved.ok ? saved.login.id : "").toBe(loginId);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const through = backend.target.fetch;
    if (through === undefined) {
      throw new Error("the fake backend has a fetch");
    }
    const slow = {
      ...backend.target,
      fetch: (async (url: string, init: RequestInit) => {
        await gate;
        return through(url, init);
      }) as typeof through,
    };
    const reading = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(slow),
      target: slow,
      store: memoryStore(),
      now: () => clock.now,
      newId: () => encodeBase64url(new Uint8Array(16).fill(10)),
    });
    const loading = reading.refresh();
    expect(reading.getSnapshot().status).toBe("loading");
    const fresh = sessionChat(clock);
    fresh.disconnect();
    const launch = new SigninCore({ chat: fresh.chat, vault: reading, now: () => clock.now, later: () => () => undefined });
    fresh.restore(JSON.parse(JSON.stringify(kept)));
    fresh.connect(start, request("req-1"));
    expect(answers(fresh.sent)).toEqual([]);
    expect(launch.card("req-1")).toMatchObject({ phase: "sent" });
    expect(launch.card("req-1")?.problem).toBeUndefined();
    open();
    await loading;
    expect(reading.getSnapshot().status).toBe("ready");
    // the logins are in: the answer is sealed again from the same choice, once
    expect(launch.card("req-1")).toMatchObject({ phase: "sent" });
    expect(answers(fresh.sent)).toHaveLength(1);
    expect(opens(answers(fresh.sent)[0])).toBe(true);
  });
});

describe("a launch whose Vault could not be read while the phone was away", () => {
  it("reads it again when the phone reaches its Sylo, and then seals the answer again, once", async () => {
    const { clock, core, chat, request, loginId, keys, opens } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    const kept = chat.kept();
    core.dispose();
    clock.now += 12 * MINUTE;
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    let counted = 0;
    const newId = () => {
      counted += 1;
      return encodeBase64url(new Uint8Array(16).fill(counted));
    };
    const first = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => clock.now,
      newId,
    });
    const saved = await first.addLogin({ origin: ORIGIN }, { username: "ana@example.com", password: "correct horse battery staple", title: "Example" });
    expect(saved.ok ? saved.login.id : "").toBe(loginId);
    // the launch's own read ran while the network was away: it found no keys, and nothing reads the Vault again by itself
    let have: typeof keys | undefined;
    const reading = new VaultCore({
      keys: async () => have,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => clock.now,
      newId,
    });
    await reading.refresh();
    expect(reading.getSnapshot().status).toBe("unavailable");
    const fresh = sessionChat(clock);
    fresh.disconnect();
    const launch = new SigninCore({ chat: fresh.chat, vault: reading, now: () => clock.now, later: () => () => undefined });
    // a read begun with the answer's restore is on its way with no keys when the network returns: it ends unread, and a new read follows it
    fresh.restore(JSON.parse(JSON.stringify(kept)));
    expect(launch.card("req-1")).toMatchObject({ phase: "sent" });
    // the network is back: the Vault is read again, and the answer that waited for it is sealed from the same choice
    have = keys;
    fresh.connect(start, request("req-1"));
    await vi.waitFor(() => expect(reading.getSnapshot().status).toBe("ready"));
    await vi.waitFor(() => expect(answers(fresh.sent)).toHaveLength(1));
    expect(opens(answers(fresh.sent)[0])).toBe(true);
    expect(launch.card("req-1")).toMatchObject({ phase: "sent" });
  });
});

describe("past the hour the check covers, or when nothing can be sealed again", () => {
  it("lets go of the answer after an hour and a minute: the card asks again, the same request, with a note, and a tap works", async () => {
    const { clock, core, chat, request, loginId, keys, opens } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    clock.now += 61 * MINUTE;
    chat.connect(start, request("req-1"));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "stale" });
    expect(chat.chat.signinReplyOf?.("req-1")).toBeUndefined();
    // the person taps once more: a fresh check, and the answer goes
    await core.useSaved("req-1", loginId);
    expect(keys.prompts).toHaveLength(2);
    expect(answers(chat.sent)).toHaveLength(1);
    expect(opens(answers(chat.sent)[0])).toBe(true);
  });

  // A paired Chrome's signed key (rule 206) is checked again when an answer is sealed again: the check made when the card was drawn does not stand for a
  // seal made up to an hour later, and a Chrome the person removed, or a key that has run out, is not sealed to.
  describe("a paired Chrome's signed key", () => {
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    const fromChrome = (request: SigninFrame, signed: Uint8Array): SigninFrame => {
      const { key: _, ...rest } = request;
      return { ...rest, signed: encodeBase64url(signed), grant };
    };

    it("is checked again at the seal made on return, and an answer whose key no longer checks is let go, not sent", async () => {
      const { clock, core, chat, request, loginId, keys, filler } = await setup(HOST_KEY_MINOR);
      const signed = filler.signed("run-7", grant);
      const frame = fromChrome(request("req-1"), signed.signed);
      chat.feed(frame);
      chat.disconnect();
      await core.useSaved("req-1", loginId);
      expect(core.card("req-1")).toMatchObject({ phase: "sent" });
      // the Chrome is removed (its grant cancelled) while the phone is away: its key checks no more
      let checks = 0;
      Object.assign(keys, {
        verifyHostFillKey: () => {
          checks += 1;
          return { ok: false, code: "unknown_key" } as const;
        },
      });
      clock.now += 11 * MINUTE;
      chat.connect(start, frame);
      expect(checks).toBeGreaterThan(0);
      expect(answers(chat.sent)).toEqual([]);
      expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "stale" });
      expect(chat.chat.signinReplyOf?.("req-1")).toBeUndefined();
    });

    it("is checked again when the person taps, whatever the card was drawn under: a key that ran out meanwhile seals nothing", async () => {
      const { core, chat, request, loginId, keys, filler } = await setup(HOST_KEY_MINOR);
      const signed = filler.signed("run-7", grant);
      chat.feed(fromChrome(request("req-1"), signed.signed));
      expect(core.card("req-1")?.offers.saved).toHaveLength(1);
      Object.assign(keys, { verifyHostFillKey: () => ({ ok: false, code: "expired" }) as const });
      await core.useSaved("req-1", loginId);
      expect(answers(chat.sent)).toEqual([]);
      expect(core.card("req-1")?.phase).toBe("open");
    });

    it("still seals when it checks again, once, however long the phone was away within the hour", async () => {
      const { clock, core, chat, request, loginId, filler, keys } = await setup(HOST_KEY_MINOR);
      const signed = filler.signed("run-7", grant);
      const frame = fromChrome(request("req-1"), signed.signed);
      chat.feed(frame);
      chat.disconnect();
      await core.useSaved("req-1", loginId);
      clock.now += 25 * MINUTE;
      chat.connect(start, frame);
      expect(answers(chat.sent)).toHaveLength(1);
      expect(keys.prompts).toHaveLength(1);
    });

    it("a frame of the same request that swaps the signed key for a plain one is the downgrade the card refuses, whatever was checked before", async () => {
      const { core, chat, request, loginId, filler } = await setup(HOST_KEY_MINOR);
      const signed = filler.signed("run-7", grant);
      chat.feed(fromChrome(request("req-1"), signed.signed));
      expect(core.card("req-1")?.offers.form).toBe(true);
      chat.feed(request("req-1"));
      expect(core.card("req-1")?.offers).toMatchObject({ form: false, saved: [] });
      await core.useSaved("req-1", loginId);
      expect(answers(chat.sent)).toEqual([]);
    });
  });

  it("lets go of typed words whose seal ran out: they are not kept to seal again", async () => {
    const { clock, core, chat, request } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    core.submit("req-1", { username: "ana@example.com", password: "typed by hand" });
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "typed" });
    clock.now += 12 * MINUTE;
    chat.connect(start, request("req-1"));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "stale" });
  });

  it("lets go of the answer when the login is no longer in the Vault", async () => {
    const { clock, core, chat, request, loginId, vault } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    await vault.remove(loginId);
    clock.now += 12 * MINUTE;
    chat.connect(start, request("req-1"));
    expect(answers(chat.sent)).toEqual([]);
  });
});

// Nothing carries from one request to another, and nothing answers a request the person did not tap: each case below ends with a card that waits.
describe("an answer that must not be sent while the phone was away", () => {
  async function away() {
    const made = await setup();
    made.chat.feed(made.request("req-1"));
    made.chat.disconnect();
    await made.core.useSaved("req-1", made.loginId);
    made.clock.now += 12 * MINUTE;
    return made;
  }

  it.each(["declined", "taken"] as const)("a request %s on another device is not answered, and the next request of the task waits for a tap", async (state) => {
    const { core, chat, request } = await away();
    chat.connect(start, { ...request("req-1"), state });
    expect(answers(chat.sent)).toEqual([]);
    expect(chat.chat.signinReplyOf?.("req-1")).toBeUndefined();
    chat.feed(request("req-2"));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-2")).toMatchObject({ phase: "open" });
  });

  it("a request answered on another device is not answered again, and the next request of the task waits for a tap", async () => {
    const { core, chat, request } = await away();
    chat.connect(start, { ...request("req-1"), state: "filling" });
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-1")?.phase).toBe("elsewhere");
    chat.feed({ ...request("req-1"), state: "filled" }, request("req-2"));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-2")).toMatchObject({ phase: "open" });
  });

  it("a request the sync no longer names (its task ended while away) is not answered, and a new task's request waits for a tap", async () => {
    const { core, chat, request } = await away();
    chat.connect(start);
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-1")?.phase).toBe("gone");
    chat.feed(request("req-2"), request("req-3", { runId: "run-8" }));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-2")).toMatchObject({ phase: "open" });
    expect(core.card("req-3")).toMatchObject({ phase: "open" });
  });

  it("a stale answer is not sent for another request that arrives first on the same connection", async () => {
    const { core, chat, request } = await away();
    chat.connect(start, request("req-2"));
    expect(answers(chat.sent)).toEqual([]);
    expect(core.card("req-2")).toMatchObject({ phase: "open" });
  });
});

describe("a repeat after a finished sign-in, and a new task, need a fresh tap", () => {
  it("opens a card that waits for a tap for the next request of the same task and page, once the first has gone through", async () => {
    const { core, chat, request, loginId, keys } = await setup();
    chat.feed(request("req-1"));
    await core.useSaved("req-1", loginId);
    expect(answers(chat.sent)).toHaveLength(1);
    chat.feed({ ...request("req-1"), state: "filling", mine: true }, { ...request("req-1"), state: "filled", mine: true });
    chat.feed(request("req-2"));
    expect(answers(chat.sent)).toHaveLength(1);
    expect(core.card("req-2")).toMatchObject({ phase: "open" });
    expect(keys.prompts).toHaveLength(1);
  });

  it("keeps nothing for a task after its request is settled: a restart of the app finds no word to send", async () => {
    const { core, chat, request, loginId } = await setup();
    chat.feed(request("req-1"));
    await core.useSaved("req-1", loginId);
    chat.feed({ ...request("req-1"), state: "filling", mine: true }, { ...request("req-1"), state: "filled", mine: true });
    expect(chat.kept()).toEqual({});
  });
});

describe("the Vault note while offline", () => {
  it("shows a card that opens when back, not only 'Sign in yourself', while offline with no keys", async () => {
    const clock = { now: NOW };
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const vault = new VaultCore({
      keys: async () => undefined,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => clock.now,
      newId: () => encodeBase64url(new Uint8Array(16).fill(1)),
    });
    const chat = sessionChat(clock);
    const filler = fakeFiller();
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => undefined });
    chat.feed({
      type: "signin",
      requestId: "req-1",
      state: "open",
      runId: "run-7",
      fill: FILL,
      key: encodeBase64url(filler.key("run-7")),
      origin: ORIGIN,
      top: TOP,
      field: "password",
      username: true,
      expires: clock.now + DAY,
    });
    expect(core.card("req-1")?.offers.savedWithheld).toBe("unavailable");
    chat.disconnect();
    expect(core.card("req-1")?.offers.savedWithheld).toBe("offline");
  });
});
