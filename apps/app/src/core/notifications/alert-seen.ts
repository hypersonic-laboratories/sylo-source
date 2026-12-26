// The messages whose chat alerts this phone drew lately, by the message's id (the chats spec's alerts: the newest 1,000 for 150 minutes), so a push the
// service sends again, or one replayed by whoever carried it, never shows its words twice. An alert opens only within 75 minutes of its time either way of
// the phone's clock, so in 150 minutes no copy of it can still open; the list holds far more than a busy hour brings (120 alerts an hour from each sender).
// Kept in the app's own storage, apart from the notices' ids (./notice-seen.ts), which our server picks. Storage that throws reads as not seen, which only
// means a repeat may show once more. Nothing else an alert said is kept here.
import { createMMKV, type MMKV } from "react-native-mmkv";

/** How long an id is kept, and the most kept. */
export const ALERT_KEEP_MS = 150 * 60_000;
export const ALERTS_KEPT = 1000;

type Seen = { readonly id: string; readonly at: number };

/** Where the list is kept: the app's storage, or a test's. */
export interface SeenStore {
  get(): string | undefined;
  set(text: string): void;
}

let kv: MMKV | undefined;
const appStore: SeenStore = {
  get: () => {
    kv ??= createMMKV({ id: "sylo-push" });
    return kv.getString("alerts-seen");
  },
  set: (text) => {
    kv ??= createMMKV({ id: "sylo-push" });
    kv.set("alerts-seen", text);
  },
};

function read(store: SeenStore, now: number): Seen[] {
  try {
    const parsed: unknown = JSON.parse(store.get() ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter(
          (each): each is Seen =>
            typeof each === "object" && each !== null && typeof each.id === "string" && typeof each.at === "number" && Math.abs(now - each.at) <= ALERT_KEEP_MS,
        )
      : [];
  } catch {
    return [];
  }
}

export function seenAlert(id: string, now = Date.now(), store: SeenStore = appStore): boolean {
  return read(store, now).some((each) => each.id === id);
}

export function rememberAlert(id: string, now = Date.now(), store: SeenStore = appStore): void {
  try {
    store.set(JSON.stringify([...read(store, now).filter((each) => each.id !== id), { id, at: now }].slice(-ALERTS_KEPT)));
  } catch {
    // nowhere to remember it
  }
}
