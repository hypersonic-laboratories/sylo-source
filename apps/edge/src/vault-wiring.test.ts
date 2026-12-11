// Your Sylo's requests to the person's devices, end to end in workerd (client protocol, rules 819 to 824; commands spec, rules 163 to 165): a
// turn's `sylo vault` opens a request on a full device of minor 83, the device's answer is all that comes back, the level is set on a yes, each
// end is an activity event with `actor` `sylo`, and nothing the person types on their device can reach the model or the chat record: the answer
// has no member that could carry it, and one that tries is refused whole.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import type { ActivityPageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { VAULT_REQUEST_MINOR, VAULT_SHEET_MINOR, type VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  people.clear();
});

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
/** What the person types into their device's own Vault form: it must never be anywhere the server, the model or the chat keeps. */
const CANARY = "Canary-Pa55word-7f3c";

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

/** Each name's person: the account's Sylo holds keys once a device signs a session, as every real one does, and a Vault request is then kept. */
const people = new Map<string, { readonly person: TestPerson; signed: boolean }>();

function personOf(userId: string): { readonly person: TestPerson; signed: boolean } {
  const kept = people.get(userId);
  if (kept !== undefined) {
    return kept;
  }
  const made = { person: new TestPerson(), signed: false };
  people.set(userId, made);
  const backend = new TestBackend(made.person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  return made;
}

function nameOf(userId: string): string {
  return personOf(userId).person.name;
}

async function device(userId: string, minor = VAULT_REQUEST_MINOR): Promise<Device> {
  const account = personOf(userId);
  const opened = await connect(account.person.name);
  const opening = await opened.open(0, minor);
  if (!account.signed) {
    account.signed = true;
    const welcome = opening.find((frame) => frame.type === "welcome");
    if (welcome?.type !== "welcome" || welcome.activationKey === undefined) {
      throw new Error("no activation key");
    }
    const { id: _, ...session } = account.person.session(welcome.activationKey, {});
    opened.send(session);
    await opened.drain();
  }
  return opened;
}

async function requestOn(on: Device): Promise<VaultRequestFrame> {
  const { frame } = await on.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
  if (frame.type !== "vault_request") {
    throw new Error("no request");
  }
  return frame;
}

function requestsOn(on: Device): VaultRequestFrame[] {
  return on.arrivals.flatMap(({ frame }) => (frame.type === "vault_request" ? [frame] : []));
}

/** Every word the model was sent, in every call: system, messages and tool results. */
function sentToModel(scripted: ScriptedModel): string {
  return scripted.calls.flatMap((call) => call.messages.map(textOf)).join("\n");
}

/** A request's end wakes one more turn of its own: it is waited for, so it takes its scripted reply here and never reaches the next test's model. */
async function endTold(scripted: ScriptedModel, calls: number): Promise<void> {
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(calls), { timeout: WAIT_MS });
}

function resultsAt(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

/** Every word the model read in every call, the state block of a turn included: where a request's end is told to the turn that follows it. */
function readByModel(scripted: ScriptedModel): string {
  return scripted.calls.flatMap((call) => call.wire.map(textOf)).join("\n");
}

/** Everything the Sylo's storage holds, tables and entries, as text: what the person typed on their device is in none of it. */
function transcript(userId: string): Promise<string> {
  return runInDurableObject(syloStub(env, nameOf(userId)), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    const rows = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...rows, ...[...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)])].join("\n");
  });
}

async function activity(on: Device): Promise<ActivityPageFrame["events"][number]["event"][]> {
  const opId = `a-${crypto.randomUUID()}`;
  on.send({ type: "activity_list", opId });
  const { frame } = await on.until((each) => each.type === "activity_page" && each.opId === opId, WAIT_MS);
  if (frame.type !== "activity_page") {
    throw new Error("no page");
  }
  return frame.events.map((each) => each.event);
}

