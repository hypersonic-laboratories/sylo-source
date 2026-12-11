// Signing in from this device (client protocol, rules 591 to 600; crypto objects spec, rules 126 to 128), through the clients' real session:
// what a card offers, the biometric check once a task, the seal opening only for its own request's key, fill, frames and time, a typed login
// kept only on a yes, several devices, and that nothing this device sends your Sylo names a saved site or username.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { type ClientFrame, HOST_KEY_MINOR, SIGNIN_LINK_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import type { BiometricCheck, PresenceClass } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { ENDED_GRACE_MS, SigninCore } from "./signin-core.ts";
import { type FakeVaultKeys, fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple", title: "Example" };
// What the person types on the phone: letters and digits only.
const TYPED = "lettersanddigits2026";
const FILL = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => index));
const OTHER_FILL = encodeBase64url(new Uint8Array(16).fill(1));

async function setup(options: { presence?: PresenceClass; checks?: BiometricCheck[]; minor?: number; username?: boolean } = {}) {
  const clock = { now: NOW };
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys: FakeVaultKeys = fakeVaultKeys(account, options);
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
  const saved = await vault.addLogin({ origin: ORIGIN }, LOGIN);
  // Another port of the domain: the one thing a sign-in card does not offer without a yes (crypto objects 1.68, rule 181).
  await vault.addLogin({ origin: "https://example.com:8443" }, { username: "other@example.com", password: "another one" });
  const chat = options.username === true ? sessionChat(clock, CAPS_MINOR, ["signin_username"]) : sessionChat(clock, options.minor);
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const core = new SigninCore({
    chat: chat.chat,
    vault,
    now: () => clock.now,
    later: (ms, run) => {
      const timer = { at: clock.now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const filler = fakeFiller();
  const advance = (ms: number) => {
    clock.now += ms;
    for (const timer of timers.filter((each) => !each.cancelled && each.at <= clock.now)) {
      timer.cancelled = true;
      timer.run();
    }
  };
  const request = (requestId: string, more: Partial<SigninFrame> & { keyRun?: string } = {}): SigninFrame & { key: string } => {
    const { keyRun, ...members } = more;
    return {
      type: "signin",
      requestId,
      state: "open",
      runId: "run-7",
      fill: FILL,
      key: encodeBase64url(filler.key(keyRun ?? members.runId ?? "run-7")),
      origin: ORIGIN,
      top: TOP,
      field: "password",
      username: true,
      expires: clock.now + 540_000,
      ...members,
    };
  };
  const loginId = saved.ok ? saved.login.id : "";
  /** The seal this device sent for `requestId`, opened by the filler as it reads the page, or its refusal. */
  const opened = (requestId: string, reading: { key: string; fill?: string; field?: "password" | "code"; origin?: string; top?: string; now?: number }) => {
    const answer = chat.sent.find(
      (frame): frame is Extract<ClientFrame, { type: "signin_answer" }> => frame.type === "signin_answer" && frame.requestId === requestId,
    );
    const sealed = answer === undefined ? undefined : decodeBase64url(answer.sealed);
    if (sealed === undefined) {
      throw new Error("no answer");
    }
    return filler.open(sealed, {
      key: decodeBase64url(reading.key) ?? new Uint8Array(),
      fill: decodeBase64url(reading.fill ?? FILL) ?? new Uint8Array(),
      field: reading.field ?? "password",
      origin: reading.origin ?? ORIGIN,
      top: reading.top ?? TOP,
      now: reading.now ?? clock.now,
    });
  };
  return { clock, core, vault, keys, chat, request, loginId, opened, advance, filler, backend };
}

describe("what a sign-in card offers", () => {
  it("a saved login for that origin and its domain on the same port, the form, and the site's words from the request", async () => {
    const { core, chat, request, loginId } = await setup();
    chat.feed(request("req-1"));
    expect(core.card("req-1")).toMatchObject({ phase: "open", site: "login.example.com", top: "www.example.com", field: "password", username: true });
    expect(core.card("req-1")?.offers).toEqual({
      saved: [expect.objectContaining({ id: loginId, username: LOGIN.username, title: LOGIN.title, origins: [ORIGIN] })],
      seeds: [],
      mail: false,
      form: true,
    });
    // Another host of the domain on the same port is taken in too (crypto objects 1.68, rule 181), and asked about once: the card is the question for it,
    // naming the host it was saved for (change signin-site-asks-once); another port of it is not taken in.
    chat.feed(request("req-2", { runId: "run-8", origin: "https://sso.login.example.com", top: ORIGIN }));
    expect(core.card("req-2")).toMatchObject({
      site: "sso.login.example.com",
      top: "login.example.com",
      offers: {
        saved: [],
        allow: { reason: "site", host: "sso.login.example.com", items: [expect.objectContaining({ id: loginId, savedFor: "login.example.com" })] },
        form: true,
      },
    });
    chat.feed(request("req-3", { runId: "run-9", origin: "https://login.example.com:9443", top: ORIGIN }));
    expect(core.card("req-3")).toMatchObject({ offers: { saved: [], form: true } });
  });

  it("only taking over, for a fill key that isn't one for the request's task", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1", { keyRun: "run-8" }), request("req-2", { runId: "run-9", key: encodeBase64url(new TextEncoder().encode("not a key")) }));
    expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false });
    expect(core.card("req-2")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false });
  });

  // A paired Chrome's request as the edge relays it: the signed key in `signed` with its grant, and no `key`.
  type Make = (requestId: string, more?: Partial<SigninFrame>) => SigninFrame;
  const fromChrome = (request: Make, requestId: string, signed: Uint8Array, grant: string, more: Partial<SigninFrame> = {}): SigninFrame => {
    const { key: _, ...rest } = request(requestId, more);
    return { ...rest, signed: encodeBase64url(signed), grant };
  };

  it("a paired Chrome's request offers the form only when its signed key's signature holds under the grant it names, seals to the key inside the signed one, and names where the login goes from that check", async () => {
    const { core, chat, request, filler, opened, keys } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    const signed = filler.signed("run-7", grant);
    chat.feed(fromChrome(request, "req-1", signed.signed, grant));
    expect(core.card("req-1")).toMatchObject({ offers: { form: true }, where: { kind: "chrome", label: "Work Mac" } });
    core.submit("req-1", { username: "ana@example.com", password: TYPED });
    // The filler opens the seal with the plain key it made, which only the signed key's verification gave this device.
    expect(opened("req-1", { key: encodeBase64url(signed.plain) })).toMatchObject({ ok: true });
    expect(keys.fillsSealed.length).toBeGreaterThan(0);
    // A cloud box's request names the cloud's browser, whatever its words say.
    chat.feed(request("req-2", { runId: "run-9" }));
    expect(core.card("req-2")).toMatchObject({ offers: { form: true }, where: { kind: "cloud" } });
  });

  it("refuses a paired Chrome's request whose signed key is under another grant, is for another task or is no signed key: no form, nothing sealed, and the card says it refused", async () => {
    const { core, chat, request, filler, keys } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    const other = encodeBase64url(new TextEncoder().encode("grant-b"));
    const frames = [
      // a key the edge put in the extension's place, signed under another grant
      fromChrome(request, "req-1", filler.signed("run-7", other).signed, grant, { runId: "run-1" }),
      // a signed key for another task
      fromChrome(request, "req-3", filler.signed("run-8", grant).signed, grant, { runId: "run-3" }),
      // a plain key in the signed member
      fromChrome(request, "req-4", filler.key("run-6"), grant, { runId: "run-4" }),
    ];
    for (const frame of frames) {
      chat.feed(frame);
      expect(core.card(frame.requestId)?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false, refused: "unverified" });
      expect(core.card(frame.requestId)?.where).toEqual({ kind: "cloud" });
      core.submit(frame.requestId, { username: "ana@example.com", password: TYPED });
    }
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    expect(keys.fillsSealed).toEqual([]);
  });

  it("never goes back to a plain key in a run that carried a signed one: the downgrade is refused and nothing is sealed", async () => {
    const { core, chat, request, filler, keys } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    chat.feed(fromChrome(request, "req-1", filler.signed("run-7", grant).signed, grant));
    expect(core.card("req-1")?.offers).toMatchObject({ form: true });
    // The edge drops the signed key and offers the box's plain one for the same run.
    chat.feed(request("req-2"));
    expect(core.card("req-2")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false, refused: "downgrade" });
    core.submit("req-2", { username: "ana@example.com", password: TYPED });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer" && frame.requestId === "req-2")).toEqual([]);
    expect(keys.fillsSealed.length).toBe(0);
    // Another task's plain key is a cloud's and is as before.
    chat.feed(request("req-3", { runId: "run-9" }));
    expect(core.card("req-3")?.offers).toMatchObject({ form: true });
  });

  it("keeps a run a computer's after the run ends: a plain key for it afterwards is refused, as a server's run_end must not lift it", async () => {
    const { core, chat, request, filler } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    chat.feed(fromChrome(request, "req-1", filler.signed("run-7", grant).signed, grant));
    chat.feed({ type: "run_end", runId: "run-7", outcome: "done", at: NOW });
    chat.feed(request("req-2"));
    expect(core.card("req-2")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false, refused: "downgrade" });
  });

  it("keeps it across a relaunch: a new core over the same device's store still refuses the plain key", async () => {
    const { core, vault, chat, request, filler, clock } = await setup({ minor: HOST_KEY_MINOR });
    const grant = encodeBase64url(new TextEncoder().encode("grant-a"));
    chat.feed(fromChrome(request, "req-1", filler.signed("run-7", grant).signed, grant));
    await new Promise((resolve) => setTimeout(resolve, 5));
    core.dispose();
    // The app starts again: a new core over the same store, and the edge offers the box's plain key for the run.
    const again = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => undefined });
    chat.feed(request("req-2"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(again.card("req-2")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false, refused: "downgrade" });
    expect(again.card("req-2")?.offers.form).toBe(false);
  });

  it("says to its chat whether this device can answer a sign-in, the same fact that withholds its saved logins: only a presence check of the class biometric or passkey can", async () => {
    for (const [presence, can] of [
      ["biometric", true],
      ["passkey", true],
      ["passcode", false],
      ["none", false],
    ] as const) {
      const here = await setup({ presence });
      const said: boolean[] = [];
      const core = new SigninCore({
        chat: { ...here.chat.chat, answersSignins: (answers: boolean) => said.push(answers) },
        vault: here.vault,
        now: () => NOW,
        later: () => () => undefined,
      });
      expect(core.answers(), presence).toBe(can);
      expect(said.at(-1), presence).toBe(can);
      here.chat.feed(here.request("req-1"));
      // one fact: it answers exactly when the card offers its saved logins
      expect(here.core.card("req-1")?.offers.savedWithheld === undefined, presence).toBe(can);
    }
  });

  it("no saved login on a device that checks with a passcode, nor with nothing; the form still", async () => {
    const passcode = await setup({ presence: "passcode" });
    passcode.chat.feed(passcode.request("req-1"));
    expect(passcode.core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], savedWithheld: "passcode", mail: false, form: true });
    const none = await setup({ presence: "none" });
    none.chat.feed(none.request("req-1"));
    expect(none.core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], savedWithheld: "no_check", mail: false, form: true });
  });

  it("passkey_presence_offers_saved_logins: a check of the class passkey (Windows Hello before a TPM key) offers them, as a biometric one does", async () => {
    const { core, chat, request, loginId } = await setup({ presence: "passkey" });
    chat.feed(request("req-1"));
    const offers = core.card("req-1")?.offers;
    expect(offers).toEqual({
      saved: [expect.objectContaining({ id: loginId, username: LOGIN.username })],
      seeds: [],
      mail: false,
      form: true,
    });
    expect(offers).not.toHaveProperty("savedWithheld");
  });

  it("passcode_still_withheld: a passcode check offers no saved login and says why, beside a passkey one that does", async () => {
    const passcode = await setup({ presence: "passcode" });
    passcode.chat.feed(passcode.request("req-1"));
    expect(passcode.core.card("req-1")?.offers).toMatchObject({ saved: [], savedWithheld: "passcode" });
    await passcode.core.useSaved("req-1", passcode.loginId);
    expect(passcode.keys.asked).toEqual([]);
    expect(passcode.chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
  });

  it("passkey_tap_uses_check_fill: the tap asks the fill check once and never the biometric one, then seals for the request's key", async () => {
    const { core, chat, request, loginId, keys, opened } = await setup({ presence: "passkey" });
    const asked = request("req-1");
    chat.feed(asked);
    await core.useSaved("req-1", loginId);
    expect(keys.asked).toEqual(["fill"]);
    expect(keys.prompts).toEqual(["Sign in to login.example.com with your saved login"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(opened("req-1", { key: asked.key })).toMatchObject({ ok: true });
    // a second login in the same task asks again, the same login asks nothing
    chat.feed(request("req-2", { origin: "https://example.com", top: "https://example.com" }));
    await core.useSaved("req-2", loginId);
    expect(keys.asked).toEqual(["fill"]);
  });

  it("a dismissed fill check seals nothing on a passkey device", async () => {
    const { core, chat, request, loginId, keys } = await setup({ presence: "passkey", checks: ["cancelled"] });
    chat.feed(request("req-1"));
    await core.useSaved("req-1", loginId);
    expect(keys.fillsSealed).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "cancelled" });
  });

  it("the form alone for a code field", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1", { field: "code", username: false }));
    expect(core.card("req-1")).toMatchObject({ field: "code", username: false, offers: { saved: [], form: true } });
  });

  it("no saved login on a site the person never fills, and none sealed there", async () => {
    const { core, chat, request, vault, keys, loginId } = await setup();
    await vault.addNeverFill("example.com");
    chat.feed(request("req-1"));
    expect(core.card("req-1")?.offers.saved).toEqual([]);
    await core.useSaved("req-1", loginId);
    expect(keys.fillsSealed).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "gone" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
  });
});

