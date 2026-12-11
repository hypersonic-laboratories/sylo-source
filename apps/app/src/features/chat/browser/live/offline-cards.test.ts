// What is open, drawn from the kept chat on a launch with no connection (#1687), held to three rules the owner's device runs showed:
// - nothing acts on its own on a card no connection has named (a look routine is signed only once the sync names it);
// - a card states no fact it cannot know: with the vault's keys unavailable (offline, the session cannot be renewed) it names the place from the
//   request and the kept computers list, and says "can't be opened", never "no saved login";
// - what is open never costs the chat its words: it has its own budget, and the oldest open items go first.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, PROTOCOL_MINOR, type RoutineCardFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "../../../../core/chat/connection.ts";
import { fitOpen, KEEP_BYTES, KEPT_VERSION, type KeptChat, OPEN_BYTES } from "../../../../core/chat/kept-chat.ts";
import { ChatStore } from "../../../../core/chat/store.ts";
import { memoryStore } from "../../../../core/platform/device-store.ts";
import type { RoutineDevice } from "../../../../core/routines/routine-device.ts";
import { RoutinesCore } from "../../../../core/routines/routines-core.ts";
import { vaultRecords } from "../../../../core/vault/records.ts";
import { SigninCore } from "../../../../core/vault/signin-core.ts";
import { fakeAccount, fakeVaultBackend } from "../../../../core/vault/test-vault.ts";
import { VaultCore } from "../../../../core/vault/vault-core.ts";
import { withheldText } from "../../../../ui/useBiometryName.ts";
import { isChosenUnseen, trayLine } from "../../cards/requests/sign-in-tray.ts";
import { signInTitle } from "../../cards/requests/sign-in-where.ts";
import { liveFacts } from "../../cards/requests/signin-facts.ts";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-local-authentication", () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  supportedAuthenticationTypesAsync: async () => [],
  getEnrolledLevelAsync: async () => 0,
}));

const AT = Date.UTC(2026, 9, 31, 20, 0, 0);

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }
}

function store(kept?: KeptChat) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => Date.now(),
    ...(kept === undefined ? {} : { kept }),
  });
  return { chat, sockets };
}

async function firstLaunch(...open: ServerFrame[]) {
  const first = store();
  first.chat.start();
  await vi.waitFor(() => expect(first.sockets.at(-1)).toBeDefined());
  const socket = first.sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 1, serverMinor: PROTOCOL_MINOR },
    { type: "presence", state: "idle", since: AT },
    { type: "message", seq: 1, at: AT, from: "sylo", text: "hello", messageId: "m-1" },
    ...open,
    { type: "pong" },
  );
  return first;
}

function keptOf(chat: ChatStore, side = 6): KeptChat {
  return JSON.parse(JSON.stringify({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...chat.keepable(side) })) as KeptChat;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => vi.useRealTimers());

const look: RoutineCardFrame = {
  type: "card",
  cardId: "card-l",
  kind: "routine",
  state: "open",
  schedule: { tz: "Europe/Lisbon", at: [450] },
  scopes: ["connectors", "conversation", "core", "profile"],
  expires: AT + 600_000,
  title: "Morning plan",
  look: true,
};

function routineDevice(asked: string[]): RoutineDevice {
  return {
    sign: async (frame) => {
      asked.push(`sign ${frame.cardId}`);
      return { ok: true, intent: "aW50ZW50", id: "n".repeat(43), routine: "morningPlan", deposited: true };
    },
    signTask: async () => ({ ok: false, code: "no_device" }),
    renew: async () => ({ ok: false, code: "x" }) as never,
    signApp: async () => ({ ok: false, code: "x" }) as never,
    signEdit: async () => ({ ok: false, code: "x" }) as never,
    needsRenewal: () => false,
    readAllowances: async () => undefined,
    redeposit: async () => true,
    cancel: async () => "recorded",
    resendCancels: async () => undefined,
    hasSigned: async () => false,
    hasLoginsEpoch: async () => false,
  };
}

