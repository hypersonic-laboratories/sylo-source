// What a dev user's reset keeps of their Sylo's storage (`clearForDev`): when the storage began, and every record that time guards, so the reset
// is not a loss of storage (crypto objects spec, rules 79 and 100). The approvals' uses stay, so no approval used before the reset is taken
// again, and the start stays with them, so an approval signed at once after it is taken; the cancel records stay, as a kept start tells devices
// nothing to send again. Everything else goes with the wipe. A real loss keeps none of it, and its new start refuses for two minutes every
// approval that may have been used before it. Only the dev reset calls this: production has no reset, and a purge keeps nothing.
import { STORAGE_START_KEY } from "./approvals.ts";

/** The storage start, and each guarded table as the storage made it, with its rows and how a row goes back. */
export interface KeptAcrossReset {
  readonly start: number;
  readonly tables: readonly { readonly name: string; readonly create: string; readonly insert: string; readonly rows: readonly SqlStorageValue[][] }[];
}

/**
 * The records the storage start guards, by table, and how a row is put back: a use counted again since the read keeps the higher count, and a
 * cancel record is one whatever came since. A table is made again from its own statement in the storage, so its shape never drifts from here.
 */
const GUARDED = Object.freeze([
  {
    name: "approval_uses",
    columns: "approval, used",
    insert: "INSERT INTO approval_uses (approval, used) VALUES (?, ?) ON CONFLICT (approval) DO UPDATE SET used = max(used, excluded.used)",
  },
  { name: "cancel_records", columns: "names, target", insert: "INSERT INTO cancel_records (names, target) VALUES (?, ?) ON CONFLICT DO NOTHING" },
] as const);

/** What the wipe keeps, read just before it; none when the storage holds no start, as then nothing it holds is guarded by one. */
export function keptAcrossReset(storage: DurableObjectStorage): KeptAcrossReset | undefined {
  const start: unknown = storage.kv.get(STORAGE_START_KEY);
  if (typeof start !== "number") {
    return undefined;
  }
  const tables: KeptAcrossReset["tables"][number][] = [];
  for (const table of GUARDED) {
    const made: unknown = storage.sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table.name).toArray()[0]?.sql;
    if (typeof made === "string") {
      tables.push({ name: table.name, create: made, insert: table.insert, rows: [...storage.sql.exec(`SELECT ${table.columns} FROM ${table.name}`).raw()] });
    }
  }
  return { start, tables };
}

/**
 * Puts it back into the emptied storage in one transaction, the start only with all its records: a failure leaves the storage empty, which
 * then takes a new start and refuses what may have been used before, as after a real loss. True when it was put back.
 */
export function restoreAfterReset(storage: DurableObjectStorage, kept: KeptAcrossReset): boolean {
  try {
    storage.transactionSync(() => {
      for (const table of kept.tables) {
        // Made again only where nothing made it since the wipe: a desk starting meanwhile makes it as the storage had it.
        if (storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table.name).toArray().length === 0) {
          storage.sql.exec(table.create);
        }
        for (const row of table.rows) {
          storage.sql.exec(table.insert, ...row);
        }
      }
      storage.kv.put(STORAGE_START_KEY, kept.start);
    });
    return true;
  } catch {
    return false;
  }
}
