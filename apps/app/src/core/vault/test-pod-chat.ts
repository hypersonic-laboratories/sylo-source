// A stand-in for the part of a Sylo the pod copies talk to, for the tests of the copies (./pod-copy.ts): what it keeps, what it answers and what it was sent.
import type { PodLoginCopyFrame, PodLoginPutFrame, PodLoginsFrame } from "@sylo/protocol/client/frames";
import type { PodChat } from "./pod-copy.ts";

export type Frame =
  | { readonly op: "put"; readonly put: Omit<PodLoginPutFrame, "type"> }
  | { readonly op: "drop"; readonly item: string }
  | { readonly op: "get"; readonly item: string };

/** The part of a Sylo the copies talk to: what it keeps, what it answers, and what it was sent. */
export class FakeChat implements PodChat {
  takesVaultPod: boolean = true;
  takesPodMade: boolean = true;
  podLoginsHeard: PodLoginsFrame | undefined = { type: "pod_logins", on: true, logins: [] };
  readonly frames: Frame[] = [];
  readonly leases: boolean[] = [];
  /** The Vault's way to list an epoch of `logins` the copies gave the chat (`setLoginsEpoch`), for a confirmed make. */
  loginsEpoch: (() => Promise<boolean>) | undefined;
  readonly kept = new Map<string, { version: number; epoch: number; made?: true }>();
  /** The sealed copy of each made login, as `pod_login_copy` gives it; a get of an item with none is answered `not_made`. */
  readonly madeCopies = new Map<string, { version: number; sealed: string }>();
  /** Says the Sylo makes logins on a sign-up (`makes`) in each list. */
  makes: boolean = false;
  /** `silent` makes the Sylo ignore a get (the frame was lost). */
  silent: boolean = false;
  /** `lose` makes the Sylo ignore a drop (the frame was lost); `off` says it keeps no copies. */
  lose: boolean = false;
  off: boolean = false;
  /** `full` makes the Sylo refuse a put of an item it keeps none of, `too_many`. */
  full: boolean = false;
  readonly #heard = new Set<(frame: PodLoginsFrame) => void>();
  readonly #copied = new Set<(frame: PodLoginCopyFrame) => void>();
  readonly #changed = new Set<() => void>();

  setLoginsEpoch(make: (() => Promise<boolean>) | undefined): void {
    this.loginsEpoch = make;
  }
  subscribe = (listener: () => void) => {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  };
  onPodLogins = (listener: (frame: PodLoginsFrame) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  onPodLoginCopy = (listener: (frame: PodLoginCopyFrame) => void) => {
    this.#copied.add(listener);
    return () => this.#copied.delete(listener);
  };
  /** A login your Sylo made: kept as `made` until a put of the same item replaces it. */
  make(item: string, copy: { version: number; sealed: string; epoch?: number }): void {
    this.kept.set(item, { version: copy.version, epoch: copy.epoch ?? 1, made: true });
    this.madeCopies.set(item, { version: copy.version, sealed: copy.sealed });
  }
  podLoginGet(item: string): boolean {
    if (!this.takesPodMade) {
      return false;
    }
    this.frames.push({ op: "get", item });
    queueMicrotask(() => {
      const copy = this.madeCopies.get(item);
      if (this.silent) {
        return;
      }
      if (copy === undefined || this.kept.get(item)?.made !== true) {
        this.tell({ item, code: "not_made" });
        return;
      }
      for (const listener of [...this.#copied]) {
        listener({ type: "pod_login_copy", item, version: copy.version, sealed: copy.sealed });
      }
    });
    return true;
  }
  holdLoginsLease(on: boolean): void {
    this.leases.push(on);
  }
  podLoginPut(put: Omit<PodLoginPutFrame, "type">): boolean {
    if (!this.takesVaultPod) {
      return false;
    }
    this.frames.push({ op: "put", put });
    queueMicrotask(() => {
      const have = this.kept.get(put.item);
      if (this.off) {
        this.tell({ item: put.item, code: "pod_off" });
      } else if (this.full && have === undefined) {
        this.tell({ item: put.item, code: "too_many" });
      } else if (have !== undefined && have.version > put.version) {
        this.tell({ item: put.item, code: "stale_item" });
      } else {
        // a put of the same item replaces a made copy and clears `made` (rule 1165)
        this.kept.set(put.item, { version: put.version, epoch: put.epoch });
        this.madeCopies.delete(put.item);
        this.tell();
      }
    });
    return true;
  }
  podLoginDrop(item: string): boolean {
    if (!this.takesVaultPod) {
      return false;
    }
    this.frames.push({ op: "drop", item });
    queueMicrotask(() => {
      if (!this.lose) {
        this.kept.delete(item);
      }
      this.tell();
    });
    return true;
  }
  /** The list as the Sylo sends it: on its sync and as the answer to each put and drop. */
  tell(refused?: { item: string; code: "stale_item" | "pod_off" | "too_many" | "not_made" }): void {
    const logins = this.off ? [] : [...this.kept].map(([item, have]) => ({ item, ...have }));
    const frame: PodLoginsFrame = {
      type: "pod_logins",
      on: !this.off,
      ...(this.makes && !this.off ? { makes: true as const } : {}),
      logins,
      ...(refused === undefined ? {} : { refused }),
    };
    this.podLoginsHeard = frame;
    for (const listener of [...this.#heard]) {
      listener(frame);
    }
  }
  connectionChanged(): void {
    for (const listener of [...this.#changed]) {
      listener();
    }
  }
}

export const flush = async () => {
  for (let turn = 0; turn < 12; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