describe("Use saved login", () => {
  it("checks the person once for the task, and seals the login for that request's key, fill, frame and time alone", async () => {
    const { core, chat, request, loginId, keys, opened, clock, filler } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    await core.useSaved("req-1", loginId);
    expect(keys.prompts).toEqual(["Sign in to login.example.com with your saved login"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
    expect(opened("req-1", { key: asked.key })).toEqual({
      ok: true,
      contents: { kind: "login", origins: [ORIGIN], top: TOP, exp: NOW + 600_000, username: LOGIN.username, password: LOGIN.password, item: loginId },
    });
    expect(opened("req-1", { key: encodeBase64url(filler.key("run-7")) })).toEqual({ ok: false, code: "wrong_recipient" });
    expect(opened("req-1", { key: asked.key, fill: OTHER_FILL })).toEqual({ ok: false, code: "wrong_context" });
    expect(opened("req-1", { key: asked.key, origin: "https://evil.example.com" })).toEqual({ ok: false, code: "wrong_origin" });
    expect(opened("req-1", { key: asked.key, top: "https://evil.example.com" })).toEqual({ ok: false, code: "wrong_origin" });
    expect(opened("req-1", { key: asked.key, field: "code" })).toEqual({ ok: false, code: "wrong_kind" });
    expect(opened("req-1", { key: asked.key, now: clock.now + 600_000 })).toEqual({ ok: false, code: "expired" });
    // Sealed from its record in the core: the card's refresh of the vault and the seal opened no login whole here.
    expect(keys.openedWhole).toEqual([]);
    // Sent once: a second tap on the same request sends nothing.
    await core.useSaved("req-1", loginId);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
    chat.feed({ ...asked, state: "filling", mine: true }, { ...asked, state: "filled", mine: true });
    expect(core.card("req-1")).toMatchObject({ phase: "filled", answered: "saved" });
    expect(core.card("req-1")?.keep).toBeUndefined();
  });

  it("fills at a tap for the rest of the task, and checks again for another task, past 60 minutes, or once the task ended", async () => {
    const { core, chat, request, loginId, keys, advance } = await setup();
    chat.feed(request("req-1"));
    await core.useSaved("req-1", loginId);
    chat.feed(request("req-2"));
    await core.useSaved("req-2", loginId);
    expect(keys.prompts).toHaveLength(1);
    chat.feed(request("req-3", { runId: "run-8" }));
    await core.useSaved("req-3", loginId);
    expect(keys.prompts).toHaveLength(2);
    advance(3_600_000);
    chat.feed(request("req-4"));
    await core.useSaved("req-4", loginId);
    expect(keys.prompts).toHaveLength(3);
    chat.feed(
      { type: "run_start", runId: "run-7", title: "Paying the bill", at: NOW, kind: "browser" },
      {
        type: "run_end",
        runId: "run-7",
        outcome: "done",
        at: NOW,
      },
    );
    chat.feed(request("req-5"));
    await core.useSaved("req-5", loginId);
    expect(keys.prompts).toHaveLength(4);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1", "req-2", "req-3", "req-4", "req-5"]);
  });

  it("sends nothing when the core refuses the saved login's seal, and says so on the card", async () => {
    const { core, chat, request, loginId, keys } = await setup();
    chat.feed(request("req-1"));
    // A login another device changed since this one listed it: the record no longer opens as the version held here.
    const refusing = keys.sealSaved;
    keys.sealSaved = () => ({ ok: false, code: "stale_item" });
    await core.useSaved("req-1", loginId);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "seal" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    keys.sealSaved = refusing;
    await core.useSaved("req-1", loginId);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
    expect(keys.openedWhole).toEqual([]);
  });

  it("seals nothing when the person dismisses the check, or the device has no biometric check now", async () => {
    const { core, chat, request, loginId, keys } = await setup({ checks: ["cancelled", "unavailable"] });
    chat.feed(request("req-1"));
    await core.useSaved("req-1", loginId);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "cancelled" });
    await core.useSaved("req-1", loginId);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "no_check" });
    expect(keys.fillsSealed).toEqual([]);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
  });

  it("seals nothing past the request's time, and closes a card left open when it lapses", async () => {
    const { core, chat, request, loginId, keys, advance } = await setup();
    chat.feed(request("req-1"), request("req-2", { runId: "run-8", expires: NOW + 1000 }));
    advance(1000);
    expect(core.card("req-2")?.phase).toBe("expired");
    advance(540_000);
    await core.useSaved("req-1", loginId);
    expect(core.card("req-1")?.phase).toBe("expired");
    expect(keys.fillsSealed).toEqual([]);
  });

  it("keeps a tap made while the connection is closed: the card is sent with the connection note, and the answer goes with the next sync that still shows the request open, with no second tap", async () => {
    const { core, chat, request, loginId, opened } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    // the card follows the live connection: sent, answered, and waiting for it, with no problem latched
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", offline: true });
    expect(core.card("req-1")?.problem).toBeUndefined();
    // the card keeps showing the login that was chosen while the answer waits, not "no saved login"
    expect(core.card("req-1")?.offers.saved.map((login) => login.id)).toEqual([loginId]);
    // a second tap while it waits adds nothing
    await core.useSaved("req-1", loginId);
    chat.connect(asked);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
    // the connection is back: the note is gone with the cut, and the request still shows open, so the card is still sent
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(core.card("req-1")?.offline).toBeUndefined();
    expect(core.card("req-1")?.problem).toBeUndefined();
    // the seal is the one made at the tap: one request, one origin, one fill
    expect(opened("req-1", { key: asked.key })).toMatchObject({ ok: true });
    chat.feed({ ...asked, state: "filling", mine: true }, { ...asked, state: "filled", mine: true });
    expect(core.card("req-1")).toMatchObject({ phase: "filled", answered: "saved" });
  });

  it("an answer written into a connection that had already died goes again after the sync, the card never showing a problem", async () => {
    const { core, chat, request, loginId } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    await core.useSaved("req-1", loginId);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
    chat.disconnect();
    expect(core.card("req-1")).toMatchObject({ phase: "sent", offline: true });
    chat.connect(asked);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(2);
    expect(core.card("req-1")).toMatchObject({ phase: "sent" });
    expect(core.card("req-1")?.problem).toBeUndefined();
  });

  it("drops a kept answer when the sync shows the request in any other state, or not at all, and sends nothing for another request", async () => {
    const { core, chat, request, loginId } = await setup();
    const one = request("req-1");
    const two = request("req-2", { runId: "run-2" });
    chat.feed(one, two);
    chat.disconnect();
    await core.useSaved("req-1", loginId);
    core.decline("req-2");
    chat.connect({ ...one, state: "filling" }, { ...two, state: "declined" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer" || frame.type === "signin_decline")).toEqual([]);
    expect(core.card("req-1")?.phase).toBe("elsewhere");
    expect(core.card("req-2")?.phase).toBe("declined");
    // a later open frame for either changes nothing and sends nothing
    chat.connect();
    expect(chat.sent.filter((frame) => frame.type === "signin_answer" || frame.type === "signin_decline")).toEqual([]);
  });

  it("keeps the person's word through a relaunch: a new launch takes it back, shows the card as sent, and sends it after its first sync", async () => {
    const first = await setup();
    const asked = first.request("req-1");
    first.chat.feed(asked);
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const kept = first.chat.kept();
    expect(Object.keys(kept)).toEqual(["req-1"]);
    expect(kept["req-1"]?.kind).toBe("answer");
    // the app is killed and started again: a fresh session and core, given what was kept
    const second = await setup();
    second.chat.disconnect(); // this launch's connection has not opened when its cache does
    second.chat.restore(kept);
    second.chat.connect(second.request("req-1"));
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
    // the card says how the answer was given, as it did before the restart (a receipt never reads "typed" for a saved login)
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    await second.core.useSaved("req-1", second.loginId);
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
    second.chat.feed({ ...second.request("req-1"), state: "filling", mine: true });
    expect(second.chat.kept()).toEqual({});
  });

  it("opens offline after a kill and draws the card as sent from what was kept of the request: the site, the login chosen, and the connection's note", async () => {
    const first = await setup();
    const asked = first.request("req-1");
    first.chat.feed(asked);
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const kept = first.chat.kept();
    // what is kept beside the word is the request as the server said it: nothing the person typed or chose, and no plain secret
    expect(kept["req-1"]?.request).toEqual(asked);
    expect(JSON.stringify(kept["req-1"]?.request)).not.toContain(LOGIN.password);
    // a new launch with no connection and no frame from the server
    const second = await setup();
    second.chat.disconnect();
    second.chat.restore(kept);
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", offline: true, site: "login.example.com", runId: "run-7" });
    expect(second.core.card("req-1")?.offers.saved.map((login) => login.id)).toEqual([second.loginId]);
    expect(second.core.getSnapshot()).toHaveLength(1);
    // the connection comes back and the server names the request open: the card is that frame's, once, and the word is sent
    second.chat.connect(second.request("req-1"));
    expect(second.core.getSnapshot()).toHaveLength(1);
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(second.core.card("req-1")?.offline).toBeUndefined();
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
  });

  it("draws a Not now given offline as given after a kill and reopen, before any connection", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    expect(first.core.decline("req-1")).toBe(true);
    const second = await setup();
    second.chat.disconnect();
    second.chat.restore(first.chat.kept());
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "declined", offline: true });
  });

  it("draws the card when the core opens after the cache did, from the requests the session holds for kept words", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const second = await setup();
    second.chat.disconnect();
    second.chat.restore(first.chat.kept());
    const late = new SigninCore({ chat: second.chat.chat, vault: second.vault, now: () => second.clock.now });
    expect(late.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    late.dispose();
  });

  it("ends a card drawn from what was kept when the first sync does not name its request, and draws none for a request that has lapsed", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const second = await setup();
    second.chat.disconnect();
    second.chat.restore(first.chat.kept());
    expect(second.core.card("req-1")?.phase).toBe("sent");
    second.chat.connect();
    expect(second.core.card("req-1")?.phase).toBe("gone");
    expect(second.chat.chat.keptSignins.size).toBe(0);
    // a sync that names it ended says how, as for any card
    const third = await setup();
    third.chat.disconnect();
    third.chat.restore(first.chat.kept());
    third.chat.connect({ ...third.request("req-1"), state: "filled", mine: true });
    expect(third.core.card("req-1")?.phase).toBe("filled");
  });

  it("holds a kept request only if it is the open signin of that very request: anything else is left out and the word stands alone", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const kept = first.chat.kept()["req-1"];
    const second = await setup();
    second.chat.disconnect();
    second.chat.restore({
      "req-1": { ...(kept as NonNullable<typeof kept>), request: { ...(kept?.request as SigninFrame), requestId: "req-2" } },
    });
    expect(second.chat.kept()["req-1"]?.request).toBeUndefined();
    expect(second.core.card("req-1")).toBeUndefined();
    const third = await setup();
    third.chat.disconnect();
    third.chat.restore({ "req-1": { ...(kept as NonNullable<typeof kept>), request: { nonsense: true } as never } });
    expect(third.chat.kept()["req-1"]?.request).toBeUndefined();
    expect(third.chat.kept()["req-1"]?.kind).toBe("answer");
  });

  it("takes back the person's word when the device's cache opens after the first sync: it is sent then, the card shows it as sent, and a second tap adds nothing", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const kept = first.chat.kept();
    // the app starts again, connects and syncs with the request open, and only then does the slow cache open
    const second = await setup();
    second.chat.connect(second.request("req-1"));
    expect(second.core.card("req-1")).toMatchObject({ phase: "open" });
    second.chat.restore(kept);
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-1"]);
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved" });
    expect(second.core.card("req-1")?.problem).toBeUndefined();
    await second.core.useSaved("req-1", second.loginId);
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
    expect(second.core.card("req-1")?.problem).toBeUndefined();
  });

  it("drops a word that comes back after a first sync that shows its request ended, and sends nothing", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const second = await setup();
    second.chat.connect({ ...second.request("req-1"), state: "filled", mine: true });
    second.chat.restore(first.chat.kept());
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    expect(second.chat.kept()).toEqual({});
  });

  it("does not keep a restored answer for a request the first sync does not show open", async () => {
    const first = await setup();
    first.chat.feed(first.request("req-1"));
    first.chat.disconnect();
    await first.core.useSaved("req-1", first.loginId);
    const second = await setup();
    second.chat.disconnect(); // this launch's connection has not opened when its cache does
    second.chat.restore(first.chat.kept());
    second.chat.connect();
    expect(second.chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    expect(second.chat.kept()).toEqual({});
  });

  it("takes back nothing that is not this device's own reply to that request", async () => {
    const { chat } = await setup();
    chat.restore({
      "req-1": { kind: "decline", wire: JSON.stringify({ type: "signin_decline", requestId: "req-2" }) },
      "req-3": { kind: "answer", wire: JSON.stringify({ type: "signin_decline", requestId: "req-3" }) },
      "req-4": { kind: "answer", wire: "nonsense" },
    });
    expect(chat.kept()).toEqual({});
  });

  it("clears whatever the last tap left on the card when the server's next frame for the request comes", async () => {
    const { core, chat, request } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    // a code, for a password field: nothing that can be sealed
    core.submit("req-1", { code: "123456" });
    expect(core.card("req-1")?.problem).toBe("text");
    chat.feed(asked);
    expect(core.card("req-1")?.problem).toBeUndefined();
  });
});

