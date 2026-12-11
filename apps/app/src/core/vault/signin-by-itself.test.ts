// A sign-in answered with no tap (client protocol, rule 593's last paragraph; the commands spec, rule 72): the one Vault login or authenticator seed that
// takes in the request's exact origin is sealed at once, with no biometric check, at every level, however long after the request's opening it is read.
// A login the person set to "Ask me first" is the card, where the person's tap is the approval.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { type ClientFrame, HOST_KEY_MINOR, SIGNIN_LINK_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { PREFS_CHROMES_MINOR } from "@sylo/protocol/client/prefs";
import { describe, expect, it } from "vitest";
import { appLog } from "../diagnostics/app-log.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BiometricCheck, PresenceClass } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const DAY = 86_400_000;
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const KEY_URI = `otpauth://totp/Example:ana@example.com?secret=${SECRET}&issuer=Example`;
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };
const FILL = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => index));
const CODES = 64;
const STORE = "UlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlI";

/** A store whose kept count of answers made with no tap cannot be read. */
function unreadableCount(store: ReturnType<typeof memoryStore>): ReturnType<typeof memoryStore> {
  return {
    ...store,
    get: async (key) => {
      if (key.endsWith("by-itself-times")) {
        throw new Error("unreadable");
      }
      return store.get(key);
    },
  };
}

