// The zone each of the person's devices reported when they last acted from it, by device id, so a device moves the zone they said only when its own zone
// changes: a laptop left on UTC acting for the first time beside a phone in Vancouver is no travel, and the phone landing in Tokyo is. Where a device is, is a
// fact about the person, so the copy kept in the object's storage (it outlives the connection and a wake, as travel usually comes with a reconnect) is sealed
// with their other words (`core`, kind `zone`); the clear text is held in memory alone and goes with the keys.
import type { RecordContext } from "./sealed-store.ts";
import { isKnownZone } from "./sticker-wire.ts";
import type { ZoneHost } from "./zone-keeper.ts";

/** Where the sealed map sits in the object's storage. */
export const DEVICE_ZONES_KEY = "zone.devices";

/** The devices kept, the most recently reported: one past them is read as new at its next report, which records it and moves nothing. */
export const DEVICE_ZONES_KEPT = 16;

const DEVICES_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "zone", id: "devices", version: 1 });

/** What one report says of its device: the first it made, the zone it reported before, or another zone than that (the device moved). */
export type DeviceReport = "first" | "same" | "moved";

export class DeviceZones {
  readonly #host: ZoneHost;
  /** Each device's last zone, the most recently reported last. */
  #zones = new Map<string, string>();
  /** Whether the sealed map was read into `#zones`; until a key opens it, reports are held here and compared with it then (`load`). */
  #loaded: boolean = false;
  /** The first zone each device reported before the sealed map was read. */
  readonly #early = new Map<string, string>();
  /** Devices taken away before the sealed map was read, left out of it when it is. */
  readonly #dropped = new Set<string>();
  /** The zone of a device whose report before the sealed map was read differed from the one the map kept for it, until `takeMove`. */
  #move: string | undefined;

  constructor(host: ZoneHost) {
    this.#host = host;
  }

  /** The person acted from `device`, which reports `zone`: recorded, and what it says of that device alone. */
  report(device: string, zone: string): DeviceReport {
    this.load();
    const before = this.#zones.get(device);
    if (!this.#loaded && before === undefined) {
      this.#early.set(device, zone);
    }
    this.#zones.delete(device);
    this.#zones.set(device, zone);
    this.#trim();
    if (before !== zone) {
      this.#write();
    }
    if (before === undefined) {
      return "first";
    }
    return before === zone ? "same" : "moved";
  }

  /** Reads the sealed map in once a key opens it, the reports made before it on top; a device whose zone then differs from the one kept moved (`takeMove`). */
  load(): void {
    const keys = this.#host.keys();
    if (this.#loaded || keys === undefined || !keys.unlocked) {
      return;
    }
    const kept = new Map(this.#opened(keys));
    for (const [device, zone] of this.#early) {
      const was = kept.get(device);
      if (was !== undefined && was !== zone) {
        this.#move = this.#zones.get(device) ?? zone;
      }
    }
    for (const device of this.#dropped) {
      kept.delete(device);
    }
    for (const [device, zone] of this.#zones) {
      kept.delete(device);
      kept.set(device, zone);
    }
    const changed = this.#zones.size > 0 || this.#dropped.size > 0;
    this.#zones = kept;
    this.#loaded = true;
    this.#early.clear();
    this.#dropped.clear();
    this.#trim();
    if (changed) {
      this.#write();
    }
  }

  /** The zone a device moved to while the sealed map was unread, once: none when no device's own zone changed. */
  takeMove(): string | undefined {
    const move = this.#move;
    this.#move = undefined;
    return move;
  }

  /** The person removed `devices`: what was kept of them goes. */
  drop(devices: readonly string[]): void {
    let changed = false;
    for (const device of devices) {
      changed = this.#zones.delete(device) || changed;
      this.#early.delete(device);
      if (!this.#loaded) {
        this.#dropped.add(device);
      }
    }
    if (changed) {
      this.#write();
    }
  }

  /** The keys went: the clear text goes with them, and the sealed map is read again when keys come. */
  forget(): void {
    this.#zones.clear();
    this.#early.clear();
    this.#loaded = false;
    this.#move = undefined;
  }

  /** What the sealed map holds: none when there is none, or no key here opens it, and every device's next report is then its first. */
  #opened(keys: NonNullable<ReturnType<ZoneHost["keys"]>>): [string, string][] {
    const sealed = this.#host.kv.get(DEVICE_ZONES_KEY);
    if (!(sealed instanceof ArrayBuffer || ArrayBuffer.isView(sealed))) {
      return [];
    }
    try {
      const bytes = sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : new Uint8Array(sealed.buffer, sealed.byteOffset, sealed.byteLength);
      return parsed(new TextDecoder().decode(keys.open(DEVICES_CONTEXT, bytes)));
    } catch {
      return [];
    }
  }

  #trim(): void {
    for (const device of this.#zones.keys()) {
      if (this.#zones.size <= DEVICE_ZONES_KEPT) {
        return;
      }
      this.#zones.delete(device);
    }
  }

  #write(): void {
    const keys = this.#host.keys();
    if (!this.#loaded || keys === undefined || !keys.unlocked) {
      return;
    }
    this.#host.kv.put(DEVICE_ZONES_KEY, keys.seal(DEVICES_CONTEXT, new TextEncoder().encode(JSON.stringify([...this.#zones]))));
  }
}

function parsed(text: string): [string, string][] {
  const json: unknown = JSON.parse(text);
  if (!Array.isArray(json)) {
    return [];
  }
  return json.flatMap((entry: unknown) =>
    Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" && isKnownZone(entry[1])
      ? [[entry[0], entry[1]] as [string, string]]
      : [],
  );
}
