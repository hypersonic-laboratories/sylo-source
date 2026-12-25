// Routines end to end in workerd: a turn drafts one with `sylo schedule`, an account's Sylo opens a routine card holding its schedule and
// scopes, a device's routine intent signed with its presence key makes it a routine, which the alarm then brings due at its times. Refusals,
// declines, expiry, pausing, stopping through a device's cancel on the edge's route, renewals, changes and a restart are each checked against
// the real crypto core, and the storage holds nothing of a routine's title or instructions in the clear.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, outcomesRead, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ListedRoutine, RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { noticeContext, noticeSchema } from "@sylo/protocol/client/notice";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import worker from "./main.ts";
import { watchLine } from "./own-acts-host.ts";
import { INACTIVE_NOTICE, ROUTINE_TABLES, RoutineDesk } from "./routines.ts";
import { signedLine } from "./signed-line.ts";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect } from "./test-disconnect.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const CANARY = "rx-8e2f";
/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const lisbonClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/**
 * A time of day on Lisbon's clock `ahead` minutes from now, as `--at` takes it and as the schedule holds it. A routine whose next time falls within
 * the key release's two minutes of skew is due the moment it is signed (key release spec, rule 12), and then runs and is refused for want of a
 * deposit mid-test: a fixed 07:00 made these tests fail on weekdays when they ran just before it. Twelve hours from now is never near.
 */
