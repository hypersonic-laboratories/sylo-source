// What the chat run (./chats-path.ts) is built of, with the real crypto core and no deployment: a scripted phone's keys and what it keeps, a second phone, a
// lock-out whose answer is lost, the routes as answered, a socket that closes, what a local stack's databases keep as read, and that a step that fails says no
// content. The run itself needs a real edge and backend, which `pnpm dev:chats-stack` makes on this computer (docs/ops/chats-run.md).
import { createPublicKey, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CompiledModule, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_HEADER } from "@sylo/protocol/chat";
import { PRODUCTION_BACKEND } from "@sylo/protocol/deployments";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { storedIn } from "./chats-cli.ts";
import { HomeComputer, movesBack } from "./chats-computer.ts";
import { HomePath } from "./chats-home.ts";
import { PhoneChip } from "./chats-keys.ts";
import { ChatsPath, dueRefusal, lookedAt, NotChecked, type PhoneSide, type Sought, type StoredFile } from "./chats-path.ts";
import { ChatPhone, given, type PhonePlace, phoneFile, savedPhone, settleLockOut } from "./chats-phone.ts";
import { ChatServer, LiveSocket, type PlainSocket } from "./chats-server.ts";
import { memoryFiles } from "./fake-people-backend.ts";
import { type Answer, PeopleBackend, type StoredRecord } from "./people-backend.ts";
import { parsePeopleArgs, runPeople } from "./people-cli.ts";
import { loadTestBuild, PeopleDevice } from "./people-device.ts";

const START = Date.UTC(2026, 11, 24, 9, 0, 0);
const HOME = "/tmp/chats-test";

let build: CompiledModule;
beforeAll(async () => {
  build = await loadTestBuild();
});

/** The backend as one phone's account needs it: it keeps what it is given, and holds a head to rule 22's word on the line. */
class OneAccount {
  readonly heads: Uint8Array[] = [];
  readonly line: Uint8Array[] = [];
  readonly records: StoredRecord[] = [];
  readonly posted: { readonly stated: boolean }[] = [];
  talk: Uint8Array | undefined;
  /** What becomes of the next head: stored, stored with its answer lost, or lost on the way. */
  next: "stored" | "answer lost" | "lost" = "stored";

  readonly routes: PeopleBackend = Object.assign(Object.create(PeopleBackend.prototype) as PeopleBackend, {
    person: () => Promise.resolve({ ok: true, value: { line: [...this.line], card: undefined, ...(this.talk === undefined ? {} : { talk: this.talk }) } }),
    postHead: (head: Uint8Array, _card?: Uint8Array, statement?: Uint8Array) => Promise.resolve(this.#stores(head, statement)),
    putDevice: () => Promise.resolve({ ok: true, value: null }),
    putTalkCard: (card: Uint8Array) => {
      this.talk = card;
      return Promise.resolve({ ok: true, value: { n: 1 } });
    },
    records: () => Promise.resolve({ ok: true, value: this.records }),
    changeset: (changes: readonly StoredRecord[]) => {
      this.records.push(...changes);
      return Promise.resolve({ ok: true, value: null });
    },
  });

  #stores(head: Uint8Array, statement: Uint8Array | undefined): Answer<{ readonly seq: number }> {
    const { next } = this;
    this.next = "stored";
    this.posted.push({ stated: statement !== undefined });
    if (next !== "lost") {
      this.heads.push(head);
      this.line.push(...(statement === undefined ? [] : [statement]));
    }
    return next === "stored" ? { ok: true, value: { seq: this.heads.length - 1 } } : { ok: false, status: 0, code: "network" };
  }
}

