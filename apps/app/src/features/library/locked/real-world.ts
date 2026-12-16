/**
 * The real Locked (spec 2.3): the wire adapter (`ChatStore.locked`), the lock's items on the real core (./lock-items.ts, ./lock-bytes.ts), a `LockDevice` for the platform's
 * check and the password's way in (./lock-password-open.ts) composed into the `LockedWorld` the screens ask. The lock's secret lives in `#held` from a passed check or password
 * until `drop()` (relock), every item key is zeroed before a function returns, and no byte of a locked file goes anywhere but memory. Each way into or out of Locked asks
 * the device for a fresh statement inside the call. A change the connection cannot answer (a browser under a grant sends no statement) is refused in plain words.
 */
import { t } from "@lingui/core/macro";
import type { ProvenActivation, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedItem, LockInfo } from "@sylo/protocol/client/drive-locked";
import { LOCKED_ITEMS_MAX, MAX_LOCKED_BATCH } from "@sylo/protocol/client/drive-locked";
import { FILE_PART_BYTES, MAX_FILE_BYTES } from "@sylo/protocol/client/files";

import type { ChatStore, FilesEvent } from "@/core/chat/store";
import type { LockWhy } from "@/core/device/app-device";
import { appLog } from "@/core/diagnostics/app-log";
import { fileBytes } from "@/core/files/files";
import { fileMedia } from "@/core/files/kind";
import { driveFullTitle } from "@/core/files/storage-words";
import { newId, randomBytes } from "@/core/platform/random";
import { sha256 as sha256Bytes } from "@/core/platform/sha256";
import type { PickedFile } from "../uploads";
import { type BytesCrypto, openStream, sealPieces } from "./lock-bytes";
import type { HeldLock, LockAnswering, LockDevice, LockNames } from "./lock-device";
import { childrenOf, innerContext, type LockCrypto, type LockKeys, newFolder, readEntries, resealed } from "./lock-items";
import { openWithPassword, type PasswordCrypto } from "./lock-password-open";
import { lockWords, type PasswordTry, signedWords, whyWords } from "./lock-rules";
import type { CheckResult, LockedEntry } from "./lock-session";
import type { Answer, LockedWorld, OpenedFile, Platform } from "./locked-world";

export type RealCrypto = LockCrypto &
  BytesCrypto &
  PasswordCrypto &
  Pick<SyloCrypto, "lockMake" | "lockReleaseSeal" | "decodeObject" | "lockPasswordSalt" | "lockPasswordWrap">;

/** What the device brings: the core, who it is, its platform's custody and the key-release Worker's public lock key (pinned in the build). */
export interface LockHost {
  readonly crypto: RealCrypto;
  readonly account: Uint8Array;
  readonly platform: Platform;
  readonly device: LockDevice;
  readonly workerPk: Uint8Array | undefined;
  /** A signed statement's id (its releases are sealed to it); the core reads it from the statement unless a test gives another way. */
  readonly statementId?: (statement: Uint8Array) => Uint8Array | undefined;
  /** Writes the lock's secret into the vault as an item of kind `lock`, for the person's other full devices (after a set-up). */
  readonly keepInVault?: (held: HeldLock) => Promise<boolean>;
  /** The lock the vault holds, for a device with no copy of its own: it keeps one behind its own check (`check`). */
  /** It throws when the vault cannot be read, so "nothing there" and "could not look" are told apart. */
  readonly readFromVault?: (named: { readonly lock: string; readonly kid: string }) => Promise<HeldLock | undefined>;
  /** Removes the vault's lock items (Locked deleted). */
  readonly forgetInVault?: (only?: { readonly lock: Uint8Array }) => Promise<void>;
  /** A browser's key page: it calls `listener` when the page leaves `unlocked` (it locked, or was wiped), which closes Locked here; returns the way to stop. */
  readonly onKeyPageLeavesUnlocked?: (listener: () => void) => () => void;
  /** A browser's key page: `listener` is called each time the page's state changes (a lock, an unlock, a wipe); returns the way to stop. */
  readonly onKeyPageChange?: (listener: () => void) => () => void;
  readonly now?: () => number;
}

/** The chat store Locked asks (a test gives a stand-in with the same members). */
export type LockChat = ChatStore;

const WORDS = {
  get closed() {
    return t`Locked stayed closed.`;
  },
  get later() {
    return t`Couldn’t do that. Try again.`;
  },
  get phone() {
    return lockWords.phone;
  },
  get addWeb() {
    return lockWords.webWrite;
  },
  get renameWeb() {
    return t`Rename it on your phone or computer.`;
  },
  get big() {
    return t`That file is too big for Locked.`;
  },
  get name() {
    return t`That name can’t be used`;
  },
  get there() {
    return t`That can’t go there`;
  },
  get already() {
    return t`Locked is already set up on another of your devices. Open it here with your check or password.`;
  },
  get checking() {
    return t`Couldn’t check Locked yet. Try again in a moment.`;
  },
};
type Unsigned = { readonly ok: false; readonly words: string; readonly retry: true };

const WAIT_MS = 30_000;
const SETUP_REREADS = 4;
const SETUP_REREAD_MS = 300;
const UPLOAD_WAIT_MS = 300_000;
const STATEMENT_MS = 60_000;
/** A batch's statement outlives the one file's minute: its files go one after another (the rule allows ten minutes, and the edge checks it as each one ends). */
const BATCH_STATEMENT_MS = 590_000;
const NAME_MOST = 255;
const b64 = encodeBase64url;
/** Id text, as a statement's `work` must be. */
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

const id21 = (): string => encodeBase64url(randomBytes(16)).slice(0, 21);