describe("the card's form", () => {
  it("seals what was typed for that fill, and keeps the login only on a yes", async () => {
    const { core, chat, request, vault, opened } = await setup();
    const first = request("req-1", { origin: "https://shop.example.net", top: "https://shop.example.net" });
    chat.feed(first);
    core.submit("req-1", { username: "  sam@example.net ", password: "typed on the phone" });
    expect(opened("req-1", { key: first.key, origin: "https://shop.example.net", top: "https://shop.example.net" })).toEqual({
      ok: true,
      contents: {
        kind: "login",
        origins: ["https://shop.example.net"],
        top: "https://shop.example.net",
        exp: NOW + 600_000,
        username: "sam@example.net",
        password: "typed on the phone",
      },
    });
    chat.feed({ ...first, state: "filling", mine: true }, { ...first, state: "filled", mine: true });
    expect(core.card("req-1")).toMatchObject({ phase: "filled", answered: "typed", keep: "ask" });
    await core.keep("req-1", false);
    expect(core.card("req-1")?.keep).toBe("not_kept");
    expect(vault.getSnapshot().logins.map((login) => login.site)).not.toContain("shop.example.net");
    const second = request("req-2", { runId: "run-8", origin: "https://shop.example.net", top: "https://shop.example.net" });
    chat.feed(second);
    core.submit("req-2", { username: "sam@example.net", password: "typed on the phone" });
    chat.feed({ ...second, state: "filling", mine: true }, { ...second, state: "filled", mine: true });
    await core.keep("req-2", true);
    expect(core.card("req-2")?.keep).toBe("kept");
    expect(vault.getSnapshot().logins.find((login) => login.site === "shop.example.net")).toMatchObject({
      origins: ["https://shop.example.net"],
      username: "sam@example.net",
    });
    await core.keep("req-2", true);
    expect(vault.getSnapshot().logins.filter((login) => login.site === "shop.example.net")).toHaveLength(1);
  });

  it("asks to keep a typed login whose fill failed, the page having moved on, and asks nothing for a code", async () => {
    const { core, chat, request, opened, vault } = await setup();
    const failed = request("req-1");
    chat.feed(failed);
    core.submit("req-1", { password: "typed" });
    chat.feed({ ...failed, state: "filling", mine: true }, { ...failed, state: "failed", code: "changed", mine: true });
    expect(core.card("req-1")).toMatchObject({ phase: "failed", code: "changed", keep: "ask" });
    const before = vault.getSnapshot().logins.length;
    await core.keep("req-1", true);
    expect(core.card("req-1")?.keep).toBe("kept");
    expect(vault.getSnapshot().logins).toHaveLength(before + 1);
    const code = request("req-2", { runId: "run-8", field: "code", username: false });
    chat.feed(code);
    core.submit("req-2", { code: "482913" });
    expect(opened("req-2", { key: code.key, field: "code" })).toEqual({
      ok: true,
      contents: { kind: "code", origins: [ORIGIN], top: TOP, exp: NOW + 600_000, code: "482913" },
    });
    chat.feed({ ...code, state: "filling", mine: true }, { ...code, state: "filled", mine: true });
    expect(core.card("req-2")?.keep).toBeUndefined();
  });

  it("refuses what can't be sealed, sending nothing", async () => {
    const { core, chat, request, keys } = await setup();
    chat.feed(request("req-1"), request("req-2", { runId: "run-8", field: "code", username: false }));
    core.submit("req-1", { password: "" });
    core.submit("req-1", { password: "line\nfeed" });
    core.submit("req-1", { code: "482913" });
    core.submit("req-2", { password: "a password in a code field" });
    core.submit("req-2", { code: "1".repeat(65) });
    expect(keys.fillsSealed).toEqual([]);
    expect(core.card("req-1")?.problem).toBe("text");
    expect(core.card("req-2")?.problem).toBe("text");
  });
});