/** The phone of `place`'s user, as a run opens it. */
async function opened(backend: OneAccount, place: PhonePlace): Promise<ChatPhone> {
  const crypto = SyloCrypto.instantiate(build, { environment: "staging", allowTestInputs: true });
  const { keys, genesis } = savedPhone(crypto, place, START);
  if (backend.heads.length === 0) {
    backend.heads.push(genesis);
    backend.line.push(given(keys.firstLine({ heads: [genesis], at: START }), "a first statement").statement);
  }
  settleLockOut(keys, place, backend.heads);
  const { device } = given(PeopleDevice.open({ crypto, test: crypto, keys, heads: backend.heads }), "the stored chain");
  let now = START;
  const phone = new ChatPhone({
    ...{ keys, device, backend: backend.routes, place },
    now: () => {
      now += 1000;
      return now;
    },
  });
  if (!device.chain.currentEpoch("peers", START).ok) {
    // As the person's own set-up does it before anything here (./people.ts).
    await backend.routes.postHead(given(device.epochHead("peers", START, START - 60_000), "a head with the first epoch of peers").head);
  }
  await phone.readyForChats();
  return phone;
}

const placeOf = (): PhonePlace => ({ files: memoryFiles(), path: phoneFile(HOME, "staging"), user: "bench-ana" });
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

describe("a scripted phone", () => {
  it("signs and agrees with its own keys, and comes back from its file with the same ones", () => {
    const chip = PhoneChip.make();
    const again = PhoneChip.from(JSON.parse(JSON.stringify(chip.saved())));
    expect(again.listed()).toEqual(chip.listed());
    expect(chip.listed().map(({ role }) => role)).toEqual(["background", "biometric", "passcode"]);
    const message = new TextEncoder().encode("what the core gave");
    const pk = chip.publicKey("biometric");
    const [x, y] = [encodeBase64url(pk.slice(1, 33)), encodeBase64url(pk.slice(33))];
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" });
    expect(verify("sha256", message, key, again.sign("biometric", message))).toBe(true);
    expect(verify("sha256", message, key, again.sign("passcode", message))).toBe(false);
    expect(hex(chip.agree("vault", chip.publicKey("alerts")))).toBe(hex(again.agree("alerts", chip.publicKey("vault"))));
    expect(() => PhoneChip.from({ ...chip.saved(), vault: { x: "AA", y: "AA", d: "AA" } })).toThrow();
  });

  it("is the same device and account in the next run, with the talk card it stored in the first", async () => {
    const [backend, place] = [new OneAccount(), placeOf()];
    const first = await opened(backend, place);
    const card = backend.talk;
    const second = await opened(backend, place);
    expect(hex(second.id())).toBe(hex(first.id()));
    expect(second.device.accountId()).toBe(first.device.accountId());
    expect(second.talk.card).toEqual(card);
    expect(backend.records).toHaveLength(1);
    expect(await second.readyForChats()).toBe("a talk card, as before");
  });

  it("approves a second phone with the biometric key and its line statement in one request, and with the passcode key and none", async () => {
    for (const [role, stated] of [
      ["biometric", true],
      ["passcode", false],
    ] as const) {
      const backend = new OneAccount();
      const phone = await opened(backend, placeOf());
      const second = await phone.pairs(role);
      expect(backend.posted.at(-1), role).toEqual({ stated });
      expect(await phone.ownLine(), role).toHaveLength(stated ? 2 : 1);
      expect(hex(second.id()), role).not.toBe(hex(phone.id()));
      expect(second.talk.card, role).toEqual(phone.talk.card);
    }
  });

  it("locks the second phone out: its card and the line go on without it, and it can make a turn of its own that nobody stored", async () => {
    const backend = new OneAccount();
    const phone = await opened(backend, placeOf());
    const second = await phone.pairs("biometric");
    const [card, id] = [phone.talk.card, hex(phone.id())];
    const alone = second.turnsAlone();
    await phone.lockOut();
    expect(hex(phone.id())).not.toBe(id);
    expect(await phone.ownLine()).toHaveLength(3);
    expect(phone.talk.card).toEqual(card);
    await phone.finishLockOut();
    expect(phone.talk.card).not.toEqual(card);
    expect(backend.talk).toEqual(phone.talk.card);
    // The old card's secrets are still the person's own, for what was sealed to it.
    expect(await phone.talkOf(card)).toBeDefined();
    expect(alone.line).toHaveLength(3);
    expect(alone.line.at(-1)).not.toEqual(backend.line.at(-1));
  });

  it("finds out at its next start what became of a lock-out whose answer never came", async () => {
    for (const next of ["answer lost", "lost"] as const) {
      const [backend, place] = [new OneAccount(), placeOf()];
      const phone = await opened(backend, place);
      const [id, card] = [hex(phone.id()), phone.talk.card];
      backend.next = next;
      await expect(phone.lockOut(), next).rejects.toThrow(/refused a lock-out: network/u);
      const after = await opened(backend, place);
      const isStored = next === "answer lost";
      expect(hex(after.id()) === id, next).toBe(!isStored);
      expect(hex(after.talk.card) === hex(card), next).toBe(!isStored);
      expect(place.files.readText(place.path), next).not.toContain('"next"');
      await after.lockOut();
    }
  });
});

