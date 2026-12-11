import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";

const FILE = "chat-state.json";

/**
 * Where the person left off, per address and user: the highest seq this machine has shown, sent as `afterSeq` next time. Content-free, and only a
 * convenience: a missing or broken file starts from 0, and a failed save costs a longer replay next time.
 */
export class SeqStore {
  readonly #dir: string;

  constructor(home: string) {
    this.#dir = join(home, MAINTAINER_STATE_FOLDER);
  }

  get path(): string {
    return join(this.#dir, FILE);
  }

  get(key: string): number | undefined {
    return this.#read().get(key);
  }

  set(key: string, seq: number): void {
    const seqs = this.#read();
    if (seqs.get(key) === seq) {
      return;
    }
    seqs.set(key, seq);
    try {
      mkdirSync(this.#dir, { recursive: true });
      const temporary = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify({ afterSeq: Object.fromEntries(seqs) }, null, 2)}\n`);
      renameSync(temporary, this.path);
    } catch {
      // Another client may hold the file for a moment; the next message saves again.
    }
  }

  #read(): Map<string, number> {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.path, "utf8"));
    } catch {
      return new Map();
    }
    const afterSeq = typeof value === "object" && value !== null && "afterSeq" in value ? value.afterSeq : undefined;
    if (typeof afterSeq !== "object" || afterSeq === null) {
      return new Map();
    }
    return new Map(Object.entries(afterSeq).filter((entry): entry is [string, number] => Number.isSafeInteger(entry[1]) && entry[1] >= 0));
  }
}

/** Seqs belong to one transcript: one address and one user. */
export function seqKey(url: string, user: string): string {
  return `${url} ${user}`;
}
