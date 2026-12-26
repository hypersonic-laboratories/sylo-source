// This device as the app holds it from launch: opened once, moved to the phone's keys when it is a phone's dev device and the backend can be
// reached, tried again at each connection until it moves, and what the chat signs with following it through the move. Once it is past any move,
// it adds the epochs its account's bundle lacks of the scopes every account lists, in the background, tried again at each connection until
// they're there. Each failed move's or addition's code is told once per launch, for our error tracker; nothing else about it leaves.
import type { AccountLabels, ApprovalSigned } from "../chat/approval.ts";
import { delegatedHome } from "../home/device.ts";
import type { Published } from "../people/own-line.ts";
import type { TalkKeeper } from "../people/talk-keeper.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { ServerCore } from "../server/core.ts";
import { completeScopes } from "./account-scopes.ts";
import { type AppDevice, type Custody, type DeviceSigner, DeviceUnavailable, type Moved, type Retired } from "./app-device.ts";
import type { CustodyState, LastMove } from "./custody-state.ts";
import type { LoggingDevice } from "./unlock-log.ts";

/** The look at an account's line and card (core/people/own-line.ts), for one device. */
type Publish = (device: AppDevice, target: BackendTarget) => Promise<Published>;

export interface CurrentDeviceInput {
  /** Opens the device the store names, or a new one; undefined, or a failure, where the crypto core can't run. */
  readonly open: () => Promise<AppDevice | undefined>;
  /** The kept device opened ahead of the first call (early-open.ts); `open` runs only when it yields nothing or fails. */
  readonly early?: (() => Promise<AppDevice | undefined> | undefined) | undefined;
  /** Moves a phone's dev device to the platform's keys. */
  readonly move: (device: AppDevice, target: BackendTarget) => Promise<Moved>;
  /**
   * Removes the device a Mac's move replaced, once the move has made this one (app-device.ts `retire`); left out where nothing does, which
   * is every platform but the desktop's.
   */
  readonly retire?: (device: AppDevice, target: BackendTarget) => Promise<Retired>;
  /** Told the code of each kind of failed move, once. */
  readonly report?: (failure: string) => void;
  /** Told the code of each kind of failed open (no device made or reopened), once. */
  readonly reportOpen?: (failure: string) => void;
  /** Told the code of each kind of failure to add the scopes the account's bundle lacks (account-scopes.ts), once. */
  readonly reportScopes?: (failure: string) => void;
  /** Told this device's custody and last move whenever they change: when it opens, after each move, when it's replaced. */
  readonly observe?: (state: CustodyState) => void;
  /**
   * Whether this build names `peers` in a sub-intent when your Sylo asks (the app's `RELEASE.peers`). Left out, none is signed, as before.
   */
  readonly peers?: boolean;
  /**
   * The look that publishes the account's first line statement and its card where they are missing (core/people/own-line.ts), in a build
   * that does: run after the scopes are complete, one device at a time, never waited for. Left out, nothing is read or published.
   */
  readonly publish?: Publish;
  /**
   * The looks at the account's own talk keys (core/people/talk-keeper.ts), in a build that keeps them up: set going once the look at the line is over, never
   * waited for. Left out, no key is made and no card published.
   */
  readonly talk?: Pick<TalkKeeper<AppDevice>, "look" | "again">;
  /** Told the code of a served line this device refused, or of a look that threw, once each. */
  readonly reportRecord?: (failure: string) => void;
  readonly now?: () => number;
}

/** How long the look at the account's line and card waits before it tries again, when something wasn't ready. */
const PUBLISH_AGAIN_MS = 300_000;
/** The same when the line is one only the person can mend: told once, and not looked at again and again. */
const PUBLISH_LATER_MS = 3_600_000;

/** How long a call waits for a move under way before it takes the device as it is; the move itself is never abandoned or repeated. */
const MOVE_WAIT_MS = 15_000;

const NOT_SIGNED: ApprovalSigned = { ok: false, reason: "not_signed" };

