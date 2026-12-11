// The notice ids this phone drew lately, so a push sent again (or replayed by whoever carried it) is not shown as new. Each is kept as long as its
// notice could still show words (NOTICE_MAX_AGE_MS either way of the phone's clock, and a little more), so within that time no replay gets past
// it however many came since; past it, the notice's own time stops a replay. A small list in the app's own storage; storage that throws reads as
// not seen, which only means a repeat may show once more.
import { NOTICE_MAX_AGE_MS } from "@sylo/protocol/client/notice";
import { createMMKV, type MMKV } from "react-native-mmkv";

/** How long an id is kept, and the most kept: far more than the notices the edge may ask for in that time (20 an hour while unread). */
const KEEP_MS = 2 * NOTICE_MAX_AGE_MS + 60_000;
const KEPT = 512;
let kv: MMKV | undefined;

type Seen = { readonly nid: string; readonly at: number };

function read(now: number): Seen[] {
  try {
    kv ??= createMMKV({ id: "sylo-push" });
    const parsed: unknown = JSON.parse(kv.getString("seen") ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter(
          (each): each is Seen =>
            typeof each === "object" && each !== null && typeof each.nid === "string" && typeof each.at === "number" && Math.abs(now - each.at) <= KEEP_MS,
        )
      : [];
  } catch {
    return [];
  }
}

export function seenNotice(nid: string, now = Date.now()): boolean {
  return read(now).some((each) => each.nid === nid);
}

export function rememberNotice(nid: string, now = Date.now()): void {
  try {
    kv ??= createMMKV({ id: "sylo-push" });
    kv.set("seen", JSON.stringify([...read(now).filter((each) => each.nid !== nid), { nid, at: now }].slice(-KEPT)));
  } catch {
    // nowhere to remember it
  }
}