/** The second launch's connection, opened: it says what it says and ends its sync. */
async function connect(launch: ReturnType<typeof store>, ...synced: ServerFrame[]): Promise<FakeSocket> {
  launch.chat.start();
  await vi.waitFor(() => expect(launch.sockets.at(-1)).toBeDefined());
  const socket = launch.sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 1, serverMinor: PROTOCOL_MINOR },
    { type: "presence", state: "idle", since: AT },
    ...synced,
    { type: "pong" },
  );
  return socket;
}

describe("a restored look routine card is display-only until a connection names it", () => {
  async function relaunch(): Promise<{ second: ReturnType<typeof store>; asked: string[]; core: RoutinesCore }> {
    const first = await firstLaunch(look);
    const kept = keptOf(first.chat);
    first.chat.stop();
    vi.advanceTimersByTime(30_000);
    const second = store(kept);
    const asked: string[] = [];
    const core = new RoutinesCore(second.chat, routineDevice(asked));
    await core.start();
    return { second, asked, core };
  }

  it("is not signed before any connection: no deposit, no Unlock Log entry, whatever the network", async () => {
    const { second, asked, core } = await relaunch();
    await Promise.resolve();
    await Promise.resolve();
    const [view] = second.chat.getSnapshot().routineCards;
    expect(view?.card.cardId).toBe("card-l");
    expect(view?.isUnconfirmed).toBe(true);
    expect(asked).toEqual([]);
    core.dispose();
    second.chat.stop();
  });

  it("is signed once, after the sync that names it, with no tap", async () => {
    const { second, asked, core } = await relaunch();
    await connect(second, look);
    await vi.waitFor(() => expect(asked).toEqual(["sign card-l"]));
    expect(second.chat.getSnapshot().routineCards[0]?.isUnconfirmed).toBeUndefined();
    core.dispose();
    second.chat.stop();
  });

  it("is never signed when the sync does not name it: the card ended while the app was dead", async () => {
    const { second, asked, core } = await relaunch();
    await connect(second);
    await vi.advanceTimersByTimeAsync(1000);
    expect(second.chat.getSnapshot().routineCards).toEqual([]);
    expect(asked).toEqual([]);
    core.dispose();
    second.chat.stop();
  });
});

const signedRequest: ServerFrame = {
  type: "signin",
  requestId: "req-2",
  state: "open",
  runId: "run-8",
  fill: "AAECAwQFBgcICQoLDA0ODw",
  signed: "A".repeat(136),
  grant: "B".repeat(200),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
  expires: AT + 540_000,
};
const startChrome: ServerFrame = { type: "run_start", runId: "run-8", title: "Sign in", at: AT - 1000, thread: "side-1", kind: "browser" };
const inChrome: ServerFrame = { type: "run_update", runId: "run-8", state: "waiting", handover: true, vault: true, site: "login.example.com", hostId: "h1" };
const computers: ServerFrame = {
  type: "hosts",
  hosts: [{ hostId: "h1", platform: "chrome", state: "ready", since: AT - 5000, linkedAt: AT - 9000, label: "Linux" }],
};

/** A vault with no keys: what the device has after an offline relaunch, when the session token cannot be renewed to open them. */
async function keylessVault(): Promise<VaultCore> {
  const backend = fakeVaultBackend(fakeAccount(1));
  let id = 0;
  const vault = new VaultCore({
    keys: async () => undefined,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => Date.now(),
    newId: () => encodeBase64url(new Uint8Array(16).fill(++id)),
  });
  await vault.refresh();
  return vault;
}

/** What the screen draws for the card: its title, its tray's line, whether it has a primary to press. The same pieces SignInCard uses. */
function drawn(card: ReturnType<SigninCore["card"]>) {
  const facts = liveFacts(card);
  const isCode = facts.field === "code";
  const site = card?.site ?? "";
  const unseen = isChosenUnseen(facts, (isCode ? facts.seeds : facts.saved).length);
  const why = unseen
    ? undefined
    : facts.withheld
      ? withheldText(facts.withheld, { name: "your fingerprint", enrolled: true })
      : facts.refused
        ? "refused"
        : undefined;
  return {
    title: signInTitle(isCode ? `A code for ${site}?` : `Sign in to ${site}?`, facts.where, facts.refused),
    tray: trayLine({ isCode, site, chosenUnseen: unseen, why }),
    hasSaved: facts.saved.length > 0,
    form: facts.form,
    facts,
  };
}