export class CurrentDevice {
  readonly #input: CurrentDeviceInput;
  #opened: Promise<AppDevice | undefined> | undefined;
  #moving: Promise<AppDevice | undefined> | undefined;
  #movingAt = 0;
  /** The device signatures go to now: the one opened, or the one it moved to. */
  #current: AppDevice | undefined;
  readonly #reported = new Set<string>();
  #lastMove: LastMove | undefined;
  /** Why the last open failed, a content-free code: the next connection opens again, rather than this launch going on without a device. */
  #openFailure: string | undefined;
  /** Adding the scopes the account's bundle lacks, while it runs: one at a time, so this device never races its own head. */
  #completing: Promise<void> | undefined;
  /** Removing the device a Mac's move replaced, while it runs: one at a time, and never waited for. */
  #retiring: Promise<void> | undefined;
  /** The device whose account has its line and card, by this run's last look; a device that rotated has a new id, and is looked at again. */
  #publishedFor: AppDevice | undefined;
  /** The `peers` epoch that device's chain listed at that look: a newer one on its verified chain is a card to publish. */
  #publishedEpoch: number | undefined;
  /** When the look at the line and card may run again, after one that didn't finish. */
  #publishAfter = 0;
  /** How many looks ended, and what the last one came to: undefined while one runs, and when it threw. */
  #looks = 0;
  /** The look a person asked for, while it runs: every ask made meanwhile is given its answer. */
  #asked: Promise<Published | undefined> | undefined;
  #lastLook: Published | undefined;

  /** Takes the early open at the first `open()`, and is gone after it: later opens (after a failure, a forget) never see it. */
  #early: (() => Promise<AppDevice | undefined> | undefined) | undefined;

  constructor(input: CurrentDeviceInput) {
    this.#input = input;
    this.#early = input.early;
  }

