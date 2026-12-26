// Two scripted people of the harness (../../src/people.ts), each with a real Sylo of their own in workerd: the steps' backend is the harness's own stand-in, and
// what it keeps is served to both Sylos by the edge's, so a link, a record or a block the steps make is the one the Sylo reads. The connection is the object's own
// route, driven by the client session the terminal uses.
import { runInDurableObject } from "cloudflare:test";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ContactsGetFrame } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { vi } from "vitest";
import { STORAGE_START_KEY } from "../../../../apps/edge/src/approvals.ts";
import { USER_ID_HEADER } from "../../../../apps/edge/src/connect.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../../../../apps/edge/src/test-backend.ts";
import { drainAtEnd } from "../../../../apps/edge/src/test-device.ts";
import { testBuild } from "../../../../apps/edge/src/test-peers.ts";
import { modes, stubOf } from "../../../../apps/edge/src/test-two-people.ts";
import type { StreamFn } from "../../../../packages/loop/src/agent-run.ts";
import { type Scripted, scriptedModel, textOf, withoutState } from "../../../../packages/loop/src/testing.ts";
import { FakePeopleBackend, memoryFiles } from "../../src/fake-people-backend.ts";
import { LabTimeout } from "../../src/lab-client.ts";
import { PeopleStore, ScriptedPerson } from "../../src/people.ts";
import { PeopleBackend, type PersonReason } from "../../src/people-backend.ts";
import { devKeys, identityLine, PeopleDevice } from "../../src/people-device.ts";
import { RequestsPath } from "../../src/people-path.ts";
import { PAGE, type Pauses, PeersSigner, RequestsPerson, type SyloLine } from "../../src/people-requests.ts";
import { type RequestStep, requestStep } from "../../src/people-requests-cli.ts";

const MINUTE = 60_000;
export const PAUSES: Pauses = { againMs: 50, resignMs: 200, graceMs: 500, quietMs: 300 };
export const WAIT_MS = 15_000;

/** The terminal's connection (../../src/lab-client.ts) over a socket of the object's own: it pumps the session and wakes whoever waits. */
class ObjectLine implements SyloLine {
  readonly session: ChatSession;
  readonly events: ChatEvent[] = [];
  readonly #socket: WebSocket;
  readonly #waiters = new Set<() => void>();

  private constructor(socket: WebSocket, signer: PeersSigner) {
    this.#socket = socket;
    this.session = new ChatSession({ afterSeq: 0, client: "people-test/1.0", newId: () => crypto.randomUUID(), zone: () => "UTC", signer });
    socket.addEventListener("message", (event) => {
      this.apply(this.session.received(typeof event.data === "string" ? event.data : new Uint8Array(event.data)));
    });
    socket.accept();
    this.apply(this.session.connected());
  }

  static async open(name: string, signer: PeersSigner): Promise<ObjectLine> {
    const { webSocket, status } = await stubOf(name).fetch("https://sylo.invalid/connect", { headers: { upgrade: "websocket", [USER_ID_HEADER]: name } });
    if (webSocket === null) {
      throw new Error(`no WebSocket: ${status}`);
    }
    drainAtEnd(name, modes);
    return new ObjectLine(webSocket, signer);
  }

  apply(step: Step): void {
    for (const frame of step.frames) {
      this.#socket.send(frame);
    }
    for (const { token, pending } of step.signing ?? []) {
      void pending.then((signed) => this.apply(this.session.signed(token, signed)));
    }
    this.events.push(...step.events.filter(({ kind }) => kind !== "delta" && kind !== "presence"));
    for (const wake of [...this.#waiters]) {
      wake();
    }
  }

  async until<T>(what: string, check: () => T | undefined, ms: number = WAIT_MS): Promise<T> {
    const found = check();
    if (found !== undefined) {
      return found;
    }
    return await new Promise<T>((resolve, reject) => {
      const end = (): void => {
        clearTimeout(timer);
        this.#waiters.delete(wake);
      };
      const wake = (): void => {
        try {
          const now = check();
          if (now !== undefined) {
            end();
            resolve(now);
          }
        } catch (error) {
          end();
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        end();
        reject(new LabTimeout(`timed out waiting for ${what}`));
      }, ms);
      this.#waiters.add(wake);
    });
  }

  close(): void {
    this.#socket.close(1000);
  }
}

/** What the person asked for in a chat, as the harness words it (`RequestsPerson.sends`). */
const ASKED = /(?:First read the page at (\S+)\. .*)?please (tell|ask) my contact (\S+) this(?: question)?, word for word: "([^"]+)"/isu;

