// Storage faults for Hub apps on staging: a per-app queue of refusals that `sylo.kv` and `sylo.files` answer before they touch the store, for the next N calls. They let the
// storage refusals an app is told (`drive_full`, `too_large`, `not_found`, `rate_limited`, `unavailable`) be made on demand, so a first-party app, and later the Hub's review of
// any app, can be shown to answer each one. Set only through the staging dev route (`POST /dev/app-faults`, dev-app-faults.ts), and built only where the dev routes exist: a
// production object has no queue, and its calls never look for one.
import { appError, type StorageRefusal } from "../files/storage-refusal.ts";
import type { FilesApi, KvApi } from "./sandbox.ts";

/** The most faults one app holds at a time, and the most apps with any: a fault is a test aid, never a standing state. */
export const MAX_FAULTS_PER_APP = 50;
export const MAX_FAULT_APPS = 16;

export class AppFaults {
  readonly #queues = new Map<string, { refusal: StorageRefusal; left: number }>();

  /** Queues `count` calls (1 to `MAX_FAULTS_PER_APP`) to be refused with `refusal`, replacing what the app had queued. `full` when too many apps hold faults. */
  arm(app: string, refusal: StorageRefusal, count: number): "armed" | "full" {
    if (!this.#queues.has(app) && this.#queues.size >= MAX_FAULT_APPS) {
      return "full";
    }
    this.#queues.set(app, { refusal, left: Math.min(MAX_FAULTS_PER_APP, Math.max(1, Math.trunc(count))) });
    return "armed";
  }

  /** The refusal the app's next storage call is answered with, taking one from the queue; undefined when it holds none. */
  take(app: string): StorageRefusal | undefined {
    const queued = this.#queues.get(app);
    if (queued === undefined) {
      return undefined;
    }
    queued.left -= 1;
    if (queued.left <= 0) {
      this.#queues.delete(app);
    }
    return queued.refusal;
  }

  /** How many calls of the app are still to be refused. */
  pending(app: string): number {
    return this.#queues.get(app)?.left ?? 0;
  }

  /** Drops the app's faults, or everyone's. */
  clear(app?: string): void {
    if (app === undefined) {
      this.#queues.clear();
    } else {
      this.#queues.delete(app);
    }
  }
}

/** A storage call, refused first when the app has a fault queued and made as it always was when it has none (`faults` undefined in production). */
export function faulted<T>(faults: AppFaults | undefined, app: string, call: () => Promise<T>): Promise<T> {
  const refusal = faults?.take(app);
  return refusal === undefined ? call() : Promise.reject(appError(refusal));
}

/** The saved items an app is handed, each call faulted first. */
export function faultedKv(api: KvApi, faults: AppFaults | undefined, app: string): KvApi {
  return {
    get: (key) => faulted(faults, app, () => api.get(key)),
    set: (key, value) => faulted(faults, app, () => api.set(key, value)),
    delete: (key) => faulted(faults, app, () => api.delete(key)),
    list: (prefix) => faulted(faults, app, () => api.list(prefix)),
  };
}

/** The app's own files an app is handed, each call faulted first. */
export function faultedFiles(api: FilesApi, faults: AppFaults | undefined, app: string): FilesApi {
  return {
    put: (bytes, options) => faulted(faults, app, () => api.put(bytes, options)),
    read: (id) => faulted(faults, app, () => api.read(id)),
    list: () => faulted(faults, app, () => api.list()),
    remove: (id) => faulted(faults, app, () => api.remove(id)),
    given: () => faulted(faults, app, () => api.given()),
  };
}
