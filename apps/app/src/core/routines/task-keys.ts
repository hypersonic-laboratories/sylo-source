// This device's part in a task's own key (client protocol, rules 1022 to 1027; key release spec, rules 69 to 72): an open `task_key` heard live on this
// connection (never one replayed at start: the person asked for the job moments ago, or the sheet is not theirs) is signed with the presence key, whose
// platform check is the whole prompt, and answered with the intent once its deposit is put; a cancel or a device that cannot sign answers with a decline;
// `held` is kept so a task can say it keeps going while the person is away; `ended` has the intent cancelled, a statement the routines' device keeps until
// the edge's route answers. An intent signed that the edge does not keep (another device answered, the request closed while the sheet was open, the
// connection could not carry it) is cancelled the same way, so no live intent is left that nothing holds. No screen of its own.
import type { TaskKeyFrame } from "@sylo/protocol/client/frames";
import type { TaskKeyEvent } from "../chat/store.ts";
import { mayNameLogins } from "../vault/pod-copy.ts";
import type { CancelSent, Prepared } from "./routine-device.ts";

/** What the core needs of the chat's connection: the task key frames, its runs' titles, and the two answers a device gives. */
export interface TaskKeysChat {
  getSnapshot(): { readonly runs: readonly { readonly runId: string; readonly title: string }[] };
  /** The intents whose tasks ended, for a core that started after they were heard. An open request is never kept: it is heard live or not at all. */
  readonly endedTaskKeys: readonly TaskKeyFrame[];
  /** The runs that keep working while no device is there, with the time their key ends. */
  readonly heldTasks: ReadonlyMap<string, number>;
  /** Whether the copies of "On its own" logins are kept on this connection (capability `vault_pod`): a task key names `logins` only where they are. */
  readonly takesVaultPod?: boolean;
  /** The list of copies the connection was told last: `on` is false where this Sylo keeps none. */
  readonly podLoginsHeard?: { readonly on: boolean; readonly makes?: true } | undefined;
  onTaskKeys(listener: (event: TaskKeyEvent) => void): () => void;
  /** False when the connection could not carry it (nothing was sent). */
  sendTaskIntent(requestId: string, intent: string): boolean;
  declineTaskKey(requestId: string): void;
}

/** What the core needs of the routines' device: `RoutineDevice` has both. */
export interface TaskKeysDevice {
  signTask(ask: { readonly task: string; readonly scopes: readonly string[]; readonly days: number; readonly title?: string }): Promise<Prepared>;
  cancel(target: { readonly intent: string }): Promise<CancelSent>;
}

export interface TaskKeysSnapshot {
  /** The runs that keep working while the person is away, by run id, with when that stops. */
  readonly held: ReadonlyMap<string, number>;
}

export class TaskKeysCore {
  readonly #chat: TaskKeysChat;
  readonly #device: TaskKeysDevice;
  readonly #listeners = new Set<() => void>();
  readonly #stopHearing: () => void;
  #snapshot: TaskKeysSnapshot;
  /** Each request this run of the app answered or began to answer: a request is answered once. */
  readonly #answered = new Set<string>();
  /** The requests closed while this device's check was open: nothing is sent for them. */
  readonly #closed = new Set<string>();
  /** The id of the intent this device sent for each request, so a `closed` that names another (or no) intent has it cancelled. */
  readonly #sent = new Map<string, string>();
  /** The intents this run of the app sent a cancel for. */
  readonly #cancelled = new Set<string>();
  #ended = false;

  /** Whether the person has a login that says "On its own"; absent where this device holds no Vault, which never names `logins`. */
  readonly #ownLogin: (() => Promise<boolean>) | undefined;

  constructor(chat: TaskKeysChat, device: TaskKeysDevice, ownLogin?: () => Promise<boolean>) {
    this.#chat = chat;
    this.#device = device;
    this.#ownLogin = ownLogin;
    this.#snapshot = { held: chat.heldTasks };
    this.#stopHearing = chat.onTaskKeys((event) => this.#heard(event.key));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): TaskKeysSnapshot => this.#snapshot;

  /**
   * Takes up what the chat heard before this core was there: tasks that ended, the held ones. A request that opened before it is not taken up: nobody just
   * asked for that job on this connection. The cancels wait for `after` (the routines' core sending its kept statements again), which writes the same list.
   */
  start(after: Promise<unknown> = Promise.resolve()): void {
    this.#hold();
    void after
      .catch(() => undefined)
      .then(() => {
        for (const key of this.#chat.endedTaskKeys) {
          if (!this.#isDisposed()) {
            this.#heard(key);
          }
        }
      });
  }

  /** Read through a method: the flag moves while a check is open, which the types of a field can't see. */
  #isDisposed(): boolean {
    return this.#ended;
  }

