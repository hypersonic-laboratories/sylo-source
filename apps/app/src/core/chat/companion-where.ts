// A Sylo web page in Chrome with the Sylo extension says which computer it runs on, once each time its connection opens (client protocol, rule 1103).
// The extension is asked at most once per open connection, and only on the web: any other browser, or none answering, says nothing and is named as before.
import { askExtensionWhere, type WebWhere } from "../web-where/ask-extension.ts";

/** What the page needs of the chat store. */
export interface WhereStore {
  getSnapshot(): { readonly isOpen: boolean; readonly isCompanion?: true };
  subscribe(listener: () => void): () => void;
  companionWhere(machine: string, computer?: string): boolean;
}

/** Asks the extension each time `store` opens as a browser's companion and tells the edge what it answers; returns what stops it. */
export function keepWhere(store: WhereStore, ask: () => Promise<WebWhere | undefined> = askExtensionWhere): () => void {
  let wasOpen = false;
  let stopped = false;
  const check = (): void => {
    const { isOpen, isCompanion } = store.getSnapshot();
    if (isCompanion !== true || isOpen === wasOpen) {
      return;
    }
    wasOpen = isOpen;
    if (!isOpen) {
      return;
    }
    void ask().then((where) => {
      if (where !== undefined && !stopped && store.getSnapshot().isOpen) {
        store.companionWhere(where.machine, where.computer);
      }
    });
  };
  const unsubscribe = store.subscribe(check);
  check();
  return () => {
    stopped = true;
    unsubscribe();
  };
}
