// Which of the person's devices read the key of a coding session in a notice (client protocol, change `notice_session`). A notice is sealed once and sent
// as the same envelope to every device of the person's, and a device that does not know a member of it cannot open the notice at all (it draws the fixed
// words and a tap opens the chat). So the key is sealed in only when every device the newest head lists is known to read it: each device says so by the
// connection its session intent comes on (the hello's capabilities), and a device not heard from since it could say so counts as one that does not.
/** The most devices kept: a person's devices are few, and a list that grew past this holds ids the head no longer lists. */
const MAX_DEVICES = 64;

export class SessionNoticeDevices {
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #key: string;

  constructor(kv: Pick<SyncKvStorage, "get" | "put">, key: string) {
    this.#kv = kv;
    this.#key = key;
  }

  /** A device's connection said, or did not say, `notice_session`: kept as the device's latest word. */
  saw(device: string, reads: boolean): void {
    const kept = this.#read();
    if (kept.has(device) === reads) {
      return;
    }
    if (reads) {
      kept.add(device);
    } else {
      kept.delete(device);
    }
    this.#kv.put(this.#key, [...kept].slice(-MAX_DEVICES));
  }

  /** Whether every one of `listed` (the devices the newest head lists) reads it; false with none listed. */
  allRead(listed: readonly string[]): boolean {
    const kept = this.#read();
    return listed.length > 0 && listed.every((device) => kept.has(device));
  }

  #read(): Set<string> {
    const kept: unknown = this.#kv.get(this.#key);
    return new Set(Array.isArray(kept) ? kept.filter((device): device is string => typeof device === "string") : []);
  }
}
