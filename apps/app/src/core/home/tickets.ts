// The newest home ticket this device took for its account (crypto objects spec, rule 269): its `at` and id, kept in the device's store and
// moved only forward, so a relay can't hand the device back an older ticket, and with it an older activation whose secrets an earlier
// compromise of the computer's runtime might have kept. Content-free: a time and an id, never the ticket.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { LastTicket } from "./device.ts";

const PREFIX = "sylo.home.ticket.";

/** The newest ticket taken for each account, read once and kept in memory beside the store. */
export class TicketShelf {
  readonly #store: DeviceStore | undefined;
  readonly #held = new Map<string, LastTicket>();
  readonly #loaded = new Map<string, Promise<LastTicket | undefined>>();

  /** Without a store, it keeps the newest ticket for this run of the app alone. */
  constructor(store?: DeviceStore) {
    this.#store = store;
  }

  /** The newest ticket taken for `account` (base64url), read from the store on first use. */
  load(account: string): Promise<LastTicket | undefined> {
    const held = this.#held.get(account);
    if (held !== undefined) {
      return Promise.resolve(held);
    }
    let loading = this.#loaded.get(account);
    if (loading === undefined) {
      loading = this.#read(account);
      this.#loaded.set(account, loading);
    }
    return loading;
  }

  /** What `load` gave, or a later `take`, without waiting. */
  held(account: string): LastTicket | undefined {
    return this.#held.get(account);
  }

  /** Takes a verified ticket as the newest, unless one taken already is newer: the pin only moves forward. */
  take(account: string, ticket: LastTicket): void {
    const held = this.#held.get(account);
    if (held !== undefined && held.at > ticket.at) {
      return;
    }
    const last = { at: ticket.at, id: ticket.id.slice() };
    this.#held.set(account, last);
    void this.#store?.set(`${PREFIX}${account}`, JSON.stringify({ at: last.at, id: encodeBase64url(last.id) })).catch(() => undefined);
  }

  async #read(account: string): Promise<LastTicket | undefined> {
    const text = await this.#store?.get(`${PREFIX}${account}`).catch(() => undefined);
    const kept = text === undefined ? undefined : lastOf(text);
    const held = this.#held.get(account);
    // a ticket taken while the store was read is newer than what the store held
    if (kept !== undefined && (held === undefined || held.at < kept.at)) {
      this.#held.set(account, kept);
    }
    return this.#held.get(account);
  }
}

function lastOf(text: string): LastTicket | undefined {
  try {
    const value: unknown = JSON.parse(text);
    const at = typeof value === "object" && value !== null ? Reflect.get(value, "at") : undefined;
    const id = typeof value === "object" && value !== null ? Reflect.get(value, "id") : undefined;
    const bytes = typeof id === "string" ? decodeBase64url(id) : undefined;
    return Number.isSafeInteger(at) && typeof at === "number" && at >= 0 && bytes?.length === 32 ? { at, id: bytes } : undefined;
  } catch {
    return undefined;
  }
}
