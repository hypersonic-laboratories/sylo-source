// A browser logging in through a phone signed in, both cores against a relay of the backend's routes, with the real crypto core on both sides,
// the browser's WebCrypto and IndexedDB stood in for by Node's WebCrypto and an IndexedDB in memory, and the phone's key module by Node's P-256
// keys: the browser shows its code, the phone types it, sees a browser asking in its own words and picks how long, approves with one tap and no fingerprint,
// and the browser connects to a Sylo that checks its proof against the account's chain. Then a "no", a check dismissed, a relay that swaps
// the offer or the transfer, a phone whose build carries no key-release key, "End it" from the phone, and what the browser keeps.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { PAIRING_APPROVAL_MS, PAIRING_JOINER_PER_MINUTE } from "@sylo/protocol/api/pairing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { HOME_COMPANION_MINOR } from "@sylo/protocol/client/home";
import { ChatSession } from "@sylo/protocol/client/session";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it, vi } from "vitest";
import { Connection } from "../chat/connection.ts";
import { ChatStore } from "../chat/store.ts";
import { CompanionCore } from "../companion/companion-core.ts";
import { webLoginEnder } from "../companion/end-login.ts";
import { companionHome } from "../companion/home-device.ts";
import { loginOfText } from "../companion/login.ts";
import { loginEndLine } from "../companion/login-words.ts";
import { indexedDbShelf, keptSessionKey } from "../companion/session-key.ts";
import { browserCrypto, fakeIndexedDb } from "../companion/test-companion.ts";
import { FakeSylo } from "../companion/test-sylo.ts";
import { AppDevice } from "../device/app-device.ts";
import { CryptoUnavailable } from "../device/open-crypto.ts";
import { type FakeKeysOptions, fakeKeys } from "../device/test-keys.ts";
import { FakeRelay, HomeWorld } from "../home/test-home.ts";
import { TicketShelf } from "../home/tickets.ts";
import { HomeReach } from "../home/transport.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { routineDevice } from "../routines/routine-device.ts";
import { APPROVE_STALL_MS, ApproveCore } from "./approver.ts";
import { BrowserJoinCore } from "./browser-join.ts";
import { hasHandedCode, takeHandedCode } from "./handoff.ts";
import { PAIRING_LINK_ROUTE, routeOpened } from "./link.ts";
import { type Relay, relay } from "./test-relay.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const HOURS_12 = 43_200_000;
const DAYS_30 = 2_592_000_000;
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const LABEL = "Chrome on macOS";
const PLACE = { country: "MX", region: "Mexico City", city: "Mexico City" };
const subtle = globalThis.crypto.subtle;

/** One clock for both sides and the relay, moved on by each poll's wait, which also lets timers run. */
function clock(start = START) {
  let at = start;
  return {
    now: () => at,
    /** Moves the clock on with nothing polling: a page left open. */
    skip: (ms: number) => {
      at += ms;
    },
    wait: async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

/** A device store that remembers every value it was ever given, as the browser's local storage would have held it. */
function recordingStore(): DeviceStore & { readonly written: Map<string, string[]>; readonly held: () => Map<string, string> } {
  const inner = memoryStore();
  const written = new Map<string, string[]>();
  const held = new Map<string, string>();
  return {
    written,
    held: () => held,
    get: (key) => inner.get(key),
    set: async (key, value) => {
      written.set(key, [...(written.get(key) ?? []), value]);
      held.set(key, value);
      await inner.set(key, value);
    },
    delete: async (key) => {
      held.delete(key);
      await inner.delete(key);
    },
  };
}

/** Waits until `ready` holds, letting the polls run; fails after `turns` of them. */
async function until(ready: () => boolean, turns = 600): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

/**
 * A phone of the account, a browser with nothing kept, the relay between them, and the key-release Worker the phone's build carries. With
 * `home`, the phone and the chain the backend holds are that world's: the Sylo lives on its computer, unless only the backend has heard so.
 */
async function world(
  options: { readonly checks?: FakeKeysOptions; readonly noKeySet?: boolean; readonly home?: HomeWorld; readonly guests?: "marks" | "refuses" | "off" } = {},
) {
  const time = clock(options.home?.now);
  const phoneKeys = fakeKeys(options.checks);
  const phone = options.home?.phone ?? (await AppDevice.open(memoryStore(), "staging", { now: time.now, crypto, keys: phoneKeys }));
  const checker = await crypto();
  const between: Relay = relay(checker, phone.genesis, time.now);
  between.heads.push(...(options.home?.heads.slice(1) ?? []));
  const worker = checker.createKeyRelease().keyRelease;
  const logged: Uint8Array[] = [];
  const web = { recipient: options.noKeySet === true ? undefined : worker.recipientPk, log: async (intent: Uint8Array) => void logged.push(intent) };
  const changed = { count: 0, ids: [] as string[] };
  const marked: { grant: string; label: string; grantsThen: number }[] = [];
  const approve = new ApproveCore({
    device: async () => phone.approver(web),
    backend: between.approver,
    ...(options.guests === undefined || options.guests === "off"
      ? {}
      : {
          guests: {
            available: async () => true,
            mark: async (grant: string, label: string) => {
              marked.push({ grant, label, grantsThen: between.grants.length });
              return options.guests === "marks";
            },
          },
        }),
    changed: (id) => {
      changed.count += 1;
      changed.ids.push(id);
    },
    now: time.now,
    wait: time.wait,
  });
  const indexedDb = fakeIndexedDb();
  const store = recordingStore();
  const companion = new CompanionCore({
    store,
    shelf: indexedDbShelf(indexedDb.factory),
    crypto: browserCrypto,
    subtle,
    now: time.now,
    storageManager: { persist: async () => true },
  });
  const join = new BrowserJoinCore({
    crypto: browserCrypto,
    companion,
    backend: between.joiner,
    label: () => LABEL,
    linkHost: () => STAGING_LINK_HOST,
    now: time.now,
    wait: time.wait,
  });
  return { time, phone, phoneKeys, checker, relay: between, worker, logged, marked, approve, indexedDb, store, companion, join, changed };
}

type World = Awaited<ReturnType<typeof world>>;

/** The browser shows its code; the phone types it and waits on the sheet. */
async function browserShows(w: World): Promise<string> {
  w.join.show();
  await until(() => w.join.getSnapshot().step === "showing");
  const code = w.join.getSnapshot().code ?? "";
  w.approve.type();
  w.approve.setTyped(code);
  w.approve.submit();
  await until(() => w.approve.getSnapshot().step === "asking" || w.approve.getSnapshot().step === "ended");
  return code;
}

async function loggedIn(w: World): Promise<void> {
  w.approve.approve();
  await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
}

/** Your Sylo, holding the account's chain as the relay stores it and an activation of its own. */
function syloOf(w: World): FakeSylo {
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [...w.relay.heads], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return new FakeSylo({ syloChain: opened.chain, activation: sylo.createActivation() }, w.time.now);
}

/** The browser's chat with your Sylo, proving each connection with its kept login. */
function chatOf(w: World, sylo: FakeSylo): ChatStore {
  return new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    companion: { prove: (activationKey, challenge) => w.companion.prove(activationKey, challenge), ended: (how) => void w.companion.end(how) },
    socket: sylo.socket,
    random: () => 0.5,
    now: w.time.now,
  });
}