/** A model that does what the harness's words ask for, one command a call, and says so; `instead` answers a text in another way. */
export function obeys(instead: (text: string, does: readonly Scripted[]) => readonly Scripted[] | undefined = () => undefined): StreamFn {
  return (each, context, options) => {
    const messages = withoutState(context.messages);
    const at = messages.findLastIndex((message) => message.role === "user");
    const [, page, verb = "", name = "", text = ""] = textOf(messages[at]).match(ASKED) ?? [];
    const does: readonly Scripted[] = [
      ...(page === undefined ? [] : [{ commands: [`sylo web read --url ${page}`] }]),
      { commands: [`sylo people ${verb.toLowerCase()} --to ${name} --text "${text}"`] },
      { text: ["It is on its way."] },
    ];
    const script = text === "" ? [] : (instead(text, does) ?? does);
    const step = messages.slice(at).filter((message) => message.role === "assistant").length;
    return scriptedModel([script[step] ?? { text: ["All right."] }]).streamFn(each, context, options);
  };
}

/** Sends the Sylos' requests for their backend to `edge`, and serves the one page the harness has them read. */
function serve(edge: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (request.url === PAGE) {
      const words = "This page says nothing of note, and says it in enough words to be read.";
      const page = `<!doctype html><title>Example</title><main><p>${words}</p></main>`;
      return Promise.resolve(new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }));
    }
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? edge.handle(request) : real(request);
  });
}

export interface Side {
  readonly test: TestPerson;
  readonly person: ScriptedPerson;
  /** The connection the side has now. */
  requests: RequestsPerson;
}

export interface Pair {
  readonly a: Side;
  readonly b: Side;
  /** What the steps' backend holds. */
  readonly people: FakePeopleBackend;
  /** What the Sylos are served, and what they asked it. */
  readonly edge: TestBackend;
  /** The text of the file both people's steps keep. */
  readonly kept: () => string;
  close(): void;
}

/** What the steps' backend holds of each person, given to the Sylos' own: the line, the card, the rows, the blocks and the contact records. */
function mirror(people: FakePeopleBackend, edge: TestBackend, persons: readonly { readonly test: TestPerson; readonly account: string }[]): void {
  edge.contactRows.clear();
  for (const row of people.rows.keys()) {
    edge.contactRows.add(row.replace("|", " "));
  }
  for (const { test, account } of persons) {
    const card = people.peerCards.get(account);
    const blocks = [...people.blocks.keys()].flatMap((key) => (key.startsWith(`${account}|`) ? [key.slice(account.length + 1)] : []));
    edge.peopleSelf.set(account, { ...(card === undefined ? {} : { card }), blocks, testPeers: [] });
    edge.personRecords.set(account, { line: people.lines.get(account) ?? [], ...(card === undefined ? {} : { card }) });
    for (const { kind, id } of edge.recordsOf(test).filter((record) => record.kind === "contact")) {
      edge.records.delete(`${account}/core/${kind}/${id}`);
    }
    for (const { kind, id, version, envelope } of people.recordsOf(account)) {
      edge.putRecord(test, { scope: "core", kind, id, version, envelope: decodeBase64url(envelope) ?? new Uint8Array() });
    }
  }
}

async function connected(test: TestPerson, person: ScriptedPerson): Promise<RequestsPerson> {
  const signer = new PeersSigner({ crypto: test.crypto, device: test.device, chain: test.chain });
  const line = await ObjectLine.open(test.name, signer);
  return new RequestsPerson({ person, line, signer, waitMs: WAIT_MS, pauses: PAUSES });
}

/** Runs one step of `pnpm chat people` as one command does: on a connection of its own, which no step before it left anything on. */
export async function runs(side: Side, step: RequestStep, args: readonly string[] = [], reason?: PersonReason): Promise<string[]> {
  side.requests.line.close();
  side.requests = await connected(side.test, side.person);
  await side.requests.ready();
  return await requestStep(side.requests, step, args, reason);
}

