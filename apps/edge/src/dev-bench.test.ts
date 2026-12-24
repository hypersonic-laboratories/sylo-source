// The bench's dev routes (`/dev/memory-index`, `/dev/clock`, `/dev/recalled`, `/dev/looks`): who reaches them and where, what each answers for a dev user's Sylo, that the
// clock outlives the object and is refused on staging, and that the ring of what memory returned keeps note ids alone.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { SOURCES_MINOR, STICKERS_MINOR } from "@sylo/protocol/client/frames";
import { beforeAll, describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// A turn calls a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const USERS = [
  "bench-ana",
  "bench-ben",
  "bench-cy",
  "bench-dee",
  "bench-eli",
  "bench-fay",
  "bench-gil",
  "bench-hal",
  "bench-ivy",
  "bench-jo",
  "bench-kit",
] as const;
type User = (typeof USERS)[number];
const tokenOf = (user: User): string => `${user}-bench-route-token`.padEnd(40, "0");

let key: SessionKey;
beforeAll(async () => {
  key = await sessionKey("session-1");
});

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return {
    ...env,
    DEV_TOKENS: JSON.stringify(Object.fromEntries(USERS.map((user) => [tokenOf(user), user]))),
    SESSION_TOKEN_KEYS: keysSecret(key),
    ...overrides,
  } as EdgeEnv;
}

