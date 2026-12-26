// People with their real objects, who write to each other in a real chat, for the tests of the two together (./own-joint.test.ts): every request goes through the
// edge's Worker as a device sends it, the backend is the tests' own (../test-backend.ts), and each person's phone makes what only a native device makes.
import type { DevDevice, TapeMap } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHATS_PROOF_HEADER, type ChatListFrame, type ChatListRow, type ChatPassGiven } from "@sylo/protocol/chat";
import { PONG_WIRE } from "@sylo/protocol/client/frames";
import { HomePerson } from "../home/test-home.ts";
import worker, { type EdgeEnv } from "../main.ts";
import type { Sylo } from "../sylo.ts";
import { TestBackend } from "../test-backend.ts";
import { modes, serve, stubOf } from "../test-two-people.ts";
import type { AccountSaid } from "./own-object.ts";
import { type Answer, b64u, ChatPair, ChatPerson, type Pass, random } from "./test-chat.ts";

/** A pass in a device's hands, from what the own object answered. */
async function passOf(given: ChatPassGiven, device: string): Promise<Pass> {
  const bytes = decodeBase64url(given.pass) ?? new Uint8Array();
  return { bytes, hash: new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), device };
}

export interface ProofChanges {
  readonly at?: number;
  readonly nonce?: Uint8Array;
  readonly by?: DevDevice;
  /** What the proof is over, when it isn't what is sent. */
  readonly target?: string;
  readonly body?: string;
}

export interface OwnAsk {
  readonly by?: DevDevice;
  readonly proof?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly env?: Partial<EdgeEnv>;
}

/** One person: their Sylo's object, their first device and a second one, and the phone that signs for their chats. */
export class Friend {
  readonly person: HomePerson;
  readonly phone: ChatPerson;

  private constructor(person: HomePerson, phone: ChatPerson) {
    this.person = person;
    this.phone = phone;
  }

  static async make(): Promise<Friend> {
    const person = new HomePerson({ inCloud: true });
    return new Friend(person, await ChatPerson.of(person));
  }

  get id(): string {
    return this.phone.id;
  }

  get stub(): DurableObjectStub<Sylo> {
    return stubOf(this.person.name);
  }

  /** A request proof as `by` signs one (the crypto objects spec, rule 95). */
  proof(method: string, target: string, body: string, changes: ProofChanges = {}): string {
    const request = this.person.crypto.requestDigest({ method, target: changes.target ?? target, body: new TextEncoder().encode(changes.body ?? body) });
    const members: TapeMap = {
      account: this.person.account,
      bundle: this.person.chain.last().head,
      request,
      at: changes.at ?? Date.now(),
      nonce: changes.nonce ?? random(16),
    };
    const signed = (changes.by ?? this.person.device).sign("request-proof", members, "background");
    if (!signed.ok) {
      throw new Error(`no proof: ${signed.code}`);
    }
    return b64u(signed.signed);
  }

  /** A request to `/chats/{account}/…` through the Worker, as a device sends it. */
  fetch(method: string, path: string, body?: unknown, ask: OwnAsk = {}): Promise<Response> {
    const target = `/chats/${this.id}/${path}`;
    const text = body === undefined ? "" : JSON.stringify(body);
    const proof = ask.proof === undefined ? this.proof(method, target, text, ask.by === undefined ? {} : { by: ask.by }) : ask.proof;
    const headers = { ...ask.headers, ...(proof === null ? {} : { [CHATS_PROOF_HEADER]: proof }) };
    const request = new Request(`https://edge.example.com${target}`, { method, headers, ...(text === "" ? {} : { body: text }) });
    return worker.fetch(request, { ...modes, ...ask.env } as EdgeEnv);
  }

  async ask(method: string, path: string, body?: unknown, ask: OwnAsk = {}): Promise<Answer> {
    const response = await this.fetch(method, path, body, ask);
    return { status: response.status, headers: response.headers, body: await response.json() };
  }

  /** A pass for this person's chat with `other`, as `by` gets it, and what it may do. */
  async pass(other: Friend, by: DevDevice = this.person.device): Promise<Pass & { readonly can: string }> {
    const answer = await this.ask("POST", "pass", { with: other.id }, { by });
    if (answer.status !== 200) {
      throw new Error(`no pass: ${JSON.stringify(answer.body)}`);
    }
    return { ...(await passOf(answer.body, b64u(by.info().id))), can: answer.body.can };
  }

  async rows(): Promise<readonly ChatListRow[]> {
    const answer = await this.ask("GET", "list");
    if (answer.status !== 200) {
      throw new Error(`no list: ${JSON.stringify(answer.body)}`);
    }
    return answer.body.chats;
  }

  async row(other: Friend): Promise<ChatListRow | undefined> {
    return (await this.rows()).find((each) => each.with === other.id);
  }

  /** The list's socket of one device, with each row it was sent. */
  async live(
    by: DevDevice = this.person.device,
  ): Promise<{ readonly socket: WebSocket; readonly rows: ChatListRow[]; closed(): number | undefined; pongs(): number }> {
    const { status, webSocket: socket } = await this.fetch("GET", "live", undefined, { by, headers: { upgrade: "websocket" } });
    if (socket === null) {
      throw new Error(`no socket: ${status}`);
    }
    const rows: ChatListRow[] = [];
    let code: number | undefined;
    let pongs = 0;
    socket.addEventListener("message", ({ data }) => {
      if (data === PONG_WIRE) {
        pongs += 1;
      } else {
        rows.push(JSON.parse(String(data)) as ChatListFrame);
      }
    });
    socket.addEventListener("close", (event) => {
      ({ code } = event);
    });
    socket.accept();
    return { socket, rows, closed: () => code, pongs: () => pongs };
  }

  /** What this person's object answers their chat with `other`, as the chat's object asks. */
  asked(other: Friend, chat: string, again = false): Promise<AccountSaid> {
    return this.stub.chatAsks({ chat, account: this.id, other: other.id, again }) as Promise<AccountSaid>;
  }
}

export interface Friends {
  readonly backend: TestBackend;
  readonly a: Friend;
  readonly b: Friend;
  readonly chat: ChatPair;
}

/** Two people who linked, whose backend says so to each and knows both lines. */
export async function friends(): Promise<Friends> {
  const [a, b] = [await Friend.make(), await Friend.make()];
  const backend = new TestBackend(a.person, b.person);
  serve(backend);
  const chat = new ChatPair(a.phone, b.phone);
  const all = { backend, a, b, chat };
  linked(all, true);
  return all;
}

/** What the backend says of the two from here on: whether each is the other's contact, and where each one's line is. */
export function linked({ backend, a, b }: Friends, yes: boolean): void {
  for (const [one, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const { first, tip } = one.phone.said;
    backend.peopleSelf.set(one.id, {
      ...backend.peopleSelf.get(one.id),
      contacts: yes ? [other.id] : [],
      ...(first === undefined ? {} : { first }),
      ...(tip === undefined ? {} : { tip }),
    });
  }
}

/** The two with a sending pass each, both entries in the log, and `a`'s first message taken. */
export async function talking(): Promise<Friends & { readonly passes: { readonly a: Pass; readonly b: Pass } }> {
  const all = await friends();
  const passes = { a: await all.a.pass(all.b), b: await all.b.pass(all.a) };
  await all.chat.enter(passes.a);
  const said = await all.chat.say(passes.a, all.a.phone);
  if (said.status !== 200) {
    throw new Error(`the first message was refused: ${JSON.stringify(said.body)}`);
  }
  return { ...all, passes };
}
