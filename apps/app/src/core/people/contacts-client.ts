// The person's Sylo's three lists as a device reads and changes them (client protocol, rules 1112 and 1113, capability `contacts`; the
// people spec, rule 45): the blocked, muted and contacts lists, which the Sylo keeps in the clear. A read goes page by page through
// `contacts_get`, one read at a time, since a `contacts_page` names its list and not the ask it answers; a change is a `contacts_set` under
// a request id of its own, answered by the `contacts_result` with that id. Nothing here holds a word of anyone's: account ids and pins.
// The chat (core/chat/store.ts) carries the frames; on a connection that doesn't speak `contacts`, nothing is sent and every ask ends
// `not_spoken`, and when the connection goes, whatever waits ends `closed`, so a caller always hears back.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ContactsFrame, ContactsGetFrame, ContactsPageFrame, ContactsResultFrame } from "@sylo/protocol/client/frames";
import { randomBytes } from "../platform/random.ts";

/** One of the three lists (the people spec, rule 45). */
export type ContactList = ContactsGetFrame["list"];

/** What the chat hears of the lists: the sizes and what waits (rule 1112), a page of a list, and the answer to a change (rule 1113). */
export type ContactsEvent =
  | { readonly kind: "contacts"; readonly contacts: ContactsFrame }
  | { readonly kind: "contacts_page"; readonly page: ContactsPageFrame }
  | { readonly kind: "contacts_result"; readonly result: ContactsResultFrame };

/** A change to a list (rule 1113): `pin` with an add to `contacts`, `forget` with a remove from it (the records from and to the account go too), and with nothing else. */
export interface ContactsChange {
  readonly requestId: string;
  readonly list: ContactList;
  readonly op: "add" | "remove";
  readonly account: string;
  readonly pin?: string;
  readonly forget?: true;
}

/** What the client needs of the chat: the `ChatStore` has all of it. */
export interface ContactsChat {
  /** Whether the connection is open and speaks `contacts`. */
  readonly takesContacts: boolean;
  /** The latest `contacts` frame this connection brought; none before the sync brought it. */
  readonly contactsHeard: ContactsFrame | undefined;
  onContacts(listener: (event: ContactsEvent) => void): () => void;
  /** False when the connection does not speak `contacts`: nothing was sent. */
  contactsGet(list: ContactList, limit: number, after?: string): boolean;
  /** False when the connection does not speak `contacts`: nothing was sent. */
  contactsSet(change: ContactsChange): boolean;
  /** Told whenever the chat changes, the connection's among it. */
  subscribe(listener: () => void): () => void;
}

/** An entry of a list as a page gives it: the account, and for `contacts` its state and pin (b64u). */
export interface ListEntry {
  readonly account: string;
  readonly state?: "ok" | "moved" | "changed" | "ahead";
  readonly pin?: string;
}

/** Why an ask got no answer: the connection doesn't speak `contacts`, it went, or no answer came in time. */
export type Unanswered = "not_spoken" | "closed" | "no_answer";

export type ListRead = { readonly ok: true; readonly entries: readonly ListEntry[] } | { readonly ok: false; readonly code: Unanswered | "unexpected" };

/** The answer to a change: `ok`, or the server's code with the crypto core's `detail` for a pin, or no answer. */
export type SetResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "own_account" | "list_full" | "invalid_pin"; readonly detail?: string }
  | { readonly ok: false; readonly code: Unanswered };

/** The most entries one `contacts_get` asks for (rule 1112). */
export const CONTACTS_PAGE = 200;
/** No list holds more than 5000 entries (the people spec, rule 45): more pages than that is no list. */
const MAX_PAGES = Math.ceil(5000 / CONTACTS_PAGE) + 1;
/** How long an ask waits for its answer before it ends `no_answer`. */
export const ANSWER_WAIT_MS = 15_000;

type Later = (ms: number, run: () => void) => () => void;

const defaultLater: Later = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** The pins the Sylo holds of the person's contacts, by account; undefined where its list can't be read now. */
export async function heldPins(client: Pick<ContactsClient, "list"> | undefined): Promise<ReadonlyMap<string, Uint8Array> | undefined> {
  const read = await client?.list("contacts");
  if (read?.ok !== true) {
    return undefined;
  }
  const pins = read.entries.map(({ account, pin }) => [account, pin === undefined ? undefined : decodeBase64url(pin)] as const);
  return new Map(pins.flatMap(([account, pin]) => (pin === undefined ? [] : [[account, pin] as const])));
}

export function newRequestId(): string {
  return encodeBase64url(randomBytes(16));
}

interface Waiting<T> {
  readonly settle: (value: T) => void;
  readonly stop: () => void;
}