describe("a sign-in card drawn with no connection and a vault with no keys states only what it knows", () => {
  async function relaunch(declined: boolean) {
    const first = await firstLaunch(computers, startChrome, inChrome, signedRequest);
    const socket = first.sockets.at(-1) as FakeSocket;
    if (declined) {
      socket.readyState = 3;
      socket.onclose?.({ code: 1006 });
      first.chat.declineSignin("req-2");
    }
    const kept = keptOf(first.chat);
    let replies: Parameters<ChatStore["restoreSigninReplies"]>[0] = {};
    first.chat.watchSigninReplies((now) => {
      replies = JSON.parse(JSON.stringify(now));
    })();
    first.chat.stop();
    vi.advanceTimersByTime(16_000);
    const second = store(kept);
    const core = new SigninCore({ chat: second.chat, vault: await keylessVault() });
    second.chat.restoreSigninReplies(replies);
    return { second, core };
  }

  it("names the place from the kept computers list, not the cloud, and says the vault opens when you are back online, not that it is shut or that there is no saved login", async () => {
    const { second, core } = await relaunch(false);
    const card = core.card("req-2");
    expect(card?.where).toEqual({ kind: "chrome", label: "Linux" });
    const view = drawn(card);
    expect(view.title).toBe("In your Chrome on Linux: sign in to login.example.com?");
    expect(view.title).not.toContain("cloud");
    expect(view.tray).toBe("Your Vault opens when you’re back online. This card is ready then.");
    expect(view.tray).not.toContain("No saved login");
    core.dispose();
    second.chat.stop();
  });

  it("keeps the same place and the same honesty on a card answered offline and drawn as sent", async () => {
    const { second, core } = await relaunch(true);
    const card = core.card("req-2");
    expect(card).toMatchObject({ phase: "sent", answered: "declined", offline: true });
    const view = drawn(card);
    expect(view.title).toBe("In your Chrome on Linux: sign in to login.example.com?");
    expect(view.tray).not.toContain("No saved login");
    core.dispose();
    second.chat.stop();
  });

  it("names the cloud's browser for a run the chat holds that names no computer, as the chat last heard", async () => {
    const first = await firstLaunch(
      { type: "run_start", runId: "run-9", title: "Sign in", at: AT - 1000, thread: "side-1", kind: "browser" },
      {
        type: "signin",
        requestId: "req-9",
        state: "open",
        runId: "run-9",
        fill: "AAECAwQFBgcICQoLDA0ODw",
        key: "A".repeat(136),
        origin: "https://login.example.com",
        top: "https://www.example.com",
        field: "password",
        username: true,
        expires: AT + 540_000,
      },
    );
    const kept = keptOf(first.chat);
    first.chat.stop();
    const second = store(kept);
    const core = new SigninCore({ chat: second.chat, vault: await keylessVault() });
    // a run the chat holds, with no host, is the cloud's browser: that is what the chat last heard
    expect(core.card("req-9")?.where).toEqual({ kind: "cloud" });
    core.dispose();
    second.chat.stop();
  });

  describe("a signed request is a Chrome's, never the cloud's, whatever the chat holds of its run", () => {
    const signedAlone: ServerFrame = { ...signedRequest, requestId: "req-7", runId: "run-7" };
    const runAlone: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in", at: AT - 1000, thread: "side-1", kind: "browser" };

    it("with the run's frames naming no computer (the run's start alone), with a Chrome listed", async () => {
      const first = await firstLaunch(computers, runAlone, signedAlone);
      const kept = keptOf(first.chat);
      first.chat.stop();
      const second = store(kept);
      const core = new SigninCore({ chat: second.chat, vault: await keylessVault() });
      expect(core.card("req-7")?.where).toEqual({ kind: "chrome", label: null });
      expect(drawn(core.card("req-7")).title).toBe("In your Chrome: sign in to login.example.com?");
      core.dispose();
      second.chat.stop();
    });

    it("with no computers listed at all", async () => {
      const first = await firstLaunch(runAlone, signedAlone);
      const kept = keptOf(first.chat);
      first.chat.stop();
      const second = store(kept);
      const core = new SigninCore({ chat: second.chat, vault: await keylessVault() });
      expect(core.card("req-7")?.where).toEqual({ kind: "chrome", label: null });
      expect(drawn(core.card("req-7")).title).not.toContain("cloud");
      core.dispose();
      second.chat.stop();
    });
  });

  it("shows the tray of an answer on its way as the choice, never as no saved login (the card the vault cannot list)", () => {
    const facts = { phase: "busy", pressed: "saved" } as const;
    expect(isChosenUnseen(facts, 0)).toBe(true);
    expect(isChosenUnseen(facts, 1)).toBe(false);
    expect(isChosenUnseen({ phase: "waiting" }, 0)).toBe(false);
    expect(trayLine({ isCode: false, site: "login.example.com", chosenUnseen: true, why: undefined })).toBe("Using the saved login you chose.");
    expect(trayLine({ isCode: true, site: "login.example.com", chosenUnseen: true, why: undefined })).toBe("Using the saved code you chose.");
    // it is only when the vault was read and holds none that the card says so
    expect(trayLine({ isCode: false, site: "login.example.com", chosenUnseen: false, why: undefined })).toBe("No saved login for login.example.com.");
  });
});

