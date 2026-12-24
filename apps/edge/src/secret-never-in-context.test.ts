// A password typed into the chat, end to end in workerd, for every account (there is one loop, so no setting or list gates it): the inbound send is cut before anything keeps it, so the transcript, the echo to the person's other
// devices, the model's history and every log line lack it, the Vault's Add a login opens with the site and username alone, and the model is told on a line beside the message.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { KEPT_OUT } from "@sylo/loop/typed-secret";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { VOICE_MINOR } from "@sylo/protocol/client/frames";
import { VAULT_REQUEST_MINOR, VAULT_SHEET_MINOR, type VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { splitTake } from "@sylo/protocol/client/voice";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Transcription } from "./model/transcribe.ts";
import { PlainStore } from "./plain-store.ts";
import type { Sylo } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const heard = vi.hoisted(() => ({ text: "" }));
vi.mock("./model/transcribe.ts", async (original) => {
  const real = await original<typeof import("./model/transcribe.ts")>();
  return { ...real, transcriberFromEnv: () => ({ transcribe: async (): Promise<Transcription> => ({ text: heard.text, seconds: 3, costUsd: 0.0001 }) }) };
});

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const CANARY = "Hunter2!xyz";
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** Every line the object writes to any console method, as text. */
function watchLogs(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((each) => (typeof each === "string" ? each : JSON.stringify(each))).join(" "));
    });
  }
  return lines;
}

async function open(userId: string, minor = VAULT_SHEET_MINOR): Promise<Device> {
  const device = await connect(userId, modes);
  await device.open(0, minor);
  return device;
}

function transcript(userId: string): Promise<string> {
  return runInDurableObject(stubOf(userId), async (_instance, state) => JSON.stringify(await new PlainStore(state.storage, "local").transcript.latest(0, 100)));
}

function clipsKept(userId: string): Promise<number> {
  return runInDurableObject(stubOf(userId), async (_instance, state) => (await new PlainStore(state.storage, "local").voice.usage()).count);
}

/** Everything the object keeps in storage, as text: its key-value entries and every row of every table (the inbox of messages included). */
function storedText(userId: string): Promise<string> {
  return runInDurableObject(stubOf(userId), async (_instance, state) => {
    const parts: string[] = [];
    for (const [key, value] of state.storage.kv.list()) {
      parts.push(key, value instanceof ArrayBuffer ? new TextDecoder().decode(value) : JSON.stringify(value));
    }
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")
      .toArray();
    for (const { name } of tables) {
      for (const row of state.storage.sql.exec(`SELECT * FROM "${String(name)}"`).toArray()) {
        parts.push(JSON.stringify(row, (_key, value: unknown) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value)));
      }
    }
    return parts.join("\n");
  });
}

function sentToModel(scripted: ScriptedModel): string {
  return scripted.calls.flatMap((call) => [call.state ?? "", ...call.wire.map(textOf)]).join("\n");
}

const TEXT = `save my login for example.com, user test@example.com password ${CANARY}`;