describe("the computer of a home account", () => {
  it("is moved to with its own statement, signs a ticket under the home head, and the phone alone brings the Sylo back", async () => {
    const backend = new OneAccount();
    const phone = await opened(backend, placeOf());
    const computer = await HomeComputer.paired(phone);
    const head = await computer.movesIn();
    expect(backend.heads.at(-1)).toEqual(head);
    expect(hex(phone.device.chain.home() ?? new Uint8Array())).toBe(hex(computer.id()));
    await movesBack(phone);
    expect(phone.device.chain.home()).toBeNull();
    expect(backend.heads).toHaveLength(phone.device.heads().length);
    await expect(movesBack(phone)).rejects.toThrow(/in the cloud already/u);
  });

  it("can't be locked out from the phone while it is the home (rule 340, step 3); back in the cloud, a lock-out removes it with every other device", async () => {
    const backend = new OneAccount();
    const phone = await opened(backend, placeOf());
    const computer = await HomeComputer.paired(phone);
    await computer.movesIn();
    const heads = backend.heads.length;
    await expect(phone.lockOut()).rejects.toThrow(/refused to begin a lock-out: home_mismatch/u);
    expect(backend.heads).toHaveLength(heads);
    await movesBack(phone);
    await phone.lockOut();
    expect(phone.device.chain.home()).toBeNull();
    expect(phone.device.chain.last().devices).toHaveLength(1);
  });

  it("stays the home while the phone removes another phone with a plain head", async () => {
    const backend = new OneAccount();
    const phone = await opened(backend, placeOf());
    const other = await phone.pairs("biometric");
    const computer = await HomeComputer.paired(phone);
    await computer.movesIn();
    const card = phone.talk.card;
    await phone.removes(other);
    const listed = phone.device.chain.last().devices.map(({ id }) => hex(id));
    expect(listed).not.toContain(hex(other.id()));
    expect(listed).toContain(hex(computer.id()));
    expect(hex(phone.device.chain.home() ?? new Uint8Array())).toBe(hex(computer.id()));
    expect(phone.talk.card).toEqual(card);
  });
});

