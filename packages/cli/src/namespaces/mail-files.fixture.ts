// A person's Files kept in memory, for the tests of a send that carries files: each file's entry follows its bytes, as a host's does.
import type { FileEntry, Files } from "../context.ts";

export interface MemoryFile {
  readonly id: string;
  readonly name: string;
  readonly media: string;
  readonly bytes: Uint8Array;
}

export interface MemoryFiles extends Files {
  /** The ids opened, in order. */
  readonly opened: string[];
  /** Replaces a file's bytes, keeping its id. */
  change(id: string, bytes: Uint8Array): Promise<void>;
  remove(id: string): void;
  /** Makes `byDigest` answer with this file whatever digest it is asked for, as a host that is wrong or lying would. */
  lieByDigest(id: string): void;
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function memoryFiles(...files: readonly MemoryFile[]): Promise<MemoryFiles> {
  const kept = new Map<string, { file: MemoryFile; entry: FileEntry }>();
  let lying: string | undefined;
  const keep = async (file: MemoryFile): Promise<void> => {
    const entry: FileEntry = {
      id: file.id,
      name: file.name,
      media: file.media,
      size: file.bytes.length,
      sha256: await sha256(file.bytes),
      source: { kind: "device" },
      at: 0,
      waiting: false,
      words: false,
    };
    kept.set(file.id, { file, entry });
  };
  for (const file of files) {
    await keep(file);
  }
  const unused = async (): Promise<never> => {
    throw new Error("this test's Files serves no such call");
  };
  const opened: string[] = [];
  return {
    opened,
    list: unused,
    read: unused,
    save: unused,
    move: unused,
    info: async (id) => kept.get(id)?.entry,
    open: async (id) => {
      opened.push(id);
      const found = kept.get(id);
      return found === undefined ? undefined : { entry: found.entry, bytes: found.file.bytes };
    },
    room: async () => "ok",
    byDigest: async (digest, size) => {
      if (lying !== undefined) {
        return kept.get(lying)?.entry;
      }
      return [...kept.values()].find(({ entry }) => entry.size === size && entry.sha256.every((byte, index) => byte === digest[index]))?.entry;
    },
    change: async (id, bytes) => {
      const found = kept.get(id);
      if (found !== undefined) {
        await keep({ ...found.file, bytes });
      }
    },
    remove: (id) => {
      kept.delete(id);
    },
    lieByDigest: (id) => {
      lying = id;
    },
  };
}
