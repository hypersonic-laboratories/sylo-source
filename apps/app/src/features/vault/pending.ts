/**
 * The deletes that are waiting out their Undo window, kept on this device so a reload or a relaunch inside the window does not bring the item
 * back: the ids alone (content-free), read when the Vault links in, and finished then. A delete the person undid, or one that went, leaves it.
 *
 *   const pending = pendingDeletes("logins", deviceStore());
 *   await pending.load()   // → Set of ids still to delete
 *   pending.add(id) · pending.drop(id)
 */
import type { DeviceStore } from "@/core/platform/device-store";

export type PendingDeletes = {
  load: () => Promise<Set<string>>;
  add: (id: string) => void;
  drop: (id: string) => void;
};

export function pendingDeletes(part: "logins" | "cards", store: DeviceStore): PendingDeletes {
  const key = `sylo.vault.pending-delete.${part}`;
  // written whole, in order, so a drop never lands before the add it follows
  const held = new Set<string>();
  let writing: Promise<void> = Promise.resolve();
  const write = () => {
    const text = JSON.stringify([...held]);
    writing = writing.then(() => (held.size === 0 ? store.delete(key) : store.set(key, text))).catch(() => undefined);
  };
  return {
    load: async () => {
      try {
        const text = await store.get(key);
        const ids: unknown = text === undefined ? [] : JSON.parse(text);
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") held.add(id);
      } catch {
        // an unreadable note is no pending delete
      }
      return new Set(held);
    },
    add: (id) => {
      held.add(id);
      write();
    },
    drop: (id) => {
      held.delete(id);
      write();
    },
  };
}