  dispose(): void {
    this.#ended = true;
    this.#stopHearing();
    this.#listeners.clear();
  }

  #heard(key: TaskKeyFrame): void {
    if (key.state === "open") {
      void this.#sign(key);
    } else if (key.state === "closed" && key.requestId !== undefined) {
      this.#closed.add(key.requestId);
      this.#settled(key.requestId, key);
    } else if (key.state === "ended" && key.intent !== undefined) {
      this.#cancel(key.intent);
    }
    this.#hold();
  }

  /** Mirrors the chat's held runs, which it clears on `ended` and when a run ends. */
  #hold(): void {
    const held = this.#chat.heldTasks;
    if (held !== this.#snapshot.held) {
      this.#snapshot = { held };
      for (const listener of this.#listeners) {
        listener();
      }
    }
  }

  /**
   * Signs the intent for an open request, deposit put and logged first (key release spec, rule 38), and sends it. The person cancelling the check, a device that
   * cannot make it or has no deposit to put, or a signature that fails sends the decline instead. The title the check names is the run's, when the chat has it.
   */
  async #sign(key: TaskKeyFrame): Promise<void> {
    const { requestId, task, scopes, days } = key;
    if (requestId === undefined || task === undefined || scopes === undefined || days === undefined || this.#answered.has(requestId)) {
      return;
    }
    this.#answered.add(requestId);
    // `logins` is named only for a person who has a login that says "On its own", on a connection that keeps the copies (key release spec, rule 70): otherwise this
    // device signs the key without it, which the edge takes (the task then runs with no copy to fill from), and still never names `vault`.
    const named = scopes.includes("logins") && !(await this.#mayNameLogins()) ? scopes.filter((scope) => scope !== "logins") : scopes;
    const title = this.#chat
      .getSnapshot()
      .runs.find((run) => run.runId === key.run)
      ?.title.trim();
    const prepared = await this.#device
      .signTask({ task, scopes: named, days, ...(title === undefined || title === "" ? {} : { title }) })
      .catch((): Prepared => ({ ok: false, code: "failed" }));
    if (prepared.ok) {
      // Closed while the sheet was open, or this core is gone: nothing is sent, and the intent just signed is cancelled, as a signed intent is never left live
      // for a request that did not keep it (rule 1024).
      if (this.#isDisposed() || this.#closed.has(requestId)) {
        this.#cancel(prepared.id);
        return;
      }
      this.#sent.set(requestId, prepared.id);
      if (!this.#chat.sendTaskIntent(requestId, prepared.intent)) {
        this.#cancel(prepared.id);
      }
    } else {
      this.#decline(requestId);
    }
  }

  /** Says this device signs nothing for the request, unless it closed while the check was open or this core is gone. */
  #decline(requestId: string): void {
    if (!this.#isDisposed() && !this.#closed.has(requestId)) {
      this.#chat.declineTaskKey(requestId);
    }
  }

  /** Whether this device may sign an intent that names `logins`: the connection keeps the copies and the person has a login that says "On its own". */
  async #mayNameLogins(): Promise<boolean> {
    return mayNameLogins(this.#chat, this.#ownLogin);
  }

  /**
   * A request closed: the intent this device sent for it stands only when the server says it kept that one (`taken` naming its id). Any other word (another
   * device's, a refusal, the run's end, the minutes passing) leaves it unheld, and it is cancelled.
   */
  #settled(requestId: string, key: TaskKeyFrame): void {
    const mine = this.#sent.get(requestId);
    if (mine !== undefined && !(key.code === "taken" && key.intent === mine)) {
      this.#cancel(mine);
    }
  }

  /** Cancels a task's intent by its id, once: the statement is kept by the routines' device until the edge's route answers, across restarts. */
  #cancel(intent: string): void {
    if (!this.#cancelled.has(intent)) {
      this.#cancelled.add(intent);
      void this.#device.cancel({ intent });
    }
  }
}