/** Two dev users set up and not linked yet, each connected to their own Sylo. */
export async function pair(names: readonly [string, string] = ["Ana", "Ben"], accepted: { readonly terms: boolean } = { terms: true }): Promise<Pair> {
  const build = testBuild();
  if (build === undefined) {
    throw new Error("the crypto module's test build isn't built here");
  }
  const people = new FakePeopleBackend(SyloCrypto.instantiate(cryptoModule, { environment: "local" }), Date.now());
  const files = memoryFiles();
  const store = new PeopleStore(files, "/people.json");
  const tests = names.map(() => new TestPerson(["connectors", "conversation", "core", "peers"]));
  const edge = new TestBackend(...tests);
  const persons = tests.map((test) => ({ test, account: people.enroll(`token-${test.name}`, test.heads[0] ?? new Uint8Array()) }));
  serve(edge);
  const side = async (test: TestPerson, name: string): Promise<Side> => {
    const core = SyloCrypto.instantiate(build, { environment: "local", allowTestInputs: true, maxCallBytes: 262_144 });
    const opened = PeopleDevice.open({ crypto: test.crypto, test: core, keys: devKeys(test.device, core), heads: test.heads });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const { device } = opened;
    const backend = new PeopleBackend(
      {
        api: "https://people.example.com",
        backendToken: () => Promise.resolve(`token-${test.name}`),
        fetch: async (input, init) => {
          people.now = Date.now();
          const answer = await people.fetch(input, init);
          mirror(people, edge, persons);
          return answer;
        },
      },
      (request) => device.prove(request, Date.now()),
    );
    const person = new ScriptedPerson({ user: `bench-${name.toLowerCase()}`, device, backend, store, linkHost: STAGING_LINK_HOST, lineMaker: identityLine });
    await person.setup({ name, creature: "fox" });
    if (accepted.terms) {
      await person.acceptTerms("2026-12-01");
    }
    const requests = await connected(test, person);
    // A Sylo whose storage began under two minutes ago refuses every approval (crypto objects spec, rule 78).
    await runInDurableObject(stubOf(test.name), (_instance, state) => state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE));
    return { test, person, requests };
  };
  const [first, second] = tests as [TestPerson, TestPerson];
  const [a, b] = [await side(first, names[0]), await side(second, names[1])];
  return {
    a,
    b,
    people,
    edge,
    kept: () => files.readText("/people.json"),
    close: () => {
      a.requests.line.close();
      b.requests.line.close();
    },
  };
}

/** The two linked by an invite of `a`'s, each side's Sylo told of the other. */
export async function linkedPair(): Promise<Pair> {
  const made = await pair();
  const { link } = await made.a.person.invite();
  await made.b.person.join(link);
  await made.a.person.sync();
  await made.b.person.sync();
  await made.a.requests.ready();
  await made.b.requests.ready();
  return made;
}

/** Runs the whole path between the two, `a`'s Sylo sending, and keeps the lines it says. */
export async function followsPath({ a, b }: Pair): Promise<{ readonly passed: boolean; readonly lines: string[] }> {
  const lines: string[] = [];
  const path = new RequestsPath({ a: a.requests, b: b.requests, say: (line) => lines.push(line), windowMs: 2300, nothingMs: 2600 });
  return { passed: await path.run(), lines };
}

/** What a side's Sylo holds that a run may leave behind: its three lists, the to-dos made of a request and the cards that ask. */
export async function listsOf({ requests }: Side): Promise<Record<ContactsGetFrame["list"], string[]> & { readonly todos: number; readonly asks: number }> {
  const accounts = async (list: ContactsGetFrame["list"]): Promise<string[]> => (await requests.list(list)).map(({ account }) => account);
  return {
    contacts: await accounts("contacts"),
    blocked: await accounts("blocked"),
    muted: await accounts("muted"),
    todos: requests.line.session.todos?.items.filter(({ request }) => request !== undefined).length ?? 0,
    asks: [...requests.line.session.approvals.values()].filter(({ state }) => state === "open").length,
  };
}