describe("several devices, and how a request ends", () => {
  it("closes the card when another device's answer was taken, dropping what was typed here", async () => {
    const { core, chat, request } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    chat.feed({ ...asked, state: "filling" });
    expect(core.card("req-1")?.phase).toBe("elsewhere");
    core.submit("req-1", { password: "too late" });
    chat.feed({ ...asked, state: "filled" });
    expect(core.card("req-1")?.keep).toBeUndefined();
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
  });

  it("declines, and a newer request of the task takes the older one's place in the same card", async () => {
    const { core, chat, request } = await setup();
    const asked = request("req-1");
    chat.feed(asked);
    core.decline("req-1");
    expect(chat.sent.filter((frame) => frame.type === "signin_decline")).toEqual([{ type: "signin_decline", requestId: "req-1" }]);
    chat.feed({ ...asked, state: "declined" });
    expect(core.card("req-1")?.phase).toBe("declined");
    chat.feed(request("req-2"), request("req-3"));
    // one card for the task's sign-in: its id is the first request's, and either request's id leads to it
    expect(core.card("req-2")).toMatchObject({ phase: "open", requestId: "req-3", cardId: "req-2" });
    expect(core.card("req-3")).toEqual(core.card("req-2"));
    expect(core.getSnapshot().map((card) => card.requestId)).toEqual(["req-1", "req-3"]);
    core.dismiss("req-1");
    expect(core.card("req-1")).toBeUndefined();
  });

  it("a newer request of the same run updates its card in place: one card, never ended and drawn again, and its answer goes to the open request", async () => {
    const { core, chat, request } = await setup();
    const seen: string[][] = [];
    core.subscribe(() => seen.push(core.getSnapshot().map((card) => `${card.cardId}:${card.requestId}:${card.phase}`)));
    chat.feed(request("req-1", { field: "code", username: false }));
    expect(core.getSnapshot()).toHaveLength(1);
    // the page moved: the edge ends the request ("ended") and opens the run's next
    chat.feed({ ...request("req-1", { field: "code", username: false }), state: "ended" });
    chat.feed(request("req-2", { field: "code", username: false }));
    // one card, under the first request's id, open on the second; no instant where it stood ended or where there were two
    expect(core.getSnapshot()).toHaveLength(1);
    expect(core.card("req-1")).toMatchObject({ cardId: "req-1", requestId: "req-2", phase: "open" });
    expect(seen.flat().some((line) => line.endsWith(":ended"))).toBe(false);
    expect(seen.every((cards) => cards.length <= 1)).toBe(true);
    // the card drawn under the first id answers the request that is open now
    core.submit("req-1", { code: "482913" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).toEqual(["req-2"]);
    // another run's request is another card
    chat.feed(request("req-3", { runId: "run-8" }));
    expect(core.getSnapshot().map((card) => card.cardId)).toEqual(["req-1", "req-3"]);
  });

  it("a request of the same run for another site is a card of its own: what was typed for the first site is never sent to the second", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1"));
    chat.feed({ ...request("req-1"), state: "ended" });
    chat.feed(request("req-2", { origin: "https://accounts.other.test", top: "https://accounts.other.test" }));
    expect(core.getSnapshot().map((card) => card.cardId)).toEqual(["req-1", "req-2"]);
    // the first card's id leads to the first request alone: its submit has no way to the second site's request
    core.submit("req-1", { username: "me", password: "typed for the first site" });
    expect(chat.sent.filter((frame) => frame.type === "signin_answer").map((frame) => frame.requestId)).not.toContain("req-2");
  });

  it("a request your Sylo ends with nothing following it ends its card, but only once the next request had its moment to come", async () => {
    const { core, chat, request, advance } = await setup();
    chat.feed(request("req-1", { field: "code", username: false }));
    chat.feed({ ...request("req-1", { field: "code", username: false }), state: "ended" });
    expect(core.card("req-1")?.phase).toBe("open");
    advance(ENDED_GRACE_MS);
    expect(core.card("req-1")?.phase).toBe("ended");
    // one of the run that opens after it still takes the card's place: the card is the run's sign-in, and it opens again where it stood
    chat.feed(request("req-2", { field: "code", username: false }));
    expect(core.card("req-1")).toMatchObject({ cardId: "req-1", requestId: "req-2", phase: "open" });
    expect(core.getSnapshot()).toHaveLength(1);
  });

  it("a Not now always stands while the card is open: kept for the connection when it is down, so the wait ends when the server has it, with no second tap", async () => {
    const { core, chat, request } = await setup();
    const asked = request("req-1");
    chat.feed(asked, request("req-2", { runId: "run-2" }));
    expect(core.decline("req-2")).toBe(true);
    expect(core.decline("req-2")).toBe(false);
    expect(core.decline("nope")).toBe(false);
    chat.disconnect();
    // nothing can be sent while the connection is closed: the person's word stands, and the card says it is on its way
    expect(core.decline("req-1")).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "signin_decline").map((frame) => frame.requestId)).toEqual(["req-2"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "declined", offline: true });
    expect(core.card("req-1")?.problem).toBeUndefined();
    chat.connect(asked);
    expect(chat.sent.filter((frame) => frame.type === "signin_decline").map((frame) => frame.requestId)).toEqual(["req-2", "req-1"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "declined" });
    expect(core.card("req-1")?.offline).toBeUndefined();
    // the server has it: the task stops, and the card ends as the server says
    chat.feed({ ...asked, state: "declined" });
    expect(core.card("req-1")?.phase).toBe("declined");
  });

  it("a Not now given offline survives a relaunch and is sent after the first sync that shows the request open", async () => {
    const first = await setup();
    const asked = first.request("req-1");
    first.chat.feed(asked);
    first.chat.disconnect();
    expect(first.core.decline("req-1")).toBe(true);
    const second = await setup();
    second.chat.disconnect(); // this launch's connection has not opened when its cache does
    second.chat.restore(first.chat.kept());
    second.chat.connect(second.request("req-1"));
    expect(second.chat.sent.filter((frame) => frame.type === "signin_decline")).toEqual([{ type: "signin_decline", requestId: "req-1" }]);
    expect(second.core.card("req-1")).toMatchObject({ phase: "sent", answered: "declined" });
  });

  it("hides a request that the last sync did not name, and ends nothing: it comes back as the server says it now", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1"));
    chat.disconnect();
    chat.connect();
    expect(core.card("req-1")?.phase).toBe("gone");
    chat.feed(request("req-1"));
    expect(core.card("req-1")?.phase).toBe("open");
  });

  it("a sync that did not name the request drops the person's word for it: if the request comes back open, the card is open again", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1"), request("req-2", { runId: "run-2" }));
    chat.disconnect();
    core.decline("req-1");
    chat.connect();
    expect(core.card("req-1")?.phase).toBe("gone");
    chat.feed(request("req-1"), request("req-2", { runId: "run-2" }));
    expect(core.card("req-1")?.phase).toBe("open");
  });

  it("puts a hidden card back in the state of the frame that names it, a final one included", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1"), request("req-2", { runId: "run-8" }));
    chat.disconnect();
    chat.connect();
    chat.feed({ ...request("req-1"), state: "filled" as const, mine: true as const }, { ...request("req-2", { runId: "run-8" }), state: "ended" as const });
    expect(core.card("req-1")?.phase).toBe("filled");
    expect(core.card("req-2")?.phase).toBe("ended");
    // a state the server said is final: a later open frame for it changes nothing
    chat.feed(request("req-2", { runId: "run-8" }));
    expect(core.card("req-2")?.phase).toBe("ended");
  });
});

