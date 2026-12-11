/**
 * What the Locked screens ask of a device, in one place: whether Locked is set up, the platform it checks with, every move across its boundary and the password.
 * A phone or a computer fills it from the crypto core, the device's presence key and your Sylo's frames; the sample-data build fills it in memory (./sample-world.ts),
 * so the screens, the relock rules and the copy are the same in both. Each way into or out of Locked is one fresh check inside the call, never a flag the screen sets.
 */
import type { LockWhy } from "@/core/device/app-device";
import type { PickedFile } from "../uploads";
import type { LockCustody } from "./lock-session";

export type Platform = "phone" | "desktop" | "web";
/** `retry`: the person's check came to nothing (cancelled or failed), so nothing was asked of the server and the card may be answered again. */
export type Answer = { ok: true; id?: string } | { ok: false; words: string; retry?: true };

/** A locked file opened on this device: its bytes are in memory only, and the caller zeroes them (and revokes any URL made of them) when Locked closes. */
export type OpenedFile = { readonly name: string; readonly media: string; readonly bytes: Uint8Array };

export interface LockedWorld extends LockCustody {
  /** Fetches a locked file, opens it on this device and gives its bytes (undefined when it does not open). Never written to disk, a preview cache or a share. */
  openFile?(id: string): Promise<OpenedFile | undefined>;
  /** Reads the lock's public record and the locked items' outer forms again; `onChange` hears when they changed. */
  refresh?(): Promise<void>;
  onChange?(listener: () => void): () => void;
  /** Whether this connection takes the Locked frames (capability `drive_locked`): without it no Locked control shows. */
  available(): boolean;
  isSetUp(): boolean;
  /** Whether the lock's record has been read yet: until it has, "not set up" is not an answer. Absent is not known: no screen offers anything on it. */
  loaded?(): boolean;
  /** Where the checks run: a phone's biometric or passcode, the desktop app's presence key, or a web passkey. */
  platform(): Platform;
  /** The name of the check on this device ("Face ID", "Touch ID", "your fingerprint", "your passcode"), for the buttons. */
  checkName(): string;
  /** Why this phone has no check for Locked (spec 2.3.9), so the card and the closed view say it in its words; absent or undefined while it has one, and on a computer or in a browser. */
  checkWhy?(): LockWhy | undefined;
  /** Whether this device can add, move, make or rename in Locked: a browser with no passkey, or opened by the password, only looks and downloads. Absent: it can. */
  canWrite?(): boolean;
  /** Whether this device can rename inside Locked: a browser cannot (its key page does not relay a rename). Absent: it can. */
  canRename?(): boolean;
  /** Whether this device can set Locked up. Absent: it cannot (set-up is offered only on a true answer). A browser cannot: it has no statement for it. */
  canSetUp?(): boolean;
  /** Whether this device can delete Locked or an item inside it. Absent: it can. */
  canDelete?(): boolean;
  /** A fresh check, then the lock set-up frame. */
  setUp(): Promise<Answer>;
  /** Deletes Locked and everything in it (needs the check); the key is replaced, so what was in it is gone for good. */
  deleteAll(): Promise<Answer>;
  /** An upload into Locked: sealed on this device before it is sent, the check signing the move in. */
  addFiles(files: readonly PickedFile[], parent: string | null): Promise<Answer>;
  /** Items of the rest of the Drive moved in (the check signs it). */
  moveIn(ids: readonly string[], parent: string | null): Promise<Answer>;
  /** Items moved out to a folder of the Drive (`null`: the top): the check releases their keys. */
  moveOut(ids: readonly string[], to: string | null): Promise<Answer>;
  /**
   * Your Sylo's card "Let your Sylo look in Locked?" (spec 2.3.4 step 3): after the person's check, opens Locked's keys for the one request and sends `lock_open`. Absent on a world that
   * answers no cards. `declineOpen` is the card's No.
   */
  answerOpen?(request: string): Promise<Answer>;
  declineOpen?(request: string): void;
  /** Your Sylo's card "Move into Locked?" (step 2): after the person's check, signs the `lock-put` and moves `ids` in. */
  answerPut?(ids: readonly string[]): Promise<Answer>;
  rename(id: string, name: string): Promise<Answer>;
  moveInside(id: string, parent: string | null): Promise<Answer>;
  makeFolder(name: string, parent: string | null): Promise<Answer>;
  /** A delete is a Move to Trash: the items stay inside Locked, restorable. */
  remove(ids: readonly string[]): Promise<Answer>;
  /** Locked's own Trash: put trash roots back, delete them for good, or delete every one. Absent where this connection has no Trash. */
  restore?(ids: readonly string[]): Promise<Answer>;
  deleteForever?(ids: readonly string[]): Promise<Answer>;
  emptyTrash?(): Promise<Answer>;
  /** Whether this device may set, change or remove the password: a phone or computer app with the lock open; a web passkey cannot (the Worker asks a presence-key signature). */
  canChangePassword(): boolean;
  setPassword(password: string): Promise<Answer>;
  removePassword(): Promise<Answer>;
}

/** A world for a build or a connection that has no Locked: nothing shows, nothing opens. */
export const noWorld: LockedWorld = {
  available: () => false,
  isSetUp: () => false,
  // not known, and not able: a screen that reads it before the device's host registers must never offer set-up (./locked-face.ts)
  loaded: () => false,
  canSetUp: () => false,
  platform: () => "web",
  checkName: () => "your passcode",
  hasCheck: () => false,
  hasPassword: () => false,
  check: async () => "none",
  tryPassword: async () => ({ kind: "failed" }),
  entries: async () => [],
  drop: () => undefined,
  setUp: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  deleteAll: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  addFiles: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  moveIn: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  moveOut: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  rename: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  moveInside: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  makeFolder: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  remove: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  canChangePassword: () => false,
  setPassword: async () => ({ ok: false, words: "Locked isn’t available yet." }),
  removePassword: async () => ({ ok: false, words: "Locked isn’t available yet." }),
};