describe("the chats' routes as the run asks them", () => {
  const server = (answer: () => Response | Promise<Response>) => {
    const asked: { readonly url: string; readonly init: RequestInit }[] = [];
    const fetched = async (url: string, init: RequestInit): Promise<Response> => {
      asked.push({ url, init });
      return await answer();
    };
    return { asked, server: new ChatServer({ edge: "https://edge.example.com", fetch: fetched }) };
  };

  it("sends a pass in its header and in no address, and a proof over exactly what it sends", async () => {
    const { asked, server: routes } = server(() => Response.json({ messages: [] }));
    expect(await routes.messages("the-pass", "chat-name", { after: 3, limit: undefined })).toEqual({ ok: true, value: { messages: [] } });
    const [page] = asked;
    expect(new URL(page?.url ?? "").search).toBe("?after=3");
    expect(page?.url).not.toContain("the-pass");
    expect(new Headers(page?.init.headers).get(CHAT_PASS_HEADER)).toBe("the-pass");
    const proven: { readonly method: string; readonly target: string; readonly body: Uint8Array }[] = [];
    const prove = (request: (typeof proven)[number]): Uint8Array => {
      proven.push(request);
      return new Uint8Array([1]);
    };
    await routes.pass(prove, "account-a", "account-b");
    const [, ask] = asked;
    expect(proven).toEqual([{ method: "POST", target: new URL(ask?.url ?? "").pathname, body: ask?.init.body }]);
  });

  it("reads a refusal's code, what it says beside it and when to try again, and takes no other text for a code", async () => {
    const refusal = server(() => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "2" } }));
    expect(await refusal.server.log("p", "c", 0)).toMatchObject({ ok: false, status: 429, code: "slow_down", retryMs: 2000 });
    const entry = server(() => Response.json({ error: "bad_entry", detail: "wrong_line" }, { status: 400 }));
    expect(await entry.server.putEntries("p", "c", [])).toMatchObject({ code: "bad_entry", said: { detail: "wrong_line" } });
    const words = server(() => Response.json({ error: "Shall we walk on Friday?" }, { status: 400 }));
    expect(await words.server.log("p", "c", 0)).toMatchObject({ code: "unexpected" });
    const page = server(() => new Response("<html>", { status: 502 }));
    expect(await page.server.log("p", "c", 0)).toMatchObject({ status: 502, code: "unexpected" });
    const none = server(() => Promise.reject(new Error("no network")));
    expect(await none.server.log("p", "c", 0)).toEqual({ ok: false, status: 0, code: "network", said: {} });
  });
});