function lisbonTime(ahead: number): { readonly at: string; readonly minutes: number } {
  const [hours = 0, minutes = 0] = lisbonClock.format(new Date(Date.now())).split(":").map(Number);
  const total = (hours * 60 + minutes + ahead) % 1440;
  const [h, m] = [Math.floor(total / 60), total % 60];
  return { at: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`, minutes: total };
}
/** The morning brief's time, and the half hour later a change moves it to. */
const BRIEF_AT = lisbonTime(12 * 60);
const LATER_AT = lisbonTime(12 * 60 + 30);
const CREATE = `sylo schedule create --title 'Morning brief' --instructions 'Weather and mail, ${CANARY}' --at ${BRIEF_AT.at} --days weekdays --tz Europe/Lisbon --reads connectors`;
/** A turn that drafts the routine and says it waits. */
const DRAFTING = [{ commands: [CREATE] }, { text: ["Sign it on your phone and it's set."] }] as const;
/** Each test runs a conversation through several turns, with the crypto core in the loop: room for a busy machine. */
const FLOW_MS = 20_000;

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function use(streamFn: StreamFn): void {
  model.streamFn = streamFn;
}

/** A person, their backend, and a device of minor 4 holding a session for their Sylo. */
async function setUp(
  scopes?: readonly string[],
  caps?: readonly string[],
): Promise<{ readonly person: TestPerson; readonly backend: TestBackend; readonly device: Device }> {
  const person = new TestPerson(scopes);
  const backend = new TestBackend(person);
  serve(backend);
  const device = await connect(person.name);
  device.send(sessionFor(person, activationKeyOf(await device.open(0, caps === undefined ? 4 : CAPS_MINOR, "test/1.0", caps))));
  await device.drain();
  return { person, backend, device };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

function routineCards(device: Device): RoutineCardFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));
}

async function openCard(device: Device): Promise<RoutineCardFrame> {
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", 8000);
  if (frame.type !== "card" || frame.kind !== "routine") {
    throw new Error("not a routine card");
  }
  return frame;
}

async function settled(device: Device, cardId: string, state: RoutineCardFrame["state"]): Promise<void> {
  await device.until((frame) => frame.type === "card" && frame.kind === "routine" && frame.cardId === cardId && frame.state === state, 8000);
}

/** The latest list a device got that `matches`. */
async function listed(device: Device, matches: (list: RoutinesFrame) => boolean): Promise<RoutinesFrame> {
  return vi.waitFor(
    () => {
      const found = device.arrivals.flatMap(({ frame }) => (frame.type === "routines" && matches(frame) ? [frame] : [])).at(-1);
      if (found === undefined) {
        throw new Error("no such list yet");
      }
      return found;
    },
    { timeout: 8000 },
  );
}

function only(list: RoutinesFrame): ListedRoutine {
  const [routine] = list.routines;
  if (routine === undefined || list.routines.length !== 1) {
    throw new Error("not one routine");
  }
  return routine;
}

/** The cards' outcomes the scripted model's calls read, after its first `skip` calls: results of calls made in its place, never the person's words. */
function outcomes(scripted: ScriptedModel, skip: number): string[] {
  return scripted.calls.slice(skip).flatMap((call) => outcomesRead(call.messages));
}

function lastPresence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

/** Drafts the morning brief in a turn and signs its card from `device`: the routine as signed, and the card. */
async function signedBrief(
  person: TestPerson,
  device: Device,
  scripted: ScriptedModel,
): Promise<{ readonly signed: SignedRoutine; readonly card: RoutineCardFrame }> {
  use(scripted.streamFn);
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Brief me every weekday at 7" });
  const card = await openCard(device);
  const signed = person.routineIntent(card);
  device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
  await settled(device, card.cardId, "signed");
  await outcomeTaken(device, scripted, signedLine(signed.routine));
  return { signed, card };
}

/** Waits until the turn the outcome `text` started has ended, so the next message starts a turn of its own. */
async function outcomeTaken(device: Device, scripted: ScriptedModel, text: unknown): Promise<void> {
  await vi.waitFor(() => expect(outcomes(scripted, 0)).toEqual(expect.arrayContaining([text])), { timeout: 8000 });
  await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"), { timeout: 8000 });
}

function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining([...ROUTINE_TABLES]));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

function routineRow(name: string, routine: string): Promise<Record<string, SqlStorageValue> | undefined> {
  return runInDurableObject(
    syloStub(env, name),
    (_instance, state) => state.storage.sql.exec("SELECT * FROM routines WHERE routine = ?", routine).toArray()[0],
  );
}

function cancelRequest(person: TestPerson, body: unknown, headers: Record<string, string> = {}, method = "POST"): Request {
  return new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

describe("a routine card a turn opens", { timeout: FLOW_MS }, () => {
  it("holds the schedule and scopes the command drafted and no words, and keeps the routine once a device signs it", async () => {
    const scripted = scriptedModel([...DRAFTING, { text: ["It's set for weekdays at 7."] }]);
    use(scripted.streamFn);
    const { person, backend, device } = await setUp();
    const older = await connect(person.name);
    await older.open(0, 3);
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    const card = await openCard(device);
    expect(card).toEqual({
      type: "card",
      cardId: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/),
      kind: "routine",
      state: "open",
      schedule: { tz: "Europe/Lisbon", at: [BRIEF_AT.minutes], days: [1, 2, 3, 4, 5] },
      scopes: ["connectors", "core"],
      expires: expect.any(Number),
    });
    // The pending line is what the turn's model read for the call (commands spec, rule 47).
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(2));
    const toolResults = scripted.calls[1]?.messages.filter((message) => message.role === "toolResult").map(textOf) ?? [];
    const pending = toolResults.find((text) => text.startsWith("pending signature:")) ?? "";
    expect(pending).toMatch(
      /^pending signature: The card is on the screen they are using, waiting for their signature \(never say where it is\)\. Say in one line what it will do and that it waits for them, and ask nothing in this reply\. The card's schedule reads: every weekday at \d{1,2}:\d{2} [AP]M \(Europe\/Lisbon\)\. Say it as written here\.$/,
    );
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"));
    const signed = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    const list = await listed(device, (each) => each.routines.length === 1);
    expect(only(list)).toEqual({
      routine: signed.routine,
      title: "Morning brief",
      schedule: { tz: "Europe/Lisbon", at: [BRIEF_AT.minutes], days: [1, 2, 3, 4, 5] },
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
      root: encodeBase64url(signed.id),
      intent: encodeBase64url(signed.id),
      exp: expect.any(Number),
      state: "active",
      next: expect.any(Number),
    });
    // Its next time is a weekday at the brief's time in Lisbon, within the week, and the alarm is set for it.
    const next = only(list).next ?? 0;
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    expect(local.format(new Date(next))).toMatch(new RegExp(`^(Mon|Tue|Wed|Thu|Fri) ${BRIEF_AT.at}$`));
    expect(next - Date.now()).toBeLessThan(8 * 86_400_000);
    const alarm = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(next);
    // The intent is registered with the backend, and the outcome starts the next turn, as the commands spec writes it (rule 48).
    await vi.waitFor(() => expect(backend.registered).toContain(encodeBase64url(signed.id)));
    await outcomeTaken(device, scripted, signedLine(signed.routine));
    // A connection of minor 3 gets neither the card nor the list (rules 111 and 116), and the storage holds no word of the routine in the clear.
    expect(routineCards(older)).toEqual([]);
    expect(older.arrivals.some(({ frame }) => frame.type === "routines")).toBe(false);
    expect(await dumpOf(person.name)).not.toContain(CANARY);
  });

  it("asks the backend to notify, naming the routine by its title in the sealed notice, when its card opens while no app is connected", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    use(scriptedModel([{ commands: [CREATE], hold: held }, { text: ["Sign it on your phone and it's set."] }]).streamFn);
    const { person, backend, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    await device.until((each) => each.type === "ack", 8000);
    device.close(1000);
    await vi.waitFor(async () => {
      expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.getWebSockets().length)).toBe(0);
    });
    release();
    await vi.waitFor(() => expect(backend.notified).toHaveLength(1), { timeout: 10_000 });
    const body = backend.notified[0]?.body as { kind: string; notice: { id: string; envelope: string } };
    expect(body.kind).toBe("card");
    const opened = person.open("conversation", noticeContext(body.notice.id, "conversation"), decodeBase64url(body.notice.envelope) ?? new Uint8Array());
    expect(noticeSchema.parse(JSON.parse(opened))).toMatchObject({ kind: "card", text: "Needs your OK: Morning brief" });
    // The ask names the kind and the envelope; neither the title nor the instructions are in the clear.
    expect(JSON.stringify(backend.notified)).not.toContain("Morning brief");
    expect(JSON.stringify(backend.notified)).not.toContain(CANARY);
  });

  it("refuses an intent that isn't the card's, keeping the card open, and takes only the first of two devices' answers", async () => {
    const scripted = scriptedModel([...DRAFTING]);
    use(scripted.streamFn);
    const { person, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    const card = await openCard(device);
    await device.drain();
    const refused = async (signed: SignedRoutine | string): Promise<ServerFrame[]> => {
      device.send({ type: "routine_intent", intent: typeof signed === "string" ? signed : signed.intent, cardId: card.cardId });
      return (await device.drain()).filter((frame) => frame.type === "routine_refused" || frame.type === "card");
    };
    // A background key can't sign a routine; nor is an intent with another schedule or other scopes this card's (rule 114).
    expect(await refused(person.routineIntent(card, { role: "background" }))).toEqual([
      { type: "routine_refused", cardId: card.cardId, code: "wrong_key_role" },
    ]);
    expect(await refused(person.routineIntent(card, { schedule: { tz: "Europe/Lisbon", at: [480], days: [1, 2, 3, 4, 5] } }))).toEqual([
      { type: "routine_refused", cardId: card.cardId, code: "wrong_routine" },
    ]);
    expect(await refused(person.routineIntent(card, { scopes: [{ scope: "core", epoch: 1 }] }))).toEqual([
      { type: "routine_refused", cardId: card.cardId, code: "wrong_routine" },
    ]);
    expect(await refused("AAAA")).toEqual([{ type: "routine_refused", cardId: card.cardId, code: "malformed" }]);
    // Two devices answer at once: the first makes the routine; the second finds the card signed and is told so.
    const other = await connect(person.name);
    await other.open(0, 4);
    const first = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: first.intent, cardId: card.cardId });
    other.send({ type: "routine_intent", intent: person.routineIntent(card).intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    await other.until((frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "signed");
    expect(only(await listed(device, (each) => each.routines.length === 1)).routine).toBe(first.routine);
    // A card it doesn't hold is refused as a frame.
    device.send({ type: "routine_intent", intent: first.intent, cardId: "no-such-card" });
    expect(await device.drain()).toContainEqual(expect.objectContaining({ type: "error", code: "invalid_frame" }));
    await outcomeTaken(device, scripted, signedLine(first.routine));
  });

  it(
    "takes `logins` beside the scopes of a card that names profile, and in no other case: never `vault`, never another scope (client protocol, rule 114)",
    async () => {
      const reads = (...scopes: string[]) => CREATE.replace("--reads connectors", scopes.map((scope) => `--reads ${scope}`).join(" "));
      const scripted = scriptedModel([
        { commands: [reads("connectors", "profile")] },
        { text: ["Sign it on your phone and it's set."] },
        { text: ["It's set."] },
        { commands: [reads("connectors").replace("Morning brief", "Evening brief").replace(BRIEF_AT.at, LATER_AT.at)] },
        { text: ["Sign it on your phone and it's set."] },
      ]);
      use(scripted.streamFn);
      const { person, device } = await setUp(["connectors", "conversation", "core", "files", "logins", "profile"], ["vault_pod"]);
      device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
      const profileCard = await openCard(device);
      // The card's scopes are the names the person reads, and the five stay the card's: `logins` is no row on it.
      expect(profileCard.scopes).toEqual(["connectors", "core", "profile"]);
      await device.drain();
      const refused = async (card: RoutineCardFrame, signed: SignedRoutine): Promise<unknown[]> => {
        device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
        return (await device.drain()).filter((frame) => frame.type === "routine_refused");
      };
      const wrong = (card: RoutineCardFrame) => [{ type: "routine_refused", cardId: card.cardId, code: "wrong_routine" }];
      // Each named once at its current epoch, in scope order.
      const named = (card: RoutineCardFrame, ...more: string[]) => [...card.scopes, ...more].sort().map((scope) => person.current(scope));
      // Another extra scope is refused, with `logins` or without it.
      expect(await refused(profileCard, person.routineIntent(profileCard, { scopes: named(profileCard, "files") }))).toEqual(wrong(profileCard));
      expect(await refused(profileCard, person.routineIntent(profileCard, { scopes: named(profileCard, "files", "logins") }))).toEqual(wrong(profileCard));
      // `vault` is never in a routine's intent (crypto objects rule 68): the core will not sign one, so none can reach the edge from a device.
      expect(() => person.routineIntent(profileCard, { scopes: [...named(profileCard, "logins"), { scope: "vault", epoch: 1 }] })).toThrow("invalid_object");
      // The card that names profile takes `logins` beside its scopes, and the routine is listed with `scopes` as the card's and `logins` apart.
      device.send({
        type: "routine_intent",
        intent: person.routineIntent(profileCard, { scopes: named(profileCard, "logins") }).intent,
        cardId: profileCard.cardId,
      });
      await settled(device, profileCard.cardId, "signed");
      const kept = only(await listed(device, (each) => each.routines.length === 1));
      expect(kept.scopes.map(({ scope }) => scope)).toEqual(["connectors", "core", "profile"]);
      expect(kept.logins).toBe(true);
      // A connection that does not speak `vault_pod` is listed the routine as it was: no `logins`.
      const plainDevice = await connect(person.name);
      await plainDevice.open(0, CAPS_MINOR);
      const sync = plainDevice.arrivals.flatMap(({ frame }) => (frame.type === "routines" ? frame.routines : []));
      expect(sync).toHaveLength(1);
      expect(sync.every((routine) => !("logins" in routine))).toBe(true);
      await outcomeTaken(device, scripted, signedLine(kept.routine));
      // A card that does not name profile takes no `logins`.
      device.send({ type: "send", clientMessageId: "again", text: "And another" });
      const plain = await device.until(
        (frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "open" && frame.cardId !== profileCard.cardId,
        8000,
      );
      const plainCard = plain.frame.type === "card" && plain.frame.kind === "routine" ? plain.frame : undefined;
      if (plainCard === undefined) {
        throw new Error("no second card");
      }
      expect(plainCard.scopes).toEqual(["connectors", "core"]);
      expect(await refused(plainCard, person.routineIntent(plainCard, { scopes: named(plainCard, "logins") }))).toEqual(wrong(plainCard));
    },
    FLOW_MS,
  );

  it("tells the turn the person declined, or that the card expired, and keeps no routine", async () => {
    const scripted = scriptedModel([...DRAFTING, { text: ["Okay, no routine."] }, ...DRAFTING, { text: ["It timed out."] }]);
    use(scripted.streamFn);
    const { person, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    const card = await openCard(device);
    device.send({ type: "decline", cardId: card.cardId });
    await settled(device, card.cardId, "declined");
    await outcomeTaken(device, scripted, "error declined: The person declined the routine on their device.");
    device.send({ type: "send", clientMessageId: "again", text: "Actually, set it up" });
    const second = await device.until(
      (frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "open" && frame.cardId !== card.cardId,
      8000,
    );
    const secondId = second.frame.type === "card" ? second.frame.cardId : "";
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE routine_cards SET expires = ? WHERE card_id = ?", Date.now() - 1, secondId);
    });
    device.send({ type: "decline", cardId: secondId });
    await settled(device, secondId, "expired");
    await outcomeTaken(device, scripted, "error expired: The person didn't sign the routine in time, so it expired.");
    expect(device.arrivals.some(({ frame }) => frame.type === "routines" && frame.routines.length > 0)).toBe(false);
  });

  it("is in the sync of a device that connects while it waits, and a routine intent is taken before keys come", async () => {
    const scripted = scriptedModel([...DRAFTING, { text: ["Set."] }]);
    use(scripted.streamFn);
    const { person, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    const card = await openCard(device);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    const again = await connect(person.name);
    const opening = await again.open(0, 4);
    // Without keys it shows nothing yet, but a routine intent opens nothing of the person's, so it is taken now (client protocol, rule 119).
    const signed = person.routineIntent(card);
    again.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    expect((await again.drain()).filter((frame) => frame.type === "error" || frame.type === "routine_refused")).toEqual([]);
    expect((await routineRow(person.name, signed.routine))?.state).toBe("active");
    again.send(sessionFor(person, activationKeyOf(opening)));
    expect(only(await listed(again, (each) => each.routines.length === 1))).toMatchObject({ routine: signed.routine, title: "Morning brief" });
    await outcomeTaken(again, scripted, signedLine(signed.routine));
  });
});

describe("a price watch's card", { timeout: FLOW_MS }, () => {
  it("is not a look card: it carries no look, a presence key signs it, and the routine it keeps does not only look (rule 988)", async () => {
    const line = watchLine(
      { title: "Velvet price", text: "price of 'Tipping the Velvet' on books.toscrape.com", at: BRIEF_AT.at, days: ["daily"], tz: "Europe/Lisbon" },
      false,
    );
    const scripted = scriptedModel([{ commands: [line] }, { text: ["Sign it on your phone and it's set."] }]);
    use(scripted.streamFn);
    // A current device, which is sent `look` where a card carries it.
    const { person, device } = await setUp(undefined, ["vault_pod"]);
    device.send({ type: "send", clientMessageId: "watch", text: "Tell me when the Velvet is under 50 pounds" });
    const card = await openCard(device);
    expect(card.look).toBeUndefined();
    expect(card.scopes).toEqual(["core"]);
    const row = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT watch FROM routine_cards WHERE state = 'open'").toArray(),
    );
    expect(row).toEqual([{ watch: 0 }]);
    const signed = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    const list = await listed(device, (each) => each.routines.length === 1);
    expect(only(list).look).toBeUndefined();
    // The signed routine's outcome turn has run before the test ends, so it does not take the next test's script.
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(3), { timeout: 8000 });
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"), { timeout: 8000 });
  });
});

describe("an open routine card", { timeout: FLOW_MS }, () => {
  it("is the same in every sync, after a restart too, and never opens again once it settled: asking again opens another", async () => {
    const scripted = scriptedModel([...DRAFTING, { text: ["Okay, no routine."] }, ...DRAFTING, { text: ["Okay."] }]);
    use(scripted.streamFn);
    const { person, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Brief me every weekday at 7" });
    const card = await openCard(device);
    const isOpen = (frame: ServerFrame, cardId = card.cardId): boolean =>
      frame.type === "card" && frame.kind === "routine" && frame.cardId === cardId && frame.state === "open";
    const second = await connect(person.name);
    await second.open(0, 4);
    await second.until((frame) => isOpen(frame));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    const third = await connect(person.name);
    third.send(sessionFor(person, activationKeyOf(await third.open(0, 4))));
    await third.until((frame) => isOpen(frame));

    third.send({ type: "decline", cardId: card.cardId });
    await settled(third, card.cardId, "declined");
    await outcomeTaken(third, scripted, "error declined: The person declined the routine on their device.");
    third.send({ type: "send", clientMessageId: "again", text: "Actually, set it up" });
    const { frame: other } = await third.until((frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "open" && !isOpen(frame), 8000);
    if (other.type !== "card" || other.kind !== "routine") {
      throw new Error("not a routine card");
    }
    expect(other.cardId).not.toBe(card.cardId);
    // The turn that asked again has said its last word before the test ends.
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(5), { timeout: 8000 });
    const fourth = await connect(person.name);
    await fourth.open(0, 4);
    await fourth.until((frame) => isOpen(frame, other.cardId));
    await fourth.drain();

    const everyCard = [device, second, third, fourth].flatMap((each) => routineCards(each));
    expect(everyCard.filter((frame) => frame.cardId === card.cardId && frame.state === "open").length).toBeGreaterThanOrEqual(3);
    for (const frame of everyCard.filter((each) => each.state === "open")) {
      expect(frame).toEqual(frame.cardId === card.cardId ? card : other);
    }
    expect(routineCards(fourth).some((frame) => frame.cardId === card.cardId)).toBe(false);
    expect(
      routineCards(third)
        .filter((frame) => frame.cardId === card.cardId)
        .at(-1)?.state,
    ).toBe("declined");

    // The table takes each card id once: no second card can be put under one.
    const again = runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO routine_cards (card_id, state, routine, is_change, schedule, scopes, origin, work, thread, opened_at, expires, inbox, record, sealed)
         SELECT card_id, 'open', routine, is_change, schedule, scopes, origin, work, thread, opened_at, expires, inbox, record, sealed
         FROM routine_cards WHERE card_id = ?`,
        card.cardId,
      );
    });
    await expect(again).rejects.toThrow(/UNIQUE/);
  });
});