describe("what is open never costs the chat its words", () => {
  const approvals: ServerFrame[] = Array.from({ length: 14 }, (_, index) => ({
    type: "card",
    cardId: `card-${index}`,
    kind: "approval",
    state: "open",
    action: "A".repeat(80_000),
    expires: AT + 300_000,
  }));

  it("keeps the newest approval cards within the open budget and the message beside them, when 14 long ones are open", async () => {
    const first = await firstLaunch(...approvals);
    const kept = keptOf(first.chat, 6);
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    expect(bytes(kept)).toBeLessThanOrEqual(KEEP_BYTES);
    expect(bytes(kept.open ?? [])).toBeLessThanOrEqual(OPEN_BYTES);
    expect(kept.frames.map((frame) => frame.text)).toEqual(["hello"]);
    const ids = (kept.open ?? []).map((frame) => (frame as { cardId?: string }).cardId);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain("card-13");
    expect(ids).not.toContain("card-0");
    // the newest are the ones kept, and in the order heard
    expect(ids).toEqual(approvals.slice(14 - ids.length).map((frame) => (frame as { cardId: string }).cardId));
    first.chat.stop();
  });

  it("keeps nothing open, not even the computers list, when there is no room for open items (the words-only fallback)", async () => {
    const start: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in", at: AT - 1000, thread: "side-1", kind: "browser" };
    const first = await firstLaunch(computers, start);
    expect((first.chat.keepable(6).open ?? []).map((frame) => (frame as { type: string }).type)).toEqual(["hosts", "run_start"]);
    const words = first.chat.keepable(6, 0);
    expect(words.open).toBeUndefined();
    expect(words.openAt).toBeUndefined();
    expect(words.frames.map((frame) => frame.text)).toEqual(["hello"]);
    first.chat.stop();
  });

  it("keeps a run with its update or not at all, and the computers while there is any room", () => {
    const start: ServerFrame = { type: "run_start", runId: "r-1", title: "x", at: AT, thread: "t" };
    const update: ServerFrame = { type: "run_update", runId: "r-1", state: "waiting", handover: true };
    const big = { ...approvals[0], cardId: "card-big" } as ServerFrame;
    const open = [computers, start, update, big];
    const size = (frames: ServerFrame[]) => new TextEncoder().encode(JSON.stringify(frames)).byteLength;
    expect(fitOpen(open, size(open))).toEqual(open);
    // too small for the big card: it is the newest, so it is left out, and nothing older is kept in its place
    expect(fitOpen(open, size([computers])).map((frame) => frame.type)).toEqual(["hosts"]);
    // no room at all: nothing open, not even the computers
    expect(fitOpen(open, 0)).toEqual([]);
    const withoutBig = [computers, start, update];
    expect(fitOpen([...withoutBig, big], size(withoutBig))).toEqual(withoutBig);
    expect(fitOpen([computers, start, update], size([computers, update]))).toEqual([computers]);
  });
});