describe("what your Sylo learns", () => {
  it("nothing this device sends names a saved site, a username, a title or a password", async () => {
    const { core, chat, request, loginId } = await setup();
    chat.feed(request("req-1"), request("req-2", { runId: "run-8" }), request("req-3", { runId: "run-9" }));
    await core.useSaved("req-1", loginId);
    core.submit("req-2", { username: "sam@example.net", password: "typed on the phone" });
    core.decline("req-3");
    const sent = JSON.stringify(chat.sent);
    for (const said of ["example.com", "example.net", LOGIN.username, LOGIN.password, LOGIN.title, "sam@example.net", "typed on the phone", loginId]) {
      expect(sent.includes(said), said).toBe(false);
    }
    expect(new Set(chat.sent.map((frame) => frame.type))).toEqual(new Set(["hello", "ping", "signin_answer", "signin_decline"]));
    const seals = chat.sent.flatMap((frame) => (frame.type === "signin_answer" ? [frame.sealed.length] : []));
    expect(new Set(seals).size).toBe(1);
  });
});

describe("a request for the sign-in link the site emailed (rule 739)", () => {
  type Maker = Awaited<ReturnType<typeof setup>>["request"];
  // The edge's request for a link: a code field with mail, and no fill, key or parts.
  const linkRequest = (request: Maker, requestId: string, more: Partial<SigninFrame> = {}): SigninFrame => {
    const { fill: _fill, key: _key, ...rest } = request(requestId, { field: "code", username: false, mail: true, origin: TOP, top: TOP, ...more });
    return { ...rest, link: true };
  };

  it("offers only the look in the person's mail, with no saved login, code or form", async () => {
    const { core, chat, request } = await setup({ minor: SIGNIN_LINK_MINOR });
    chat.feed(linkRequest(request, "req-1"));
    expect(core.card("req-1")).toMatchObject({ phase: "open", link: true, field: "code", site: "www.example.com", username: false });
    expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], mail: true, form: false });
  });

  it("asks your Sylo to look at the person's tap, and seals nothing", async () => {
    const { core, chat, request } = await setup({ minor: SIGNIN_LINK_MINOR });
    chat.feed(linkRequest(request, "req-1"));
    core.askMail("req-1");
    expect(core.card("req-1")?.mail).toBe("asking");
    expect(chat.sent.filter((frame) => frame.type === "signin_mail")).toEqual([expect.objectContaining({ requestId: "req-1" })]);
    // nothing a login or a code needs goes anywhere for it: no form, no saved login, no seed
    core.submit("req-1", { code: TYPED });
    await core.useSaved("req-1", "anything");
    expect(chat.sent.some((frame) => frame.type === "signin_answer")).toBe(false);
  });

  it("offers nothing on a site the person never fills, and asks no look there", async () => {
    const { core, chat, request, vault } = await setup({ minor: SIGNIN_LINK_MINOR });
    expect(await vault.addNeverFill("www.example.com")).toMatchObject({ ok: true });
    chat.feed(linkRequest(request, "req-1"));
    expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false });
    core.askMail("req-1");
    expect(chat.sent.some((frame) => frame.type === "signin_mail")).toBe(false);
  });

  it("is declined as any request is", async () => {
    const { core, chat, request } = await setup({ minor: SIGNIN_LINK_MINOR });
    chat.feed(linkRequest(request, "req-1"));
    expect(core.decline("req-1")).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "signin_decline")).toEqual([expect.objectContaining({ requestId: "req-1" })]);
  });
});