/** The device's connection: the closed minor with the capability `signin_hold` its `welcome` named, or a minor of the options' choosing with none. */
function chatOf(clock: { now: number }, options: { minor?: number; holds?: boolean; username?: boolean; whys?: boolean }) {
  const caps = [...(options.holds === true || options.whys === true ? ["signin_hold"] : []), ...(options.username === true ? ["signin_username"] : [])];
  return options.holds === true || options.whys === true
    ? sessionChat(clock, CAPS_MINOR, options.whys === true ? [...caps, "signin_vault_unreadable"] : caps)
    : sessionChat(clock, Math.max(options.minor ?? CODES, PREFS_CHROMES_MINOR));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Level = { readonly level: "conservative" | "proactive" | "transcendence"; readonly actsFirst?: boolean };

/**
 * The vault the device holds: `locked` has no keys to open it with, `security` 2 is one of a newer format than the build knows, and `offlineRead` is a device
 * whose first read failed (the network down) for an account that already never fills `www.example.com`.
 */
async function setup(
  options: {
    presence?: PresenceClass;
    logins?: readonly string[];
    /** Origins of logins that hold no password (they sign in with Google), added after `logins`. */
    passwordless?: readonly string[];
    /** What the logins of `logins` say of who answers a sign-in with them (`ext.fills`); none, they say nothing and are answered. */
    fills?: "ask" | "own";
    minor?: number;
    settle?: boolean;
    unreadable?: boolean;
    locked?: boolean;
    security?: number;
    offlineRead?: boolean;
    /** The connection speaks the capability `signin_hold` (the closed minor, with the capability its `welcome` named). */
    holds?: boolean;
    /** The connection also speaks the capability `signin_username`, so a step that asks for the email or username alone arrives as itself. */
    username?: boolean;
    /** The connection speaks `signin_hold` and `signin_vault_unreadable`: your Sylo ends a request on the device's `never_fill` or `vault_unreadable` word. */
    whys?: boolean;
  } = {},
) {
  const clock = { now: NOW };
  const security = options.security ?? 1;
  const account = fakeAccount(security);
  const backend = fakeVaultBackend(account);
  /** The outcomes of the checks to come, the first of them being the next touch asked (empty: each one passes). */
  const checks: BiometricCheck[] = [];
  const keys = fakeVaultKeys(account, {
    ...(options.presence === undefined ? {} : { presence: options.presence }),
    checks,
    now: () => clock.now,
  });
  let id = 0;
  const newVault = () =>
    new VaultCore({
      keys: async () => (options.locked ? undefined : keys),
      records: vaultRecords(backend.target),
      target: backend.target,
      store: options.unreadable ? unreadableCount(memoryStore()) : memoryStore(),
      now: () => clock.now,
      newId: () => {
        id += 1;
        return encodeBase64url(new Uint8Array(16).fill(id));
      },
    });
  const vault = newVault();
  if (options.offlineRead) {
    // another device of the account wrote the person's never-fill site; this one's first read finds the network down
    const other = newVault();
    await other.refresh();
    await other.addNeverFill("www.example.com");
    backend.offline = true;
  } else if (options.locked !== true && security === 1) {
    for (const origin of options.logins ?? [ORIGIN]) {
      await vault.addLogin({ origin }, LOGIN, options.fills);
    }
    for (const origin of options.passwordless ?? []) {
      await vault.addLogin({ origin }, { username: "bob@example.com", method: "social", provider: "Google" });
    }
  }
  await vault.refresh();
  const chat = chatOf(clock, options);
  // the sync's record, as every connection of its minor is told; the level alone decides what is answered by itself
  chat.feed({ type: "prefs", at: 0 });
  // the runs the chat does not hold: a request for one is not answered by itself, as no task shows its card
  const unplaced = new Set<string>();
  const heldChat = Object.create(chat.chat, { placeOf: { value: (run: string) => (unplaced.has(run) ? undefined : { kind: "cloud" }) } }) as typeof chat.chat;
  /** What the core asked to be woken for, newest last: a test lets the time pass and runs the one it wants. */
  const timers: { readonly ms: number; readonly run: () => void; live: boolean }[] = [];
  const launch = () =>
    new SigninCore({
      chat: heldChat,
      vault,
      now: () => clock.now,
      later: (ms, run) => {
        const timer = { ms, run, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    });
  const core = launch();
  // what was kept is read before anything is answered by itself
  if (options.settle !== false) {
    await settle();
  }
  const filler = fakeFiller();
  // the fake makes a new key every call: one per run, so the card's key and the reading's are the same
  const runKeys = new Map<string, Uint8Array>();
  const keyOf = (run: string): Uint8Array => runKeys.get(run) ?? runKeys.set(run, filler.key(run)).get(run) ?? new Uint8Array();
  const level = (held: Level, version = 1) =>
    chat.feed({
      type: "autonomy",
      version,
      store: STORE,
      level: held.level,
      acts: held.level,
      at: clock.now,
      ...(held.actsFirst === undefined ? {} : { actsFirst: held.actsFirst }),
    });
  /** A request just opened: `expires` a day on, as the server writes it (rule 591). */
  const request = (requestId: string, more: Partial<SigninFrame> = {}): SigninFrame & { key: string } => ({
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: FILL,
    key: encodeBase64url(keyOf(more.runId ?? "run-7")),
    origin: ORIGIN,
    top: TOP,
    field: "password",
    username: true,
    expires: clock.now + DAY,
    ...more,
  });
  const answers = () => chat.sent.filter((frame): frame is Extract<ClientFrame, { type: "signin_answer" }> => frame.type === "signin_answer");
  const opened = (requestId: string, field: "password" | "code" = "password", runId = "run-7") => {
    const answer = answers().find((frame) => frame.requestId === requestId);
    const sealed = answer === undefined ? undefined : decodeBase64url(answer.sealed);
    if (sealed === undefined) {
      throw new Error("no answer");
    }
    return filler.open(sealed, {
      key: keyOf(runId),
      fill: decodeBase64url(FILL) ?? new Uint8Array(),
      field,
      origin: ORIGIN,
      top: TOP,
      now: clock.now,
    });
  };
  return { clock, core, vault, keys, checks, timers, backend, chat, request, level, answers, opened, filler, unplaced, launch };
}

const TRANSCENDENCE: Level = { level: "transcendence", actsFirst: true };

/** The level as a connection's sync tells it. */
const autonomyFrame = (held: Level, at: number, version: number) =>
  ({
    type: "autonomy",
    version,
    store: STORE,
    level: held.level,
    acts: held.level,
    at,
    ...(held.actsFirst === undefined ? {} : { actsFirst: held.actsFirst }),
  }) as const;

describe("a sign-in answered with no tap at Transcendence", () => {
  it("seals the one login that takes in the exact origin at once, with no biometric check, and the card says it was done for them", async () => {
    const { core, chat, request, level, answers, keys, opened } = await setup();
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(keys.prompts).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", byItself: true });
    expect(opened("req-1")).toMatchObject({ ok: true });
  });

  it("seals the one seed that takes in the exact origin for a code field, the code from this device's own clock", async () => {
    const { core, vault, chat, request, level, answers, keys, opened } = await setup({ logins: [] });
    expect((await vault.addSeed({ origin: ORIGIN }, KEY_URI, { title: "Example" })).ok).toBe(true);
    level(TRANSCENDENCE);
    chat.feed(request("req-1", { field: "code", username: false }));
    expect(answers()).toHaveLength(1);
    expect(keys.prompts).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "seed", byItself: true });
    expect(opened("req-1", "code")).toMatchObject({ ok: true });
  });

  it("answers a paired Chrome's request too, sealed to the key its signature checked to", async () => {
    const { core, chat, request, level, answers, filler } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    const signed = filler.signed("run-7", grant);
    level(TRANSCENDENCE);
    const { key: _, ...rest } = request("req-1");
    chat.feed({ ...rest, signed: encodeBase64url(signed.signed), grant });
    expect(answers()).toHaveLength(1);
    expect(core.card("req-1")).toMatchObject({ answered: "saved", byItself: true, where: { kind: "chrome" } });
  });

  describe("in the cloud's browser, the same as in a paired Chrome", () => {
    it("fills the cloud's browser by itself at the top level, with no card, no biometric check, and the card says where it was done", async () => {
      const { core, chat, request, level, answers, keys, opened } = await setup({ minor: HOST_KEY_MINOR });
      level(TRANSCENDENCE);
      // the cloud's browser: a plain key, as the box's run carries
      chat.feed(request("req-cloud"));
      expect(answers().map((answer) => answer.requestId)).toEqual(["req-cloud"]);
      expect(keys.prompts).toEqual([]);
      expect(core.card("req-cloud")).toMatchObject({ phase: "sent", answered: "saved", byItself: true, where: { kind: "cloud" } });
      expect(opened("req-cloud", "password", "run-7")).toMatchObject({ ok: true });
    });

    it("fills a code field's seed in the cloud's browser by itself too", async () => {
      const { core, vault, chat, request, level, answers } = await setup({ logins: [] });
      expect((await vault.addSeed({ origin: ORIGIN }, KEY_URI, { title: "Example" })).ok).toBe(true);
      level(TRANSCENDENCE);
      chat.feed(request("req-1", { field: "code", username: false }));
      expect(answers()).toHaveLength(1);
      expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "seed", byItself: true });
    });

    it("never fills a login on another site: a site the Vault holds no login for asks, whatever the level, and a different top page asks", async () => {
      const { core, chat, request, level, answers } = await setup();
      level(TRANSCENDENCE);
      chat.feed(request("req-other", { origin: "https://other.example", top: "https://other.example", runId: "run-9" }));
      chat.feed(request("req-framed", { top: "https://elsewhere.example", runId: "run-10" }));
      expect(answers()).toEqual([]);
      expect(core.card("req-other")?.phase).toBe("open");
      expect(core.card("req-framed")?.phase).toBe("open");
    });

    it("ignores a switch an older build set on the account: a record that still holds it changes what this device answers not at all, before or after the request", async () => {
      const { core, chat, request, level, answers } = await setup();
      level(TRANSCENDENCE);
      chat.feed({ type: "prefs", at: NOW + 1, chromesOnly: true });
      chat.feed(request("req-1"));
      expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
      chat.feed({ type: "prefs", at: NOW + 2, chromesOnly: true });
      chat.feed(request("req-2", { runId: "run-9" }));
      expect(answers().map((answer) => answer.requestId)).toEqual(["req-1", "req-2"]);
      expect(core.card("req-2")).toMatchObject({ byItself: true });
    });

    it("seals an answer made by itself again when its seal ran out while the connection was away, whatever a stored switch says", async () => {
      for (const stored of [false, true]) {
        const { core, chat, clock, request, level, answers } = await setup();
        level(TRANSCENDENCE);
        chat.feed(request("req-1"));
        expect(core.card("req-1")).toMatchObject({ byItself: true });
        expect(answers()).toHaveLength(1);
        // the connection drops before your Sylo settles the request, and the seal (10 minutes) runs out while it is away
        chat.disconnect();
        clock.now += 11 * 60_000;
        chat.connect({ type: "prefs", at: clock.now, ...(stored ? { chromesOnly: true } : {}) }, autonomyFrame(TRANSCENDENCE, clock.now, 1), request("req-1"));
        await settle();
        expect(core.card("req-1")?.phase).not.toBe("open");
        expect(answers()).toHaveLength(2);
      }
    });

    describe("an answer made by itself is held to the level at every seal, not only the first", () => {
      const lowered = (version: number, held: Level["level"] = "proactive") =>
        autonomyFrame(held === "transcendence" ? TRANSCENDENCE : { level: held }, NOW + 11 * 60_000, version);

      it("seals it again when the level still allows it, and keeps the mark so the next seal is judged the same way", async () => {
        const { core, chat, clock, request, level, answers } = await setup();
        level(TRANSCENDENCE);
        chat.feed(request("req-1"));
        chat.disconnect();
        clock.now += 11 * 60_000;
        chat.connect({ type: "prefs", at: clock.now }, request("req-1"), lowered(1, "transcendence"));
        await settle();
        expect(core.card("req-1")?.phase).not.toBe("open");
        expect(answers()).toHaveLength(2);
        expect(Object.values(chat.kept()).map((reply) => reply.kept?.byItself)).toEqual([true]);
      });

      it("seals an answer the person gave by a tap again at any level, as it was given", async () => {
        const { core, chat, clock, request, level, answers } = await setup();
        level({ level: "proactive" });
        chat.feed(request("req-1"));
        await core.useSaved("req-1", core.card("req-1")?.offers.saved[0]?.id ?? "");
        expect(answers()).toHaveLength(1);
        chat.disconnect();
        clock.now += 11 * 60_000;
        chat.connect({ type: "prefs", at: clock.now }, request("req-1"));
        await settle();
        expect(answers()).toHaveLength(2);
      });
    });
  });

  it("leaves the card for the person when only a sibling takes in the origin, or none does", async () => {
    // Another port of the domain is the one sibling (crypto objects 1.68, rule 181); another host on the same port is the login's own.
    const sibling = await setup({ logins: ["https://login.example.com:8443"] });
    sibling.level(TRANSCENDENCE);
    sibling.chat.feed(sibling.request("req-1"));
    expect(sibling.answers()).toEqual([]);
    expect(sibling.core.card("req-1")).toMatchObject({ phase: "open", offers: { saved: [], allow: expect.anything() } });

    const none = await setup({ logins: [] });
    none.level(TRANSCENDENCE);
    none.chat.feed(none.request("req-1"));
    expect(none.answers()).toEqual([]);
  });

  it("a login that holds no password neither answers nor blocks: the login with a password beside it is answered with, and a lone one leaves the card", async () => {
    const both = await setup({ logins: [ORIGIN], passwordless: [ORIGIN] });
    both.level(TRANSCENDENCE);
    both.chat.feed(both.request("req-1"));
    expect(both.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(both.core.card("req-1")).toMatchObject({ byItself: true, byItselfAs: { username: LOGIN.username } });

    const alone = await setup({ logins: [], passwordless: [ORIGIN] });
    alone.level(TRANSCENDENCE);
    alone.chat.feed(alone.request("req-1"));
    // A login with no password has none to seal, and is never answered with.
    expect(alone.answers()).toEqual([]);
    expect(alone.core.card("req-1")?.offers.saved).toEqual([]);
  });

  it("never answers for a site the person put on their never-fill list, nor for the frame or the page of one", async () => {
    const own = await setup();
    await own.vault.addNeverFill("login.example.com");
    own.level(TRANSCENDENCE);
    own.chat.feed(own.request("req-1"));
    expect(own.answers()).toEqual([]);

    const top = await setup();
    await top.vault.addNeverFill("www.example.com");
    top.level(TRANSCENDENCE);
    top.chat.feed(top.request("req-1"));
    expect(top.answers()).toEqual([]);
  });

  it("never answers for a frame and a page of two sites", async () => {
    const apart = await setup({ logins: ["https://login.other-site.net"] });
    apart.level(TRANSCENDENCE);
    apart.chat.feed(apart.request("req-1", { origin: "https://login.other-site.net" }));
    expect(apart.answers()).toEqual([]);
  });

  it("answers a request read long after it opened, as when the phone was in a pocket and opens on its notification: the task still waits on it", async () => {
    // A dry run: the sign-in was asked for on the web, and the phone that holds the Vault came to it minutes later. At Transcendence it signs in
    // and tells him after; it never turns the step into a tap because the phone was not looking in the first minute.
    for (const ago of [61_000, 20 * 60_000, DAY - 60_000]) {
      const late = await setup();
      late.level(TRANSCENDENCE);
      late.chat.feed(late.request("req-1", { expires: NOW + DAY - ago }));
      expect(
        late.answers().map((answer) => answer.requestId),
        `${ago} ms after it opened`,
      ).toEqual(["req-1"]);
      expect(late.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", byItself: true });
    }
  });

  it("never answers a request whose day has run out on this device's clock, however it reads otherwise: its lifetime bounds a late read", async () => {
    for (const expires of [NOW, NOW - 1, NOW - 60_000]) {
      const lapsed = await setup();
      lapsed.level(TRANSCENDENCE);
      lapsed.chat.feed(lapsed.request("req-1", { expires }));
      expect(lapsed.answers(), `expires ${NOW - expires} ms ago`).toEqual([]);
    }
  });

  it("never answers a request said to open further ahead of this device’s clock than the clocks differ", async () => {
    const ahead = await setup();
    ahead.level(TRANSCENDENCE);
    ahead.chat.feed(ahead.request("req-1", { expires: NOW + DAY + 121_000 }));
    expect(ahead.answers()).toEqual([]);
    expect(ahead.core.card("req-1")?.phase).toBe("open");
  });

  it("does not answer on a device without a biometric key, which offers no saved login", async () => {
    const { chat, request, level, answers } = await setup({ presence: "passcode" });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(answers()).toEqual([]);
  });

  it("passkey_presence_answers_by_itself_at_transcendence: the level alone decides, so a device whose check is the passkey class answers too, and asks nobody", async () => {
    const { core, chat, request, level, answers, keys } = await setup({ presence: "passkey" });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(keys.asked).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", byItself: true });
  });

  // Runs past every cap, sign-in by sign-in: quick alone, 7.9 s on a busy CI runner.

  // A full hour of sign-ins, then a relaunch: quick alone, 5.5 s on a busy CI runner.

  it("does not answer a request for a task the chat does not hold, nor one that says it opened ahead of the clock by more than the skew", async () => {
    const lone = await setup();
    lone.unplaced.add("run-7");
    lone.level(TRANSCENDENCE);
    lone.chat.feed(lone.request("req-1"));
    expect(lone.answers()).toEqual([]);
    expect(lone.core.card("req-1")?.phase).toBe("open");

    const ahead = await setup();
    ahead.level(TRANSCENDENCE);
    ahead.chat.feed(ahead.request("req-1", { expires: NOW + DAY + 300_000 }));
    expect(ahead.answers()).toEqual([]);
  });

  it("sends nothing of the login but a seal: no username, no password, no site in what goes to your Sylo", async () => {
    const { chat, request, level } = await setup();
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    const sent = JSON.stringify(chat.sent);
    expect(sent).not.toContain(LOGIN.password);
    expect(sent).not.toContain(LOGIN.username);
    expect(sent).not.toContain("login.example.com");
  });
});

describe("a device's word on a request for the emailed code or link (rule 739)", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  /** What the device said of requests: the decline and the clear, in the order sent. */
  const said = (chat: World["chat"]) =>
    chat.sent.flatMap((frame) => (frame.type === "signin_decline" || frame.type === "signin_clear" ? [`${frame.type}:${frame.requestId}`] : []));
  /** The edge's request for a link: a code field with mail, and no fill, key or parts. */
  const linkOf = (request: World["request"], requestId: string, more: Partial<SigninFrame> = {}): SigninFrame => {
    const { fill: _fill, key: _key, ...rest } = request(requestId, { field: "code", username: false, mail: true, origin: TOP, top: TOP, ...more });
    return { ...rest, link: true };
  };
  const codeOf = (request: World["request"], requestId: string, more: Partial<SigninFrame> = {}): SigninFrame =>
    request(requestId, { field: "code", username: false, mail: true, ...more });
  const bankSites = { origin: "https://login.bank.example", top: "https://www.bank.example" };

  it("says `signin_clear` for a link or a code on a site the list read does not hold, once, and draws no decline", async () => {
    for (const make of [linkOf, codeOf]) {
      const { core, chat, request, level } = await setup({ minor: SIGNIN_LINK_MINOR });
      level(TRANSCENDENCE);
      chat.feed(make(request, "req-1"));
      level(TRANSCENDENCE, 2);
      chat.feed(make(request, "req-1"));
      expect(said(chat)).toEqual(["signin_clear:req-1"]);
      expect(core.card("req-1")?.phase).toBe("open");
    }
  });

  it("declines a link on a site the person never fills with no tap, once the level is Transcendence and the list is read, and says no clear", async () => {
    const { core, chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR });
    expect(await vault.addNeverFill("www.example.com")).toMatchObject({ ok: true });
    level(TRANSCENDENCE);
    chat.feed(linkOf(request, "req-1"));
    expect(said(chat)).toEqual(["signin_decline:req-1"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "declined" });
    expect(chat.sent.some((frame) => frame.type === "signin_mail" || frame.type === "signin_answer")).toBe(false);
  });

  it("declines a link when a never-fill site stands anywhere on its domain, since the link may open on that host, but not a code on the page's own host", async () => {
    for (const [make, said1] of [
      [linkOf, "signin_decline:req-1"],
      [codeOf, "signin_clear:req-1"],
    ] as const) {
      const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR });
      expect(await vault.addNeverFill("accounts.example.com")).toMatchObject({ ok: true });
      level(TRANSCENDENCE);
      chat.feed(make(request, "req-1"));
      expect(said(chat)).toEqual([said1]);
    }
  });

  it("declines a code request that offers the emailed code, for the frame's site and for the page's", async () => {
    for (const site of [
      bankSites,
      { origin: "https://login.bank.example", top: "https://login.bank.example" },
      { origin: "https://www.bank.example", top: "https://bank.example" },
    ]) {
      const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR });
      expect(await vault.addNeverFill("bank.example")).toMatchObject({ ok: true });
      level(TRANSCENDENCE);
      chat.feed(codeOf(request, "req-1", site));
      expect(said(chat), JSON.stringify(site)).toEqual(["signin_decline:req-1"]);
    }
  });

  it("says nothing of a request your Sylo would not look at by itself: the frame and the page of two sites", async () => {
    const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR });
    await vault.addNeverFill("www.example.com");
    level(TRANSCENDENCE);
    chat.feed(codeOf(request, "req-1", { origin: "https://login.bank.example" }));
    expect(said(chat)).toEqual([]);
  });

  it("does not decline a code request that offers no mail, which your Sylo looks at for nothing", async () => {
    const { chat, request, level } = await setup({ minor: SIGNIN_LINK_MINOR });
    level(TRANSCENDENCE);
    chat.feed(request("req-1", { field: "code", username: false, ...bankSites }));
    expect(said(chat)).toEqual([]);
  });

  it("says no clear on a connection below 190, which has no such word, and says it when the connection is of 190", async () => {
    const { core, chat, request, level } = await setup();
    level(TRANSCENDENCE);
    chat.feed(codeOf(request, "req-1"));
    expect(said(chat)).toEqual([]);
    expect(core.card("req-1")?.phase).toBe("open");
  });

  it("says its word again after the connection closed and came back, as a word sent before may never have arrived", async () => {
    const { chat, request, level } = await setup({ minor: SIGNIN_LINK_MINOR });
    level(TRANSCENDENCE);
    const frame = linkOf(request, "req-1");
    chat.feed(frame);
    expect(said(chat)).toEqual(["signin_clear:req-1"]);
    chat.disconnect();
    chat.connect(frame);
    // the level is told again on a new connection
    level(TRANSCENDENCE, 2);
    expect(said(chat)).toEqual(["signin_clear:req-1", "signin_clear:req-1"]);
  });

  describe("capability signin_vault_unreadable: the device says why and never speaks for the person", () => {
    /** The words this device said with `signin_hold`, in order, as `request:state:why`. */
    const held = (chat: World["chat"]) =>
      chat.sent.flatMap((frame) => (frame.type === "signin_hold" ? [`${frame.requestId}:${frame.state}:${frame.why ?? ""}`] : []));

    it("says `never_fill` for a site on the list, declines nothing, and leaves the card open for your Sylo to end", async () => {
      for (const make of [linkOf, codeOf]) {
        const { core, chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR, whys: true });
        expect(await vault.addNeverFill("www.example.com")).toMatchObject({ ok: true });
        level(TRANSCENDENCE);
        chat.feed(make(request, "req-1", { origin: "https://www.example.com", top: "https://www.example.com" }));
        expect(held(chat)).toEqual(["req-1:needs_you:never_fill"]);
        expect(said(chat)).toEqual([]);
        expect(core.card("req-1")).toMatchObject({ phase: "open" });
        expect(core.card("req-1")?.answered).toBeUndefined();
        // while it waits for your Sylo to end it, the card offers no look in the mail, no seed and no form
        expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false });
        // the word is given once, however often the level or the connection is told again
        level(TRANSCENDENCE, 2);
        expect(held(chat)).toEqual(["req-1:needs_you:never_fill"]);
      }
    });

    it("says `never_fill` for a site the person never fills, and for no site that is on no list of theirs", async () => {
      const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR, whys: true });
      expect(await vault.addNeverFill("bank.example")).toMatchObject({ ok: true });
      level(TRANSCENDENCE);
      chat.feed(codeOf(request, "req-1", bankSites));
      expect(held(chat)).toEqual(["req-1:needs_you:never_fill"]);
      expect(said(chat)).toEqual([]);
    });

    it("says its word again after the connection closed and came back", async () => {
      const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR, whys: true });
      await vault.addNeverFill("www.example.com");
      level(TRANSCENDENCE);
      const frame = linkOf(request, "req-1");
      chat.feed(frame);
      expect(held(chat)).toEqual(["req-1:needs_you:never_fill"]);
      chat.disconnect();
      chat.connect(frame);
      level(TRANSCENDENCE, 2);
      expect(held(chat)).toEqual(["req-1:needs_you:never_fill", "req-1:needs_you:never_fill"]);
    });

    it("waits for the connection when it is down and the capability is therefore not known: no decline is queued, no word is sent, and the word goes once it is back", async () => {
      const { chat, request, level, vault } = await setup({ minor: SIGNIN_LINK_MINOR, whys: true });
      await vault.addNeverFill("www.example.com");
      level(TRANSCENDENCE);
      const frame = linkOf(request, "req-1");
      // (the real session reads its level as offline while the connection is down, so the level is held as it was and the connection reads closed)
      let online = false;
      const declined: string[] = [];
      const holds: string[] = [];
      const down = Object.create(chat.chat, {
        online: { get: () => online },
        takesSigninVaultUnreadable: { get: () => online },
        declineSignin: { value: (requestId: string) => declined.push(requestId) },
        holdSignin: {
          value: (requestId: string, hold: { why?: string }) => {
            holds.push(`${requestId}:${hold.why ?? ""}`);
            return true;
          },
        },
        signins: { value: new Map([["req-1", frame]]) },
      }) as typeof chat.chat;
      const core = new SigninCore({ chat: down, vault, now: () => NOW, later: () => () => undefined });
      await settle();
      expect(declined).toEqual([]);
      expect(holds).toEqual([]);
      expect(core.card("req-1")).toMatchObject({ phase: "open" });
      online = true;
      level(TRANSCENDENCE, 2);
      expect(declined).toEqual([]);
      expect(holds).toEqual(["req-1:never_fill"]);
    });

    it("still says `clear` for a site that is not on the list", async () => {
      const { chat, request, level } = await setup({ minor: SIGNIN_LINK_MINOR, whys: true });
      level(TRANSCENDENCE);
      chat.feed(linkOf(request, "req-1"));
      expect(said(chat)).toEqual(["signin_clear:req-1"]);
      expect(held(chat)).toEqual([]);
    });
  });

  describe("when the list of sites the person never fills is not known", () => {
    it("says nothing for a device whose first read of the vault failed, whether the site is one or not, and declines or clears once a read has", async () => {
      const { chat, request, level, vault, backend, core } = await setup({ minor: SIGNIN_LINK_MINOR, offlineRead: true });
      expect(vault.getSnapshot().status).toBe("offline");
      level(TRANSCENDENCE);
      chat.feed(linkOf(request, "req-1"));
      chat.feed(linkOf(request, "req-2", { runId: "run-8", origin: "https://other.example", top: "https://other.example" }));
      expect(said(chat)).toEqual([]);
      expect(core.card("req-1")?.phase).toBe("open");
      // the network is back and the vault is read: the site the person never fills is declined, and the other is cleared
      backend.offline = false;
      await vault.refresh();
      await settle();
      expect(said(chat)).toEqual(["signin_decline:req-1", "signin_clear:req-2"]);
    });

    it("takes the list of an offline vault as it was read once", async () => {
      const { chat, request, level, vault, backend } = await setup({ minor: SIGNIN_LINK_MINOR });
      await vault.addNeverFill("www.example.com");
      backend.offline = true;
      await vault.refresh();
      expect(vault.getSnapshot().status).toBe("offline");
      level(TRANSCENDENCE);
      chat.feed(linkOf(request, "req-1"));
      chat.feed(linkOf(request, "req-2", { runId: "run-8", origin: "https://other.example", top: "https://other.example" }));
      expect(said(chat)).toEqual(["signin_decline:req-1", "signin_clear:req-2"]);
    });
  });

  it("draws a link request of a run that carried a signed key as no downgrade: a link has no key to judge", async () => {
    const { core, chat, request, level } = await setup({ minor: SIGNIN_LINK_MINOR });
    level(TRANSCENDENCE);
    chat.feed(request("req-0"));
    chat.feed(linkOf(request, "req-1", { runId: "run-7" }));
    expect(core.card("req-1")?.offers).not.toHaveProperty("refused");
  });
});

