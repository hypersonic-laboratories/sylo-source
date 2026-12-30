// For tests only: this person's phone at a `ChatServer`, with the store it keeps its chats in, what it can bear out of the two people's lines, and the app in
// front or not. A phone started again on the same shelf is the same phone.
import type { KnownLine, SyloCrypto } from "@sylo/crypto";
import type { PresenceEvent } from "../app-presence.ts";
import type { FollowAnswer, LineReach } from "../people/pin-keeper.ts";
import type { TalkNumber, TalkPublic } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";
import { chatCalls, ownChatCalls } from "./chat-calls.ts";
import type { KeptChats, ReadPlace } from "./kept-chats.ts";
import { KnownLines, type OwnChain } from "./known-lines.ts";
import { OpenChat } from "./open-chat.ts";
import { ChatPasses } from "./passes.ts";
import { TalkSecrets } from "./talk-secrets.ts";
import { type ChatServer, EDGE, talkOf } from "./test-server.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import type { Person } from "./test-world.ts";

/** The app in front, or in the background. */
export class Presence {
  #isAway: boolean = false;
  #isHidden: boolean = false;
  readonly #listeners = new Set<(event: PresenceEvent, backgroundMs: number) => void>();

  isAway(): boolean {
    return this.#isAway;
  }

  isHidden(): boolean {
    return this.#isHidden;
  }

  /** How often something said that what it held through the background is over. */
  rechecks = 0;

  recheck(): void {
    this.rechecks += 1;
  }

  subscribe(listener: (event: PresenceEvent, backgroundMs: number) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** `hidden`: in the background, within the grace; `front`: in front again after it, with nothing let go of. */
  goes(event: PresenceEvent): void {
    this.#isAway = event === "away";
    this.#isHidden = event === "hidden";
    for (const listener of [...this.#listeners]) {
      listener(event, 0);
    }
  }
}

/** What a device's own chain bears out of its account's lines: every statement the person made, on the line of now and on those before. */
export function chainOf(person: Person, before: readonly Person["line"][] = []): OwnChain {
  return {
    account: () => person.account,
    rotations: () => person.rotations,
    bornOut: (statements) => {
      const line = [person.line, ...before].find(([first]) => first !== undefined && sameBytes(first.bytes, statements[0] ?? new Uint8Array()));
      const known = line?.findLast(({ n, bytes }) => sameBytes(bytes, statements[n] ?? new Uint8Array()));
      return line?.[0] === undefined || known === undefined
        ? undefined
        : { account: person.account, id: line[0].id, statement: { n: known.n, id: known.id }, line: statements.slice(0, known.n + 1) };
    },
  };
}

export interface PhoneOptions {
  readonly shelf?: MemoryShelf;
  readonly chain?: OwnChain;
}

export class Phone {
  readonly shelf: MemoryShelf;
  readonly kept: KeptChats;
  readonly presence = new Presence();
  readonly chat: OpenChat;
  readonly lines: KnownLines;
  readonly secrets: TalkSecrets;
  readonly passes: ChatPasses;
  /** The other person's pins this phone keeps, as far as it walked. */
  pins: readonly KnownLine[];
  /** Whose record was read. */
  readonly records: string[] = [];
  /** The backend can be reached for the people's records, and for the vault's. */
  isBackendUp: boolean = true;
  /** The talk records the vault holds: of the cards the person had so far. */
  talks: readonly ReturnType<typeof talkOf>[];
  readonly read: ReadPlace[] = [];
  readonly follows: { readonly reach: LineReach; readonly says: (answer: FollowAnswer) => void; isStopped: boolean }[] = [];
  isMismatched: boolean = false;
  /** The account's newest card while it is owed to every chat of the list: the chat puts it in by itself (./sending.ts). */
  cardOwed: TalkNumber | undefined;
  closed = 0;
  /** The account's newest card as its record serves it and the chain bears it out, and the card held of the other person; undefined for no answer. */
  ownCard: { readonly card: Uint8Array; readonly keys: TalkPublic } | undefined;
  theirCard: { readonly card?: Uint8Array; readonly conflict: boolean } | undefined;
  /** The app's ask for a little time in the background, while something is on its way. */
  readonly keeps: (() => boolean)[] = [];
  readonly #server: ChatServer;

  constructor(core: SyloCrypto, server: ChatServer, { shelf = new MemoryShelf(), chain }: PhoneOptions = {}) {
    const { world } = server;
    const { pair, me, other } = world;
    this.#server = server;
    this.shelf = shelf;
    this.kept = storeOn(shelf);
    this.pins = [other.known()];
    this.talks = [talkOf(core, me)];
    this.ownCard = { card: me.card.bytes, keys: (this.talks[0] as ReturnType<typeof talkOf>).keys };
    this.theirCard = { card: other.card.bytes, conflict: false };
    const target = { edgeOrigin: EDGE, fetch: server.fetch };
    const own = ownChatCalls(target, async () => ({ account: () => me.account, requestProof: async () => new Uint8Array(3) }));
    this.passes = new ChatPasses(pair.chat, () => own.pass(pair.other));
    this.lines = new KnownLines({
      core,
      chain: chain ?? chainOf(me),
      kept: this.kept,
      read: async (account) => {
        const person = sameBytes(account, me.account) ? me : other;
        this.records.push(person === me ? "me" : "other");
        return this.isBackendUp ? person.line.map(({ bytes }) => bytes) : undefined;
      },
      pins: async () => this.pins,
    });
    this.secrets = new TalkSecrets({
      records: async () => {
        if (!this.isBackendUp) {
          throw new Error("the backend can't be reached");
        }
        return this.talks.map((_, at) => ({ id: `talk-${at}`, version: 1, envelope: new Uint8Array() }));
      },
      openTalk: async ({ id }) => this.talks[Number(id.slice("talk-".length))],
    });
    this.chat = new OpenChat({
      core,
      pair,
      kept: this.kept,
      calls: chatCalls(target, pair.chat),
      passes: this.passes,
      lines: this.lines,
      secrets: this.secrets,
      open: server.open,
      presence: Object.assign(this.presence, {
        keep: (holding: () => boolean) => {
          this.keeps.push(holding);
          return () => this.keeps.splice(this.keeps.indexOf(holding), 1);
        },
      }),
      ownCard: async () => this.ownCard,
      theirCard: async () => this.theirCard,
      row: () => server.row,
      onRead: (place) => this.read.push(place),
      isMismatched: () => this.isMismatched,
      follow: (reach, says) => {
        const follow = { reach, says, isStopped: false };
        this.follows.push(follow);
        return () => {
          follow.isStopped = true;
        };
      },
      onClosed: () => {
        this.closed += 1;
      },
      cardOwed: () => this.cardOwed,
    });
  }

  /** What stands in each place, first to last: the words, or what is there instead. */
  get shown(): readonly string[] {
    const { low, newest, line } = this.chat.view;
    return Array.from({ length: newest - low + 1 }, (_, at) => {
      const shown = line(low + at)?.shown;
      return shown?.as === "words" ? shown.words : `(${shown?.as})`;
    });
  }

  get stand(): string {
    return this.chat.view.stand;
  }

  /** What it asked since the last look, and forgets it. */
  asked(): readonly string[] {
    return this.#server.asked.splice(0);
  }
}
