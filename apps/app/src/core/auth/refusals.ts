// The backend refusing the session's tokens: a 401 on `/auth/token`, or on any call made with them, and your Sylo saying the backend holds no
// such account (the chat store's `onAccountGone`). After an account's purge those are the first signs the app gets, so the deletion's core
// hears every one and reads the deletion at once (core/deletion/deletion-core.ts). Each is only a cue to read again: what it means is decided
// by that read and the deletion this device checked, never here.
import { appLog } from "../diagnostics/app-log.ts";
import { watchRequests } from "../diagnostics/net-watch.ts";
import type { FetchFn } from "./sign-in-client.ts";

export class SessionRefusals {
  readonly #listeners = new Set<() => void>();

  /** Hears each 401 until the returned function is called. */
  listen(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * `fetchFn`, the platform's unless given, telling the listeners of each answer it gets with status 401. Every call that fails goes in the app's
   * log as it is the one place all the backend's calls pass.
   */
  watching(fetchFn: FetchFn = (url, init) => fetch(url, init)): FetchFn {
    return watchRequests(async (url, init) => {
      const response = await fetchFn(url, init);
      if (response.status === 401) {
        this.tell();
      }
      return response;
    }, appLog);
  }

  /** Tells the listeners of a refusal heard outside a `fetch`: your Sylo's word that the backend holds no such account. */
  tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
