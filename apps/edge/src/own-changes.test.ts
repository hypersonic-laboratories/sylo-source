// What the person filed or changed, kept for the look routines: content-free, bounded in number and in time, the newest change of a thing the one that counts.
import { describe, expect, it } from "vitest";
import { OWN_CHANGES_HOURS, OWN_CHANGES_MOST, OwnChanges } from "./own-changes.ts";

const HOUR = 3_600_000;
const memory = () => {
  const held = new Map<string, unknown>();
  return { held, kv: { get: (key: string) => held.get(key), put: (key: string, value: unknown) => void held.set(key, value) } };
};

describe("OwnChanges", () => {
  it("keeps a kind, an id and a time, and nothing the person wrote", () => {
    const { held, kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("note", "7", 1000);
    changes.record("todo", "t-1", 2000);
    expect(changes.pending(3000)).toEqual([
      { kind: "note", id: "7", at: 1000 },
      { kind: "todo", id: "t-1", at: 2000 },
    ]);
    for (const stored of held.values()) {
      expect(Object.keys((stored as object[])[0] as object).sort()).toEqual(["at", "id", "kind"]);
    }
  });

  it("holds one change for each kind and id, the newest", () => {
    const { kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("note", "7", 1000);
    changes.record("note", "8", 2000);
    changes.record("note", "7", 3000);
    changes.record("todo", "7", 4000);
    expect(changes.pending(5000).map((each) => `${each.kind}:${each.id}@${each.at}`)).toEqual(["note:8@2000", "note:7@3000", "todo:7@4000"]);
  });

  it("drops a change older than the hours it stays, told or not, and keeps the newest few", () => {
    const { kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("note", "old", 0);
    expect(changes.pending(OWN_CHANGES_HOURS * HOUR)).toHaveLength(1);
    expect(changes.pending(OWN_CHANGES_HOURS * HOUR + 1)).toEqual([]);
    for (let id = 0; id < OWN_CHANGES_MOST + 10; id += 1) {
      changes.record("note", String(id), 10 + id);
    }
    const kept = changes.pending(1000);
    expect(kept).toHaveLength(OWN_CHANGES_MOST);
    expect(kept[0]?.id).toBe("10");
    expect(kept.at(-1)?.id).toBe(String(OWN_CHANGES_MOST + 9));
  });

  it("drops a change once a message told it, unless the thing was changed again after it was read", () => {
    const { kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("note", "7", 1000);
    changes.record("note", "8", 2000);
    changes.record("todo", "t-1", 3000);
    // the run read at 2500; note 8 was changed again at 2600, before the message went out
    changes.record("note", "8", 2600);
    changes.told(
      [
        { id: "7", at: 2500 },
        { id: "8", at: 2500 },
      ],
      4000,
    );
    expect(changes.pending(4000).map((each) => `${each.kind}:${each.id}@${each.at}`)).toEqual(["note:8@2600", "todo:t-1@3000"]);
    changes.told([], 4000);
    expect(changes.pending(4000)).toHaveLength(2);
  });

  it("reads a stored value it does not recognise as nothing", () => {
    const { held, kv } = memory();
    held.set("own.changes", [
      { kind: "mail", id: "1", at: 1 },
      { kind: "note", id: "", at: 1 },
      { kind: "note", id: "2", at: "x" },
      7,
      { kind: "note", id: "3", at: 5 },
    ]);
    expect(new OwnChanges(kv).pending(10)).toEqual([{ kind: "note", id: "3", at: 5 }]);
    held.set("own.changes", "nope");
    expect(new OwnChanges(kv).pending(10)).toEqual([]);
  });

  it("keeps the cards told as a set of its own: kind, id and time alone, with no change needed, newest per thing, two days, the newest 256", () => {
    const { held, kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("note", "7", 1500);
    changes.carded("todo", "t-1", 2000);
    changes.carded("reminder", "r-1", 2500);
    changes.carded("todo", "t-1", 3000);
    // the change entries are untouched by a card, and a card needs no change entry
    expect(changes.pending(4000)).toEqual([{ kind: "note", id: "7", at: 1500 }]);
    expect(changes.cardedSet(4000)).toEqual([
      { kind: "reminder", id: "r-1", at: 2500 },
      { kind: "todo", id: "t-1", at: 3000 },
    ]);
    expect(Object.keys((held.get("own.carded") as object[])[0] as object).sort()).toEqual(["at", "id", "kind"]);
    // a change is carded when its card was told at or after it; a newer change of the same thing is not
    changes.record("todo", "t-1", 2000);
    expect(changes.isCarded("todo", "t-1", 2000, 4000)).toBe(true);
    expect(changes.isCarded("todo", "t-1", 3500, 4000)).toBe(false);
    expect(changes.isCarded("note", "7", 1500, 4000)).toBe(false);
    // two days, and the newest 256
    expect(changes.cardedSet(3000 + 48 * HOUR + 1)).toEqual([]);
    for (let index = 0; index < 300; index += 1) {
      changes.carded("todo", `many-${index}`, 10_000 + index);
    }
    expect(changes.cardedSet(11_000)).toHaveLength(256);
    expect(changes.cardedSet(11_000).at(-1)?.id).toBe("many-299");
  });

  it("a told entry that names its kind drops that kind's change alone, though a note and a to-do share a number", () => {
    const { kv } = memory();
    const changes = new OwnChanges(kv);
    changes.record("todo", "2", 1000);
    changes.record("note", "2", 1000);
    changes.told([{ id: "2", kind: "todo", at: 2000 }], 3000);
    expect(changes.pending(3000)).toEqual([{ kind: "note", id: "2", at: 1000 }]);
    changes.told([{ id: "2", at: 2000 }], 3000);
    expect(changes.pending(3000)).toEqual([]);
  });
});
