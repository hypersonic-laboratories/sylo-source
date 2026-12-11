// The time zone the person said they live in (`sylo time set`), kept so their routines, reminders and clock follow it however their devices' clocks are set. A
// device moves the person's zone only once its own zone changes (`DeviceZones`): a phone that lands in Tokyo is travel, an emulator or a laptop that always says
// London or UTC is not. The zone is a fact about the person, so it is sealed with their other words (`core`, kind `zone`) in a value of the object's storage that
// survives hibernation and is opened only under a key; the clear text is held in memory alone.
import type { RecordContext } from "./sealed-store.ts";
import { isKnownZone } from "./sticker-wire.ts";

/** Where the sealed zone sits in the object's storage. */
export const STATED_ZONE_KEY = "zone.stated";

const ZONE_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "zone", id: "stated", version: 1 });

/** The zone the person said. */
export interface StatedZone {
  readonly zone: string;
}

/** What the keeper reads of the object's storage and keys. */
export interface ZoneHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void };
  /** The keys, or nothing while the object holds none (a Sylo without a sealed store). */
  keys():
    | { readonly unlocked: boolean; seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array; open(ctx: RecordContext, sealed: Uint8Array): Uint8Array }
    | undefined;
}

export class ZoneKeeper {
  readonly #host: ZoneHost;
  /** What the sealed value holds, as last sealed or opened; forgotten with the keys. */
  #held: StatedZone | undefined;

  constructor(host: ZoneHost) {
    this.#host = host;
  }

  /** The person says the zone they live in: sealed at once. False where no key opens the value or the zone is no IANA name. */
  state(zone: string): boolean {
    if (!isKnownZone(zone)) {
      return false;
    }
    return this.#write({ zone });
  }

  /** A device reports a zone of its own: the person moved, and their devices are the truth again until they say a zone. */
  clear(): void {
    const keys = this.#host.keys();
    if (keys === undefined || !keys.unlocked) {
      return;
    }
    this.#host.kv.delete(STATED_ZONE_KEY);
    this.#held = undefined;
  }

  /** The zone the person said, while a key opens it (or it was said this wake); none when they said none. */
  read(): StatedZone | undefined {
    const keys = this.#host.keys();
    const sealed = this.#host.kv.get(STATED_ZONE_KEY);
    if (keys === undefined || !keys.unlocked) {
      return this.#held;
    }
    if (!(sealed instanceof ArrayBuffer || ArrayBuffer.isView(sealed))) {
      this.#held = undefined;
      return undefined;
    }
    try {
      const bytes = sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : new Uint8Array(sealed.buffer, sealed.byteOffset, sealed.byteLength);
      this.#held = parsed(new TextDecoder().decode(keys.open(ZONE_CONTEXT, bytes)));
    } catch {
      // A value no key here opens is read as none, as the place's and the language's are.
    }
    return this.#held;
  }

  /** The keys went: the clear text goes with them; the sealed value stays. */
  forget(): void {
    this.#held = undefined;
  }

  #write(held: StatedZone): boolean {
    const keys = this.#host.keys();
    if (keys === undefined || !keys.unlocked) {
      return false;
    }
    this.#host.kv.put(STATED_ZONE_KEY, keys.seal(ZONE_CONTEXT, new TextEncoder().encode(JSON.stringify(held))));
    this.#held = held;
    return true;
  }
}

function parsed(text: string): StatedZone | undefined {
  try {
    const json: unknown = JSON.parse(text);
    if (typeof json !== "object" || json === null) {
      return undefined;
    }
    // A value sealed before devices were told apart also names the zone one device reported then, which nothing reads now.
    const zone: unknown = Reflect.get(json, "zone");
    return typeof zone === "string" && isKnownZone(zone) ? { zone } : undefined;
  } catch {
    return undefined;
  }
}