export class ContactsClient {
  readonly #chat: ContactsChat;
  readonly #later: Later;
  readonly #stops: (() => void)[] = [];
  /** The changes waiting for their `contacts_result`, by request id. */
  readonly #sets = new Map<string, Waiting<SetResult>>();
  /** The page waited for now, of the one read in flight. */
  #page: (Waiting<ContactsPageFrame | Unanswered> & { readonly list: ContactList }) | undefined;
  /** Reads go one after another: a page names its list and not its ask. */
  #reads: Promise<unknown> = Promise.resolve();
  #speaks: boolean;
  #disposed: boolean = false;

  constructor(chat: ContactsChat, options: { readonly later?: Later } = {}) {
    this.#chat = chat;
    this.#later = options.later ?? defaultLater;
    this.#speaks = chat.takesContacts;
    this.#stops.push(
      chat.onContacts((event) => this.#heard(event)),
      chat.subscribe(() => {
        const speaks = this.#chat.takesContacts;
        if (this.#speaks && !speaks) {
          // the connection went: nothing asked on it is answered now
          this.#endAll("closed");
        }
        this.#speaks = speaks;
      }),
    );
  }

  dispose(): void {
    this.#disposed = true;
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
    this.#endAll("closed");
  }

  /** Every entry of `list`, page by page (rule 1112), in increasing order of the account ids' bytes. */
  list(list: ContactList): Promise<ListRead> {
    const read = this.#reads.then(() => this.#readAll(list));
    this.#reads = read.catch(() => undefined);
    return read;
  }

  /** Adds `account` to `list` or takes it out (rule 1113), and waits for the answer. A retry is safe: an add of an entry held, or a remove of one not held, is `ok`. */
  set(change: Omit<ContactsChange, "requestId">): Promise<SetResult> {
    if (this.#disposed || !this.#chat.takesContacts) {
      return Promise.resolve({ ok: false, code: "not_spoken" });
    }
    const requestId = newRequestId();
    return new Promise<SetResult>((resolve) => {
      const stop = this.#later(ANSWER_WAIT_MS, () => {
        this.#sets.delete(requestId);
        resolve({ ok: false, code: "no_answer" });
      });
      this.#sets.set(requestId, { settle: resolve, stop });
      if (!this.#chat.contactsSet({ requestId, ...change })) {
        stop();
        this.#sets.delete(requestId);
        resolve({ ok: false, code: "not_spoken" });
      }
    });
  }

  async #readAll(list: ContactList): Promise<ListRead> {
    const entries: ListEntry[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const got = await this.#readPage(list, after);
      if (typeof got === "string") {
        return { ok: false, code: got };
      }
      entries.push(...got.entries);
      const last = got.entries.at(-1)?.account;
      if (!got.more) {
        return { ok: true, entries };
      }
      if (last === undefined || last === after) {
        // more to come and nothing past where it was: an answer that would never end
        return { ok: false, code: "unexpected" };
      }
      after = last;
    }
    return { ok: false, code: "unexpected" };
  }

  #readPage(list: ContactList, after: string | undefined): Promise<ContactsPageFrame | Unanswered> {
    if (this.#disposed || !this.#chat.takesContacts) {
      return Promise.resolve("not_spoken");
    }
    return new Promise((resolve) => {
      const stop = this.#later(ANSWER_WAIT_MS, () => {
        this.#page = undefined;
        resolve("no_answer");
      });
      this.#page = { list, settle: resolve, stop };
      if (!this.#chat.contactsGet(list, CONTACTS_PAGE, after)) {
        stop();
        this.#page = undefined;
        resolve("not_spoken");
      }
    });
  }

  #heard(event: ContactsEvent): void {
    if (event.kind === "contacts_page") {
      const waiting = this.#page;
      if (waiting !== undefined && waiting.list === event.page.list) {
        this.#page = undefined;
        waiting.stop();
        waiting.settle(event.page);
      }
      return;
    }
    if (event.kind === "contacts_result") {
      const waiting = this.#sets.get(event.result.requestId);
      if (waiting === undefined) {
        return;
      }
      this.#sets.delete(event.result.requestId);
      waiting.stop();
      const { result } = event;
      if (result.ok === true) {
        waiting.settle({ ok: true });
      } else if (result.code !== undefined) {
        waiting.settle({ ok: false, code: result.code, ...(result.detail === undefined ? {} : { detail: result.detail }) });
      }
    }
  }

  #endAll(code: Unanswered): void {
    const page = this.#page;
    this.#page = undefined;
    page?.stop();
    page?.settle(code);
    for (const [id, waiting] of [...this.#sets]) {
      this.#sets.delete(id);
      waiting.stop();
      waiting.settle({ ok: false, code });
    }
  }
}