describe("a routine's times", { timeout: FLOW_MS }, () => {
  it("comes due when the alarm fires, keys or none, recording the latest occurrence and setting the next", async () => {
    const { person, device } = await setUp();
    // A routine at a minute about a minute and a half away, in UTC: nothing is served before that minute, and the alarm is set for it exactly.
    const soon = Date.now() + 110_000;
    const at = Math.floor((soon % 86_400_000) / 60_000);
    const minute = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
    const creating = scriptedModel([{ commands: [`sylo schedule create --title Soon --instructions 'Say hi' --at ${minute} --tz UTC`] }, { text: ["Set."] }]);
    use(creating.streamFn);
    device.send({ type: "send", clientMessageId: "ask", text: "Every day at this minute" });
    const card = await openCard(device);
    const signed = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    const upcoming = Math.floor(soon / 60_000) * 60_000;
    expect(only(await listed(device, (each) => each.routines.length === 1)).next).toBe(upcoming);
    await outcomeTaken(device, creating, signedLine(signed.routine));
    // Keys go after the idle tail, once no device is connected; the alarm needs none. An alarm before the minute serves nothing and keeps the time.
    await disconnect(person.name, [device]);
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + 60_000)).toBe(false);
      await instance.alarm();
    });
    expect(await routineRow(person.name, signed.routine)).toMatchObject({ last_due: null, next: upcoming });
    // The minute has come, and the alarm serves it.
    const occurrence = Math.floor(Date.now() / 60_000) * 60_000;
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      state.storage.sql.exec(
        "UPDATE routines SET schedule = ?, root_nbf = 0, next = ? WHERE routine = ?",
        JSON.stringify({ tz: "UTC", at: [(occurrence % 86_400_000) / 60_000] }),
        occurrence,
        signed.routine,
      );
      await instance.alarm();
    });
    const row = await routineRow(person.name, signed.routine);
    expect(row?.last_due).toBe(occurrence);
    expect(row?.next).toBe(occurrence + 86_400_000);
    const alarm = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.getAlarm());
    expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(occurrence + 86_400_000);
  });

  // A schedule may name times a minute apart; none needs them, so one within the gap of the last handed over is skipped and the next still arms.
  it.for([
    ["within", 5 * 60_000, "too_soon"],
    ["past", 11 * 60_000, undefined],
    ["at the very time of", 0, undefined],
  ] as const)("skips an occurrence only %s the gap of the last one, and sets the next either way", async ([_, apart, outcome]) => {
    const { person, device } = await setUp();
    const soon = Date.now() + 110_000;
    const at = Math.floor((soon % 86_400_000) / 60_000);
    const minute = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
    const creating = scriptedModel([{ commands: [`sylo schedule create --title Soon --instructions 'Say hi' --at ${minute} --tz UTC`] }, { text: ["Set."] }]);
    use(creating.streamFn);
    device.send({ type: "send", clientMessageId: "ask", text: "Every day at this minute" });
    const card = await openCard(device);
    const signed = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    await outcomeTaken(device, creating, signedLine(signed.routine));
    // The minute has come, after the last occurrence handed over by `apart`.
    const occurrence = Math.floor(Date.now() / 60_000) * 60_000;
    await disconnect(person.name, [device]);
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      state.storage.sql.exec(
        "UPDATE routines SET schedule = ?, root_nbf = 0, last_due = ?, next = ?, outcome = NULL WHERE routine = ?",
        JSON.stringify({ tz: "UTC", at: [(occurrence % 86_400_000) / 60_000] }),
        occurrence - apart,
        occurrence,
        signed.routine,
      );
      state.storage.sql.exec("DELETE FROM routine_runs");
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + 60_000)).toBe(false);
      await instance.alarm();
    });
    const row = await routineRow(person.name, signed.routine);
    // Skipped, the last occurrence handed over stays the one the gap is measured from, and a routine that ran is not marked as one that didn't.
    expect(row?.last_due).toBe(outcome === "too_soon" ? occurrence - apart : occurrence);
    expect(row?.outcome === "too_soon").toBe(outcome === "too_soon");
    expect(row?.next).toBe(occurrence + 86_400_000);
  });

  it("sets the alarm again when a restart came between keeping a routine and setting it", async () => {
    const { person, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    const next = Number((await routineRow(person.name, signed.routine))?.next);
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("deploy");
    }).catch(() => undefined);
    await connect(person.name);
    await vi.waitFor(async () => expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.getAlarm())).toBe(next));
  });

  it("pauses and resumes from any device, asking for no occurrence while paused", async () => {
    const { person, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    device.send({ type: "routine_pause", routine: signed.routine, paused: true });
    const paused = only(await listed(device, (each) => each.routines[0]?.state === "paused"));
    expect(paused.next).toBeUndefined();
    expect((await routineRow(person.name, signed.routine))?.next).toBeNull();
    device.send({ type: "routine_pause", routine: signed.routine, paused: false });
    expect(only(await listed(device, (each) => each.routines[0]?.state === "active")).next).toEqual(expect.any(Number));
    // One naming a routine it doesn't list is dropped.
    device.send({ type: "routine_pause", routine: "unknownRoutineIdHere01", paused: true });
    expect((await device.drain()).filter((frame) => frame.type === "error")).toEqual([]);
  });
});