/** The grant the browser kept, decoded. */
function keptGrant(w: World) {
  const kept = JSON.parse(w.store.held().get("sylo.companion") ?? "{}") as { readonly grant?: string };
  const bytes = decodeBase64url(kept.grant ?? "") ?? new Uint8Array();
  const decoded = w.checker.decodeObject("intent", bytes);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return { bytes, id: decoded.id, object: decoded.object };
}

function expectNothingKept(w: World): void {
  expect(w.store.held().size).toBe(0);
  expect(w.indexedDb.records()).toEqual([]);
  expect(w.companion.getSnapshot().state).toBe("none");
}

describe("a browser logs in through a phone signed in", () => {
  it("is granted no epoch of talk-box, which the phone's head lists (crypto objects rules 116 and 371)", async () => {
    const w = await world();
    const added = w.phone.headAddingEpochs(["talk-box"]);
    await added?.keep();
    w.relay.heads.push(added?.head ?? new Uint8Array());
    await browserShows(w);
    await loggedIn(w);
    const scopes = keptGrant(w).object.scopes as readonly { readonly scope: string }[];
    expect(scopes.map((entry) => entry.scope)).toEqual(["connectors", "conversation", "core", "files"]);
  });

  it("shows its code; the phone types it, sees a browser asking in its own words with My computer already chosen, approves with one tap and no Face ID; it connects", async () => {
    const w = await world();
    const code = await browserShows(w);
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    expect(w.approve.getSnapshot().asking).toEqual({ kind: "browser", label: LABEL, place: PLACE });
    expect(w.approve.getSnapshot().length).toBe("mine");
    expect(w.join.getSnapshot().step).toBe("waiting");
    const approvedAt = w.time.now();
    expect(w.changed.count).toBe(0);
    await loggedIn(w);
    // the phone's device list is told when the backend lists the login, and again when the browser has claimed it
    expect(w.changed.count).toBe(2);
    expect(w.changed.ids[0]).toBe(w.changed.ids[1]);
    expect(w.changed.ids[0]).toBe(encodeBase64url(keptGrant(w).id));

    // The grant and the approval's proof were signed with the background key: the person was asked for nothing.
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.phoneKeys.holds).toEqual([]);
    const grant = keptGrant(w);
    const key = await keptSessionKey(indexedDbShelf(w.indexedDb.factory), subtle);
    expect(grant.object).toMatchObject({ kind: "web", account: w.phone.account(), reads: 1_000_000, releases: 100_000 });
    expect(grant.object.browser).toEqual(key?.publicKey);
    expect(grant.object.scopes).toEqual([
      { scope: "connectors", epoch: 1 },
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
      { scope: "files", epoch: 1 },
    ]);
    expect(Number(grant.object.exp) - Number(grant.object.nbf)).toBe(DAYS_30);
    expect(Number(grant.object.nbf)).toBeGreaterThanOrEqual(approvedAt);
    expect(w.companion.getSnapshot()).toMatchObject({ state: "kept", exp: Number(grant.object.exp), user: "user-1" });
    // The backend registered the grant with a deposit held for it, which opens at the key-release Worker; the phone logged its intent entry.
    expect(w.relay.grants).toEqual([grant.bytes]);
    const deposit = w.relay.deposits.get(encodeBase64url(grant.id))?.deposit ?? new Uint8Array();
    const chain = w.checker.openChain({ heads: [...w.relay.heads], pinned: null });
    if (!chain.ok) {
      throw new Error(chain.code);
    }
    // The phone's head lists `profile`, the browser's logins, which a grant never names: a browser holds no keys and gets none of them.
    expect(chain.chain.last().scopes.map((entry) => entry.scope)).toContain("profile");
    expect(w.worker.openDeposit({ chain: chain.chain, intent: grant.bytes, cancelled: [], now: w.time.now(), deposit })).toMatchObject({
      ok: true,
      kind: "web",
    });
    expect(w.logged).toEqual([grant.bytes]);
    // A browser joins no device: the account's chain is as it was.
    expect(w.relay.heads).toHaveLength(1);
    expect(w.relay.registered).toEqual([]);

    const sylo = syloOf(w);
    const chat = chatOf(w, sylo);
    chat.send("hello from the browser");
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    expect(sylo.received[0]?.map((frame) => frame.type)).toEqual(["hello", "companion", "ping", "send"]);
    await vi.waitFor(() => expect(chat.getSnapshot().items.filter((item) => item.kind === "person" && item.status === "sent")).toHaveLength(1));
    chat.stop();
  });

  it("a Mac with no camera shows its own code first, then Type a code: it enters the browser's code, and the login is approved as on a phone, asking nothing more", async () => {
    const w = await world();
    // the desktop app opens Add a device on its own code (screens/pairing/add.tsx), as the QA run found it
    w.approve.show();
    await until(() => w.approve.getSnapshot().step === "showing");
    expect(w.approve.getSnapshot().role).toBe("show");
    // the browser shows its code beside it
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const code = w.join.getSnapshot().code ?? "";
    // Type a code: the field, empty, and the Mac's own code no longer on show
    w.approve.type();
    expect(w.approve.getSnapshot()).toMatchObject({ step: "typing", role: "type", typed: "" });
    expect(w.approve.getSnapshot().code).toBeUndefined();
    w.approve.setTyped(code);
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking" || w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot()).toMatchObject({ step: "asking", asking: { kind: "browser", label: LABEL, place: PLACE }, length: "mine" });
    // nothing was approved by typing alone, and nothing was asked before the person approves
    expect(w.join.getSnapshot().step).toBe("waiting");
    expect(w.relay.grants).toEqual([]);
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
    // the same check the phone path has: the sheet's Approve, and the keys' own prompts (none for a web login), never fewer
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.relay.grants).toEqual([keptGrant(w).bytes]);
  });

  it("a typed code that is not the browser's finds nothing, and approves nothing", async () => {
    const w = await world();
    w.approve.show();
    await until(() => w.approve.getSnapshot().step === "showing");
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    w.approve.type();
    w.approve.setTyped("K7MPQ-9WX4J");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().step).toBe("showing");
    expect(w.relay.grants).toEqual([]);
    expect(w.store.held().size).toBe(0);
    expect(w.indexedDb.records()).toEqual([]);
  });

  it("names the login in a sealed record of its grant, with the browser's own label and where it was seen, written once it is approved", async () => {
    const w = await world();
    await browserShows(w);
    await loggedIn(w);
    const grant = keptGrant(w);
    const id = encodeBase64url(grant.id);
    const sealed = w.relay.records.get(`login/${id}`);
    expect(sealed).toBeDefined();
    // sealed authenticated to `core` at the record's own address and first version, as every device of the account opens it (rule 138)
    const seam = w.phone.devices();
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "login", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toEqual({ label: LABEL, place: PLACE });
    expect(seam.openRecord("core", { use: "record", scope: "core", kind: "login", id, version: 2 }, sealed ?? new Uint8Array())).toBeUndefined();
    expect(w.relay.asked.indexOf("post_changeset 200")).toBeGreaterThan(w.relay.asked.indexOf("post_approval 200"));
    // nothing names the login in the clear: the record holds no label or place a reader without the account's keys could see
    const clear = new TextDecoder().decode(sealed ?? new Uint8Array());
    expect(clear).not.toContain(LABEL);
    expect(clear).not.toContain(PLACE.city);
  });

  it("names the login by the computer the person typed on the sheet, as their own name, and a blank name leaves the browser's", async () => {
    const w = await world();
    await browserShows(w);
    w.approve.nameComputer("  Studio\nMac  ");
    expect(w.approve.getSnapshot().computer).toBe("  Studio\nMac  ");
    await loggedIn(w);
    const id = encodeBase64url(keptGrant(w).id);
    const sealed = w.relay.records.get(`login/${id}`);
    const seam = w.phone.devices();
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "login", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toEqual({ label: "Studio Mac", place: PLACE, own: true });
  });

  it("keeps the browser's own name when the computer's name was left blank", async () => {
    const w = await world();
    await browserShows(w);
    w.approve.nameComputer("   ");
    await loggedIn(w);
    const id = encodeBase64url(keptGrant(w).id);
    const sealed = w.relay.records.get(`login/${id}`);
    const seam = w.phone.devices();
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "login", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toEqual({ label: LABEL, place: PLACE });
  });

  it("logs the browser in all the same when the record can't be written", async () => {
    const w = await world();
    Object.assign(w.relay.approver, { changeset: async () => ({ ok: false, code: "unavailable" }) });
    await browserShows(w);
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
    expect([...w.relay.records.keys()]).toEqual([]);
  });

  it("picking Shared computer, the login lasts 12 hours", async () => {
    const w = await world();
    await browserShows(w);
    w.approve.choose("shared");
    expect(w.approve.getSnapshot().length).toBe("shared");
    await loggedIn(w);
    const grant = keptGrant(w);
    expect(Number(grant.object.exp) - Number(grant.object.nbf)).toBe(HOURS_12);
  });

  it("offers Full access or Guest only where the deployment takes a mark, with Full access chosen", async () => {
    const offered = await world({ guests: "marks" });
    await browserShows(offered);
    await until(() => offered.approve.getSnapshot().guests === true);
    expect(offered.approve.getSnapshot().access).toBe("full");
    const none = await world();
    await browserShows(none);
    expect(none.approve.getSnapshot().guests).toBeUndefined();
    none.approve.chooseAccess("guest");
    expect(none.approve.getSnapshot().access).toBe("full");
  });

  it("marks the grant a guest's at the Sylo before the grant is released to the browser", async () => {
    const w = await world({ guests: "marks" });
    await browserShows(w);
    await until(() => w.approve.getSnapshot().guests === true);
    w.approve.chooseAccess("guest");
    await loggedIn(w);
    expect(w.marked).toEqual([{ grant: encodeBase64url(keptGrant(w).id), label: "Guest", grantsThen: 0 }]);
  });

  it("marks nothing when Full access stays chosen", async () => {
    const w = await world({ guests: "marks" });
    await browserShows(w);
    await until(() => w.approve.getSnapshot().guests === true);
    await loggedIn(w);
    expect(w.marked).toEqual([]);
  });

  it("releases nothing to the browser when the Sylo does not take the mark", async () => {
    const w = await world({ guests: "refuses" });
    await browserShows(w);
    await until(() => w.approve.getSnapshot().guests === true);
    w.approve.chooseAccess("guest");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("guest_mark");
    expect(w.relay.grants).toEqual([]);
  });

  it("its QR, opened on the phone by the camera, hands the code to Add a device, which finds the browser and asks for a web login", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const { code, link } = w.join.getSnapshot();
    expect(link).toBe(`https://${STAGING_LINK_HOST}/p#${code?.replace("-", "")}`);
    // the system hands the link to the app (src/app/+native-intent.ts); its code goes to the pairing screens in memory, and /p opens them
    expect(routeOpened(link ?? "", "staging")).toBe(PAIRING_LINK_ROUTE);
    expect(hasHandedCode()).toBe(true);
    // Add a device takes the handed code as the hooks start it (use-pairing.ts): typed and submitted
    w.approve.type();
    w.approve.setTyped(takeHandedCode() ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking" || w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot()).toMatchObject({ step: "asking", asking: { kind: "browser", label: LABEL, place: PLACE }, length: "mine" });
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("says no: the browser hears it in its own words, and keeps nothing", async () => {
    const w = await world();
    await browserShows(w);
    w.approve.decline();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended).toEqual({ code: "declined", line: "Your phone said no, so this browser isn't logged in." });
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.line).toBe("You said no. The browser isn't logged in.");
    await until(() => w.indexedDb.records().length === 0);
    expectNothingKept(w);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.phoneKeys.prompts).toEqual([]);
  });

  it("ends in its own words when the crypto core won't open: a core that didn't load says reload, a browser without WebAssembly says another browser, and the next start asks again", async () => {
    const w = await world();
    for (const [error, code, line] of [
      [
        new CryptoUnavailable("not served (HTTP 200 text/html)", { reason: "load" }),
        "no_core",
        "Sylo's login code didn't load in this browser. Reload the page to try again.",
      ],
      [
        new CryptoUnavailable("no WebAssembly", { reason: "no_webassembly" }),
        "no_device",
        "This browser can't run what Sylo's login needs. Try another browser.",
      ],
    ] as const) {
      const opening = vi.fn(async () => {
        throw error;
      });
      const join = new BrowserJoinCore({
        crypto: opening,
        companion: w.companion,
        backend: w.relay.joiner,
        label: () => LABEL,
        now: w.time.now,
        wait: w.time.wait,
      });
      join.show();
      await until(() => join.getSnapshot().step === "ended");
      expect(join.getSnapshot().ended).toEqual({ code, line });
      join.retry();
      await until(() => opening.mock.calls.length === 2);
      await until(() => join.getSnapshot().step === "ended");
      expect(join.getSnapshot().ended).toEqual({ code, line });
      join.dispose();
    }
    expect(w.indexedDb.records()).toEqual([]);
    expect(w.relay.deposits.size).toBe(0);
  });

  it("asks nothing even where each signature would ask on its own, as on Android", async () => {
    const w = await world({ checks: { holds: false } });
    await browserShows(w);
    await loggedIn(w);
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("a request left open past its time ends as expired when Approve is tapped: no fingerprint, nothing deposited or granted, and one tap starts over", async () => {
    const w = await world();
    const code = await browserShows(w);
    expect(w.approve.getSnapshot().step).toBe("asking");
    // the page sits open past the backend's time for an approval (rule 128)
    w.time.skip(PAIRING_APPROVAL_MS + 1000);
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended).toEqual({ code: "expired", line: "This request expired. Scan the code again." });
    expect(w.approve.getSnapshot().length).toBeUndefined();
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.relay.grants).toEqual([]);
    expect(w.logged).toEqual([]);
    // Scan again: the phone is back to taking a code, and a new browser code approves as usual
    w.approve.retry();
    expect(w.approve.getSnapshot()).toMatchObject({ step: "typing", role: "type" });
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing" && w.join.getSnapshot().code !== code);
    w.approve.setTyped(w.join.getSnapshot().code ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking");
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("an Approve that stalls before anything is signed, the request never read back, says it didn't finish after two minutes instead of spinning, and drops a late answer", async () => {
    const w = await world({ checks: { holds: false } });
    await browserShows(w);
    // the request is never read back, so nothing is signed or deposited
    const stuck = new Promise<never>(() => undefined);
    vi.spyOn(w.relay.approver, "get").mockImplementation(() => stuck);
    const spy = vi.spyOn(w.relay.approver, "deposit");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "approving");
    await w.time.wait(APPROVE_STALL_MS - 10_000);
    expect(w.approve.getSnapshot().step).toBe("approving");
    await w.time.wait(20_000);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("stalled");
    expect(w.approve.getSnapshot().ended?.line).toBe("That didn't finish, so nothing was added. Scan the code again.");
    expect(spy).not.toHaveBeenCalled();
    expect(w.relay.grants).toEqual([]);
  });

  it("a login whose deposit or approval is answered slowly, past two minutes, still logs in: it is never declined and never says nothing was added", async () => {
    const w = await world({ checks: { holds: false } });
    await browserShows(w);
    // the deposit is answered after the two minutes are up; the approval after, a little later still
    let late = false;
    const slow = async <T>(answer: Promise<T>): Promise<T> => {
      const answered = await answer;
      if (!late) {
        late = true;
        w.time.skip(APPROVE_STALL_MS + 5000);
      }
      for (let turn = 0; turn < 3; turn += 1) {
        await w.time.wait(2000);
      }
      return answered;
    };
    const deposit = w.relay.approver.deposit.bind(w.relay.approver);
    const approve = w.relay.approver.approve.bind(w.relay.approver);
    vi.spyOn(w.relay.approver, "deposit").mockImplementation((...args) => slow(deposit(...args)));
    vi.spyOn(w.relay.approver, "approve").mockImplementation((...args) => slow(approve(...args)));
    const declined = vi.spyOn(w.relay.approver, "decline");
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "added" || w.approve.getSnapshot().step === "ended", 2000);
    expect(w.approve.getSnapshot().ended).toBeUndefined();
    expect(w.approve.getSnapshot().step).toBe("added");
    expect(declined).not.toHaveBeenCalled();
    await until(() => w.join.getSnapshot().step === "joined", 2000);
    expect(w.relay.grants).toHaveLength(1);
    expect(w.logged).toHaveLength(1);
  });

  it("a phone whose build carries no key-release key approves no web login, and says why", async () => {
    const w = await world({ noKeySet: true });
    await browserShows(w);
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended).toEqual({
      code: "no_key_set",
      line: "This version can't approve a web login yet. Update the app, then try again.",
    });
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("declined");
    expect(w.relay.grants).toEqual([]);
  });
});