describe("several saved logins at one site", () => {
  /** A vault with logins at `origin`, one more minute old each (the first oldest); the ids are returned in that order. */
  async function several(accounts: readonly string[], options: Parameters<typeof setup>[0] = {}, origin = ORIGIN) {
    const t = await setup({ logins: [], ...options });
    const ids: string[] = [];
    for (const username of accounts) {
      t.clock.now += 60_000;
      const added = await t.vault.addLogin({ origin }, { username, password: `pw of ${username}` });
      if (!added.ok) {
        throw new Error("not added");
      }
      ids.push(added.login.id);
    }
    t.level(TRANSCENDENCE);
    return { ...t, ids };
  }

  /** The login a request was answered with by itself, as the card names it for the receipt. */
  const itemOf = (t: { core: SigninCore }, requestId: string) => t.core.card(requestId)?.byItselfAs?.id;
  /** The frame the server sends when the box's fill went in on this device's own answer. */
  const filled = (t: { request: (id: string, more?: Partial<SigninFrame>) => SigninFrame }, requestId: string, more: Partial<SigninFrame> = {}) =>
    ({ ...t.request(requestId, more), state: "filled", mine: true }) as SigninFrame;

  it("answers by itself with the newest login when the person has several, and the receipt names it", async () => {
    const t = await several(["old@example.com", "new@example.com"]);
    t.chat.feed(t.request("req-1"));
    expect(t.answers()).toHaveLength(1);
    expect(itemOf(t, "req-1")).toBe(t.ids[1]);
    expect(t.core.card("req-1")).toMatchObject({ byItself: true, answered: "saved", byItselfAs: { id: t.ids[1], username: "new@example.com" } });
    // the receipt's "Use another login" lists them as the card does: the nearest, then the newest
    expect(t.core.card("req-1")?.byItselfAs?.choices.map((each) => each.id)).toEqual([...t.ids].reverse());
  });

  it("a two-page form at a site with 3 logins seals the same login on both pages, even when a newer one is saved between them", async () => {
    const t = await several(["a@example.com", "b@example.com", "c@example.com"]);
    t.chat.feed(t.request("page-1"));
    expect(itemOf(t, "page-1")).toBe(t.ids[2]);
    // the person saves another login meanwhile: it is newer, yet the task keeps the account it started with
    t.clock.now += 60_000;
    await t.vault.addLogin({ origin: ORIGIN }, { username: "d@example.com", password: "pw" });
    t.chat.feed(t.request("page-2"));
    expect(itemOf(t, "page-2")).toBe(t.ids[2]);
    expect(t.opened("page-2")).toMatchObject({ ok: true });
  });

  it("never switches to another account in a task when the one it answered with is gone", async () => {
    const t = await several(["a@example.com", "b@example.com"]);
    t.chat.feed(t.request("page-1"));
    expect((await t.vault.remove(t.ids[1] ?? "")).ok).toBe(true);
    t.chat.feed(t.request("page-2"));
    expect(t.answers().map((each) => each.requestId)).toEqual(["page-1"]);
    expect(t.core.card("page-2")?.phase).toBe("open");
  });

  it("a filled answer writes the used note with ids and times only (no origin, no username)", async () => {
    const t = await several(["a@example.com", "b@example.com"]);
    t.chat.feed(t.request("req-1"));
    t.chat.feed(filled(t, "req-1"));
    await settle();
    const text = await t.vault.note("logins-used").read();
    expect(JSON.parse(text ?? "{}")).toEqual({ [t.ids[1] ?? ""]: t.clock.now });
    expect(text).not.toMatch(/example|@/);
    // an answer not heard to have gone in notes nothing
    const failed = await several(["a@example.com"]);
    failed.chat.feed(failed.request("req-1"));
    failed.chat.feed({ ...failed.request("req-1"), state: "failed", mine: true, code: "changed" });
    await settle();
    expect(await failed.vault.note("logins-used").read()).toBeUndefined();
  });

  it('"Use another login" writes the note and the next task uses it; it seals nothing and asks for no check', async () => {
    const t = await several(["a@example.com", "b@example.com"]);
    t.chat.feed(t.request("req-1", { runId: "run-1" }));
    t.chat.feed(filled(t, "req-1", { runId: "run-1" }));
    const sent = t.chat.sent.length;
    t.core.chooseInstead("req-1", t.ids[0] ?? "");
    await settle();
    expect(t.chat.sent).toHaveLength(sent);
    expect(t.keys.prompts).toEqual([]);
    t.chat.feed(t.request("req-2", { runId: "run-2" }));
    expect(itemOf(t, "req-2")).toBe(t.ids[0]);
    // a login that does not take in the origin can't be named by it
    t.core.chooseInstead("req-2", "not-a-login");
    t.chat.feed(t.request("req-3", { runId: "run-3" }));
    expect(itemOf(t, "req-3")).toBe(t.ids[0]);
  });

  it("a default login is only a hint: one saved for another site never answers here", async () => {
    const t = await several(["a@example.com"]);
    t.clock.now += 1;
    const other = await t.vault.addLogin({ origin: "https://other.test" }, { username: "z@example.com", password: "pw" });
    t.level({ level: "proactive" });
    t.chat.feed(t.request("tap", { runId: "run-1", origin: "https://other.test" }));
    await t.core.useSaved("tap", other.ok ? other.login.id : "", { fromNowOn: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("auto", { runId: "run-2" }));
    expect(itemOf(t, "auto")).toBe(t.ids[0]);
  });

  describe("change signin-exact-first: the login kept for the page's own address first", () => {
    const at = (origin: string) => ({ origin, top: origin });
    /** Adds a login for `origin`, a minute after the last, and gives its id. */
    const add = async (t: Awaited<ReturnType<typeof several>>, origin: string, username: string) => {
      t.clock.now += 60_000;
      const added = await t.vault.addLogin({ origin }, { username, password: `pw of ${username}` });
      if (!added.ok) {
        throw new Error("not added");
      }
      return added.login.id;
    };

    it("answers with the login kept for example.com at example.com, ahead of a newer one kept for work.example.com", async () => {
      const t = await several([]);
      const home = await add(t, "https://example.com", "home@example.com");
      const work = await add(t, "https://work.example.com", "work@example.com");
      t.chat.feed(t.request("req-1", at("https://example.com")));
      expect(itemOf(t, "req-1")).toBe(home);
      // at work.example.com the work login is the exact one
      t.chat.feed(t.request("req-2", { runId: "run-2", ...at("https://work.example.com") }));
      expect(itemOf(t, "req-2")).toBe(work);
    });

    it("lists the card's logins nearest first: exact, then www, then another page of the site, whatever their age", async () => {
      const t = await several([]);
      const exact = await add(t, "https://example.com", "a@example.com");
      const www = await add(t, "https://www.example.com", "b@example.com");
      const site = await add(t, "https://shop.example.com", "c@example.com");
      t.level({ level: "proactive" });
      t.chat.feed(t.request("tap", at("https://example.com")));
      expect(t.core.card("tap")?.offers.saved.map((each) => each.id)).toEqual([exact, www, site]);
    });

    it('"Use another login" on the receipt is kept for its address, so a nearer login does not take its place next time', async () => {
      const t = await several([]);
      const home = await add(t, "https://example.com", "home@example.com");
      const work = await add(t, "https://work.example.com", "work@example.com");
      t.chat.feed(t.request("req-1", { runId: "run-1", ...at("https://example.com") }));
      expect(itemOf(t, "req-1")).toBe(home);
      t.chat.feed(filled(t, "req-1", { runId: "run-1", ...at("https://example.com") }));
      t.core.chooseInstead("req-1", work);
      await settle();
      t.chat.feed(t.request("req-2", { runId: "run-2", ...at("https://example.com") }));
      expect(itemOf(t, "req-2")).toBe(work);
    });

    it("reads a default an earlier build kept as a bare id, and ranks it after how near a login is", async () => {
      const t = await several([]);
      const older = await add(t, "https://www.example.com", "a@example.com");
      await add(t, "https://www.example.com", "b@example.com");
      const home = await add(t, "https://example.com", "home@example.com");
      await t.vault.note("logins-default").write(JSON.stringify([older]));
      t.core.dispose();
      const again = t.launch();
      await settle();
      // at www.example.com two are exact: the old default orders them, ahead of the newest
      t.chat.feed(t.request("www", { runId: "run-1", ...at("https://www.example.com") }));
      expect(itemOf({ core: again }, "www")).toBe(older);
      // at example.com the login kept there is nearer than the old default, which is its www. twin
      t.chat.feed(t.request("home", { runId: "run-2", ...at("https://example.com") }));
      expect(itemOf({ core: again }, "home")).toBe(home);
    });
  });

  it("nothing that names a site, a username or a secret leaves the device: the answers and the notes carry ids and times", async () => {
    const t = await several(["secret.person@example.com", "other.person@example.com"]);
    t.chat.feed(t.request("req-1"));
    t.chat.feed(filled(t, "req-1"));
    await settle();
    const everything = JSON.stringify([t.chat.sent, await t.vault.note("logins-used").read(), await t.vault.note("by-itself-times").read()]);
    expect(everything).not.toMatch(/secret\.person|other\.person|example\.com|pw of/);
  });

  it("10 sites with two-page forms, run twice in 40 minutes, are all answered by itself with no card", async () => {
    const t = await setup({ logins: [] });
    const sites = Array.from({ length: 10 }, (_, each) => `https://site${each}.example.com`);
    for (const [index, origin] of sites.entries()) {
      for (let account = 0; account <= index % 4; account += 1) {
        t.clock.now += 1_000;
        await t.vault.addLogin({ origin }, { username: `u${account}@site${index}.test`, password: "pw" });
      }
    }
    t.level(TRANSCENDENCE);
    const picked = new Map<number, string>();
    /** Both pages of one site's form in one task: by itself, no card, one account throughout and the same one as before. */
    const form = (round: number, index: number) => {
      const origin = sites[index] ?? ORIGIN;
      for (const page of [1, 2]) {
        const id = `r${round}-s${index}-p${page}`;
        t.chat.feed(t.request(id, { runId: `run-${round}-${index}`, origin }));
        expect(t.core.card(id)?.phase, id).toBe("sent");
        const item = itemOf(t, id);
        expect(item, id).toBeDefined();
        expect(picked.get(index) ?? item, id).toBe(item);
        picked.set(index, item ?? "");
        t.chat.feed(filled(t, id, { runId: `run-${round}-${index}`, origin }));
      }
    };
    for (const round of [1, 2]) {
      for (let index = 0; index < sites.length; index += 1) {
        form(round, index);
      }
      t.clock.now += 20 * 60_000;
    }
    expect(t.answers()).toHaveLength(40);
  });
});

describe("capability signin_hold: the device tells its Sylo, once, whether it is signing in by itself or the person has to, and why", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  /** The words the device said of requests, in the order sent: content-free (a request id, a state, a reason). */
  const held = (chat: World["chat"]) =>
    chat.sent.flatMap((frame) => (frame.type === "signin_hold" ? [`${frame.requestId}:${frame.state}${"why" in frame ? `:${frame.why}` : ""}`] : []));

  it("a login kept for another port of the site alone: needs_you with not_exact_site, once, and nothing sealed", async () => {
    const { chat, request, level, answers } = await setup({ logins: ["https://accounts.example.com:8443"], holds: true });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    level(TRANSCENDENCE, 2);
    chat.feed(request("req-1"));
    expect(held(chat)).toEqual(["req-1:needs_you:not_exact_site"]);
    expect(answers()).toEqual([]);
  });

  it("a login with no password: needs_you with no_password; a code with no seed: needs_you with no_seed; neither seals", async () => {
    const google = await setup({ logins: [], passwordless: [ORIGIN], holds: true });
    google.level(TRANSCENDENCE);
    google.chat.feed(google.request("req-1"));
    expect(held(google.chat)).toEqual(["req-1:needs_you:no_password"]);
    expect(google.answers()).toEqual([]);

    const code = await setup({ holds: true });
    code.level(TRANSCENDENCE);
    code.chat.feed(code.request("req-1", { field: "code", username: false }));
    expect(held(code.chat)).toEqual(["req-1:needs_you:no_seed"]);
    expect(code.answers()).toEqual([]);
  });

  it("an exact login says answering, once, and seals", async () => {
    const { chat, request, level, answers } = await setup({ holds: true });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(held(chat)).toEqual(["req-1:answering"]);
    expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
  });

  it("no lease stands in the way: at Transcendence with none, an exact login says answering, and no_lease is never said", async () => {
    const { chat, request, level, answers, vault } = await setup({ holds: true });
    const heldLogs = () => appLog.getSnapshot().filter((entry) => entry.fields.step === "signin_hold");
    const before = heldLogs().length;
    // the device never made, kept or asked for a lease of any kind
    expect(await vault.note("lease").read()).toBeUndefined();
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(held(chat)).toEqual(["req-1:answering"]);
    expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(held(chat).some((word) => word.includes("no_lease"))).toBe(false);
    // and the app's log has no `vault.fill held no_lease` entry for it
    expect(heldLogs().length).toBe(before);
    expect(await vault.note("lease").read()).toBeUndefined();
  });

  it("says nothing without the Vault's keys: it cannot tell what the Vault holds, and another holder may hold them", async () => {
    const { chat, request, level } = await setup({ holds: true, locked: true });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(held(chat)).toEqual([]);
  });

  it("a connection that does not speak the capability is told nothing: today's behaviour", async () => {
    const { chat, request, level } = await setup({ logins: ["https://login.example.com:8443"] });
    level(TRANSCENDENCE);
    chat.feed(request("req-1"));
    expect(held(chat)).toEqual([]);
  });

  it("says its word again after the connection closed and came back, as a word sent before may never have arrived", async () => {
    const { chat, request, level } = await setup({ logins: ["https://accounts.example.com:8443"], holds: true });
    level(TRANSCENDENCE);
    const frame = request("req-1");
    chat.feed(frame);
    chat.disconnect();
    chat.connect(frame);
    level(TRANSCENDENCE, 2);
    expect(held(chat)).toEqual(["req-1:needs_you:not_exact_site", "req-1:needs_you:not_exact_site"]);
  });
});