function ask(path: string, bearer: string | undefined, init: { readonly method?: string; readonly body?: string } = {}, overrides: Partial<EdgeEnv> = {}) {
  return worker.fetch(
    new Request(`https://edge.example.com${path}`, {
      method: init.method ?? "GET",
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
    edgeEnv(overrides),
  );
}

const ROUTES = [
  ["/dev/memory-index", { method: "GET" }],
  ["/dev/recalled", { method: "GET" }],
  ["/dev/looks", { method: "GET" }],
  ["/dev/looks", { method: "POST", body: '{"pages":[]}' }],
  ["/dev/clock", { method: "POST", body: '{"day":"2023-05-20"}' }],
] as const;

describe("who reaches the bench's dev routes", () => {
  // Breaks if a route answers in production or at a home, or takes no token, a person's own session, or the wrong method.
  it("are not there in production or at a home, and take only a dev token or a dev session", async () => {
    for (const [path, init] of ROUTES) {
      for (const deployment of ["production", "home"]) {
        expect((await ask(path, tokenOf("bench-ana"), init, { SYLO_ENV: deployment })).status, `${path} ${deployment}`).toBe(404);
      }
      expect((await ask(path, undefined, init)).status, path).toBe(401);
      const email = await ask(path, await mintToken(key, { acct: accountOf(61), dev: undefined }), init);
      expect(email.status, path).toBe(403);
      expect((await ask(path, tokenOf("bench-ana"), { method: "DELETE" })).status, path).toBe(405);
    }
  });

  // Breaks if a deployed edge (staging) sets an account's clock: what it says is the day is the real one there.
  it("set no clock on staging, even for a dev session, and offer the index and recalled routes there to dev sign-in alone", async () => {
    const staging = { SYLO_ENV: "staging" } as const;
    const dev = await mintToken(key, { acct: accountOf(62), env: "staging" });
    expect((await ask("/dev/clock", dev, { method: "POST", body: '{"day":"2023-05-20"}' }, staging)).status).toBe(404);
    // Staging's objects live in a jurisdiction workerd has none of, so a person's own session stands in: it reaches the route's sign-in check, and no further.
    const own = await mintToken(key, { acct: accountOf(62), env: "staging", dev: undefined });
    for (const path of ["/dev/memory-index", "/dev/recalled", "/dev/looks"]) {
      const answer = await ask(path, own, {}, staging);
      expect([answer.status, await answer.text()], path).toEqual([403, "The dev routes take only a session from dev sign-in\n"]);
    }
    expect((await ask("/dev/clock", own, { method: "POST", body: '{"day":"2023-05-20"}' }, staging)).status).toBe(404);
  });
});

describe("what the index route answers", () => {
  // Breaks if the route is missing or answers another shape than the bench polls for.
  it("answers what is still to take in, and whether a pass can run", async () => {
    const response = await ask("/dev/memory-index", tokenOf("bench-ana"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["dayLimited", "off", "pendingMessages", "pendingNotes"]);
    // A dev user's Sylo without the plain index (the tests set no `DEV_MEMORY_INDEX`) has nothing a pass would do: it is off, so the bench does not wait.
    expect(body).toEqual({ pendingNotes: 0, pendingMessages: 0, off: true, dayLimited: false });
  });
});

describe("the dev clock", () => {
  // Breaks if the day is held only in memory: the object sleeps between a run's steps, and the day must hold when it wakes.
  it("sets the account's day, keeps it when the object restarts, and clears it", async () => {
    const set = await ask("/dev/clock", tokenOf("bench-ben"), { method: "POST", body: '{"day":"2023-05-20"}' });
    expect([set.status, await set.json()]).toEqual([200, { day: "2023-05-20" }]);
    await syloStub(env, "bench-ben")
      .restartForDev("bench-ben")
      .catch(() => undefined);
    await vi.waitFor(() => runInDurableObject(syloStub(env, "bench-ben"), () => true), { timeout: 5000 });
    const kept = await ask("/dev/clock", tokenOf("bench-ben"), { method: "GET" });
    expect([kept.status, await kept.json()]).toEqual([200, { day: "2023-05-20" }]);
    const cleared = await ask("/dev/clock", tokenOf("bench-ben"), { method: "POST", body: '{"day":null}' });
    expect([cleared.status, await cleared.json()]).toEqual([200, { day: null }]);
    expect((await ask("/dev/clock", tokenOf("bench-ben"), { method: "POST", body: '{"day":"May 20"}' })).status).toBe(400);
  });

  // Breaks if the turn's prompt keeps the real day while the account's clock says another: the question's day must be the one the model reads.
  it("is the day the turn's prompt says", { timeout: 40_000 }, async () => {
    const scripted = scriptedModel([{ text: ["Noted."] }]);
    model.streamFn = scripted.streamFn;
    expect((await ask("/dev/clock", tokenOf("bench-cy"), { method: "POST", body: '{"day":"2023-05-20"}' })).status).toBe(200);
    const device = await connect("bench-cy");
    await device.open();
    device.send({ type: "send", clientMessageId: "day", text: "What day is it?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000);
    const [first] = scripted.calls;
    // The prompt's own words, the first message: its day line is the one that says which day it is.
    const said = JSON.stringify(first?.messages[0] ?? null);
    expect(said).toContain("2023");
    expect(said).not.toMatch(/\b2026\b/u);
    device.close(1000);
  });
});

describe("the dev clock in the person's own zone", () => {
  // Breaks if the object works the clock's shift out without the person's zone: at 20:30 in New York it is already the next day in UTC, so a shift by UTC days
  // makes the prompt's day (read in New York) the day before the one asked.
  it("makes the prompt's day the one asked, in the evening west of UTC", { timeout: 40_000 }, async () => {
    // 20:30 on 29 November in New York; Date alone is faked, and goes on as real time does, so the object's timers and waits run as they do.
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Date.UTC(2026, 10, 30, 1, 30));
    try {
      const scripted = scriptedModel([{ text: ["Noted."] }]);
      model.streamFn = scripted.streamFn;
      // The loop reads the zone a device's hello says as the person's, as a bench user's Sylo does.
      expect((await ask("/dev/clock", tokenOf("bench-gil"), { method: "POST", body: '{"day":"2023-05-30"}' })).status).toBe(200);
      const device = await connect("bench-gil");
      device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: "America/New_York" });
      await device.drain();
      device.send({ type: "send", clientMessageId: "day", text: "What day is it?" });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000);
      const said = JSON.stringify(scripted.calls[0]?.messages[0] ?? null);
      expect(said).toContain("Today is Tuesday, 30 May 2023.");
      const read = await ask("/dev/clock", tokenOf("bench-gil"), { method: "GET" });
      expect(await read.json()).toEqual({ day: "2023-05-30" });
      device.close(1000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what memory returned", () => {
  // Breaks if the route is missing, leaves out a note's quotes or its day, or the ring loses a turn that read a sensitive note, or holds its words.
  it("answers each turn's notes by id and every note with its quotes and day, ids alone kept of a turn that read a sensitive note", {
    timeout: 40_000,
  }, async () => {
    // The turn's own search finds the sensitive note: the ring keeps its id, as it keeps what recall put in front of the model.
    model.streamFn = scriptedModel([{ commands: ['sylo note search --query "gym locker code"'] }, { text: ["It is 4417."] }]).streamFn;
    const ids = await runInDurableObject(syloStub(env, "bench-dee"), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const locker = await store.notes.add("Their gym locker code is 4417", Date.now(), {
        outside: false,
        sensitive: true,
        quote: "my gym locker code is 4417",
        day: "2023-05-02",
      });
      const gym = await store.notes.add("They go to the gym on Mondays", Date.now(), { outside: false, quote: "I go to the gym every Monday" });
      return { locker: locker.id, gym: gym.id };
    });
    const device = await connect("bench-dee");
    await device.open();
    device.send({ type: "send", clientMessageId: "gym", text: "what is my gym locker code?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000);
    device.close(1000);
    const response = await vi.waitFor(
      async () => {
        const answer = await ask("/dev/recalled", tokenOf("bench-dee"));
        const body = (await answer.json()) as { turns: { searched: number[] }[] };
        expect(body.turns.length).toBeGreaterThan(0);
        return body as { turns: { at: string; recalled: number[]; searched: number[] }[]; notes: { id: number; quotes: string[]; day?: string }[] };
      },
      { timeout: 10_000 },
    );
    expect(response.turns[0]?.searched).toContain(ids.locker);
    expect(JSON.stringify(response.turns)).not.toContain("4417");
    expect(response.notes).toEqual(
      expect.arrayContaining([
        { id: ids.locker, quotes: ["my gym locker code is 4417"], day: "2023-05-02" },
        { id: ids.gym, quotes: ["I go to the gym every Monday"] },
      ]),
    );
  });

  // Breaks if what recall put in front of the model leaves the ring or the turn's log line, or the line carries more than the notes' ids.
  it("keeps the notes recall showed a turn by id, in the ring and on the turn's logged line, numbers only", { timeout: 40_000 }, async () => {
    const logged: Record<string, unknown>[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) {
        logged.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    try {
      model.streamFn = scriptedModel([{ text: ["On 14 November."] }]).streamFn;
      const device = await connect("bench-fay");
      await device.open(0, SOURCES_MINOR);
      // A note the person adds, as the app does, so recall's own index reads it.
      device.send({ type: "note_add", opId: "add-1", text: "Sister Mara's birthday is on 14 November", about: [{ name: "Mara", kind: "person" }] });
      await device.drain();
      device.send({ type: "send", clientMessageId: "mara", text: "when's my sister's birthday?" });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000);
      device.close(1000);
      const turns = await vi.waitFor(
        async () => {
          const body = (await (await ask("/dev/recalled", tokenOf("bench-fay"))).json()) as { turns: { recalled: number[] }[] };
          expect(body.turns.length).toBeGreaterThan(0);
          return body.turns;
        },
        { timeout: 10_000 },
      );
      const notes = ((await (await ask("/dev/recalled", tokenOf("bench-fay"))).json()) as { notes: { id: number }[] }).notes;
      expect(notes).toHaveLength(1);
      const id = notes[0]?.id;
      expect(turns[0]?.recalled).toEqual([id]);
      const line = logged.find((each) => each.event === "turn.recall");
      expect(line).toMatchObject({ notes: 1, ids: String(id) });
      expect(JSON.stringify(line)).not.toMatch(/Mara|birthday|November/iu);
    } finally {
      spy.mockRestore();
    }
  });

  // Breaks if the ring lives in the object's memory alone: an idle Sylo sleeps, and a run of many questions read at its end had almost no record.
  it("keeps the turns' notes over the object's sleep, beside the turns after it", { timeout: 40_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["A beagle."] }, { text: ["Biscuit."] }]).streamFn;
    const recalled = async (turns: number) =>
      vi.waitFor(
        async () => {
          const body = (await (await ask("/dev/recalled", tokenOf("bench-hal"))).json()) as { turns: { at: string; recalled: number[] }[] };
          expect(body.turns).toHaveLength(turns);
          return body.turns;
        },
        { timeout: 10_000 },
      );
    const say = async (id: string, text: string) => {
      const device = await connect("bench-hal");
      await device.open(0, SOURCES_MINOR);
      device.send({ type: "send", clientMessageId: id, text });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000);
      device.close(1000);
    };
    const adder = await connect("bench-hal");
    await adder.open(0, SOURCES_MINOR);
    adder.send({ type: "note_add", opId: "add-1", text: "Their dog Biscuit is a beagle", about: [{ name: "Biscuit", kind: "pet" }] });
    await adder.drain();
    adder.close(1000);
    await say("breed", "what breed is my dog Biscuit?");
    const before = await recalled(1);
    expect(before[0]?.recalled).toHaveLength(1);
    await evictDurableObject(syloStub(env, "bench-hal"));
    expect(await recalled(1)).toEqual(before);
    await say("name", "and what is my dog the beagle called?");
    expect((await recalled(2))[0]).toEqual(before[0]);
  });

  it("answers no turn and no note for a fresh Sylo", async () => {
    const response = await ask("/dev/recalled", tokenOf("bench-eli"));
    expect([response.status, await response.json()]).toEqual([200, { turns: [], notes: [] }]);
  });
});

export type { User };

describe("the memory steps' dev routes", () => {
  // Breaks if the core memory read answers in production or at a home, takes no token, a person's own session or another method.
  it("read core memory only where the dev routes are, with a dev token or a dev session", async () => {
    for (const deployment of ["production", "home"]) {
      expect((await ask("/dev/core-memory", tokenOf("bench-ivy"), {}, { SYLO_ENV: deployment })).status, deployment).toBe(404);
    }
    expect((await ask("/dev/core-memory", undefined)).status).toBe(401);
    expect((await ask("/dev/core-memory", await mintToken(key, { acct: accountOf(63), dev: undefined }))).status).toBe(403);
    expect((await ask("/dev/core-memory", tokenOf("bench-ivy"), { method: "POST" })).status).toBe(405);
  });

  // Breaks if the route answers another shape than the bench reads, or a fresh Sylo's lists are not empty.
  it("answers whether core memory is on and its two lists, empty for a fresh Sylo", async () => {
    const response = await ask("/dev/core-memory", tokenOf("bench-ivy"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["memory", "on", "user"]);
    expect([typeof body.on, body.memory, body.user]).toEqual(["boolean", [], []]);
  });

  // Breaks if a forced upkeep with the weekly tidy doesn't run the tidy locally, answers words rather than counts, or runs a tidy on a deployed edge.
  it("runs the weekly tidy with a forced upkeep locally, answering its counts, and never on staging", async () => {
    const tidied = await ask("/dev/upkeep", tokenOf("bench-jo"), { method: "POST", body: '{"tidy":true}' });
    expect(tidied.status).toBe(200);
    const body = (await tidied.json()) as { tidy?: Record<string, unknown> };
    expect(Object.keys(body.tidy ?? {}).sort()).toEqual(["looked", "merged", "outcome", "past", "refused", "rejected", "replaced"]);
    const plain = (await (await ask("/dev/upkeep", tokenOf("bench-jo"), { method: "POST" })).json()) as Record<string, unknown>;
    expect(plain).not.toHaveProperty("tidy");
    expect((await ask("/dev/upkeep", tokenOf("bench-jo"), { method: "POST", body: '{"tidy":"yes"}' })).status).toBe(400);
    const staging = { SYLO_ENV: "staging" } as const;
    const dev = await mintToken(key, { acct: accountOf(64), env: "staging" });
    expect((await ask("/dev/upkeep", dev, { method: "POST", body: '{"tidy":true}' }, staging)).status).toBe(404);
  });
});

describe("which page each browser look pictured", () => {
  // Breaks if the record can be read before a run asked for it, the salt or an address is in an answer, or the record is lost when the object restarts.
  it("is kept from the moment the bench asks, and answered as hashes alone", async () => {
    const user = "bench-kit";
    expect((await ask("/dev/looks", tokenOf(user))).status).toBe(409);
    expect((await ask("/dev/looks", tokenOf(user), { method: "POST", body: '{"pages":["sign-in"]}' })).status).toBe(400);
    const begun = await ask("/dev/looks", tokenOf(user), { method: "POST", body: '{"pages":["https://shop.example.com/sign-in"]}' });
    expect([begun.status, await begun.json()]).toEqual([200, { pages: [expect.stringMatching(/^[0-9a-f]{16}$/u)] }]);
    await syloStub(env, user)
      .restartForDev(user)
      .catch(() => undefined);
    await vi.waitFor(() => runInDurableObject(syloStub(env, user), () => true), { timeout: 5000 });
    const seen = await ask("/dev/looks", tokenOf(user));
    expect([seen.status, await seen.json()]).toEqual([200, { looks: [], truncated: false }]);
  });
});