  #opening(): Promise<AppDevice | undefined> {
    const take = this.#early;
    this.#early = undefined;
    const early = take?.();
    return early === undefined
      ? this.#input.open()
      : early.then(
          (device) => device ?? this.#input.open(),
          () => this.#input.open(),
        );
  }

  /** This device as it is, moved or not. */
  open(): Promise<AppDevice | undefined> {
    this.#opened ??= this.#opening().then(
      (device) => {
        this.#openFailure = undefined;
        this.#current ??= device;
        this.#observe();
        return device;
      },
      (error: unknown) => {
        this.#openFailure = openFailure(error);
        this.#tell(`open:${this.#openFailure}`, this.#input.reportOpen);
        return undefined;
      },
    );
    return this.#opened;
  }

  /** Why this device couldn't be made or opened, a content-free code (`no_check` for a phone with no screen lock), or undefined. */
  openFailure(): string | undefined {
    return this.#openFailure;
  }

  /**
   * This device, moved to the phone's keys first when it is a phone's dev device: tried at each call until it moves. A device past any move
   * then adds the scopes its account's bundle lacks, which this doesn't wait for.
   */
  ready(target: BackendTarget): Promise<AppDevice | undefined> {
    if (this.#moving === undefined && this.#openFailure !== undefined) {
      this.#opened = undefined;
    }
    if (this.#moving === undefined) {
      this.#movingAt = (this.#input.now ?? Date.now)();
      const moving: Promise<AppDevice | undefined> = this.open()
        .then(async (device) => {
          const current = device?.movable === true ? await this.#move(device, target) : device;
          if (current !== undefined && !current.movable) {
            this.#complete(current, target);
            this.#retire(current, target);
          }
          return current;
        })
        .finally(() => {
          if (this.#moving === moving) {
            this.#moving = undefined;
          }
        });
      this.#moving = moving;
    }
    return this.#waitForMove(this.#moving);
  }

  /**
   * Waits for the move under way, but only so long: a move that is slow (a network coming up in steps) goes on, alone, and takes over through
   * `#current` when it lands, while a caller past the wait gets the device as it is now. A second move is never started beside it, since each
   * one adds a device to the account's chain.
   */
  async #waitForMove(moving: Promise<AppDevice | undefined>): Promise<AppDevice | undefined> {
    const left = MOVE_WAIT_MS - ((this.#input.now ?? Date.now)() - this.#movingAt);
    const asIs = async (): Promise<AppDevice | undefined> => this.#current ?? (await this.open());
    if (left <= 0) {
      return asIs();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), left);
    });
    try {
      const done = await Promise.race([moving, waited]);
      return done === "late" ? await asIs() : done;
    } finally {
      clearTimeout(timer);
    }
  }

  async #move(device: AppDevice, target: BackendTarget): Promise<AppDevice | undefined> {
    // A move that throws (a key module failing while it cleans up) is a failed one: the chat still gets this device.
    const moved = await this.#input.move(device, target).catch((): Moved => ({ ok: false, failure: "threw" }));
    const at = (this.#input.now ?? Date.now)();
    const tries = (this.#lastMove?.tries ?? 0) + 1;
    this.#lastMove = moved.ok ? { at, tries, ok: true } : { at, tries, ok: false, failure: moved.failure };
    if (moved.ok) {
      this.#opened = Promise.resolve(moved.device);
      this.#current = moved.device;
    } else {
      this.#tell(moved.failure, this.#input.report);
    }
    this.#observe();
    return this.#current;
  }

  /** Removes the device a Mac's move replaced, not waited for and tried again at the next call while it fails. */
  #retire(device: AppDevice, target: BackendTarget): void {
    const retire = this.#input.retire;
    if (retire === undefined || !device.retiring || this.#retiring !== undefined) {
      return;
    }
    this.#retiring = retire(device, target)
      .then((retired) => {
        if (!retired.ok) {
          this.#tell(retired.failure, this.#input.report);
        }
        this.#observe();
      })
      .catch((error: unknown) => this.#tell(`retiring:threw:${error instanceof Error ? error.name : "NonError"}`, this.#input.report))
      .finally(() => {
        this.#retiring = undefined;
      });
  }

  /**
   * Adds the scopes `device`'s account's bundle lacks (account-scopes.ts), unless it lists them all or an addition is under way: not waited
   * for, and tried again at the next call while it fails.
   */
  #complete(device: AppDevice, target: BackendTarget): void {
    if (this.#completing !== undefined) {
      return;
    }
    this.#completing = (async () => {
      if (device.missingScopes().length !== 0) {
        const outcome = await completeScopes(device, target);
        if (!outcome.ok) {
          this.#tell(`scopes:${outcome.failure}`, this.#input.reportScopes);
          return;
        }
      }
      await this.#publish(device, target);
      this.#input.talk?.look(device, target);
    })()
      .catch((error: unknown) => this.#tell(`scopes:threw:${error instanceof Error ? error.name : "NonError"}`, this.#input.reportScopes))
      .finally(() => {
        this.#completing = undefined;
      });
  }

  /**
   * Looks at the account's line and card and publishes what is missing, where the build does: once for a device while it stays
   * published, and again only after a while when something wasn't ready. Its own failures never stop anything else.
   */
  async #publish(device: AppDevice, target: BackendTarget): Promise<void> {
    const publish = this.#input.publish;
    const now = (this.#input.now ?? Date.now)();
    // published, and the chain lists no `peers` epoch newer than the one the card was published for
    const isDone = this.#publishedFor === device && device.peersEpochOf() === this.#publishedEpoch;
    if (publish === undefined || isDone || now < this.#publishAfter) {
      return;
    }
    await this.#look(publish, device, target);
  }

  /** One look, whenever it is asked for: what it came to is kept for `publishNow`, and decides when the next may run by itself. */
  async #look(publish: Publish, device: AppDevice, target: BackendTarget): Promise<void> {
    const now = (this.#input.now ?? Date.now)();
    this.#publishAfter = now + PUBLISH_AGAIN_MS;
    this.#lastLook = undefined;
    try {
      const outcome = await publish(device, target);
      this.#lastLook = outcome;
      if (outcome.state === "published") {
        this.#publishedFor = device;
        this.#publishedEpoch = device.peersEpochOf();
        // nothing waits: a device that takes this one's place (after a rotation, a move) is looked at when it first comes
        this.#publishAfter = 0;
        // nor do the talk keys, which had no line to publish a card under
        this.#input.talk?.again();
        return;
      }
      if (outcome.state === "broken") {
        this.#tell(`record:${outcome.why}`, this.#input.reportRecord);
        this.#publishAfter = now + PUBLISH_LATER_MS;
      } else if (outcome.again !== undefined) {
        // what the look itself asks for: a day after a check the person dismissed, an hour after a refusal, what the backend said
        this.#publishAfter = now + Math.max(outcome.again, PUBLISH_AGAIN_MS);
      }
    } catch (error) {
      this.#tell(`record:threw:${error instanceof Error ? error.name : "NonError"}`, this.#input.reportRecord);
    } finally {
      this.#looks += 1;
    }
  }

  /**
   * The look, now, for a person who asked for something that needs the account's line: no wait holds it back, a dismissed check's
   * included, since they asked again. Asks made together share one, and a look already under way answers for this one, so nobody is shown
   * the check twice. What it came to, or undefined where this build publishes nothing, there is no device, or it threw.
   */
  publishNow(target: BackendTarget): Promise<Published | undefined> {
    const publish = this.#input.publish;
    if (publish === undefined) {
      return Promise.resolve(undefined);
    }
    if (this.#asked === undefined) {
      const asked = this.#ask(publish, target).finally(() => {
        this.#asked = undefined;
      });
      this.#asked = asked;
    }
    return this.#asked;
  }

  async #ask(publish: Publish, target: BackendTarget): Promise<Published | undefined> {
    // any look that ends from here on answers this ask: one begun later, or the one on now
    const before = this.#looks;
    const isAnswered = (): boolean => this.#looks > before;
    await this.ready(target);
    // `ready` may have set one going, and another call may set the next: `#completing` is the one lock, so this device never races its own head
    while (this.#completing !== undefined) {
      await this.#completing;
    }
    if (isAnswered()) {
      return this.#lastLook;
    }
    // read after the waits: a device that moved, was replaced or was forgotten meanwhile is not the one held before them
    const device = this.#current;
    if (device === undefined) {
      return undefined;
    }
    if (device.movable) {
      // the move didn't land, or is still on: its keys are still to move, and the move adds a head of its own: nothing is signed with the old ones
      return { state: "waiting", why: "moving" };
    }
    // nothing is awaited since `#completing` was seen free, so it is still this one's to take
    this.#completing = this.#look(publish, device, target).finally(() => {
      this.#completing = undefined;
    });
    await this.#completing;
    this.#input.talk?.look(device, target);
    return this.#lastLook;
  }

  /**
   * Has the account's line and card looked at again at the next call: a card that went with a head and wasn't stored is sent again
   * (crypto objects spec, rule 348). A wait the person or the backend asked for still holds.
   */
  lookAgain(): void {
    this.#publishedFor = undefined;
  }

  /** Takes `device` as this device from now on, as a device that joined the account with the recovery words is; the one before closes. */
  async replace(device: AppDevice): Promise<void> {
    const before = await this.open();
    this.#opened = Promise.resolve(device);
    this.#current = device;
    before?.close();
    this.#observe();
  }

  /**
   * The core's part for a proof of the pinned server on the instance of the device open now (core/server/core.ts), so a proof that marks it marks that device
   * (crypto objects spec, rule 369); undefined while none is open, and nothing is opened for it.
   */
  serverCore(): ServerCore | undefined {
    return this.#current?.serverCore();
  }

  /** Lets go of the device opened here, if any: its keys leave the core's memory and what it stored stays, for the next install to open. */
  async close(): Promise<void> {
    const opened = this.#opened;
    this.#opened = undefined;
    this.#current = undefined;
    (await opened?.catch(() => undefined))?.close();
  }

  /**
   * Erases the current device here, its keys and its record, as its account was deleted: the next open makes a new device, as on a new
   * install, for whatever account comes next.
   */
  async forget(options: { readonly rotation?: "abandon" | "left_server" } = {}): Promise<void> {
    const device = await this.open();
    // first, and it may refuse (a rotation it keeps and hasn't seen through): the device then stays the current one, with nothing erased
    await device?.forget(options);
    this.#opened = undefined;
    this.#current = undefined;
    this.#lastMove = undefined;
    this.#observe();
  }

  /** Where this device's keys are and what an approval asks for, or undefined where the crypto core can't run. */
  async custody(): Promise<Custody | undefined> {
    return (await this.open())?.custody();
  }

  /**
   * What the chat signs with, once this device is ready: always the current device, so a move later on takes over sessions and approvals.
   * Each session (every connection, every rekey) tries the move again while it hasn't happened, and an approval waits for that try first, so
   * a yes is signed with the platform's presence key (Face ID, a fingerprint, the passcode) as soon as the phone has one.
   */
  async signer(target: BackendTarget, labels: AccountLabels | undefined, logged?: (intent: Uint8Array) => void): Promise<DeviceSigner | undefined> {
    const ready = await this.ready(target);
    if (ready === undefined) {
      return undefined;
    }
    const signerOf = (device: AppDevice) => device.signer(logged, labels, this.#input.peers === true ? { peers: true } : {});
    return {
      home: delegatedHome(() => (this.#current ?? ready).home(target, logged)),
      session: (activationKey) => {
        const device = this.#current;
        if (device?.movable === true) {
          void this.ready(target);
        }
        return device === undefined ? undefined : signerOf(device).session(activationKey);
      },
      subIntent: (activationKey, scope, confirmed, reason) => {
        const device = this.#current;
        return device === undefined ? undefined : signerOf(device).subIntent?.(activationKey, scope, confirmed, reason);
      },
      peers: {
        acted: () => this.#current?.peersMoments.acted(),
        front: (inFront) => this.#current?.peersMoments.front(inFront),
        dueAt: (reason) => this.#current?.peersMoments.dueAt(reason),
      },
      // a proven connection's nonce and checks are the current device's, on its own instance, and go with it
      connection: {
        opened: (origin) => this.#current?.openServerConnection(origin),
        check: (activationKey, proof) => this.#current?.checkServerProof(activationKey, proof) ?? { ok: false, code: "no_connection" },
        closed: () => this.#current?.closeServerConnection(),
      },
      approvals: {
        read: (action) => this.#current?.readAction(action, labels?.label),
        sign: async (card) => {
          const device = await this.ready(target);
          return device === undefined ? NOT_SIGNED : device.signApproval(card);
        },
        ...(labels === undefined ? {} : { subscribe: labels.subscribe }),
      },
    };
  }

  /** Appends to the Unlock Log as the current device. */
  logging(): LoggingDevice {
    const device = (): AppDevice => {
      if (this.#current === undefined) {
        throw new Error("no device is open");
      }
      return this.#current;
    };
    return {
      account: () => device().account(),
      logEntry: async (intent, at, pin) => device().logEntry(intent, at, pin),
      requestProof: (request) => device().requestProof(request),
      requestProofAsync: (request) => device().requestProofAsync(request),
    };
  }

  #observe(): void {
    const custody = this.#current?.custody();
    if (custody !== undefined) {
      this.#input.observe?.({ custody, ...(this.#lastMove === undefined ? {} : { lastMove: this.#lastMove }) });
    }
  }

  #tell(failure: string, report: ((failure: string) => void) | undefined): void {
    if (!this.#reported.has(failure)) {
      this.#reported.add(failure);
      report?.(failure);
    }
  }
}

/** Why opening failed, content-free: the device's own code (`keys:tag:TypeError`), or the error's class. */
function openFailure(error: unknown): string {
  if (error instanceof DeviceUnavailable && error.code !== undefined) {
    return error.code;
  }
  return error instanceof Error ? error.name : "NonError";
}