describe("capability signin_username: a step that asks for the email or username alone", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const held = (chat: World["chat"]) =>
    chat.sent.flatMap((frame) => (frame.type === "signin_hold" ? [`${frame.requestId}:${frame.state}${"why" in frame ? `:${frame.why}` : ""}`] : []));
  const asked = { field: "username", username: false } as const;

  it("answers by itself with the one exact login that holds a username and no password, sealing the username alone to the password field's target", async () => {
    const t = await setup({ logins: [], passwordless: [ORIGIN], holds: true, username: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1", asked));
    expect(held(t.chat)).toEqual(["req-1:answering"]);
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    // the core's target is the password field's: the seal opens as a login's, holding the username and no password
    expect(t.opened("req-1")).toEqual({
      ok: true,
      contents: expect.objectContaining({ kind: "login", username: "bob@example.com" }),
    });
    expect(JSON.stringify(t.opened("req-1"))).not.toContain("password");
    expect(t.core.card("req-1")).toMatchObject({ field: "username", username: false, answered: "saved", byItself: true });
  });

  it("the same login for a password request is still no_password (it has none to seal)", async () => {
    const t = await setup({ logins: [], passwordless: [ORIGIN], holds: true, username: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    expect(held(t.chat)).toEqual(["req-1:needs_you:no_password"]);
    expect(t.answers()).toEqual([]);
  });

  it("a site whose exact-origin logins hold no username says no_username and seals nothing", async () => {
    const t = await setup({ logins: [], holds: true, username: true });
    await t.vault.addLogin({ origin: "https://nameless.example.com" }, { password: "no name here" });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1", { ...asked, origin: "https://nameless.example.com" }));
    expect(held(t.chat)).toEqual(["req-1:needs_you:no_username"]);
    expect(t.answers()).toEqual([]);
  });

  it("a login kept for another port of the site alone is not_exact_site: never answered with", async () => {
    const t = await setup({ logins: ["https://accounts.example.com:8443"], holds: true, username: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1", asked));
    expect(held(t.chat)).toEqual(["req-1:needs_you:not_exact_site"]);
    expect(t.answers()).toEqual([]);
  });

  it("the identifier step and the password step of one site share one pin: the password step is answered with the same login, or not at all", async () => {
    // the newest login has no password: the identifier step is answered with it, and the password step then never switches to the other account
    const nameOnly = await setup({ logins: [ORIGIN], holds: true, username: true });
    nameOnly.clock.now += 1_000;
    await nameOnly.vault.addLogin({ origin: ORIGIN }, { username: "bob@example.com", method: "social", provider: "Google" });
    nameOnly.level(TRANSCENDENCE);
    nameOnly.chat.feed(nameOnly.request("req-1", asked));
    expect(nameOnly.core.card("req-1")).toMatchObject({ byItself: true, byItselfAs: { username: "bob@example.com" } });
    nameOnly.chat.feed(nameOnly.request("req-2"));
    expect(held(nameOnly.chat)).toEqual(["req-1:answering", "req-2:needs_you:no_password"]);
    expect(nameOnly.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);

    // the newest login has a password: both steps are answered with it
    const both = await setup({ logins: [], passwordless: [ORIGIN], holds: true, username: true });
    both.clock.now += 1_000;
    await both.vault.addLogin({ origin: ORIGIN }, LOGIN);
    both.level(TRANSCENDENCE);
    both.chat.feed(both.request("req-1", asked));
    both.chat.feed(both.request("req-2"));
    expect(both.core.card("req-1")?.byItselfAs?.username).toBe(LOGIN.username);
    expect(both.core.card("req-2")?.byItselfAs?.username).toBe(LOGIN.username);
    expect(both.answers().map((answer) => answer.requestId)).toEqual(["req-1", "req-2"]);
  });

  it("offers the logins that hold a username, with or without a password, on the card", async () => {
    const t = await setup({ logins: [ORIGIN], passwordless: [ORIGIN], holds: true, username: true });
    t.level({ level: "proactive" });
    t.chat.feed(t.request("req-1", asked));
    expect(
      t.core
        .card("req-1")
        ?.offers.saved.map((login) => login.username)
        .sort(),
    ).toEqual(["ana@example.com", "bob@example.com"]);
  });
});

describe("a login's own word decides before the level (rule 593, `ext.fills`)", () => {
  const Proactive: Level = { level: "proactive" };
  const held = (chat: Awaited<ReturnType<typeof setup>>["chat"]) =>
    chat.sent.filter((frame) => frame.type === "signin_hold").map((frame) => `${frame.requestId}:${frame.state}${"why" in frame ? `:${frame.why}` : ""}`);

  it("an `ask` login at Transcendence is never answered by itself: the card opens with it, and nothing is sealed", async () => {
    const t = await setup({ fills: "ask", holds: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    expect(t.answers()).toEqual([]);
    expect(t.core.card("req-1")).toMatchObject({ phase: "open", offers: { saved: [expect.objectContaining({ username: LOGIN.username })] } });
    expect(held(t.chat)).toEqual(["req-1:needs_you:level"]);
  });

  it("an `own` login at Proactive is answered by itself: no card, no check, sealed to the request", async () => {
    const t = await setup({ fills: "own", holds: true });
    t.level(Proactive);
    t.chat.feed(t.request("req-1"));
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(t.keys.prompts).toEqual([]);
    expect(t.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", byItself: true });
    expect(t.opened("req-1")).toMatchObject({ ok: true });
    expect(held(t.chat)).toEqual(["req-1:answering"]);
  });

  it("an `own` login is answered at Conservative too, and while the level is not read yet", async () => {
    const conservative = await setup({ fills: "own" });
    conservative.level({ level: "conservative" });
    conservative.chat.feed(conservative.request("req-1"));
    expect(conservative.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);

    const unread = await setup({ fills: "own" });
    unread.chat.feed(unread.request("req-1"));
    expect(unread.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
  });

  it("the login that ranks first speaks for the request: an `ask` login beside an `own` one is not got round", async () => {
    const t = await setup({ logins: [], holds: true });
    await t.vault.addLogin({ origin: ORIGIN }, LOGIN, "own");
    t.clock.now += 1_000;
    await t.vault.addLogin({ origin: ORIGIN }, { username: "bob@example.com", password: "another long secret" }, "ask");
    t.level(Proactive);
    t.chat.feed(t.request("req-1"));
    // the newest ranks first and says `ask`
    expect(t.answers()).toEqual([]);
    expect(t.core.card("req-1")?.phase).toBe("open");
  });

  it("changing a login's word is read at once: an answer made by itself for `own` is let go when it becomes `ask`", async () => {
    const t = await setup({ fills: "own" });
    t.level(Proactive);
    t.chat.feed(t.request("req-1"));
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    const [login] = t.vault.getSnapshot().logins;
    expect(login?.fills).toBe("own");
    expect((await t.vault.setFills(login?.id ?? "", "ask")).ok).toBe(true);
    expect(t.vault.getSnapshot().logins[0]?.fills).toBe("ask");
    t.chat.feed(t.request("req-2", { runId: "run-8" }));
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(t.core.card("req-2")?.phase).toBe("open");
  });
});

describe("the domain default (rule 181): every page of a login's domain on its port is taken in, and asked once (change signin-site-asks-once)", () => {
  it("a login kept for accounts.example.com is asked once on login.example.com, and another port opens the card", async () => {
    const same = await setup({ logins: ["https://accounts.example.com"], fills: "own" });
    same.level({ level: "proactive" });
    same.chat.feed(same.request("req-1"));
    expect(same.answers()).toEqual([]);
    expect(same.core.card("req-1")).toMatchObject({
      phase: "open",
      offers: { saved: [], allow: { reason: "site", host: "login.example.com", items: [{ savedFor: "accounts.example.com" }] } },
    });

    const port = await setup({ logins: ["https://accounts.example.com:8443"], fills: "own" });
    port.level({ level: "proactive" });
    port.chat.feed(port.request("req-1"));
    expect(port.answers()).toEqual([]);
    expect(port.core.card("req-1")).toMatchObject({ phase: "open", offers: { saved: [], allow: { host: "login.example.com", items: [expect.anything()] } } });
  });

  it("the allowance card names the other port and allows that origin alone", async () => {
    const t = await setup({ logins: ["https://accounts.example.com:8443"] });
    t.level({ level: "proactive" });
    t.chat.feed(t.request("req-1", { origin: "https://login.example.com:9443" }));
    const offer = t.core.card("req-1")?.offers.allow;
    expect(offer).toMatchObject({ host: "login.example.com:9443", domain: "example.com" });
    await t.core.allowAndUse("req-1", offer?.items[0]?.id ?? "");
    expect(t.vault.getSnapshot().logins[0]?.origins).toContain("https://login.example.com:9443");
  });
});

describe("change signin-site-asks-once: another page of a login's site is asked once, then is the login's own", () => {
  const Saved = "https://accounts.example.com";
  const keptFor = (t: Awaited<ReturnType<typeof setup>>, origin: string) => t.vault.getSnapshot().logins.find((each) => each.origins[0] === origin);
  const holds = (t: Awaited<ReturnType<typeof setup>>) =>
    t.chat.sent
      .filter((frame): frame is Extract<ClientFrame, { type: "signin_hold" }> => frame.type === "signin_hold")
      .map((frame) => frame.why ?? frame.state);

  it("at Transcendence a login kept for another page is not sealed with no tap: the device says level and the card asks once", async () => {
    const t = await setup({ logins: [Saved], holds: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    expect(t.answers()).toEqual([]);
    expect(holds(t)).toContain("level");
    expect(t.core.card("req-1")).toMatchObject({
      phase: "open",
      offers: { saved: [], allow: { reason: "site", host: "login.example.com", items: [{ kind: "login", savedFor: "accounts.example.com" }] } },
    });
  });

  it("a login that says own asks once too, below Transcendence and at it", async () => {
    for (const level of [TRANSCENDENCE, { level: "proactive" }] as Level[]) {
      const t = await setup({ logins: [Saved], fills: "own", holds: true });
      t.level(level);
      t.chat.feed(t.request("req-1"));
      expect(t.answers()).toEqual([]);
      expect(t.core.card("req-1")?.offers.allow?.reason).toBe("site");
    }
  });

  it("the yes is checked, writes the address into the login, then seals; the next sign-in there is exact and answers by itself", async () => {
    const t = await setup({ logins: [Saved] });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    const offer = t.core.card("req-1")?.offers.allow;
    await t.core.allowAndUse("req-1", offer?.items[0]?.id ?? "");
    expect(t.vault.getSnapshot().logins[0]?.origins).toEqual([Saved, ORIGIN]);
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(t.opened("req-1")).toMatchObject({ ok: true, contents: { kind: "login", password: LOGIN.password } });
    t.chat.feed(t.request("req-2", { runId: "run-8" }));
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1", "req-2"]);
  });

  it("a dismissed check writes nothing and seals nothing; Not now declines and writes nothing", async () => {
    const t = await setup({ logins: [Saved] });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    const id = t.core.card("req-1")?.offers.allow?.items[0]?.id ?? "";
    t.checks.push("cancelled");
    await t.core.allowAndUse("req-1", id);
    expect(t.vault.getSnapshot().logins[0]?.origins).toEqual([Saved]);
    expect(t.answers()).toEqual([]);
    expect(t.core.decline("req-1")).toBe(true);
    expect(t.chat.sent.some((frame) => frame.type === "signin_decline")).toBe(true);
    expect(t.vault.getSnapshot().logins[0]?.origins).toEqual([Saved]);
  });

  it("a login that holds 16 origins already still fills at the yes, and is asked about again next time", async () => {
    const t = await setup({ logins: [Saved] });
    const id = t.vault.getSnapshot().logins[0]?.id ?? "";
    for (let n = 0; n < 15; n += 1) {
      expect((await t.vault.allow(id, `https://a${n}.example.com`)).ok).toBe(true);
    }
    expect(t.vault.getSnapshot().logins[0]?.origins).toHaveLength(16);
    expect(await t.vault.allow(id, ORIGIN)).toEqual({ ok: false, code: "too_large" });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    await t.core.allowAndUse("req-1", id);
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(t.core.card("req-1")?.problem).toBeUndefined();
    expect(t.vault.getSnapshot().logins[0]?.origins).not.toContain(ORIGIN);
    t.chat.feed(t.request("req-2", { runId: "run-8" }));
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(t.core.card("req-2")?.offers.allow?.reason).toBe("site");
  });

  it("beside a nearer login the list shows both, names the farther one's address, and picking it is the yes", async () => {
    // set "Ask me first", so the card waits for the person's tap rather than the nearer one answering by itself
    const t = await setup({ logins: [Saved, "https://www.login.example.com"], fills: "ask" });
    const [far, near] = [keptFor(t, Saved), keptFor(t, "https://www.login.example.com")];
    t.chat.feed(t.request("req-1"));
    const offers = t.core.card("req-1")?.offers;
    expect(offers?.saved.map((each) => each.id)).toEqual([near?.id, far?.id]);
    expect(offers?.asks).toEqual({ [far?.id ?? ""]: "accounts.example.com" });
    expect(offers?.allow).toBeUndefined();
    await t.core.useSaved("req-1", far?.id ?? "");
    expect(t.vault.getSnapshot().logins.find((each) => each.id === far?.id)?.origins).toEqual([Saved, ORIGIN]);
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    // the nearer one is picked with no write
    const u = await setup({ logins: [Saved, "https://www.login.example.com"], fills: "ask" });
    u.chat.feed(u.request("req-1"));
    const nearer = u.vault.getSnapshot().logins.find((each) => each.origins.includes("https://www.login.example.com"));
    await u.core.useSaved("req-1", nearer?.id ?? "");
    expect(u.vault.getSnapshot().logins.map((each) => each.origins.length)).toEqual([1, 1]);
  });

  it('"Use another login" on a receipt writes the address into one kept for another page, after its check, so it can answer there next time', async () => {
    const t = await setup({ logins: [ORIGIN, Saved] });
    const [exact, far] = [keptFor(t, ORIGIN), keptFor(t, Saved)];
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    expect(t.core.card("req-1")?.byItselfAs?.id).toBe(exact?.id);
    // "Use another login" lists the farther one with the host it was saved for, so the person sees the address will be added to it
    expect(t.core.card("req-1")?.byItselfAs?.choices.map((each) => [each.id, each.savedFor])).toEqual([
      [exact?.id, undefined],
      [far?.id, "accounts.example.com"],
    ]);
    t.chat.feed({ ...t.request("req-1"), state: "filled", mine: true } as SigninFrame);
    await t.core.chooseInstead("req-1", far?.id ?? "");
    expect(t.vault.getSnapshot().logins.find((each) => each.id === far?.id)?.origins).toEqual([Saved, ORIGIN]);
    t.chat.feed(t.request("req-2", { runId: "run-8" }));
    expect(t.core.card("req-2")?.byItselfAs?.id).toBe(far?.id);
    // a dismissed check writes nothing and changes no choice
    const u = await setup({ logins: [ORIGIN, Saved] });
    const other = keptFor(u, Saved);
    u.level(TRANSCENDENCE);
    u.chat.feed(u.request("req-1"));
    u.chat.feed({ ...u.request("req-1"), state: "filled", mine: true } as SigninFrame);
    u.checks.push("cancelled");
    await u.core.chooseInstead("req-1", other?.id ?? "");
    expect(u.vault.getSnapshot().logins.find((each) => each.id === other?.id)?.origins).toEqual([Saved]);
  });

  it("a seed kept for another page of the site is asked once for a code, and the yes writes the address into it", async () => {
    const t = await setup({ logins: [] });
    const added = await t.vault.addSeed({ origin: Saved }, KEY_URI, {});
    expect(added.ok).toBe(true);
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("code", { field: "code", username: false }));
    expect(t.answers()).toEqual([]);
    const offer = t.core.card("code")?.offers.allow;
    expect(offer).toMatchObject({ reason: "site", items: [{ kind: "otp", savedFor: "accounts.example.com" }] });
    await t.core.allowAndUse("code", offer?.items[0]?.id ?? "");
    expect(t.vault.getSnapshot().seeds[0]?.origins).toEqual([Saved, ORIGIN]);
    expect(t.answers().map((answer) => answer.requestId)).toEqual(["code"]);
  });

  it("an answer made by itself whose login stopped being exact while its seal ran out is let go, not sealed again from a login that now asks once", async () => {
    const t = await setup({ logins: [ORIGIN, "https://www.login.example.com"] });
    const exact = keptFor(t, ORIGIN);
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1"));
    expect(t.core.card("req-1")?.byItselfAs?.id).toBe(exact?.id);
    expect(t.answers()).toHaveLength(1);
    t.chat.disconnect();
    // the login moves to another page of the site (on another device, say) while the seal runs out
    expect((await t.vault.editLogin(exact?.id ?? "", { site: "https://shop.example.com" })).ok).toBe(true);
    t.clock.now += 11 * 60_000;
    t.chat.connect({ type: "prefs", at: t.clock.now }, autonomyFrame(TRANSCENDENCE, t.clock.now, 1), t.request("req-1"));
    await settle();
    expect(t.core.card("req-1")).toMatchObject({ phase: "open", offers: { asks: { [exact?.id ?? ""]: "shop.example.com" } } });
    expect(t.answers()).toHaveLength(1);
  });

  it("another customer's host on a shared host is still refused: nothing fills, nothing is offered, nothing is written", async () => {
    const tenant = "https://acme.zendesk.com";
    const other = "https://other.zendesk.com";
    const t = await setup({ logins: [tenant], holds: true });
    t.level(TRANSCENDENCE);
    t.chat.feed(t.request("req-1", { origin: other, top: other }));
    expect(t.answers()).toEqual([]);
    expect(holds(t)).toContain("not_exact_site");
    expect(t.core.card("req-1")?.offers).toMatchObject({ saved: [] });
    expect(t.core.card("req-1")?.offers.allow).toBeUndefined();
    expect(t.vault.getSnapshot().logins[0]?.origins).toEqual([tenant]);
  });
});