describe("a password typed into the chat", () => {
  it("is kept out of everything, and Add a login opens with the site and username alone", { timeout: TEST_MS }, async () => {
    const userId = "typed-secret-lab";
    const logs = watchLogs();
    const phone = await open(userId);
    const other = await open(userId, VAULT_REQUEST_MINOR);
    const scripted = scriptedModel([{ text: ["Got it."] }, { text: ["Got it."] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    phone.send({ type: "send", clientMessageId: "m-1", text: TEXT });
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
    const request = frame as VaultRequestFrame;
    // The card holds the site and the username, and nothing that could be the password.
    expect(request.ask).toEqual({ what: "login", op: "add", site: "example.com", username: "test@example.com" });
    expect(JSON.stringify(request)).not.toContain(CANARY);
    // The one reply to the message is code's, and no turn answers it.
    await phone.until((each) => each.type === "message" && each.from === "sylo" && each.text.startsWith("I've sent Add a login to your"), WAIT_MS);
    expect(scripted.calls).toHaveLength(0);
    // The committed message the sending device and the other device both get is the masked one.
    for (const each of [phone, other]) {
      const echoed = each.arrivals.flatMap(({ frame: arrived }) => (arrived.type === "message" && arrived.from === "person" ? [arrived.text] : []));
      expect(echoed).toEqual([TEXT.replace(CANARY, KEPT_OUT)]);
    }
    // The model is asked nothing for this message, so it never held the password.
    const toModel = sentToModel(scripted);
    expect(toModel).not.toContain(CANARY);
    expect(await transcript(userId)).not.toContain(CANARY);
    // No table or entry of the object's storage holds it either: the inbox the turns read is among them.
    expect(await storedText(userId)).not.toContain(CANARY);
    const everything = JSON.stringify(phone.arrivals) + JSON.stringify(other.arrivals) + logs.join("\n");
    expect(everything).not.toContain(CANARY);
    expect(logs.join("\n")).toContain("typed_secret.caught");
  });

  it("typed to sign in somewhere with: no task and no turn holds it, and Add a login opens for the site", { timeout: TEST_MS }, async () => {
    const userId = "typed-secret-sign-in";
    const logs = watchLogs();
    const phone = await open(userId);
    const scripted = scriptedModel([{ text: ["Logging in."] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    const text = `go to example.com/login and log in with the demo login shown on that page (tomsmith / ${CANARY}), then tell me what the page says`;
    phone.send({ type: "send", clientMessageId: "m-1", text });
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
    expect((frame as VaultRequestFrame).ask).toEqual({ what: "login", op: "add", site: "example.com" });
    await phone.until((each) => each.type === "message" && each.from === "sylo" && each.text.startsWith("I've sent Add a login to your"), WAIT_MS);
    expect(scripted.calls).toHaveLength(0);
    expect(await transcript(userId)).toContain(text.replace(CANARY, KEPT_OUT));
    expect(JSON.stringify(phone.arrivals) + logs.join("\n") + (await transcript(userId))).not.toContain(CANARY);
  });

  it("said in plain words that only their place gives away: kept out of everything, and the message is answered as any other, with no form opened", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "typed-secret-by-place";
    const logs = watchLogs();
    const phone = await open(userId);
    const scripted = scriptedModel([{ text: ["Noted."] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    const passphrase = "correct horse battery staple";
    const text = `my roboform password is ${passphrase}, what is the weather like?`;
    phone.send({ type: "send", clientMessageId: "m-1", text });
    await phone.until((each) => each.type === "message" && each.from === "sylo" && each.text === "Noted.", WAIT_MS);
    expect(sentToModel(scripted)).toContain(text.replace(passphrase, KEPT_OUT));
    expect(phone.arrivals.some(({ frame }) => frame.type === "vault_request")).toBe(false);
    const everything = sentToModel(scripted) + (await storedText(userId)) + (await transcript(userId)) + JSON.stringify(phone.arrivals) + logs.join("\n");
    expect(everything).not.toContain(passphrase);
    expect(everything).not.toContain("battery");
  });

  it("with no device able to confirm it: the first message says so once, after the device answers; the next is still sent as a form, and the model is told nothing opened", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "typed-secret-no-lock";
    const phone = await open(userId);
    const scripted = scriptedModel([{ text: ["Sent it to your phone."] }, { text: [] }, { text: [] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    phone.send({ type: "send", clientMessageId: "m-1", text: TEXT });
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
    // the phone has no screen lock: its dock answers that it can't confirm, after the turn was told the form was sent
    phone.send({ type: "vault_answer", requestId: (frame as VaultRequestFrame).requestId, outcome: "unable" });
    const saidOf = (): string[] =>
      phone.arrivals.flatMap(({ frame: arrived }) => (arrived.type === "message" && arrived.from === "sylo" ? [arrived.text] : []));
    await vi.waitFor(() => expect(saidOf().filter((text) => text.includes("could check it's you"))).toHaveLength(1), { timeout: WAIT_MS });
    // the one reply of the first message was replaced, never added to: the "sent" line is gone from the thread
    expect(scripted.calls).toHaveLength(0);
    // a second message: the device already said it can't, and the form is still sent (a device that can confirm may connect), never refused
    phone.send({ type: "send", clientMessageId: "m-2", text: TEXT });
    await phone.until((each) => each.type === "vault_request" && each.state === "open" && each.requestId !== (frame as VaultRequestFrame).requestId, WAIT_MS);
    await vi.waitFor(() => expect(saidOf().some((text) => text.startsWith("I've sent Add a login to your"))).toBe(true), { timeout: WAIT_MS });
    expect(sentToModel(scripted)).not.toContain(CANARY);
    expect(saidOf().join("\n")).not.toMatch(/screen lock|passcode|opened it|it's open|is open on/iu);
    expect(scripted.calls).toHaveLength(0);
  });

  it("leaves a sentence about passwords alone: no mask, no card", { timeout: TEST_MS }, async () => {
    const userId = "typed-secret-talk";
    const phone = await open(userId);
    const scripted = scriptedModel([{ text: ["Sure."] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    phone.send({ type: "send", clientMessageId: "m-1", text: "I forgot my password for the password manager" });
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    expect(await transcript(userId)).toContain("I forgot my password for the password manager");
    expect(phone.arrivals.some(({ frame }) => frame.type === "vault_request")).toBe(false);
  });

  it("is kept out of a voice message's transcript too, and a steer's words", { timeout: TEST_MS }, async () => {
    const userId = "typed-secret-voice";
    const logs = watchLogs();
    const phone = await open(userId, VOICE_MINOR > VAULT_SHEET_MINOR ? VOICE_MINOR : VAULT_SHEET_MINOR);
    const scripted = scriptedModel([{ text: ["Got it."] }, { text: ["Got it."] }, { text: [] }]);
    model.streamFn = scripted.streamFn;
    heard.text = `save my login for example.com, user test@example.com password ${CANARY}`;
    const parts = splitTake(Uint8Array.from({ length: 2000 }, (_, at) => (at * 31 + 1) & 0xff)) ?? [];
    phone.send(
      ...parts.map((part, at) => ({
        type: "voice" as const,
        clientMessageId: "v-1",
        part: at + 1,
        parts: parts.length,
        format: "webm" as const,
        ms: 4200,
        level: 60,
        data: encodeBase64url(part),
      })),
    );
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
    expect(JSON.stringify(frame)).not.toContain(CANARY);
    // the message keeps its (cut) words and that it was spoken, on every device, and names no clip; none is in the store
    const spoken = phone.arrivals.flatMap(({ frame: arrived }) => (arrived.type === "message" && arrived.from === "person" ? [arrived] : []));
    expect(spoken).toMatchObject([{ clientMessageId: "v-1", text: heard.text.replace(CANARY, KEPT_OUT), voice: { ms: 4200 } }]);
    expect(spoken[0]?.voice).toEqual({ ms: 4200 });
    expect(await clipsKept(userId)).toBe(0);
    phone.send({ type: "steer", clientMessageId: "s-1", runId: "no-such-run", text: `my pin is 482913 and password: ${CANARY}` });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const everything = JSON.stringify(phone.arrivals) + logs.join("\n") + sentToModel(scripted) + (await transcript(userId));
    expect(everything).not.toContain(CANARY);
    expect(everything).not.toContain("482913");
    // the voice transcript's password, and the steer's pin and password, are each a marker in what was stored
    expect((await transcript(userId)).split(KEPT_OUT).length - 1).toBe(3);
  });
});