export class RealLockedWorld implements LockedWorld {
  readonly #chat: LockChat;
  readonly #host: LockHost;
  #info: LockInfo | undefined;
  #items: LockedItem[] = [];
  #held: HeldLock | undefined;
  // Spec 2.3.6.6: only a lock opened by this device's own check may change the password, never one opened with it.
  #byCheck = false;
  // bumped at every drop: a check or a try that answers after the key page locked (or any relock) holds nothing
  #epoch = 0;
  #loaded: Promise<void> | undefined;
  #reading = false;
  // the one read waiting behind the one in flight: a refresh asked while a read runs began before whatever the caller just wrote, so it gets a read that starts after
  #queued: Promise<void> | undefined;
  #answered = false;
  #failedReads = 0;
  readonly #refusedListeners = new Set<() => void>();
  // a copy of the lock a device that can't sign kept before it was told so is forgotten once, when the world first reads
  #forgotSoft = false;
  readonly #listeners = new Set<() => void>();
  readonly #closedListeners = new Set<() => void>();
  readonly #unwatch: (() => void) | undefined;
  readonly #unwatchChange: (() => void) | undefined;

  constructor(chat: LockChat, host: LockHost) {
    this.#chat = chat;
    this.#host = host;
    // the page unlocked again (from Settings, with no reload) must show Locked as it was: what the screens drew meanwhile is read again and redrawn
    this.#unwatchChange = host.onKeyPageChange?.(() => {
      void this.refresh().then(() => {
        for (const listener of [...this.#listeners]) listener();
      });
    });
    // the key page leaving `unlocked` closes Locked here at once: the secret, every item key and the held copy go with it
    this.#unwatch = host.onKeyPageLeavesUnlocked?.(() => {
      this.drop();
      for (const listener of [...this.#closedListeners]) listener();
    });
  }

  /** Hears when this world closed Locked by itself (the key page locked); a screen drops what it rendered. */
  onClosed(listener: () => void): () => void {
    this.#closedListeners.add(listener);
    return () => this.#closedListeners.delete(listener);
  }

  /** Stops watching the key page: the world is replaced. */
  dispose(): void {
    this.#unwatch?.();
    this.#unwatchChange?.();
    this.#refusedListeners.clear();
    this.drop();
  }

  // --- What this device may do ---

