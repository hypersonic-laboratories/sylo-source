/**
 * Code was Remote: what it keeps in the device's settings store lies under `sylo.code.*` now, and `sylo.remote.*` is where an older build left it.
 * `readMoved` reads the new key, else moves the old one across (written under the new key, removed), so a person's choices survive the rename and the
 * old key is never read twice.
 */
import { kv } from "@/state/storage";

export function readMoved(key: string, oldKey: string): string | undefined {
  const now = kv.getString(key);
  const old = kv.getString(oldKey);
  if (old === undefined) return now;
  if (now === undefined) kv.set(key, old);
  kv.remove(oldKey);
  return now ?? old;
}