describe("stopping a routine", { timeout: FLOW_MS }, () => {
  it("lists it stopping at the person's word, and forgets it once a device's cancel comes through the edge's route", async () => {
    const { person, backend, device } = await setUp();
    const { signed, card } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    const stopping = scriptedModel([{ commands: [`sylo schedule cancel --id ${signed.routine}`] }, { text: ["Stopped."] }, ...DRAFTING]);
    use(stopping.streamFn);
    device.send({ type: "send", clientMessageId: "stop", text: "Stop the morning brief" });
    expect(only(await listed(device, (each) => each.routines[0]?.state === "stopping")).next).toBeUndefined();
    const statement = person.cancel({ routine: signed.routine });
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const response = await worker.fetch(cancelRequest(person, { cancel: encodeBase64url(statement) }), env);
    expect(response.status).toBe(200);
    // The web app reads the answer from its own origin: the route takes no credential.
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toMatchObject({ sylo: { pin: { seq: 0, id: encodeBase64url(person.chain.last().head) }, cancel: "recorded" } });
    await listed(device, (each) => each.routines.length === 0);
    await vi.waitFor(() => expect(backend.cancels).toContain(`${encodeBase64url(person.account)}/routine/${signed.routine}`));
    // Kept for good: an intent for that routine is refused from then on, whatever card it answers.
    device.send({ type: "send", clientMessageId: "again", text: "Set it up again" });
    const fresh = await device.until(
      (frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "open" && frame.cardId !== card.cardId,
      8000,
    );
    const freshCard = fresh.frame.type === "card" && fresh.frame.kind === "routine" ? fresh.frame : undefined;
    if (freshCard === undefined) {
      throw new Error("not a routine card");
    }
    device.send({ type: "routine_intent", intent: person.routineIntent(freshCard, { routine: signed.routine }).intent, cardId: freshCard.cardId });
    expect((await device.drain()).filter((frame) => frame.type === "routine_refused" || frame.type === "error" || frame.type === "card")).toContainEqual({
      type: "routine_refused",
      cardId: freshCard.cardId,
      code: "cancelled",
    });
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"), { timeout: 8000 });
    const preflight = await worker.fetch(cancelRequest(person, undefined, {}, "OPTIONS"), env);
    expect([preflight.status, preflight.headers.get("access-control-allow-methods")]).toEqual([204, "GET, POST"]);
  });
});

describe("renewing and changing a routine", { timeout: FLOW_MS }, () => {
  it("lists a routine as needing a renewal once the chain lists a newer epoch, and keeps the renewal a device sends as its newest intent", async () => {
    const { person, backend, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    person.addEpoch("core", 2);
    // A session naming the newer head moves your Sylo's pin to it; a device that connects then sees the routine waits on a renewal.
    const later = await connect(person.name);
    const { id: _, ...session } = person.session(activationKeyOf(await later.open(0, 4)), {
      scopes: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
        { scope: "core", epoch: 2 },
      ],
    });
    later.send(session);
    expect(only(await listed(later, (each) => each.routines[0]?.needs === "renewal")).intent).toBe(encodeBase64url(signed.id));
    const renewal = person.renewal(signed, [
      { scope: "connectors", epoch: 1 },
      { scope: "core", epoch: 2 },
    ]);
    later.send({ type: "routine_intent", intent: renewal.intent });
    const renewed = only(await listed(later, (each) => each.routines[0]?.intent === encodeBase64url(renewal.id)));
    expect(renewed).toMatchObject({
      root: encodeBase64url(signed.id),
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 2 },
      ],
    });
    expect(renewed.needs).toBeUndefined();
    await vi.waitFor(() => expect(backend.registered).toContain(encodeBase64url(renewal.id)));
    // A renewal of no root it keeps names no routine.
    const stray = person.routineIntent({ schedule: { tz: "UTC", at: [60] }, scopes: ["core"] });
    later.send({ type: "routine_intent", intent: person.renewal(stray, [{ scope: "core", epoch: 2 }]).intent });
    expect(await later.drain()).toContainEqual({ type: "routine_refused", code: "wrong_parent" });
  });

  it("opens a card for a change naming the routine, and keeps the intent a device signs for it as the routine's new root", async () => {
    const { person, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    const changing = scriptedModel([
      { commands: [`sylo schedule update --id ${signed.routine} --at ${LATER_AT.at} --title 'Late brief'`] },
      { text: ["Sign it."] },
    ]);
    use(changing.streamFn);
    device.send({ type: "send", clientMessageId: "change", text: "Make it half past" });
    const { frame } = await device.until(
      (each) => each.type === "card" && each.kind === "routine" && each.state === "open" && each.routine !== undefined,
      8000,
    );
    if (frame.type !== "card" || frame.kind !== "routine") {
      throw new Error("not a routine card");
    }
    expect(frame).toMatchObject({
      routine: signed.routine,
      schedule: { tz: "Europe/Lisbon", at: [LATER_AT.minutes], days: [1, 2, 3, 4, 5] },
      scopes: ["connectors", "core"],
    });
    const change = person.routineIntent(frame);
    expect(change.routine).toBe(signed.routine);
    device.send({ type: "routine_intent", intent: change.intent, cardId: frame.cardId });
    const changed = only(await listed(device, (each) => each.routines[0]?.root === encodeBase64url(change.id)));
    expect(changed).toMatchObject({ routine: signed.routine, title: "Late brief", schedule: { at: [LATER_AT.minutes] }, intent: encodeBase64url(change.id) });
    // The root it replaced stays listed until a device's cancel is recorded, whichever connection heard the answer: a device that is offline now cancels it later.
    // A device of minor 4 is not sent the listing it could not read; one of 145 is.
    expect(changed.replaced).toBeUndefined();
    const newer = await connect(person.name);
    newer.send(sessionFor(person, activationKeyOf(await newer.open(0, 145))));
    await newer.drain();
    expect(only(await listed(newer, (each) => each.routines[0]?.replaced !== undefined)).replaced).toEqual([encodeBase64url(signed.id)]);
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const cancelled = await worker.fetch(cancelRequest(person, { cancel: encodeBase64url(person.cancel({ intent: signed.id })) }), env);
    expect(cancelled.status).toBe(200);
    // A connection made after the cancel is recorded reads the routine with nothing left to cancel.
    const later = await connect(person.name);
    later.send(sessionFor(person, activationKeyOf(await later.open(0, 145))));
    await later.drain();
    const settledList = only(await listed(later, (each) => each.routines[0]?.root === encodeBase64url(change.id)));
    expect(settledList.replaced).toBeUndefined();
    await outcomeTaken(device, changing, signedLine(signed.routine));
  });
});