  #isWeb(): boolean {
    return this.#host.platform === "web";
  }

  /**
   * The words that refuse an add, a move, a make or a rename, or undefined when it may go. A browser writes only with its passkey (the key page signs it and sends it on its own
   * connection): one with no passkey, or whose Locked was opened with the password, can look and download and nothing else.
   */
  #writeRefusal(): string | undefined {
    // a phone or computer with no check Locked can sign for opens it by its password and reads (spec 2.3.6.9 and 2.3.9): every write needs a statement it can't make
    if (!this.#isWeb()) return this.#host.device.hasCheck() ? undefined : this.#noCheckWords();
    const passkey = this.#host.device.hasCheck() && this.#chat.takesLockedWrites;
    return passkey && (this.#held === undefined || this.#byCheck) ? undefined : WORDS.addWeb;
  }

  /** A rename or a place inside Locked takes no statement, so a browser's key page does not relay it: only a phone or a computer does either. */
  #updateRefusal(): string | undefined {
    return this.#isWeb() ? WORDS.renameWeb : undefined;
  }

  /** Why this device has no check, in the words of the phone's table (spec 2.3.9), or the plain default where the platform says nothing. */
  checkWhy(): LockWhy | undefined {
    return this.#isWeb() || this.#host.platform !== "phone" ? undefined : this.#host.device.checkWhy?.();
  }

  #noCheckWords(): string {
    const why = this.checkWhy();
    return why === undefined ? WORDS.phone : whyWords(why, this.hasPassword());
  }

  canWrite(): boolean {
    return this.#writeRefusal() === undefined;
  }
  canRename(): boolean {
    return this.canWrite() && this.#updateRefusal() === undefined;
  }
  /** Set-up and delete (and deleting inside Locked) are a phone's or a computer's own check: a browser has no statement for them. */
  canSetUp(): boolean {
    return !this.#isWeb() && this.#host.device.hasCheck();
  }
  canDelete(): boolean {
    return !this.#isWeb();
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #now(): number {
    return (this.#host.now ?? Date.now)();
  }

  available(): boolean {
    return this.#chat.takesLocked;
  }
  isSetUp(): boolean {
    return this.#info !== undefined;
  }
  loaded(): boolean {
    return this.#answered;
  }
  platform(): Platform {
    return this.#host.platform;
  }
  checkName(): string {
    return this.#host.device.checkName();
  }
  hasCheck(): boolean {
    return this.#host.device.hasCheck() && this.#info !== undefined;
  }
  hasPassword(): boolean {
    return this.#info?.pw !== undefined && this.#host.workerPk !== undefined && this.#chat.takesLockedPassword;
  }
  canChangePassword(): boolean {
    return (
      this.#host.device.signPassword !== undefined &&
      this.#host.workerPk !== undefined &&
      this.#chat.takesLockedPassword &&
      this.#held !== undefined &&
      this.#byCheck
    );
  }

  /** Reads the lock's public record and every locked item's outer form (no key is needed; the names are sealed). Listeners hear only of a change. */
  refresh(): Promise<void> {
    // one read at a time, and at most one waiting: callers while one is in flight share the next read, which starts after they asked, so nothing piles up
    // behind a connection that is not ready and none gets a read that began before its own write
    if (this.#reading && this.#loaded !== undefined) {
      this.#queued ??= this.#loaded
        .catch(() => undefined)
        .then(() => {
          this.#queued = undefined;
          return this.#reading && this.#loaded !== undefined ? this.#loaded : this.refresh();
        });
      return this.#queued;
    }
    this.#reading = true;
    const before = this.#signature();
    const failed = this.#failedReads;
    this.#loaded = this.#read().finally(() => {
      this.#reading = false;
      if (before !== this.#signature()) for (const listener of [...this.#listeners]) listener();
      if (this.#failedReads !== failed && !this.#answered) for (const listener of [...this.#refusedListeners]) listener();
    });
    return this.#loaded;
  }

  /** How many reads in a row ended with no answer from your Sylo (a refusal or a timeout); reset by one that answered. The store backs off by it. */
  failedReads(): number {
    return this.#failedReads;
  }

  /** Hears when a read ended with no answer and the record is still unread, so the store can ask again later. */
  onRefused(listener: () => void): () => void {
    this.#refusedListeners.add(listener);
    return () => this.#refusedListeners.delete(listener);
  }

  /** Reads once the connection takes Locked, and again only after a failure was left behind. */
  ensureRead(): void {
    if (!this.#answered && !this.#reading && this.#chat.takesLocked) void this.refresh();
  }

  #signature(): string {
    return `${this.#answered}:${this.#info?.kid ?? ""}:${this.#info?.pw?.generation ?? ""}:${this.#items.map((item) => `${item.id}.${item.version}`).join(",")}`;
  }

  async #read(): Promise<void> {
    if (!this.#chat.takesLocked) return;
    const items: LockedItem[] = [];
    let info: LockInfo | undefined;
    let after: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const answered = await this.#askPage(after);
      if (answered === undefined) {
        this.#failedReads += 1;
        return;
      }
      info ??= answered.info;
      items.push(...answered.items);
      if (answered.next === undefined) break;
      after = answered.next;
    }
    this.#info = info;
    this.#items = items;
    this.#answered = true;
    this.#failedReads = 0;
    this.#forgetSoftCopy();
  }

  /** A device that can't sign for Locked keeps no copy of it (spec 2.3.9); keys still moving say nothing yet, so a copy waits for the answer. */
  #forgetSoftCopy(): void {
    if (this.#forgotSoft || this.#isWeb() || this.#host.platform !== "phone") return;
    const why = this.checkWhy();
    if (why === undefined || why === "keys_moving" || why === "no_lock") return;
    this.#forgotSoft = true;
    void this.#host.device.forget();
  }

  #askPage(after: string | undefined) {
    return this.#ask(
      (requestId) => this.#chat.locked.list(requestId, after),
      (event, requestId) =>
        event.kind === "locked_page" && event.requestId === requestId ? (event.outcome === "answered" && event.page ? event.page : null) : undefined,
    ).then((page) => page ?? undefined);
  }

  /** One ask: the listener is in place before the frame goes; `pick` answers with the value, `null` for a refusal, `undefined` for another event. */
  #ask<T>(send: (id: string) => void, pick: (event: FilesEvent, id: string) => T | null | undefined, waitMs = WAIT_MS, wanted = newId()): Promise<T | null> {
    return new Promise((resolve) => {
      let off = (): void => undefined;
      const finish = (value: T | null): void => {
        clearTimeout(timer);
        off();
        resolve(value);
      };
      const timer = setTimeout(() => {
        this.#chat.locked.abandon(wanted);
        this.#chat.abandonFiles(wanted);
        finish(null);
      }, waitMs);
      off = this.#chat.onFiles((event) => {
        const found = pick(event, wanted);
        if (found !== undefined) finish(found);
      });
      send(wanted);
    });
  }

  async #op(send: (opId: string) => void, waitMs = WAIT_MS, opId = newId()): Promise<Answer> {
    const answer = await this.#ask(
      send,
      (event, id) => {
        if (event.kind !== "files_result" || event.opId !== id) return undefined;
        return event.outcome === "done"
          ? { ok: true as const, ...(event.id === undefined ? {} : { id: event.id }) }
          : { ok: false as const, code: event.code ?? event.outcome };
      },
      waitMs,
      opId,
    );
    if (answer?.ok === true) {
      await this.refresh();
      return answer;
    }
    return { ok: false, words: answer === null ? WORDS.later : wordsOf(answer.code) };
  }

  // --- Custody ---

  #keys(): LockKeys | undefined {
    const held = this.#held;
    return held === undefined || this.#info === undefined ? undefined : { account: this.#host.account, lock: held.lock, kid: held.kid, ls: held.ls };
  }

  #hold(held: HeldLock, byCheck: boolean, epoch: number): boolean {
    const info = this.#info;
    const same = (a: Uint8Array, text: string) => encodeBase64url(a) === text;
    if (epoch !== this.#epoch || info === undefined || !same(held.lock, info.lock) || !same(held.kid, info.kid)) {
      wipe(held);
      return false;
    }
    this.drop();
    this.#held = held;
    this.#byCheck = byCheck;
    return true;
  }

  async check(reason: string, under?: Pick<LockAnswering, "unseal">): Promise<CheckResult> {
    await this.refresh();
    const epoch = this.#epoch;
    const info = this.#info;
    const lock = info === undefined ? undefined : decodeBase64url(info.lock);
    const kid = info === undefined ? undefined : decodeBase64url(info.kid);
    const unsealed = await (under ?? this.#host.device).unseal(reason, lock === undefined || kid === undefined ? undefined : { lock, kid });
    if (unsealed.result === "none" && this.#host.readFromVault !== undefined) return this.#adopt(epoch);
    if (unsealed.result !== "passed") return unsealed.result;
    return this.#hold(unsealed.held, true, epoch) ? "passed" : "failed";
  }

  /** A device with no copy of the lock (a second one): reads it from the vault and keeps it behind its own check, which `keep` asks, so the vault alone opens nothing. */
  async #adopt(epoch: number): Promise<CheckResult> {
    const info = this.#info;
    let held: HeldLock | undefined;
    try {
      held = info === undefined ? undefined : await this.#host.readFromVault?.({ lock: info.lock, kid: info.kid });
    } catch {
      return "unreadable";
    }
    if (held === undefined || info === undefined || encodeBase64url(held.lock) !== info.lock || encodeBase64url(held.kid) !== info.kid) {
      if (held !== undefined) wipe(held);
      return "missing";
    }
    let kept = false;
    try {
      kept = await this.#host.device.keep(held);
    } finally {
      if (!kept) wipe(held);
    }
    return kept ? (this.#hold(held, true, epoch) ? "passed" : "failed") : "cancelled";
  }

  async tryPassword(password: string): Promise<PasswordTry> {
    const epoch = this.#epoch;
    const info = this.#info;
    const workerPk = this.#host.workerPk;
    if (info?.pw === undefined || workerPk === undefined) return { kind: "not_set" };
    const lock = decodeBase64url(info.lock);
    const kid = decodeBase64url(info.kid);
    if (lock === undefined || kid === undefined) return { kind: "failed" };
    const opening = await openWithPassword({
      crypto: this.#host.crypto,
      workerPk,
      account: this.#host.account,
      lock,
      kid,
      pw: info.pw,
      password,
      now: this.#now(),
      wire: async (generation, request) =>
        (await this.#ask(
          (requestId) => this.#chat.locked.passwordOpen(requestId, generation, request),
          (event, requestId) =>
            event.kind === "lock_pw_result" && event.requestId === requestId ? (event.outcome === "answered" ? event.result : null) : undefined,
        )) ?? undefined,
    });
    if (opening.try.kind !== "ok") return opening.try;
    return "held" in opening && this.#hold(opening.held, false, epoch) ? { kind: "ok" } : { kind: "failed" };
  }

  async entries(): Promise<readonly LockedEntry[]> {
    await this.refresh();
    const keys = this.#keys();
    return keys === undefined ? [] : readEntries(this.#host.crypto, keys, this.#items).entries;
  }

  drop(): void {
    this.#epoch += 1;
    if (this.#held !== undefined) wipe(this.#held);
    this.#held = undefined;
    this.#byCheck = false;
  }

  // --- Set-up and delete ---

  async setUp(): Promise<Answer> {
    if (!this.canSetUp()) return { ok: false, words: this.#isWeb() ? WORDS.phone : this.#noCheckWords() };
    // an existing lock is never set up again: that would replace this device's copy and take the vault's item from the devices that rely on it
    await this.refresh();
    if (!this.#answered) return { ok: false, words: WORDS.checking };
    if (this.#info !== undefined) return { ok: false, words: WORDS.already };
    const crypto = this.#host.crypto;
    const made = crypto.lockMake();
    if (!made.ok) return { ok: false, words: WORDS.later };
    const held: HeldLock = { lock: made.lock, kid: made.kid, ls: made.ls };
    try {
      if (!(await this.#host.device.keep(held))) return { ok: false, words: WORDS.closed };
      if (this.#host.keepInVault !== undefined && !(await this.#host.keepInVault(held))) {
        await this.#host.device.forget();
        return { ok: false, words: WORDS.later };
      }
      const answer = await this.#op((opId) => this.#chat.locked.setUp(opId, b64(made.lock), b64(made.kid), b64(made.lp)));
      if (!answer.ok) {
        // only what this attempt made goes: a lock set up elsewhere in the meantime keeps its vault item
        await this.#host.device.forget();
        await this.#host.forgetInVault?.({ lock: made.lock });
        await this.refresh();
        if (this.#info !== undefined) return { ok: false, words: WORDS.already };
      }
      // the read right after the answer can still be the old record: the card on Drive must not stay at "set up" until a relaunch
      for (let again = 0; answer.ok && this.#info === undefined && again < SETUP_REREADS; again += 1) {
        await new Promise((resolve) => setTimeout(resolve, SETUP_REREAD_MS));
        await this.refresh();
      }
      return answer;
    } finally {
      wipe(held);
    }
  }

  async deleteAll(): Promise<Answer> {
    if (!this.canDelete()) return { ok: false, words: WORDS.phone };
    if ((await this.check(t`Delete Locked`)) !== "passed") return { ok: false, words: WORDS.closed };
    const answer = await this.#op((opId) => this.#chat.locked.deleteAll(opId));
    this.drop();
    if (answer.ok) {
      await this.#host.device.forget();
      await this.#host.forgetInVault?.();
    }
    return answer;
  }

  // --- Moves across the boundary (each asks the device for a statement) ---

  /** The lock's public names from `lock-info`: all a write's statement and an upload's wrapping need, so neither needs Locked open (spec 2.3.9). */
  #names(): (LockNames & { readonly lp: Uint8Array }) | undefined {
    const info = this.#info;
    const [lock, kid, lp] = info === undefined ? [] : [decodeBase64url(info.lock), decodeBase64url(info.kid), decodeBase64url(info.lp)];
    return lock === undefined || kid === undefined || lp === undefined ? undefined : { lock, kid, lp };
  }

  /** A failed signature as an answer: its own words (nothing for a cancel), a content-free `locked.sign` line, and the card may be answered again as nothing was sent. */
  #unsigned(op: "put" | "pw" | "open", reason: string): Unsigned {
    appLog.record("locked.sign", { op, reason });
    const words = signedWords(reason, { check: this.checkName(), hasPassword: this.hasPassword() });
    return { ok: false, words: words ?? "", retry: true };
  }

  async #put(ids: readonly string[], names: LockNames): Promise<{ readonly ok: true; readonly statement: string } | Unsigned> {
    const at = this.#now();
    const signed = await this.#host.device.signPut({ lock: names.lock, kid: names.kid, items: ids, nbf: at, exp: at + STATEMENT_MS });
    return signed.ok ? { ok: true, statement: b64(signed.statement) } : this.#unsigned("put", signed.reason);
  }

  async addFiles(files: readonly PickedFile[], parent: string | null): Promise<Answer> {
    const refused = this.#writeRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    // the lock's public names are enough to write: the system picker backgrounds the app and relocks Locked, and the upload still goes (spec 2.3.9). A browser's key page still needs it open.
    if (this.#isWeb() && this.#keys() === undefined) return { ok: false, words: WORDS.closed };
    const names = this.#names();
    if (names === undefined) return { ok: false, words: this.#info === undefined ? WORDS.closed : WORDS.later };
    // a file too big is turned away before the check is asked, so nothing is half put in
    if (files.some((file) => file.size > MAX_FILE_BYTES)) return { ok: false, words: WORDS.big };
    let last: Answer = { ok: true };
    // one check signs a batch: the statement names every file of it (the edge takes each upload against the whole list)
    for (let from = 0; from < files.length; from += MAX_LOCKED_BATCH) {
      const group = files.slice(from, from + MAX_LOCKED_BATCH);
      const ids = group.map(() => `f${id21()}`);
      let put: { readonly statement?: string; readonly batch?: readonly string[] } = {};
      // a lone file is signed once it is sealed (its minute starts at its upload); a batch is signed up front, for its longer window
      if (ids.length > 1) {
        const at = this.#now();
        const signed = await this.#host.device.signPut({ lock: names.lock, kid: names.kid, items: ids, nbf: at, exp: at + BATCH_STATEMENT_MS });
        if (!signed.ok) return this.#unsigned("put", signed.reason);
        put = { statement: b64(signed.statement), batch: ids };
      }
      for (const [index, file] of group.entries()) {
        last = await this.#addOne(names, file, parent, ids[index] as string, put);
        if (!last.ok) return last;
      }
    }
    return last;
  }

  async #addOne(
    names: LockNames & { readonly lp: Uint8Array },
    file: PickedFile,
    parent: string | null,
    id: string,
    put: { readonly statement?: string; readonly batch?: readonly string[] },
  ): Promise<Answer> {
    const crypto = this.#host.crypto;
    if (file.size > MAX_FILE_BYTES) return { ok: false, words: WORDS.big };
    const bytes = await file.read();
    const made = crypto.lockItemKey();
    if (!made.ok) return { ok: false, words: WORDS.later };
    const ik = made.ik;
    let stream: Uint8Array | undefined;
    try {
      if (bytes.length > MAX_FILE_BYTES) return { ok: false, words: WORDS.big };
      const who = { ik, lock: names.lock, kid: names.kid, item: id };
      const sealed = sealPieces(crypto, who, bytes);
      const wrap = crypto.lockItemWrap({ lp: names.lp, account: this.#host.account, lock: names.lock, kid: names.kid, item: id, ik });
      if (sealed === undefined || !wrap.ok) return { ok: false, words: WORDS.later };
      stream = sealed.stream;
      const at = this.#now();
      const inner = {
        v: 2,
        name: file.name,
        media: fileMedia({ name: file.name, media: "application/octet-stream" }),
        source: { kind: "device" },
        at,
        changed: at,
        ...(parent === null ? {} : { parent }),
        pieceIds: sealed.pieceIds,
        pieceBytes: sealed.pieceBytes,
        plainSize: bytes.length,
        plainSha256: b64(sha256Bytes(bytes)),
        ...(file.kind === undefined ? {} : { kind: file.kind }),
        ...(file.w === undefined ? {} : { w: file.w }),
        ...(file.h === undefined ? {} : { h: file.h }),
        ...(file.taken === undefined ? {} : { taken: file.taken }),
        ...(file.pages === undefined ? {} : { pages: file.pages }),
      };
      const sealedRecord = crypto.lockSeal({
        ik,
        lock: names.lock,
        item: id,
        kid: names.kid,
        ctx: innerContext(id),
        plaintext: new TextEncoder().encode(JSON.stringify(inner)),
      });
      if (!sealedRecord.ok) return { ok: false, words: WORDS.later };
      const signedPut = put.statement === undefined ? await this.#put([id], names) : { ok: true as const, statement: put.statement };
      if (!signedPut.ok) return signedPut;
      const lockPut = signedPut.statement;
      const data = stream;
      const parts = Math.max(1, Math.ceil(data.length / FILE_PART_BYTES));
      const first = {
        total: data.length,
        sha256: b64(sha256Bytes(data)),
        name: "Locked",
        locked: {
          id,
          wrap: b64(wrap.wrap),
          sealed: b64(sealedRecord.sealed),
          lockPut,
          ...(put.batch === undefined ? {} : { batch: [...put.batch] }),
        },
      };
      const sent = await this.#op((opId) => {
        for (let part = 1; part <= parts; part += 1) {
          const end = Math.min(data.length, part * FILE_PART_BYTES);
          this.#chat.putFile(opId, part, parts, b64(data.subarray((part - 1) * FILE_PART_BYTES, end)), part === 1 ? first : undefined);
        }
      }, UPLOAD_WAIT_MS);
      return sent;
    } finally {
      ik.fill(0);
      stream?.fill(0);
      bytes.fill(0);
    }
  }

  async moveIn(ids: readonly string[], parent: string | null): Promise<Answer> {
    const refused = this.#writeRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    // Only a move to a place inside Locked (its folders are sealed) or a browser's key page needs it open: the statement alone signs a move in, and on a phone that is one prompt
    const needsOpen = this.#isWeb() || parent !== null;
    if (needsOpen && this.#keys() === undefined && (await this.check(t`Move into Locked`)) !== "passed") return { ok: false, words: WORDS.closed };
    const names = this.#names();
    if (names === undefined) return { ok: false, words: WORDS.closed };
    const put = await this.#put(ids, names);
    if (!put.ok) return put;
    const lockPut = put.statement;
    const moved = await this.#op((opId) => this.#chat.moveItems(opId, ids, undefined, { locked: true, lockPut }));
    if (!moved.ok || parent === null) return moved;
    for (const id of ids) {
      const placed = await this.moveInside(id, parent);
      if (!placed.ok) return placed;
    }
    return moved;
  }

  /** The ids of `ids` and everything beneath them (the device alone knows the tree): a folder comes out with its subtree. */
  #subtree(ids: readonly string[]): string[] {
    const keys = this.#keys();
    const entries = keys === undefined ? [] : readEntries(this.#host.crypto, keys, this.#items).entries;
    const all = new Set(ids);
    for (let grew = true; grew; ) {
      grew = false;
      for (const entry of entries) {
        if (entry.parent !== undefined && all.has(entry.parent) && !all.has(entry.id)) {
          all.add(entry.id);
          grew = true;
        }
      }
    }
    return [...all];
  }

  async moveOut(ids: readonly string[], to: string | null): Promise<Answer> {
    const refused = this.#writeRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    const keys = this.#keys();
    if (keys === undefined) return { ok: false, words: WORDS.closed };
    const every = this.#subtree(ids);
    const work = newId();
    const at = this.#now();
    const opened = await this.#host.device.signOpen({ items: every, work, nbf: at, exp: at + STATEMENT_MS });
    if (!opened.ok) return this.#unsigned("open", opened.reason);
    const releases = this.#release(keys, every, opened, work);
    if (releases === undefined) return { ok: false, words: WORDS.later };
    const opens = { statement: b64(opened.statement), releases };
    return this.#op((opId) => this.#chat.moveItems(opId, ids, to ?? undefined, { opens }), WAIT_MS, work);
  }

  /** The keys of `items` sealed to the activation key of a signed opening, for `work`; undefined when any does not seal. Each item key is zeroed before the next. */
  #release(
    keys: LockKeys,
    items: readonly string[],
    opened: { statement: Uint8Array; activation: Uint8Array; proven?: ProvenActivation | undefined },
    work: string,
  ): { item: string; sealed: string }[] | undefined {
    // sealed to the activation the opening named: on a proven connection the one its proof proved, which a marked device takes in place of a key (rule 369)
    const to = opened.proven === undefined ? { activationPk: opened.activation } : { proven: opened.proven };
    const decoded = this.#host.statementId === undefined ? this.#host.crypto.decodeObject("lock-open", opened.statement) : undefined;
    const statementId = this.#host.statementId?.(opened.statement) ?? (decoded?.ok ? decoded.id : undefined);
    if (statementId === undefined) return undefined;
    const releases: { item: string; sealed: string }[] = [];
    for (const item of items) {
      const row = this.#items.find((one) => one.id === item);
      const wrap = row === undefined ? undefined : decodeBase64url(row.wrap);
      const unwrapped =
        wrap === undefined ? undefined : this.#host.crypto.lockItemUnwrap({ ls: keys.ls, account: keys.account, lock: keys.lock, kid: keys.kid, item, wrap });
      if (unwrapped === undefined || !unwrapped.ok) return undefined;
      try {
        const sealed = this.#host.crypto.lockReleaseSeal({
          ...to,
          account: keys.account,
          lock: keys.lock,
          item,
          work,
          statement: statementId,
          ik: unwrapped.ik,
        });
        if (!sealed.ok) return undefined;
        releases.push({ item, sealed: b64(sealed.sealed) });
      } finally {
        unwrapped.ik.fill(0);
      }
    }
    return releases;
  }

  // --- Your Sylo's two Locked cards: the person's check answers a request, in the call that signs ---

  /**
   * Answers `lock_open_request` for `request` after the person's check: the secret is unsealed only for this call (a Locked the screen holds open is left as it was), every item and
   * folder node's key is sealed to this connection's activation key under a `lock-open` statement the presence key signs after its own fresh check, and `lock_open` goes. Nothing
   * goes when either check fails; the card's No is `declineOpen`.
   */
  async answerOpen(request: string): Promise<Answer> {
    if (this.#isWeb()) return { ok: false, words: WORDS.phone };
    // the statement names the request as id text: one that is not can never be signed, so it is answered as not opened before any check is asked
    if (!REQUEST_ID.test(request)) {
      this.declineOpen(request);
      return { ok: false, words: t`That request can’t be answered here.` };
    }
    await this.refresh();
    if (this.#info === undefined) {
      this.declineOpen(request);
      return { ok: false, words: WORDS.closed };
    }
    const every = this.#items.map((item) => item.id);
    if (every.length === 0) {
      // nothing to release: the request is answered as not opened, so the command does not wait out its 2 minutes
      this.declineOpen(request);
      return { ok: false, words: t`Nothing is in Locked yet.` };
    }
    if (every.length > LOCKED_ITEMS_MAX) {
      this.declineOpen(request);
      return { ok: false, words: t`Locked holds too much to open for one request.` };
    }
    const wasOpen = this.#held !== undefined;
    // one platform prompt for the copy and the statement where the platform shares a check between them; an open screen already passed its check, so only the statement asks
    const answering = wasOpen ? undefined : this.#host.device.answering?.(t`Let your Sylo look in Locked`);
    try {
      if (!wasOpen && (await this.check(t`Let your Sylo look in Locked`, answering)) !== "passed") return { ok: false, words: WORDS.closed, retry: true };
      const keys = this.#keys();
      if (keys === undefined) return { ok: false, words: WORDS.closed, retry: true };
      const at = this.#now();
      const opened = await (answering ?? this.#host.device).signOpen({ items: every, work: request, nbf: at, exp: at + STATEMENT_MS });
      if (!opened.ok) return this.#unsigned("open", opened.reason);
      const releases = this.#release(keys, every, opened, request);
      if (releases === undefined) {
        this.declineOpen(request);
        return { ok: false, words: WORDS.later };
      }
      // the object answers a `lock_open` with a `files_result` of the request's id: a refusal comes back as words
      return await this.#op(() => this.#chat.locked.open(request, b64(opened.statement), releases), WAIT_MS, request);
    } finally {
      answering?.end();
      if (!wasOpen) this.drop();
    }
  }

  /** The person said not now to `lock_open_request`. */
  declineOpen(request: string): void {
    this.#chat.locked.decline(request);
  }

  /** Answers `lock_put_request` after the person's check: a `lock-put` naming `ids` (the presence key's fresh check), then the move into Locked; the server's refusal comes back as words. */
  async answerPut(ids: readonly string[]): Promise<Answer> {
    if (this.#isWeb()) return { ok: false, words: WORDS.phone };
    if (this.#info === undefined) await this.refresh();
    const names = this.#names();
    if (names === undefined) return { ok: false, words: WORDS.closed, retry: true };
    const put = await this.#put(ids, names);
    if (!put.ok) return put;
    const lockPut = put.statement;
    return this.#op((opId) => this.#chat.moveItems(opId, ids, undefined, { locked: true, lockPut }));
  }

  // --- Inside Locked (the device alone writes names and places) ---

  #row(id: string): LockedItem | undefined {
    return this.#items.find((item) => item.id === id);
  }

  #entry(id: string): LockedEntry | undefined {
    const keys = this.#keys();
    return keys === undefined ? undefined : readEntries(this.#host.crypto, keys, this.#items).entries.find((entry) => entry.id === id);
  }

  async #update(id: string, change: { name?: string; parent?: string | null }): Promise<Answer> {
    const keys = this.#keys();
    const row = this.#row(id);
    const sealed = keys === undefined || row === undefined ? undefined : resealed(this.#host.crypto, keys, row, change, this.#now());
    if (sealed === undefined) return { ok: false, words: WORDS.later };
    return this.#op((opId) => this.#chat.locked.update(opId, id, sealed));
  }

  async rename(id: string, name: string): Promise<Answer> {
    const refused = this.#writeRefusal() ?? this.#updateRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    const entry = this.#entry(id);
    const clean = name.trim();
    if (entry === undefined || clean === "" || [...clean].length > NAME_MOST || clean.includes("/")) return { ok: false, words: WORDS.name };
    const keys = this.#keys();
    const taken = keys === undefined ? [] : childrenOf(readEntries(this.#host.crypto, keys, this.#items).entries, entry.parent ?? null);
    if (taken.some((other) => other.id !== id && other.name.toLowerCase() === clean.toLowerCase())) return { ok: false, words: t`That name is taken here` };
    return this.#update(id, { name: clean });
  }

  async moveInside(id: string, parent: string | null): Promise<Answer> {
    const refused = this.#writeRefusal() ?? this.#updateRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    if (parent !== null && (this.#entry(parent)?.kind !== "folder" || this.#subtree([id]).includes(parent))) return { ok: false, words: WORDS.there };
    return this.#update(id, { parent });
  }

  async makeFolder(name: string, parent: string | null): Promise<Answer> {
    const refused = this.#writeRefusal();
    if (refused !== undefined) return { ok: false, words: refused };
    const keys = this.#keys();
    const info = this.#info;
    const lp = info === undefined ? undefined : decodeBase64url(info.lp);
    const clean = name.trim();
    if (keys === undefined || lp === undefined) return { ok: false, words: WORDS.closed };
    if (clean === "" || [...clean].length > NAME_MOST || clean.includes("/")) return { ok: false, words: WORDS.name };
    const id = `d${id21()}`;
    const made = newFolder(
      this.#host.crypto,
      { account: keys.account, lock: keys.lock, kid: keys.kid, lp },
      id,
      { name: clean, ...(parent === null ? {} : { parent }) },
      this.#now(),
    );
    if (made === undefined) return { ok: false, words: WORDS.closed };
    const put = await this.#put([id], keys);
    if (!put.ok) return put;
    const lockPut = put.statement;
    return this.#op((opId) => this.#chat.locked.make(opId, { id, ...made, lockPut }));
  }

  async remove(ids: readonly string[]): Promise<Answer> {
    if (!this.canDelete()) return { ok: false, words: WORDS.phone };
    // a move to Trash names the roots: what is under a folder goes with it by the folder's place, which only this device can read
    return this.#op((opId) => this.#chat.trashItems(opId, ids));
  }

  async restore(ids: readonly string[]): Promise<Answer> {
    if (!this.canDelete()) return { ok: false, words: WORDS.phone };
    return this.#op((opId) => this.#chat.restoreItems(opId, ids));
  }

  async deleteForever(ids: readonly string[]): Promise<Answer> {
    if (!this.canDelete()) return { ok: false, words: WORDS.phone };
    return this.#op((opId) => this.#chat.deleteItems(opId, ids));
  }

  async emptyTrash(): Promise<Answer> {
    if (!this.canDelete()) return { ok: false, words: WORDS.phone };
    return this.#op((opId) => this.#chat.emptyTrash(opId, true));
  }

  // --- A locked file's bytes ---

  /** Fetches the inner-sealed pieces, opens them on this device and checks the digest. The bytes are the caller's to render in memory and zero at relock. */
  async openFile(id: string): Promise<OpenedFile | undefined> {
    const keys = this.#keys();
    const row = this.#row(id);
    const wrap = row === undefined ? undefined : decodeBase64url(row.wrap);
    const sealed = row === undefined ? undefined : decodeBase64url(row.sealed);
    if (keys === undefined || row === undefined || wrap === undefined || sealed === undefined || id.startsWith("d")) return undefined;
    const crypto = this.#host.crypto;
    const unwrapped = crypto.lockItemUnwrap({ ls: keys.ls, account: keys.account, lock: keys.lock, kid: keys.kid, item: id, wrap });
    if (!unwrapped.ok) return undefined;
    const ik = unwrapped.ik;
    try {
      const opened = crypto.lockOpen({ ik, lock: keys.lock, item: id, kid: keys.kid, ctx: innerContext(id), sealed });
      const inner = opened.ok ? parseInner(opened.plaintext) : undefined;
      if (inner === undefined) return undefined;
      const got = await fileBytes(this.#chat, id);
      if (got.kind !== "bytes") return undefined;
      const bytes = openStream(crypto, { ik, lock: keys.lock, kid: keys.kid, item: id }, inner.facts, got.bytes);
      if (bytes === undefined) return undefined;
      if (b64(sha256Bytes(bytes)) !== inner.sha256) {
        bytes.fill(0);
        return undefined;
      }
      return { name: inner.name, media: inner.media, bytes };
    } finally {
      ik.fill(0);
    }
  }

  /** The Worker's count for the next `lock-pw` statement and the generation its lock key is at, or undefined when it can't be read. */
  async #passwordState(): Promise<{ seq: number; generation: number } | undefined> {
    const result = await this.#ask(
      (requestId) => this.#chat.locked.passwordState(requestId),
      (event, requestId) =>
        event.kind === "lock_pw_result" && event.requestId === requestId ? (event.outcome === "answered" ? event.result : null) : undefined,
    );
    return result?.outcome === "state" && result.seq !== undefined
      ? { seq: result.seq, generation: result.generation ?? this.#info?.pw?.generation ?? 1 }
      : undefined;
  }

  /** Spec 2.3.6.6: only a device with the lock open sets, changes or removes the password, with a `lock-pw` statement its presence key signs after a fresh check. */
  async setPassword(password: string): Promise<Answer> {
    const { crypto, account, device, workerPk } = this.#host;
    const keys = this.#keys();
    if (keys === undefined || !this.#byCheck || device.signPassword === undefined || workerPk === undefined || !this.#chat.takesLockedPassword)
      return { ok: false, words: WORDS.phone };
    const text = password.normalize("NFC");
    const state = await this.#passwordState();
    if (state === undefined) return { ok: false, words: WORDS.later };
    const salt = crypto.lockPasswordSalt();
    const hashed = salt.ok ? crypto.lockPasswordHash({ password: text, salt: salt.salt }) : undefined;
    if (!salt.ok || hashed === undefined || !hashed.ok) return { ok: false, words: WORDS.later };
    const h = hashed.h;
    let reply: Uint8Array | undefined;
    let t: Uint8Array | undefined;
    try {
      const request = crypto.lockPasswordRequest({ workerPk, account, lock: keys.lock, kid: keys.kid, h, at: this.#now() });
      if (!request.ok) return { ok: false, words: WORDS.later };
      reply = request.reply;
      const at = this.#now();
      const statement = await device.signPassword({
        op: "set",
        seq: state.seq,
        generation: state.generation,
        request: sha256Bytes(request.sealed),
        nbf: at,
        exp: at + STATEMENT_MS,
      });
      if (!statement.ok) return this.#unsigned("pw", statement.reason);
      const sealed = b64(request.sealed);
      const set = await this.#ask(
        (requestId) => this.#chat.locked.passwordSet(requestId, state.generation, b64(statement.statement), sealed),
        (event, requestId) =>
          event.kind === "lock_pw_result" && event.requestId === requestId ? (event.outcome === "answered" ? event.result : null) : undefined,
        UPLOAD_WAIT_MS,
      );
      const answer = set?.outcome === "set" && set.answer !== undefined ? decodeBase64url(set.answer) : undefined;
      if (answer === undefined) return { ok: false, words: WORDS.later };
      const opened = crypto.lockPasswordAnswerOpen({ reply, account, lock: keys.lock, kid: keys.kid, answer });
      if (!opened.ok) return { ok: false, words: WORDS.later };
      t = opened.t;
      const wrapped = crypto.lockPasswordWrap({ ls: keys.ls, t, h, account, lock: keys.lock, kid: keys.kid });
      if (!wrapped.ok) return { ok: false, words: WORDS.later };
      const record = { generation: state.generation, salt: b64(salt.salt), wrap: b64(wrapped.wrap) };
      return await this.#op((opId) => this.#chat.locked.passwordKeep(opId, record));
    } finally {
      h.fill(0);
      reply?.fill(0);
      t?.fill(0);
    }
  }

  async removePassword(): Promise<Answer> {
    const { device } = this.#host;
    if (this.#held === undefined || !this.#byCheck || device.signPassword === undefined || !this.#chat.takesLockedPassword)
      return { ok: false, words: WORDS.phone };
    const state = await this.#passwordState();
    if (state === undefined) return { ok: false, words: WORDS.later };
    const at = this.#now();
    const statement = await device.signPassword({ op: "remove", seq: state.seq, generation: state.generation, nbf: at, exp: at + STATEMENT_MS });
    if (!statement.ok) return this.#unsigned("pw", statement.reason);
    return this.#op((opId) => this.#chat.locked.passwordRemove(opId, state.generation, b64(statement.statement)));
  }
}

function parseInner(
  bytes: Uint8Array,
): { name: string; media: string; sha256: string; facts: { ids: string[]; plainSize: number; pieceBytes?: number } } | undefined {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const ids = Array.isArray(value.pieceIds) ? value.pieceIds : value.pieces;
    if (!Array.isArray(ids) || !ids.every((one) => typeof one === "string") || typeof value.plainSize !== "number" || typeof value.plainSha256 !== "string")
      return undefined;
    return {
      name: typeof value.name === "string" ? value.name : "File",
      media: typeof value.media === "string" ? value.media : "application/octet-stream",
      sha256: value.plainSha256,
      facts: { ids: ids as string[], plainSize: value.plainSize, ...(typeof value.pieceBytes === "number" ? { pieceBytes: value.pieceBytes } : {}) },
    };
  } catch {
    return undefined;
  }
}

function wipe(held: HeldLock): void {
  held.ls.fill(0);
  held.lock.fill(0);
  held.kid.fill(0);
}

function wordsOf(code: string): string {
  switch (code) {
    case "device_required":
      return WORDS.phone;
    case "locked":
      return WORDS.closed;
    case "full":
      return driveFullTitle();
    case "limit_reached":
      return t`Locked is full. Take something out first.`;
    case "busy":
      return t`Your Sylo is busy. Try again.`;
    case "invalid":
    case "not_found":
      return WORDS.there;
    default:
      return WORDS.later;
  }
}