describe("what a local stack's databases keep", () => {
  it("is every file under the folder, at any depth, as its bytes; and nothing where there is no folder", () => {
    const folder = mkdtempSync(join(tmpdir(), "chats-stored-"));
    try {
      mkdirSync(join(folder, "v3", "do"), { recursive: true });
      writeFileSync(join(folder, "top"), "sealed");
      writeFileSync(join(folder, "v3", "do", "chat.sqlite-wal"), Buffer.from([0, 1, 2]));
      const read = storedIn(folder, "edge");
      expect(read.map(({ place }) => place)).toEqual(["edge", "edge"]);
      expect(read.map(({ bytes }) => bytes.toString("hex")).sort()).toEqual(["000102", Buffer.from("sealed").toString("hex")]);
      expect(storedIn(join(folder, "none"), "backend")).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the run's look at the logs and the stored rows", () => {
  const sought: Sought = {
    mark: "test 0a0b0c-",
    passes: ["pass-one", "pass-two"],
    chat: "d.chat-name",
    accounts: ["account-a", "account-b"],
    ids: ["message-1", "message-2"],
    token: "run-token",
  };
  const route = '{"event":"chat.route","route":"send","status":200}';
  const stored = (edge: string, backend: string): StoredFile[] => [
    { place: "edge", bytes: Buffer.from(edge) },
    { place: "backend", bytes: Buffer.from(backend) },
  ];
  const clean = { logs: () => [route, '{"event":"chats.pass"}'], stored: () => stored("..message-2..", "..run-token..") };

  it("passes logs and rows that hold none of what it seeks, and does reach the rows", () => {
    expect(lookedAt(clean, [], sought)).toMatch(/^2 lines since the run began, 1 of them the chat's routes, .*; 2 stored files \(0 MB\) hold message ids/u);
    expect(lookedAt({ logs: clean.logs }, [], sought)).toMatch(/what the deployment stores is not looked at from here$/u);
  });

  it("is not checked, and doesn't pass, with no log to read", () => {
    expect(() => lookedAt({}, [], sought)).toThrow(NotChecked);
    expect(() => lookedAt({ stored: clean.stored }, [], sought)).toThrow(/no log to look at/u);
  });

  it("fails empty logs, and logs whose route answers are all an earlier run's", () => {
    expect(() => lookedAt({ logs: () => ["", ""] }, [], sought)).toThrow(/hold no answer of the chat's routes/u);
    const earlier = { logs: () => [`${route}\n`, "backend line\n"] };
    expect(() => lookedAt(earlier, [route.length + 1, 0], sought)).toThrow(/hold no answer of the chat's routes/u);
  });

  it("names each thing it finds in a log", () => {
    for (const [text, what] of [
      ["Shall we walk? (test 0a0b0c-1)", "the run's words"],
      ["pass-two", "a pass"],
      ["d.chat-name", "a chat's name"],
      ["account-b", "an account"],
      ["message-1", "a message's id"],
      ["run-token", "the push token"],
    ] as const) {
      expect(() => lookedAt({ logs: () => [`${route}\n${text}`] }, [], sought), what).toThrow(`in the logs: ${what}`);
    }
  });

  it("fails rows that hold a word or a pass, and a search that finds no message id or push token, or has none to look for", () => {
    const logs = clean.logs;
    expect(() => lookedAt({ logs, stored: () => stored("message-2 test 0a0b0c-4", "run-token") }, [], sought)).toThrow("stored: the run's words at the edge");
    expect(() => lookedAt({ logs, stored: () => stored("message-2", "run-token pass-one") }, [], sought)).toThrow("stored: a pass at the backend");
    expect(() => lookedAt({ logs, stored: () => stored("nothing", "run-token") }, [], sought)).toThrow(/the edge's store has no message id/u);
    expect(() => lookedAt({ logs, stored: () => stored("message-2", "nothing") }, [], sought)).toThrow(/the backend's database has no push token/u);
    expect(() => lookedAt({ logs, stored: () => [] }, [], { ...sought, ids: [], token: undefined })).toThrow(
      /no message of the run's to look for, no push token of the run's to look for/u,
    );
  });
});

describe("a refusal a step looks for", () => {
  const refused = (status: number, code: string, detail?: string) => ({ ok: false, status, code, said: detail === undefined ? {} : { detail } }) as const;

  it("is the one due, a 4xx with its code and detail; an answer, an outage, a 5xx or another refusal fails", () => {
    expect(dueRefusal(refused(401, "unauthenticated", "unknown_key"), "a proof", "unauthenticated (unknown_key)")).toBe("unauthenticated (unknown_key)");
    expect(dueRefusal(refused(410, "no_pass"), "a pass", "no_pass")).toBe("no_pass");
    expect(() => dueRefusal({ ok: true, value: null }, "a pass", "no_pass")).toThrow("a pass was taken, and no_pass was due");
    expect(() => dueRefusal(refused(0, "network"), "a pass", "no_pass")).toThrow(/refused as network \(HTTP 0\)/u);
    expect(() => dueRefusal(refused(503, "no_pass"), "a pass", "no_pass")).toThrow(/HTTP 503/u);
    expect(() => dueRefusal(refused(502, "unexpected"), "a pass", "no_pass")).toThrow(/unexpected/u);
    expect(() => dueRefusal(refused(400, "bad_entry", "stale_card"), "an entry", "bad_entry (wrong_line)")).toThrow(/stale_card/u);
  });
});

describe("a live socket", () => {
  class Socket implements PlainSocket {
    readyState: number = WebSocket.OPEN;
    readonly sent: string[] = [];
    readonly #listeners: [string, Parameters<PlainSocket["addEventListener"]>[1]][] = [];
    addEventListener(type: string, listener: Parameters<PlainSocket["addEventListener"]>[1]): void {
      this.#listeners.push([type, listener]);
    }
    send(text: string): void {
      this.sent.push(text);
    }
    close(): void {
      this.readyState = WebSocket.CLOSED;
    }
    says(type: string, event: { readonly data?: unknown; readonly code?: number }): void {
      for (const [heard, listener] of this.#listeners) {
        if (heard === type) {
          listener(event);
        }
      }
    }
  }

  it("keeps its frames in order, tells a pong from one, and gives up a wait when its time is over", async () => {
    const socket = new Socket();
    const live = new LiveSocket<{ readonly seq: number }>(socket);
    const third = live.until(() => live.frames.find(({ seq }) => seq === 3), 5000);
    for (const data of ['{"seq":1}', "pong", '{"seq":3}']) {
      socket.says("message", { data });
    }
    expect(await third).toEqual({ seq: 3 });
    expect([live.frames.length, live.pongs]).toEqual([2, 1]);
    expect(await live.until(() => live.frames[7], 5)).toBeUndefined();
  });

  it("has ended as soon as it is closing, whether or not its close is told yet", async () => {
    const [closing, told, open] = [new Socket(), new Socket(), new Socket()];
    const waits = [closing, told].map((socket) => new LiveSocket(socket)).map((live) => ({ live, ended: live.ends(5000) }));
    closing.readyState = WebSocket.CLOSING;
    told.says("close", { code: 4001 });
    for (const { ended } of waits) {
      expect(await ended).toBeLessThan(5000);
    }
    expect(waits.map(({ live }) => live.closedWith)).toEqual([undefined, 4001]);
    expect(await new LiveSocket(open).ends(5)).toBeUndefined();
  });
});

describe("the run", () => {
  it("stops after a first step that fails, and prints only the kind of an error that isn't its own", async () => {
    const lines: string[] = [];
    const side = (account: string): PhoneSide =>
      ({
        person: {
          account,
          user: "bench-ana",
          setup: () => Promise.reject(new TypeError("Shall we walk on Friday?")),
        },
      }) as unknown as PhoneSide;
    const path = (a: string, b: string) =>
      new ChatsPath({ a: side(a), b: side(b), server: new ChatServer({ edge: "https://edge.example.com" }), say: (line) => lines.push(line) });
    expect(await path("one", "two").run()).toBe(false);
    expect(lines[0]).toMatch(/^FAIL {2}1 .*: stopped on TypeError$/u);
    expect(lines[1]).toBe("not run: the 12 steps after it");
    expect(lines.at(-1)).toMatch(/^0 of 14 steps passed \(run [0-9a-f]{6}\)$/u);
    expect(lines.join("\n")).not.toContain("Friday");
    lines.length = 0;
    expect(await path("one", "one").run()).toBe(false);
    expect(lines[0]).toContain("both are one account: name two dev users");
  });

  it("takes two dev users, on staging and dev bench and dev ones alone, and looks at the logs of a local stack only", () => {
    expect(parsePeopleArgs(["chats-run", "--user", "bench-ana", "--with", "bench-ben"], {})).toMatchObject({
      ...{ step: "chats-run", env: "staging", user: "bench-ana", other: "bench-ben" },
    });
    expect(parsePeopleArgs(["chats-run", "--user", "ana", "--with", "ben", "--env", "local", "--watch", "/tmp/x"], {})).toMatchObject({ watch: "/tmp/x" });
    expect(() => parsePeopleArgs(["chats-run", "--user", "bench-ana"], {})).toThrow(/--with <user>/u);
    expect(() => parsePeopleArgs(["chats-run", "--user", "bench-ana", "--with", "ben"], {})).toThrow(/isn't a bench or dev test account's name/u);
    expect(() => parsePeopleArgs(["chats-run", "--user", "bench-ana", "--with", "bench-ben", "--watch", "/tmp/x"], {})).toThrow(/--env local/u);
    expect(() => parsePeopleArgs(["chats-run", "--with", "bench-ben", "--env", "production"], {})).toThrow(/--env is one of/u);
  });

  it("reads a deployment's edge events from --tail, on staging and dev alone, and for the run alone", () => {
    const run = ["chats-run", "--user", "bench-ana", "--with", "bench-ben", "--tail", "/tmp/tail.jsonl"];
    expect(parsePeopleArgs(run, {})).toMatchObject({ env: "staging", tail: "/tmp/tail.jsonl" });
    expect(parsePeopleArgs([...run, "--env", "dev"], {})).toMatchObject({ env: "dev", tail: "/tmp/tail.jsonl" });
    expect(parsePeopleArgs(run.slice(0, 5), {})).not.toHaveProperty("tail");
    expect(() => parsePeopleArgs([...run, "--env", "local"], {})).toThrow(/--tail goes with chats-run on staging or dev/u);
    expect(() => parsePeopleArgs(["show", "--user", "bench-ana", "--tail", "/tmp/tail.jsonl"], {})).toThrow(/--tail goes with chats-run/u);
  });

  it("refuses production's backend before anything is asked of it", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const io = { home: HOME, environ: { SYLO_API_URL: PRODUCTION_BACKEND }, output: { write: () => undefined }, files: memoryFiles() };
    for (const step of ["chats-run", "chats-home-run"]) {
      await expect(runPeople([step, "--user", "bench-ana", "--with", "bench-ben"], io), step).rejects.toThrow(/production's address/u);
    }
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });
});

describe("the run with a home account", () => {
  it("takes the chats run's options, and --bound alone besides", () => {
    const run = ["chats-home-run", "--user", "dev-home-a", "--with", "dev-home-b"];
    expect(parsePeopleArgs(run, {})).toMatchObject({ step: "chats-home-run", env: "staging", user: "dev-home-a", other: "dev-home-b" });
    expect(parsePeopleArgs(run, {})).not.toHaveProperty("bound");
    expect(parsePeopleArgs([...run, "--bound"], {})).toMatchObject({ bound: true });
    expect(parsePeopleArgs([...run, "--env", "local", "--watch", "/tmp/x"], {})).toMatchObject({ watch: "/tmp/x" });
    expect(parsePeopleArgs([...run, "--tail", "/tmp/tail.jsonl"], {})).toMatchObject({ tail: "/tmp/tail.jsonl" });
    expect(() => parsePeopleArgs(run.slice(0, 3), {})).toThrow(/--with <user>/u);
    expect(() => parsePeopleArgs(["chats-run", "--user", "dev-a", "--with", "dev-b", "--bound"], {})).toThrow(/--bound goes with chats-home-run/u);
    expect(() => parsePeopleArgs(["chats-home-run", "--user", "ana", "--with", "dev-b"], {})).toThrow(/isn't a bench or dev test account's name/u);
  });

  it("stops after a first step that fails, still cleans up, and counts a step that can't run apart from one that failed", async () => {
    const lines: string[] = [];
    const side = (account: string): PhoneSide =>
      ({
        person: { account, user: "dev-home-a", setup: () => Promise.reject(new TypeError("Are you coming tonight?")) },
        phone: { device: { chain: { home: () => null, last: () => ({ devices: [{}] }) } } },
      }) as unknown as PhoneSide;
    const server = new ChatServer({ edge: "https://edge.example.com" });
    const path = new HomePath({ a: side("one"), b: side("two"), server, edge: "https://edge.example.com", say: (line) => lines.push(line) });
    expect(await path.run()).toBe(false);
    expect(lines[0]).toMatch(/^FAIL {2}1 .*: stopped on TypeError$/u);
    expect(lines[1]).toBe("not run: the 9 steps after it");
    expect(lines[2]).toMatch(/^pass 11 .*: 0 messages taken back; the two weren't made ready/u);
    expect(lines.at(-1)).toMatch(/^1 of 11 steps passed, 10 failed \(run [0-9a-f]{6}\)$/u);
    expect(lines.join("\n")).not.toContain("tonight");
  });
});