/**
 * The times of the browser's joiner's requests to the backend (rule 127), as the relay gets them, and of its polls among them; the edge's
 * place token isn't one.
 */
function joinerTimes(w: World): { readonly all: number[]; readonly polls: number[] } {
  const all: number[] = [];
  const polls: number[] = [];
  const joiner = w.relay.joiner;
  const counted =
    <A extends unknown[], R>(call: (...args: A) => R, also?: number[]) =>
    (...args: A): R => {
      all.push(w.time.now());
      also?.push(w.time.now());
      return call(...args);
    };
  Object.assign(joiner, { post: counted(joiner.post), find: counted(joiner.find), offer: counted(joiner.offer), poll: counted(joiner.poll, polls) });
  return { all, polls };
}

/** The shortest time between two polls in a row. */
function shortestGap(times: readonly number[]): number {
  return Math.min(...times.slice(1).map((at, index) => at - (times[index] ?? 0)));
}

/** The most requests in any minute, as rule 127's limit counts them. */
function busiestMinute(times: readonly number[]): number {
  return Math.max(0, ...times.map((from) => times.filter((at) => at >= from && at < from + 60_000).length));
}

/** A relay whose joiner's routes answer `rate_limited` instead, with a `Retry-After` of `retryAfter`, on the calls `refuse` picks. */
function limiting(w: World, route: "post" | "offer" | "poll", refuse: (call: number) => boolean, retryAfter: number): { readonly refusedAt: number[] } {
  const refusedAt: number[] = [];
  const joiner = w.relay.joiner;
  const real = joiner[route] as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  Object.assign(joiner, {
    [route]: (...args: unknown[]) => {
      calls += 1;
      if (refuse(calls)) {
        refusedAt.push(w.time.now());
        return Promise.resolve({ ok: false, code: "rate_limited", retryAfter });
      }
      return real(...args);
    },
  });
  return { refusedAt };
}