describe("capability signin_username: a step that asks for the email or username alone", () => {
  const asked = { field: "username", username: false } as const;

  it("offers the logins at the site that hold a username, with or without a password, and the form for the username alone", async () => {
    const { core, chat, request, vault } = await setup({ username: true });
    await vault.addLogin({ origin: ORIGIN }, { username: "bob@example.com", method: "social", provider: "Google" });
    await vault.addLogin({ origin: ORIGIN }, { password: "no name on this one" });
    chat.feed(request("req-1", asked));
    const card = core.card("req-1");
    expect(card).toMatchObject({ field: "username", username: false, offers: { form: true, seeds: [] } });
    expect(card?.offers.saved.map((login) => login.username).sort()).toEqual(["ana@example.com", "bob@example.com"]);
  });

  it("seals a saved login for the password field's target, so the core's check of the target holds", async () => {
    const { core, chat, request, loginId, opened } = await setup({ username: true });
    const frame = request("req-1", asked);
    chat.feed(frame);
    await core.useSaved("req-1", loginId);
    expect(chat.sent.some((sent) => sent.type === "signin_answer" && sent.requestId === "req-1")).toBe(true);
    expect(opened("req-1", { key: frame.key })).toMatchObject({ ok: true, contents: { kind: "login", username: LOGIN.username } });
  });

  it("seals a typed username with no password and offers no keep prompt; a password with it, or nothing, is refused", async () => {
    const { core, chat, request, opened } = await setup({ username: true });
    const first = request("req-1", { ...asked, origin: "https://shop.example.net", top: "https://shop.example.net" });
    chat.feed(first);
    core.submit("req-1", { username: "x", password: "typed on the phone" });
    core.submit("req-1", { username: "  " });
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "text" });
    core.submit("req-1", { username: "  sam@example.net " });
    const sealed = opened("req-1", { key: first.key, origin: "https://shop.example.net", top: "https://shop.example.net" });
    expect(sealed).toEqual({
      ok: true,
      contents: { kind: "login", origins: ["https://shop.example.net"], top: "https://shop.example.net", exp: NOW + 600_000, username: "sam@example.net" },
    });
    chat.feed({ ...first, state: "filling", mine: true }, { ...first, state: "filled", mine: true });
    expect(core.card("req-1")?.keep).toBeUndefined();
  });

  it("a password typed into a username request, and a username typed into a password request without a password, are refused", async () => {
    const { core, chat, request } = await setup({ username: true });
    chat.feed(request("req-1", { runId: "run-8" }));
    core.submit("req-1", { username: "ana@example.com" });
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "text" });
  });
});