describe("your Sylo asks the person's device", () => {
  it("to save a login with its site and username alone; the device's answer is all that comes back, and what it typed reaches nothing", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "vault login add";
    const phone = await device(userId);
    const older = await device(userId, VAULT_REQUEST_MINOR - 1);
    const scripted = scriptedModel([{ commands: ["sylo vault login-add --site netflix.com --username sam@example.com"] }, { text: ["Saved."] }, { text: [] }]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "Save my Netflix login, sam@example.com" });
    const request = await requestOn(phone);
    expect(request).toMatchObject({ state: "open", ask: { what: "login", op: "add", site: "netflix.com", username: "sam@example.com" } });
    // A device that tries to send back what the person typed is refused whole, and the request stays open.
    phone.sendText(JSON.stringify({ v: 1, type: "vault_answer", requestId: request.requestId, outcome: "done", password: CANARY }));
    await phone.until((frame) => frame.type === "error", WAIT_MS);
    expect(requestsOn(phone).map((each) => each.state)).toEqual(["open"]);
    // The command does not wait for the person: it is told the form is open on their device, and nothing is saved yet.
    await phone.until((frame) => isReply(frame, "Saved."), WAIT_MS);
    expect(resultsAt(scripted, 1)[0]).toMatch(/^opened_on: device, reason: opened\. Nothing is saved yet: the form is open on their /);
    phone.send({ type: "vault_answer", requestId: request.requestId, outcome: "done" });
    await vi.waitFor(() => expect(requestsOn(phone).map((each) => each.state)).toEqual(["open", "done"]), { timeout: WAIT_MS });
    // How it ended is told to the turn that follows, in words that carry no password.
    phone.send({ type: "send", clientMessageId: "m-2", text: "It is saved" });
    await vi.waitFor(
      () =>
        expect(readByModel(scripted)).toContain("The person finished saving a login for netflix.com on their device. You never see a password or a number."),
      {
        timeout: WAIT_MS,
      },
    );
    // An older connection is sent no request.
    expect(requestsOn(older)).toEqual([]);
    expect(sentToModel(scripted)).not.toContain(CANARY);
    expect(readByModel(scripted)).not.toContain(CANARY);
    expect(await transcript(userId)).not.toContain(CANARY);
    await vi.waitFor(
      async () => expect(await activity(phone)).toContainEqual(expect.objectContaining({ actor: "sylo", action: "vault.add", kind: "login", outcome: "done" })),
      { timeout: WAIT_MS },
    );
    expect(JSON.stringify(await activity(phone))).not.toContain("netflix");
  });

  it("to save a login or a card the moment they ask, with nothing named and nothing asked in the chat first: the sheet opens empty on a device that can show it", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "vault blank sheet";
    const phone = await device(userId, VAULT_SHEET_MINOR);
    const older = await device(userId, VAULT_SHEET_MINOR - 1);
    const scripted = scriptedModel([
      { commands: ["sylo vault login-add"] },
      { commands: ["sylo vault card-add"] },
      { text: ["Both are in your Vault."] },
      { text: [] },
    ]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "save a login for me" });
    const login = await requestOn(phone);
    // the model's first call ran the command: the sheet is open with nothing gathered in the chat
    expect(login.ask).toEqual({ what: "login", op: "add" });
    const card = await phone.until((frame) => frame.type === "vault_request" && frame.state === "open" && frame.ask.what === "card", WAIT_MS);
    if (card.frame.type !== "vault_request") {
      throw new Error("no card request");
    }
    expect(card.frame.ask).toEqual({ what: "card", op: "add" });
    await phone.until((frame) => isReply(frame, "Both are in your Vault."), WAIT_MS);
    expect(resultsAt(scripted, 1)[0]).toMatch(/^opened_on: device, reason: opened\./);
    phone.send({ type: "vault_answer", requestId: login.requestId, outcome: "done" });
    phone.send({ type: "vault_answer", requestId: card.frame.requestId, outcome: "done" });
    await vi.waitFor(
      () =>
        expect(
          requestsOn(phone)
            .map((each) => each.state)
            .sort(),
        ).toEqual(["done", "done", "open", "open"]),
      { timeout: WAIT_MS },
    );
    // an app that reads only the first minor is shown the card's request, which it can read, and none for a login with no site
    expect(requestsOn(older).map((each) => each.ask.what)).toEqual(["card", "card"]);
    await endTold(scripted, 4);
  });

  it("hands a connection that arrives while a sheet request waits the request in its sync only if it can read it", { timeout: TEST_MS }, async () => {
    const userId = "vault blank sync";
    const phone = await device(userId, VAULT_SHEET_MINOR);
    const scripted = scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Saved."] }, { text: [] }]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "save a login for me" });
    const login = await requestOn(phone);
    expect(login.ask).toEqual({ what: "login", op: "add" });
    // a device that reads the new minor arrives while it waits: the sync carries the request (so the filter is what keeps it from the older one)
    const current = await connect(nameOf(userId));
    const currentSync = await current.open(0, VAULT_SHEET_MINOR);
    expect(currentSync.flatMap((frame) => (frame.type === "vault_request" ? [frame.ask] : []))).toEqual([{ what: "login", op: "add" }]);
    // an app that reads only the first minor is handed no login with no site, in its sync or after it, and its sync still decodes
    const older = await connect(nameOf(userId));
    const olderSync = await older.open(0, VAULT_SHEET_MINOR - 1);
    expect(olderSync.some((frame) => frame.type === "vault_request")).toBe(false);
    expect(olderSync.length).toBeGreaterThan(1);
    phone.send({ type: "vault_answer", requestId: login.requestId, outcome: "done" });
    await phone.until((frame) => isReply(frame, "Saved."), WAIT_MS);
    // the older app was sent the reply too, so its sync was not cut off partway by a frame it can't read (the codec refuses one: the filter keeps it out)
    await older.until((frame) => isReply(frame, "Saved."), WAIT_MS);
    expect(requestsOn(older)).toEqual([]);
    await endTold(scripted, 3);
  });

  it("never keeps what they said for the sheet as a fact, while a login that names its site still names it", { timeout: TEST_MS }, async () => {
    const userId = "vault bound";
    const phone = await device(userId, VAULT_SHEET_MINOR);
    const scripted = scriptedModel([{ commands: ["sylo vault login-add --site github.com --username octorover"] }, { text: ["Saved."] }, { text: [] }]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "save my github login, my username is octorover" });
    const request = await requestOn(phone);
    expect(request.ask).toEqual({ what: "login", op: "add", site: "github.com", username: "octorover" });
    phone.send({ type: "vault_answer", requestId: request.requestId, outcome: "done" });
    await phone.until((frame) => isReply(frame, "Saved."), WAIT_MS);
    // the message's seq alone is marked, for the memory sweep to skip
    const marked = await runInDurableObject(syloStub(env, nameOf(userId)), (_instance, state) => state.storage.kv.get<number[]>("sweep.vault"));
    expect(marked).toEqual([1]);
    expect(JSON.stringify(marked)).not.toContain("octorover");
    await endTold(scripted, 3);
  });

  it("to set the level, which the server sets on the device's yes and tells every connection", { timeout: TEST_MS }, async () => {
    const userId = "vault autonomy";
    const phone = await device(userId);
    const scripted = scriptedModel([{ commands: ["sylo vault autonomy --level conservative"] }, { text: ["Done."] }, { text: ["Noted."] }]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "Ask me before you do things from now on" });
    const request = await requestOn(phone);
    expect(request.ask).toEqual({ what: "autonomy", level: "conservative" });
    // Nothing is set until the device says yes.
    await phone.until((frame) => isReply(frame, "Done."), WAIT_MS);
    expect(phone.arrivals.some(({ frame }) => frame.type === "autonomy" && frame.level === "conservative")).toBe(false);
    phone.send({ type: "vault_answer", requestId: request.requestId, outcome: "done" });
    await phone.until((frame) => frame.type === "autonomy" && frame.level === "conservative", WAIT_MS);
    await vi.waitFor(
      async () =>
        expect(await activity(phone)).toContainEqual(
          expect.objectContaining({ actor: "sylo", action: "autonomy.set", level: "conservative", outcome: "done" }),
        ),
      { timeout: WAIT_MS },
    );
    phone.send({ type: "send", clientMessageId: "m-2", text: "Did it go through?" });
    await vi.waitFor(() => expect(readByModel(scripted)).toContain("The person finished changing how much you do on your own on their device."), {
      timeout: WAIT_MS,
    });
  });

  it("and the person's no changes nothing, which the model is told", { timeout: TEST_MS }, async () => {
    const userId = "vault declined";
    const phone = await device(userId);
    const scripted = scriptedModel([{ commands: ['sylo vault card-add --name "Work Visa"'] }, { text: ["Okay."] }, { text: ["Noted."] }]);
    use(scripted);
    phone.send({ type: "send", clientMessageId: "m-1", text: "Add my work card" });
    const request = await requestOn(phone);
    phone.send({ type: "vault_answer", requestId: request.requestId, outcome: "declined" });
    phone.send({ type: "send", clientMessageId: "m-2", text: "Did it go through?" });
    await vi.waitFor(() => expect(readByModel(scripted)).toContain("The person said no to saving a card on their device, so nothing changed."), {
      timeout: WAIT_MS,
    });
  });

  it("waits for a device that can confirm it with a passkey: one that cannot leaves the request open, and the level is not changed", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "vault unable";
    const browser = await device(userId);
    const scripted = scriptedModel([{ commands: ["sylo vault autonomy --level conservative"] }, { text: ["Use your phone."] }, { text: ["Noted."] }]);
    use(scripted);
    browser.send({ type: "send", clientMessageId: "m-1", text: "Ask me before you do things from now on" });
    const request = await requestOn(browser);
    browser.send({ type: "vault_answer", requestId: request.requestId, outcome: "unable" });
    await browser.until((frame) => isReply(frame, "Use your phone."), WAIT_MS);
    // The request is kept for a device that can check it's them: this one's "unable" ends nothing, and no level changed.
    expect(requestsOn(browser).map((each) => each.state)).toEqual(["open"]);
    expect(browser.arrivals.some(({ frame }) => frame.type === "autonomy" && frame.level === "conservative")).toBe(false);
  });

  it("only when one of their devices that can show it is connected", { timeout: TEST_MS }, async () => {
    const userId = "vault no device";
    const older = await device(userId, VAULT_REQUEST_MINOR - 1);
    const scripted = scriptedModel([{ commands: ["sylo vault login-edit --site netflix.com"] }, { text: ["Not now."] }]);
    use(scripted);
    older.send({ type: "send", clientMessageId: "m-1", text: "I changed my Netflix password" });
    await older.until((frame) => isReply(frame, "Not now."), WAIT_MS);
    // the device they wrote from is too old for any request, and none other is connected: it says so of that device, and nothing opens
    expect(resultsAt(scripted, 1)[0]).toMatch(
      /^opened_on: none, reason: old_app\. Nothing was asked\. .*"The Sylo app on this device needs an update for that\. Update it, then ask again\."$/,
    );
    expect(requestsOn(older)).toEqual([]);
  });
});
