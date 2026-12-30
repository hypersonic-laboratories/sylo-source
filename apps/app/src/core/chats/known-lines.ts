// The lines of statements this device bears out itself (the chats spec, rule 21): its own account's, by its own chain, and each contact's, by the pins it
// keeps. A chat's log is held against these and against nothing a server says. The statements themselves are public and come from the backend; each names the
// one before it, so the place that was borne out fixes them, whoever serves them.
import type { KnownLine } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PinnedLine } from "../people/pin-history.ts";
import { sameBytes } from "./bytes.ts";
import type { ChatLines, ChatPair, ChatsCore } from "./chat-log.ts";
import type { KeptChats } from "./kept-chats.ts";

/** The part of this device that knows its account's own line. */
export interface OwnChain {
  account(): Uint8Array;
  /** How many lock-outs its own chain has now. */
  rotations(): number;
  /**
   * How far a line of its account's, from its first statement, is borne out by its own chain as that stands now or stood after one of its heads: the newest
   * statement up to which it passes, with the ones that lead there. Nothing for a line that never was the account's.
   */
  bornOut(statements: readonly Uint8Array[]): KnownLine | undefined;
}

export interface KnownLinesInput {
  readonly core: Pick<ChatsCore, "decodeObject">;
  readonly chain: OwnChain;
  readonly kept: Pick<KeptChats, "ownLine" | "keepOwnLine">;
  /** An account's line as the backend serves it, whole, or undefined with no answer. */
  readonly read: (account: Uint8Array) => Promise<readonly Uint8Array[] | undefined>;
  /** Where this device's pins of a contact have stood, oldest line first. */
  readonly pins: (account: Uint8Array) => Promise<readonly PinnedLine[]>;
}

/** What the backend's record says of the line a contact is pinned on: it is that one; they began `another`; or there was no answer, or no pin. */
export type RecordSays = "same" | "another" | undefined;

export class KnownLines {
  readonly #input: KnownLinesInput;
  /** The account's own line as last served, and what the chain bore out of it when it was looked at. */
  #own: readonly Uint8Array[];
  #isOwnRead: boolean = false;
  /** Each other person's line as last served, by account. */
  readonly #served = new Map<string, readonly Uint8Array[]>();

  constructor(input: KnownLinesInput) {
    this.#input = input;
    this.#own = input.kept.ownLine();
  }

  /** The account's own line as it was last served and borne out, whole from its first statement: what this device's entries carry of it. */
  get ownLine(): readonly Uint8Array[] {
    return this.#own;
  }

  /**
   * The other person's line as the backend serves it, whole, where it leads to this account's newest pin of them: the same first statement, and the pin's own
   * statement at the pin's number. What comes after the pin is the backend's word, which the chat's object holds against what their own object told it (the
   * chats spec, rule 13). Undefined with no answer, no pin, or a line that isn't the pinned one.
   */
  async otherLine({ other }: ChatPair): Promise<readonly Uint8Array[] | undefined> {
    const [line, pin] = [await this.#input.read(other), (await this.#input.pins(other)).at(-1)];
    const idOf = (statement: Uint8Array | undefined): Uint8Array | undefined => {
      const read = statement === undefined ? undefined : this.#input.core.decodeObject("peer-line", statement);
      return read?.ok === true ? read.id : undefined;
    };
    if (line === undefined || pin === undefined || pin.statement === null) {
      return;
    }
    const [first, at] = [idOf(line[0]), idOf(line[pin.statement.n])];
    return first !== undefined && at !== undefined && sameBytes(first, pin.id) && sameBytes(at, pin.statement.id) ? line : undefined;
  }

  /** This account's newest pin of the other person as it stands now, read afresh: the pin keeper may have followed them since the log was held. */
  async newestPin({ other }: ChatPair): Promise<PinnedLine | undefined> {
    return (await this.#input.pins(other)).at(-1);
  }

  /** Whether the account's own line was read since the app started. */
  get isOwnRead(): boolean {
    return this.#isOwnRead;
  }

  /** The lines known of the two now, `logged` being those of its own account's that the chat's log has. None while this device never read its account's own. */
  async of({ other }: ChatPair, logged: readonly (readonly Uint8Array[])[]): Promise<ChatLines | undefined> {
    if (!this.#isOwnRead && this.#own.length === 0) {
      await this.readOwn();
    }
    const { chain } = this.#input;
    const now = chain.bornOut(this.#own);
    if (now === undefined) {
      return;
    }
    const before = logged.map((line) => chain.bornOut(line)).filter((line) => line !== undefined && !sameBytes(line.id, now.id)) as KnownLine[];
    const pins = await this.#input.pins(other);
    return { own: [...before, now], rotations: chain.rotations(), pins: pins.map((pin) => this.#walked(pin)) };
  }

  /** Reads the account's own line. One the chain doesn't bear out further than the one held changes nothing. */
  async readOwn(): Promise<void> {
    const { chain, kept, read } = this.#input;
    const line = await read(chain.account());
    if (line === undefined) {
      return;
    }
    this.#isOwnRead = true;
    const [now, was] = [chain.bornOut(line), chain.bornOut(this.#own)];
    const isFurther = was === undefined || (now !== undefined && (!sameBytes(now.id, was.id) || place(now) > place(was)));
    if (now !== undefined && isFurther) {
      this.#own = line;
      void kept.keepOwnLine(line);
    }
  }

  /** Reads the other person's line, for the statements that lead to a pin, and to hear whether they began another one since. */
  async readOther({ other }: ChatPair): Promise<RecordSays> {
    const line = await this.#input.read(other);
    const pin = (await this.#input.pins(other)).at(-1);
    const first = line?.[0] === undefined ? undefined : this.#input.core.decodeObject("peer-line", line[0]);
    if (line === undefined || first?.ok !== true) {
      return;
    }
    this.#served.set(encodeBase64url(other), line);
    if (pin === undefined) {
      return;
    }
    return sameBytes(first.id, pin.id) ? "same" : "another";
  }

  /** A pin with the statements that lead to it, where the pin's own note lacks them and the served line has them. */
  #walked(pin: KnownLine): KnownLine {
    const line = pin.line === undefined ? this.#served.get(encodeBase64url(pin.account)) : undefined;
    const first = line?.[0] === undefined ? undefined : this.#input.core.decodeObject("peer-line", line[0]);
    if (line === undefined || pin.statement === null || first?.ok !== true || !sameBytes(first.id, pin.id) || line.length <= pin.statement.n) {
      return pin;
    }
    return { ...pin, line: line.slice(0, pin.statement.n + 1) };
  }
}

const place = ({ statement }: KnownLine): number => statement?.n ?? -1;

/** Of a chat's entries, the lines of the account's own that begin in them, each from its first statement on. */
export function ownLinesIn(core: Pick<ChatsCore, "decodeObject">, { me }: ChatPair, entries: readonly Uint8Array[]): readonly (readonly Uint8Array[])[] {
  const lines: Uint8Array[][] = [];
  for (const entry of entries) {
    const read = core.decodeObject("chat-card", entry);
    if (!(read.ok && read.object.of instanceof Uint8Array && sameBytes(read.object.of, me))) {
      continue;
    }
    for (const statement of read.object.line as readonly Uint8Array[]) {
      const said = core.decodeObject("peer-line", statement);
      if (said.ok && said.object.n === 0) {
        lines.push([]);
      }
      lines.at(-1)?.push(statement);
    }
  }
  return lines;
}
