// The `hands` grants this device made and verified itself: the computer the person named and the session key of the extension on it. A sealed
// view takes the extension's key from here and from nowhere else (sealed-device.ts), so the cloud, which says only which run is on a computer,
// can name no key. Kept on this device in its own store, a record of what the person's own approval signed, never what a server says.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { HandsComputer } from "./sealed-device.ts";

/** How many grants are kept: a person has a few computers, and a grant lives until they end it. */
const KEPT = 8;
const P256_PUBLIC_BYTES = 65;

interface Stored {
  /** The grant's id, base64url, so a renewed or ended grant replaces or leaves the list by it. */
  readonly id: string;
  readonly label: string;
  /** The extension's session key, base64url of its 65 bytes. */
  readonly browser: string;
  readonly exp: number;
  /** The device that signed the grant, base64url of its id; absent in a record kept before it was noted, which an older device signed. */
  readonly by?: string;
}

export class HandsRegistry {
  readonly #store: DeviceStore;
  readonly #key: string;
  readonly #now: () => number;
  #grants: Stored[] = [];
  #loaded: Promise<void> | undefined;

  constructor(store: DeviceStore, key: string, now: () => number) {
    this.#store = store;
    this.#key = key;
    this.#now = now;
  }

  /** Reads what the device kept, once. A record that does not parse is a record there is none of. */
  load(): Promise<void> {
    this.#loaded ??= this.#store
      .get(this.#key)
      .then((text) => {
        this.#grants = text === undefined ? [] : parse(text);
      })
      .catch(() => {
        this.#grants = [];
      });
    return this.#loaded;
  }

  /** A grant this device made: kept in place of one for the same extension key, and the expired ones leave. */
  async record(grant: {
    readonly id: Uint8Array;
    readonly label: string;
    readonly browser: Uint8Array;
    readonly exp: number;
    readonly by?: Uint8Array;
  }): Promise<void> {
    await this.load();
    const browser = encodeBase64url(grant.browser);
    this.#grants = [
      ...this.#active().filter((each) => each.browser !== browser),
      { id: encodeBase64url(grant.id), label: grant.label, browser, exp: grant.exp, ...(grant.by === undefined ? {} : { by: encodeBase64url(grant.by) }) },
    ].slice(-KEPT);
    await this.#store.set(this.#key, JSON.stringify(this.#grants));
  }

  /** A grant ended (the computer was removed): it is no longer one a view is opened to. */
  async remove(id: Uint8Array | string): Promise<void> {
    await this.load();
    const gone = typeof id === "string" ? id : encodeBase64url(id);
    if (!this.#grants.some((each) => each.id === gone)) {
      return;
    }
    this.#grants = this.#active().filter((each) => each.id !== gone);
    await this.#store.set(this.#key, JSON.stringify(this.#grants));
  }

  /**
   * The computer a host id names: the grant of that id, if it is unexpired. The cloud names the host a run is on by the id of the grant its
   * Chrome was paired under, so a host id this device did not make a grant for is a computer it does not know.
   */
  computerFor(host: string): HandsComputer | undefined {
    const grant = this.#active().find((each) => each.id === host);
    const browser = grant === undefined ? undefined : decodeBase64url(grant.browser);
    return grant === undefined || browser === undefined ? undefined : { label: grant.label, browser };
  }

  /**
   * How many unexpired grants a device other than `now` signed: those that name another signer and those kept before the signer was noted,
   * which an earlier device signed. A grant ends with its signer's removal (crypto objects spec, rule 200), so this is what a removal of the
   * earlier device would end.
   */
  async liveBefore(now: Uint8Array): Promise<number> {
    await this.load();
    const current = encodeBase64url(now);
    return this.#active().filter((each) => each.by !== current).length;
  }

  #active(): Stored[] {
    return this.#grants.filter((each) => each.exp > this.#now());
  }
}

function parse(text: string): Stored[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter(isStored) : [];
  } catch {
    return [];
  }
}

function isStored(value: unknown): value is Stored {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const { id, label, browser, exp, by } = value as Record<string, unknown>;
  return (
    (by === undefined || typeof by === "string") &&
    typeof id === "string" &&
    typeof label === "string" &&
    typeof exp === "number" &&
    typeof browser === "string" &&
    decodeBase64url(browser)?.length === P256_PUBLIC_BYTES
  );
}