const MOVE_LATER = (id: string): string => `sylo schedule update --id ${id} --at ${LATER_AT.at}`;

describe("a change the person already has, has open or turned down opens no second card", { timeout: FLOW_MS }, () => {
  const openChangeCards = (device: Device): string[] =>
    [
      ...new Set(
        routineCards(device)
          .filter((card) => card.routine !== undefined)
          .map((card) => card.cardId),
      ),
    ].filter(
      (id) =>
        routineCards(device)
          .filter((card) => card.cardId === id)
          .at(-1)?.state === "open",
    );
  /** The first open change card this device was told of whose id is not in `known`. */
  const nextChange = async (device: Device, known: readonly string[] = []): Promise<RoutineCardFrame> => {
    const { frame } = await device.until(
      (each) => each.type === "card" && each.kind === "routine" && each.state === "open" && each.routine !== undefined && !known.includes(each.cardId),
      8000,
    );
    if (frame.type !== "card" || frame.kind !== "routine") {
      throw new Error("not a routine card");
    }
    return frame;
  };
  const lastResult = (scripted: ScriptedModel): string => commandResults(scripted.calls.at(-1)?.messages ?? []).at(-1) ?? "";

  it("joins the open card for the same change, and opens nothing for what the routine already is", async () => {
    const { person, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    const turns = scriptedModel([
      { commands: [MOVE_LATER(signed.routine)] },
      { text: ["Sign it."] },
      { commands: [MOVE_LATER(signed.routine)] },
      { text: ["Waiting."] },
      { commands: [`sylo schedule update --id ${signed.routine} --at ${BRIEF_AT.at}`] },
      { text: ["Already so."] },
    ]);
    use(turns.streamFn);
    device.send({ type: "send", clientMessageId: "c1", text: "Make it half past" });
    await nextChange(device);
    await vi.waitFor(() => expect(turns.calls).toHaveLength(2), { timeout: 8000 });
    device.send({ type: "send", clientMessageId: "c2", text: "Did you move it?" });
    await vi.waitFor(() => expect(turns.calls).toHaveLength(4), { timeout: 8000 });
    expect(lastResult(turns)).toContain("so no second card was made");
    device.send({ type: "send", clientMessageId: "c3", text: "Leave it at the old time" });
    await vi.waitFor(() => expect(turns.calls).toHaveLength(6), { timeout: 8000 });
    expect(lastResult(turns)).toContain("nothing opened: this routine is already");
    expect(openChangeCards(device)).toHaveLength(1);
  });
});

describe("a routine stopping while its change card is open", { timeout: FLOW_MS }, () => {
  // Rule 117: once your Sylo stops a routine at the person's word it asks for no occurrence of it, and lists it stopping, until the cancel.
  it("stays stopping, asking for no occurrence, when a device signs the change card after", async () => {
    const { person, device } = await setUp();
    const { signed } = await signedBrief(person, device, scriptedModel([...DRAFTING, { text: ["Set."] }]));
    const turns = scriptedModel([
      { commands: [`sylo schedule update --id ${signed.routine} --at ${LATER_AT.at} --title 'Late brief'`] },
      { text: ["Sign it."] },
      { commands: [`sylo schedule cancel --id ${signed.routine}`] },
      { text: ["Stopped."] },
      { text: ["Noted."] },
    ]);
    use(turns.streamFn);
    device.send({ type: "send", clientMessageId: "change", text: "Make it half past" });
    const { frame } = await device.until(
      (each) => each.type === "card" && each.kind === "routine" && each.state === "open" && each.routine !== undefined,
      8000,
    );
    if (frame.type !== "card" || frame.kind !== "routine") {
      throw new Error("not a routine card");
    }
    await vi.waitFor(() => expect(turns.calls).toHaveLength(2), { timeout: 8000 });
    device.send({ type: "send", clientMessageId: "stop", text: "Stop the morning brief" });
    await listed(device, (each) => each.routines[0]?.state === "stopping");
    const change = person.routineIntent(frame);
    device.send({ type: "routine_intent", intent: change.intent, cardId: frame.cardId });
    const changed = only(await listed(device, (each) => each.routines[0]?.root === encodeBase64url(change.id)));
    expect(changed).toMatchObject({ routine: signed.routine, state: "stopping" });
    expect(changed.next).toBeUndefined();
    expect((await routineRow(person.name, signed.routine))?.next).toBeNull();
    // The change's outcome reaches a turn of its own: waited for, so it takes no step of the next test's model.
    await outcomeTaken(device, turns, `signed: The person signed the routine on their device. Routine ${signed.routine} runs from its next time.`);
  });
});

describe("a dev user's Sylo, which keeps nothing sealed", () => {
  it("holds no routine card, refusing a routine intent that names one", async () => {
    const device = await connect(`dev-${crypto.randomUUID()}`);
    const opening = await device.open(0, 4);
    expect(opening.some((frame) => frame.type === "routines")).toBe(false);
    device.send({ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" });
    expect(await device.drain()).toContainEqual(expect.objectContaining({ type: "error", code: "invalid_frame" }));
  });
});

describe("background work paused for inactivity", () => {
  /** A desk over `storage` whose host says whether the object is ready and its keys open anything, as `state` says at each call. */
  function pausedDesk(
    storage: DurableObjectStorage,
    state: { ready: boolean; unlocked: boolean; readonly language?: string },
    said: string[],
    broadcast: ServerFrame[],
  ): RoutineDesk {
    return new RoutineDesk({
      storage,
      keys: {
        decodeObject: () => ({ ok: false, code: "malformed" }),
        verifyBackground: async () => ({ ok: false, code: "malformed" }),
        encodeAllowances: () => ({ ok: false, code: "invalid_object" }),
        listedEpochs: () => [],
        get unlocked() {
          return state.unlocked;
        },
        seal: () => new Uint8Array(),
        sealToWait: () => new Uint8Array(),
        sealWaiting: () => ({ ok: false, code: "malformed" }),
        open: () => new Uint8Array(),
      },
      heads: async () => [],
      now: () => Date.now(),
      ready: () => state.ready,
      broadcast: (frame) => broadcast.push(frame),
      sendTo: () => undefined,
      changed: () => undefined,
      register: async () => ({ ok: true }),
      say: async (text) => {
        said.push(text);
      },
      language: () => state.language,
      toRun: async () => false,
      toTurns: () => undefined,
      serialize: (task) => task(),
      wakeAt: () => undefined,
      failed: (error) => {
        throw error;
      },
    });
  }

  it.each([
    [undefined, INACTIVE_NOTICE],
    ["en", INACTIVE_NOTICE],
    ["ko", "루틴을 잠시 멈췄어요"],
    ["es", "Pausé tus rutinas"],
  ])("lists the pause, says why once keys let it write, and ends it when a stamp is taken again (language %s)", async (language, line) => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const said: string[] = [];
    const broadcast: ServerFrame[] = [];
    const host = { ready: false, unlocked: true, ...(language === undefined ? {} : { language }) };
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const desk = pausedDesk(state.storage, host, said, broadcast);
      await desk.inactive(1000);
      await desk.inactive(2000);
      // The storage of a Sylo that has begun: its start is listed too, for devices to send their cancels again when it is another one.
      const began = state.storage.kv.get(STORAGE_START_KEY);
      expect(began).toBeTypeOf("number");
      expect(desk.listFrame()).toEqual({ type: "routines", routines: [], paused: 1000, began });
      expect(said).toEqual([]);
      host.ready = true;
      await desk.recover();
      await desk.recover();
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(line === INACTIVE_NOTICE ? INACTIVE_NOTICE : (line as string));
      expect(broadcast.at(-1)).toEqual({ type: "routines", routines: [], paused: 1000, began });
      desk.active();
      expect(broadcast.at(-1)).toEqual({ type: "routines", routines: [], began });
    });
  });

  it("owes the notice, not says it, while the object counts as ready with keys that open nothing (a session that ran out), and says it once they come", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const said: string[] = [];
    const host = { ready: true, unlocked: false };
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const desk = pausedDesk(state.storage, host, said, []);
      await desk.inactive(1000);
      expect(said).toEqual([]);
      host.unlocked = true;
      await desk.recover();
      await desk.recover();
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(INACTIVE_NOTICE);
    });
  });
});

describe("a routine card a background run opens", { timeout: FLOW_MS }, () => {
  it("makes the run wait on it, and resumes the run with the outcome", async () => {
    const conversation = scriptedModel([{ commands: ["sylo task start --title 'Brief' --brief 'Set up a weekday brief at 7'"] }, { text: ["On it."] }]);
    const task = scriptedModel([...DRAFTING.slice(0, 1), { text: ["It's set."] }]);
    use(splitModel(conversation, task));
    const { person, device } = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Set up a weekday brief" });
    const card = await openCard(device);
    expect(card.runId).toEqual(expect.any(String));
    await device.until((frame) => frame.type === "run_update" && frame.runId === card.runId && frame.state === "waiting");
    const signed = person.routineIntent(card);
    device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    await settled(device, card.cardId, "signed");
    await vi.waitFor(() => expect(outcomes(task, 1)).toEqual(expect.arrayContaining([signedLine(signed.routine)])), { timeout: 8000 });
    await device.until((frame) => frame.type === "run_end" && frame.runId === card.runId, 8000);
  });
});
