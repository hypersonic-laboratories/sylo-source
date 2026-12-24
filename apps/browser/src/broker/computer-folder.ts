// The folders of ~/Sylo held open (the browser-box spec, rule 164). A program on the computer can put a link in a folder's place at any moment, so a
// folder that was looked at is never named by its path again: it is opened without following a link, one name at a time from ~/Sylo, and everything
// in it is reached through its descriptor. Node has no `openat` or `renameat`; `/proc/self/fd/<n>/<name>` is the entry `<name>` of the folder that
// descriptor `<n>` holds, wherever the folder's own name points by then, which is the same thing.
import { constants } from "node:fs";
import { type FileHandle, mkdir, open } from "node:fs/promises";

/**
 * Opens a folder only to go through it, which needs no permission to read it, as going by its path needs none: Linux's `O_PATH`, and macOS's `O_EXEC`,
 * its `O_SEARCH` once with `O_DIRECTORY`. Node names neither.
 */
const THROUGH = process.platform === "darwin" ? 0x4000_0000 : 0o1000_0000;
/** A folder opened as it is: a link at the name is refused. */
const NO_LINK_FOLDER = THROUGH | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** A test's hook, called with a folder's path from ~/Sylo ("" for itself) once it is held: from then on a program may put a link in its place. */
export type Held = (path: string) => Promise<void>;

/** One folder held open. What is reached `at` a name of it is in this folder; a link at that last name is for the call made there not to follow. */
export class HeldFolder {
  readonly #handle: FileHandle;
  readonly #inode: string;

  private constructor(handle: FileHandle, inode: string) {
    this.#handle = handle;
    this.#inode = inode;
  }

  /** The folder at `path`; throws where there is none, or a link to one. */
  static async open(path: string | Buffer): Promise<HeldFolder> {
    const handle = await open(path, NO_LINK_FOLDER);
    try {
      const { dev, ino } = await handle.stat({ bigint: true });
      return new HeldFolder(handle, `${dev}/${ino}`);
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  /**
   * The folder itself, as a path that goes through its descriptor and through no name. The box is Linux; a Mac, where the tests run too, has no /proc
   * and names a file by its device and inode under `/.vol`. Once let go it has no path: its descriptor's number may be another file's by then.
   */
  get here(): string {
    if (this.#handle.fd < 0) {
      throw new Error("the folder was let go");
    }
    return process.platform === "darwin" ? `/.vol/${this.#inode}` : `/proc/self/fd/${this.#handle.fd}`;
  }

  at(name: string | Buffer): Buffer {
    return Buffer.concat([Buffer.from(`${this.here}/`), Buffer.from(name)]);
  }

  async close(): Promise<void> {
    await this.#handle.close().catch(() => undefined);
  }
}

export interface Way {
  /** Makes each folder that is missing, ~/Sylo included. */
  readonly make?: boolean;
  readonly held?: ((path: string) => Promise<void>) | undefined;
}

/** The folder that `names` lead to from `sylo`, held, for the caller to close; throws where one of them, or `sylo` itself, is no folder or a link. */
export async function holdFolder(sylo: string, names: readonly (string | Buffer)[], way: Way = {}): Promise<HeldFolder> {
  if (way.make === true) {
    await mkdir(sylo, { recursive: true });
  }
  let folder = await HeldFolder.open(sylo);
  try {
    await way.held?.("");
    for (const [at, name] of names.entries()) {
      if (way.make === true) {
        await mkdir(folder.at(name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") {
            throw error;
          }
        });
      }
      const next = await HeldFolder.open(folder.at(name));
      await folder.close();
      folder = next;
      await way.held?.(names.slice(0, at + 1).join("/"));
    }
    return folder;
  } catch (error) {
    await folder.close();
    throw error;
  }
}