describe("a browser's wait, within the backend's limit", () => {
  it("polls every 2 seconds: a join through its codes' whole lives and the approval's whole time stays well under one address's limit", async () => {
    const w = await world();
    const times = joinerTimes(w);
    w.join.show();
    // Nobody types the first code: it lapses and the browser renews it. The phone types the second one as it is about to lapse too.
    await until(() => w.time.now() > START + 60_000 && w.join.getSnapshot().step === "showing", 5000);
    const renewed = w.join.getSnapshot();
    await until(() => w.time.now() >= (renewed.expires ?? 0) - 4000, 5000);
    w.approve.type();
    w.approve.setTyped(renewed.code ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking");
    // The person takes two minutes on the sheet, while the browser polls on.
    const asked = w.time.now();
    await until(() => w.time.now() >= asked + 120_000, 5000);
    expect(w.join.getSnapshot().step).toBe("waiting");
    await loggedIn(w);

    expect(shortestGap(times.polls)).toBeGreaterThanOrEqual(2000);
    expect(busiestMinute(times.all)).toBeLessThanOrEqual(31);
    // Four people logging in behind one office's address at once still fit.
    expect(4 * busiestMinute(times.all)).toBeLessThanOrEqual(PAIRING_JOINER_PER_MINUTE);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("waits out a rate_limited in the middle of the wait for the approval, for its Retry-After, and logs in", async () => {
    const w = await world();
    await browserShows(w);
    const times = joinerTimes(w);
    const { refusedAt } = limiting(w, "poll", (call) => call === 3, 30_000);
    await until(() => refusedAt.length === 1 && times.polls.some((at) => at > (refusedAt[0] ?? 0)), 2000);
    expect(w.join.getSnapshot().step).toBe("waiting");
    expect(times.polls.find((at) => at > (refusedAt[0] ?? 0))).toBe((refusedAt[0] ?? 0) + 30_000);
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("waits out a rate_limited while its code shows, and on the offer, and logs in", async () => {
    const w = await world();
    const polls = limiting(w, "poll", (call) => call === 1, 5000);
    const offers = limiting(w, "offer", (call) => call === 1, 5000);
    w.join.show();
    await until(() => polls.refusedAt.length === 1);
    expect(w.join.getSnapshot().step).toBe("showing");
    w.approve.type();
    w.approve.setTyped(w.join.getSnapshot().code ?? "");
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking");
    expect(offers.refusedAt).toHaveLength(1);
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("shows no code while making one is refused rate_limited, and shows a new one once the wait is out", async () => {
    const w = await world();
    const { refusedAt } = limiting(w, "post", (call) => call === 1, 20_000);
    w.join.show();
    await until(() => refusedAt.length === 1);
    expect(w.join.getSnapshot()).toEqual({ step: "starting" });
    await until(() => w.join.getSnapshot().step === "showing");
    expect(w.join.getSnapshot().expires).toBe(START + 20_000 + 60_000);
    const code = w.join.getSnapshot().code ?? "";
    w.approve.type();
    w.approve.setTyped(code);
    w.approve.submit();
    await until(() => w.approve.getSnapshot().step === "asking");
    await loggedIn(w);
    expect(w.companion.getSnapshot().state).toBe("kept");
  });

  it("starting again while it waits leaves one loop: only the new pairing is polled, every 2 seconds", async () => {
    const w = await world();
    const polled: string[] = [];
    const times = joinerTimes(w);
    const poll = w.relay.joiner.poll;
    Object.assign(w.relay.joiner, {
      poll: (pairing: Uint8Array, ticket: Uint8Array) => {
        polled.push(encodeBase64url(pairing));
        return poll(pairing, ticket);
      },
    });
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    w.join.retry();
    w.join.retry();
    await until(() => polled.length >= 10, 2000);
    const latest = polled.at(-1);
    expect(polled.slice(-8).every((id) => id === latest)).toBe(true);
    expect(shortestGap(times.polls.slice(-8))).toBeGreaterThanOrEqual(2000);
  });
});

describe("a relay that swaps what it carries, for a browser", () => {
  it("swapping the offer for another pairing's: the phone opens nothing, asks nothing, and the browser keeps nothing", async () => {
    const w = await world();
    const stranger = await crypto();
    const made = stranger.createPairing({ kind: "browser", me: "joiner", exp: START + 60_000 });
    const other = stranger.joinPairing({ kind: "browser", initiator: "joiner", exp: START + 60_000, pairing: made.id, secret: made.secret });
    expect(made.pairing.finish({ peer: other.share, now: START }).ok).toBe(true);
    const theirs = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const box = made.pairing.offerBrowser({ label: "Not yours", browser: new Uint8Array(await subtle.exportKey("raw", theirs.publicKey)) });
    if (!box.ok) {
      throw new Error(box.code);
    }
    w.relay.tampering.offer = () => box.box;
    await browserShows(w);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(["wrong_pairing", "wrong_code"]).toContain(w.approve.getSnapshot().ended?.code);
    expect(w.phoneKeys.prompts).toEqual([]);
    await until(() => w.join.getSnapshot().step === "ended" && w.indexedDb.records().length === 0);
    expectNothingKept(w);
  });

  it("swapping the transfer: the browser opens nothing and keeps nothing, not even the key it made", async () => {
    const w = await world();
    w.relay.tampering.transfer = (sealed) => {
      const changed = sealed.slice();
      const middle = Math.floor(changed.length / 2);
      changed[middle] = (changed[middle] ?? 0) ^ 1;
      return changed;
    };
    await browserShows(w);
    w.approve.approve();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("open_failed");
    await until(() => w.indexedDb.records().length === 0);
    expectNothingKept(w);
  });
});

describe("what the browser keeps", () => {
  it("holds no key material of the person's: its login is public or bearer-only, and its session key can't be read out", async () => {
    const w = await world();
    await browserShows(w);
    await loggedIn(w);
    // Everything the page's storage was ever given: one login, whose members are the account, the grant and its id and end, the session, and
    // the pin the transfer's head gave (crypto objects rule 285), public: a head's seq and id and where it says the Sylo lives.
    expect([...w.store.written.keys()]).toEqual(["sylo.companion"]);
    const kept = JSON.parse(w.store.held().get("sylo.companion") ?? "{}") as Record<string, unknown>;
    expect(Object.keys(kept).sort()).toEqual(["account", "exp", "grant", "id", "pin", "session", "user"]);
    expect(kept.pin).toMatchObject({ seq: expect.any(Number), home: null });
    // The grant opens nothing: it names the browser's key and the scopes, and carries no secret (the transfer carries no ARK for a browser).
    const grant = keptGrant(w);
    expect(Object.keys(grant.object).sort()).toEqual([
      "account",
      "browser",
      "bundle",
      "by",
      "exp",
      "ext",
      "kind",
      "nbf",
      "nonce",
      "reads",
      "releases",
      "scopes",
      "type",
      "v",
    ]);
    // it says `view`, so this browser's session key may sign a view of the person's own Chrome under it (crypto objects spec, rules 116 and 287)
    expect(grant.object.ext).toEqual({ view: true });
    // IndexedDB holds the session key as WebCrypto made it, non-extractable: its private half never reaches the page.
    const records = w.indexedDb.records() as { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey }[];
    expect(records).toHaveLength(1);
    expect(records[0]?.privateKey.extractable).toBe(false);
    await expect(subtle.exportKey("pkcs8", records[0]?.privateKey as CryptoKey)).rejects.toThrow();
    await expect(subtle.exportKey("jwk", records[0]?.privateKey as CryptoKey)).rejects.toThrow();
  });
});

describe("End it, from the phone", () => {
  it("cancels the grant at your Sylo, which refuses the browser's next proof, and the browser forgets its login and key", async () => {
    const w = await world();
    await browserShows(w);
    await loggedIn(w);
    const grant = keptGrant(w);
    const sylo = syloOf(w);
    const verifier = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = verifier.openChain({ heads: [...w.relay.heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const posted: string[] = [];
    // The edge's cancel route as both objects answer it: your Sylo checks the statement against its chain and records what it names.
    const edge = async (url: string, init: RequestInit): Promise<Response> => {
      posted.push(new URL(url).pathname);
      const body = JSON.parse(String(init.body ?? "{}")) as { readonly cancel?: string };
      const verified = opened.chain.verifyCancel(decodeBase64url(body.cancel ?? "") ?? new Uint8Array());
      if (!verified.ok || verified.names !== "intent" || !(verified.target instanceof Uint8Array)) {
        return Response.json({ sylo: { cancel: verified.ok ? "invalid_object" : verified.code } });
      }
      sylo.cancelled.push({ intent: verified.target });
      return Response.json({ sylo: { cancel: "recorded" }, keyrelease: { cancel: "recorded" } });
    };
    const cancels = routineDevice(async () => w.phone, {
      origin: "https://api.example.com",
      backendToken: async () => "t".repeat(40),
      edgeOrigin: "https://edge.example.com",
      recipient: w.worker.recipientPk,
      store: memoryStore(),
      fetch: edge,
      now: w.time.now,
    });
    const endIt = webLoginEnder(cancels);
    expect(endIt.isAvailable).toBe(true);
    expect(await endIt.end("not-a-grant")).toBe("failed");
    expect(posted).toEqual([]);
    expect(await endIt.end(encodeBase64url(grant.id))).toBe("ended");
    expect(posted).toEqual([`/v1/cancel/${encodeBase64url(w.phone.account())}`]);
    expect(sylo.cancelled).toEqual([{ intent: grant.id }]);

    const chat = chatOf(w, sylo);
    chat.start();
    await vi.waitFor(() => expect(w.companion.getSnapshot()).toEqual({ state: "none", ended: { reason: "refused", code: "cancelled" } }));
    await vi.waitFor(() => expect(chat.getSnapshot().status.kind).toBe("stopped"));
    await until(() => w.indexedDb.records().length === 0);
    expect(w.store.held().size).toBe(0);
  });
});

describe("a browser logs in while the Sylo lives on the person's computer (backend API spec, rules 136 and 163)", () => {
  /** The browser's chat with its Sylo through `through`, as a companion reaching a computer: its session and its connection. */
  function homeChat(home: HomeWorld, through: FakeRelay, device: ReturnType<typeof companionHome>) {
    let ids = 0;
    const session = new ChatSession({ afterSeq: 0, newId: () => `msg-${++ids}`, now: () => home.now, companion: true });
    const reach = new HomeReach({
      device: () => device,
      tickets: new TicketShelf(),
      pending: () => session.pending,
      minor: HOME_COMPANION_MINOR,
      newId: () => `rec-${++ids}`,
      now: () => home.now,
    });
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: async () => "token",
      session,
      onStep: () => reach.outboxChanged(),
      onStatus: () => undefined,
      socket: reach.wrap(through.factory),
      backoffMs: [60_000],
    });
    return { session, connection };
  }

  it("is approved with no deposit, by a build with no key-release key too, pins the computer, and proves its channel there under its grant", async () => {
    const home = await HomeWorld.make();
    const w = await world({ home, noKeySet: true });
    await browserShows(w);
    await loggedIn(w);
    const grant = keptGrant(w);
    // Nothing deposited, nor asked to be: the computer's keeper releases the grant's keys (key release spec, rule 60).
    expect(w.relay.deposits.size).toBe(0);
    expect(w.relay.asked.filter((asked) => asked.startsWith("put_deposit"))).toEqual([]);
    expect(w.relay.grants).toEqual([grant.bytes]);
    expect(w.logged).toEqual([grant.bytes]);
    const login = loginOfText(w.store.held().get("sylo.companion"));
    expect(login?.pin?.home).toBe(encodeBase64url(home.mac.info().id));

    // Through the relay to the computer's runtime, which checks the channel proof under this grant before its keeper is asked anything.
    const key = await keptSessionKey(indexedDbShelf(w.indexedDb.factory), subtle);
    if (login === undefined || key === undefined) {
      throw new Error("no login kept");
    }
    const device = companionHome({ crypto: await crypto(), login, key, now: () => home.now, keepPin: async () => undefined });
    if (device === undefined) {
      throw new Error("no companion part");
    }
    const relayed = new FakeRelay(home);
    relayed.grant = grant.bytes;
    const chat = homeChat(home, relayed, device);
    chat.connection.start();
    await vi.waitFor(() => expect(chat.session.isOpen).toBe(true));
    expect(relayed.proven).toEqual([`grant:${encodeBase64url(grant.id)}`]);
    expect(relayed.helloGrants).toEqual([login.grant]);
    chat.connection.stop();
  });

  it("goes on with no deposit when the backend says the Sylo moved to the computer before this phone read it", async () => {
    const home = await HomeWorld.make({ home: false });
    // The head naming the computer is stored, and this phone hasn't read it yet: it still deposits, which the backend refuses.
    expect(await home.phone.adoptChain([...home.heads])).toBe(true);
    home.homeOn(home.mac);
    expect(home.phone.livesAtHome()).toBe(false);
    const w = await world({ home });
    await browserShows(w);
    await loggedIn(w);
    expect(w.relay.asked.filter((asked) => asked.startsWith("put_deposit") || asked.startsWith("post_approval"))).toEqual([
      "put_deposit home_account",
      "post_approval 200",
    ]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.relay.grants).toEqual([keptGrant(w).bytes]);
  });

  it("ends deposit_not_found, granting nothing, when the backend already has the Sylo back in the cloud and this phone hasn't read it", async () => {
    const home = await HomeWorld.make();
    // The head bringing the Sylo back is stored, and this phone hasn't read it yet: it still sends no deposit, which the backend now needs.
    expect(await home.phone.adoptChain([...home.heads])).toBe(true);
    home.homeOn(null);
    expect(home.phone.livesAtHome()).toBe(true);
    const w = await world({ home });
    await browserShows(w);
    w.approve.approve();
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("deposit_not_found");
    expect(w.relay.asked.filter((asked) => asked.startsWith("put_deposit") || asked.startsWith("post_approval"))).toEqual(["post_approval deposit_not_found"]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.relay.grants).toEqual([]);
  });

  it("is refused no_deposit once the Sylo is back in the cloud, and the browser forgets its login and asks to log in again", async () => {
    const w = await world({ home: await HomeWorld.make() });
    await browserShows(w);
    await loggedIn(w);
    // Back in the cloud the key-release Worker holds no deposit for a grant approved at home, and refuses its redemption.
    const sylo = syloOf(w);
    sylo.refuseNext.push("no_deposit");
    const chat = chatOf(w, sylo);
    chat.start();
    await vi.waitFor(() => expect(w.companion.getSnapshot()).toEqual({ state: "none", ended: { reason: "refused", code: "no_deposit" } }));
    expect(loginEndLine({ reason: "refused", code: "no_deposit" })).toBe("This login stopped working, so you were logged out. Log in again.");
    await until(() => w.indexedDb.records().length === 0);
    expect(w.store.held().size).toBe(0);
    chat.stop();
  });
});
