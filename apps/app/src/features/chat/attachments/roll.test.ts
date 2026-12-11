import { describe, expect, it } from "vitest";
import type { RecentPhoto } from "./pick-types";

import {
  accessFrom,
  allowRoll,
  chosenPhotos,
  libraryPermissions,
  libraryRollAvailable,
  newestFirst,
  type PhotoAccess,
  photoTime,
  ROLL_GAP,
  ROLL_MIN_ACROSS,
  readRoll,
  rollItems,
  sheetLayout,
  TAP_GUARD_MS,
  tapsAccepted,
  tileSize,
  tilesAcross,
  toggleChoice,
} from "./roll";

describe("the photo permission as the system answers it", () => {
  it("is granted when the person allowed all photos", () => {
    expect(accessFrom({ granted: true, canAskAgain: true, accessPrivileges: "all" })).toBe("granted");
    expect(accessFrom({ granted: true, canAskAgain: true })).toBe("granted");
  });

  it("is limited when the person allowed only some photos", () => {
    expect(accessFrom({ granted: true, canAskAgain: true, accessPrivileges: "limited" })).toBe("limited");
  });

  it("is denied when refused and not to be asked again, undetermined while it may still be asked", () => {
    expect(accessFrom({ granted: false, canAskAgain: false, accessPrivileges: "none" })).toBe("denied");
    expect(accessFrom({ granted: false, canAskAgain: true })).toBe("undetermined");
  });
});

describe("the sheet by the photo permission", () => {
  it("shows the roll over a row of choices when access is granted and there are photos", () => {
    expect(sheetLayout("granted", 12)).toEqual({ roll: "photos", choices: "row" });
  });

  it("shows only the photos allowed when access is limited, the same roll", () => {
    expect(sheetLayout("limited", 3)).toEqual({ roll: "photos", choices: "row" });
  });

  it("shows the strip with an allow tile when access is denied", () => {
    expect(sheetLayout("denied", null)).toEqual({ roll: "allow", choices: "row" });
    expect(sheetLayout("denied", 12)).toEqual({ roll: "allow", choices: "row" });
  });

  it("shows no roll where a page or a build cannot read photos", () => {
    expect(sheetLayout("unavailable", null)).toEqual({ roll: "nothing", choices: "list" });
  });

  it("shows no roll for a library with none in it, and the strip with an allow tile before the system is asked", () => {
    expect(sheetLayout("granted", 0)).toEqual({ roll: "nothing", choices: "list" });
    expect(sheetLayout("undetermined", null)).toEqual({ roll: "allow", choices: "row" });
  });

  it("keeps the roll's room while the permission is read and the photos listed, so the sheet does not jump", () => {
    expect(sheetLayout(null, null)).toEqual({ roll: "checking", choices: "row" });
    expect(sheetLayout("granted", null)).toEqual({ roll: "checking", choices: "row" });
    expect(sheetLayout("limited", null)).toEqual({ roll: "checking", choices: "row" });
  });
});

describe("the newest photos", () => {
  it("are newest first by date taken, a photo with none by when its file was written", () => {
    const assets = [
      { id: "old", creationTime: 100 },
      { id: "pushed", creationTime: 0, modificationTime: 900 },
      { id: "new", creationTime: 500, modificationTime: 10 },
    ];
    expect(photoTime(assets[1] ?? {})).toBe(900);
    expect(newestFirst(assets, 10).map((a) => a.id)).toEqual(["pushed", "new", "old"]);
  });

  it("list a photo read both ways once, and no more than asked", () => {
    const a = { id: "a", creationTime: 3 };
    const b = { id: "b", creationTime: 2 };
    expect(newestFirst([a, b, { ...a }, b], 10).map((x) => x.id)).toEqual(["a", "b"]);
    expect(newestFirst([a, b], 1).map((x) => x.id)).toEqual(["a"]);
  });
});

describe("choosing photos in the roll", () => {
  it("numbers them in the order tapped, and a second tap takes one back", () => {
    let chosen: string[] = [];
    for (const id of ["c", "a", "b"]) chosen = toggleChoice(chosen, id, 6).next;
    expect(chosen).toEqual(["c", "a", "b"]);
    expect(toggleChoice(chosen, "a", 6)).toEqual({ next: ["c", "b"], full: false });
  });

  it("refuses one more than the message has room for, leaving the choice as it was", () => {
    expect(toggleChoice(["a", "b"], "c", 2)).toEqual({ next: ["a", "b"], full: true });
    expect(toggleChoice(["a", "b"], "a", 2).full).toBe(false);
  });

  it("hands on the chosen in the order chosen, dropping one that left the roll", () => {
    const photos = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(chosenPhotos(["c", "x", "a"], photos)).toEqual([{ id: "c" }, { id: "a" }]);
  });
});

describe("the roll's tiles", () => {
  it("fit three and a bit across a phone's sheet, so one is cut off at the edge", () => {
    const side = tileSize(390);
    expect(side * (ROLL_MIN_ACROSS + 0.4)).toBeGreaterThan(380);
    expect(side * 3 + ROLL_GAP * 3).toBeLessThan(390);
    expect(side * 4 + ROLL_GAP * 4).toBeGreaterThan(390);
  });

  it("show more photos as the width grows, with one always cut off at the edge", () => {
    let before = 0;
    for (const width of [288, 324, 390, 520, 568, 700, 1000]) {
      const side = tileSize(width);
      const whole = tilesAcross(width);
      expect(whole, `${width}`).toBeGreaterThanOrEqual(before);
      before = whole;
      expect(whole * (side + ROLL_GAP), `${width}`).toBeLessThan(width);
      expect((whole + 1) * (side + ROLL_GAP), `${width}`).toBeGreaterThan(width);
    }
    expect(tilesAcross(324)).toBe(3);
    expect(tilesAcross(568)).toBeGreaterThanOrEqual(5);
  });

  it("never fall under a tappable size", () => {
    for (const width of [200, 288, 320]) expect(tileSize(width)).toBeGreaterThanOrEqual(72);
  });
});

describe("whether this build has a photo roll", () => {
  it("has none in a store build of Android, which declares no photo permission: Photos is the system's own picker", () => {
    expect(libraryRollAvailable("android", true, true)).toBe(false);
  });

  it("keeps it in every other build with the module: a store build of iOS, and Android that is not for a store", () => {
    expect(libraryRollAvailable("ios", true, true)).toBe(true);
    expect(libraryRollAvailable("android", false, true)).toBe(true);
    expect(libraryRollAvailable("ios", false, true)).toBe(true);
  });

  it("has none where the module is not in the binary", () => {
    expect(libraryRollAvailable("ios", false, false)).toBe(false);
    expect(libraryRollAvailable("android", false, false)).toBe(false);
  });
});

describe("opening the sheet", () => {
  const photo = { id: "1", uri: "file:///1.jpg", width: 10, height: 10, name: "1.jpg" };
  /** A phone's photo roll that has never been asked, counting what is asked of the system. */
  const fresh = (access: PhotoAccess) => {
    const calls = { ask: 0, newest: 0 };
    const source = {
      available: () => true,
      access: async () => access,
      ask: async (): Promise<PhotoAccess> => {
        calls.ask += 1;
        return "granted";
      },
      newest: async () => {
        calls.newest += 1;
        return [photo];
      },
    };
    return { source, calls };
  };

  it("asks the system for nothing on a phone that has never been asked: the tap on + only shows the sheet", async () => {
    const { source, calls } = fresh("undetermined");
    const read = await readRoll(source);
    expect(calls.ask).toBe(0);
    expect(read).toEqual({ access: "undetermined", photos: null });
  });

  it("lists the newest photos, still asking nothing, when the person already allowed them", async () => {
    const { source, calls } = fresh("granted");
    const read = await readRoll(source);
    expect(calls.ask).toBe(0);
    expect(read.photos).toEqual([photo]);
  });

  it("asks only when the person chooses Recent photos, then lists the newest if they allowed it", async () => {
    const { source, calls } = fresh("undetermined");
    const read = await allowRoll(source);
    expect(calls.ask).toBe(1);
    expect(read).toEqual({ access: "granted", photos: [photo] });
  });

  it("lists nothing when the person refuses", async () => {
    const { source } = fresh("undetermined");
    const read = await allowRoll({ ...source, ask: async () => "denied" });
    expect(read).toEqual({ access: "denied", photos: null });
  });

  it("has no roll and asks nothing where there is no library (the web, a store build of Android)", async () => {
    const { source, calls } = fresh("undetermined");
    const read = await readRoll({ ...source, available: () => false });
    expect(calls.ask).toBe(0);
    expect(read).toEqual({ access: "unavailable", photos: null });
  });
});

describe("the sheet's tap guard", () => {
  it("ignores taps for the moment after it opens, so a second tap on the + cannot land on a tile", () => {
    expect(tapsAccepted(1000, 1000)).toBe(false);
    expect(tapsAccepted(1000, 1000 + TAP_GUARD_MS - 1)).toBe(false);
  });

  it("takes taps once it has settled, about a quarter of a second", () => {
    expect(tapsAccepted(1000, 1000 + TAP_GUARD_MS)).toBe(true);
    expect(tapsAccepted(1000, 5000)).toBe(true);
    expect(TAP_GUARD_MS).toBeGreaterThanOrEqual(250);
    expect(TAP_GUARD_MS).toBeLessThanOrEqual(300);
  });
});

describe("the library permission the roll uses", () => {
  const granted = { granted: true, canAskAgain: true, accessPrivileges: "all" as const };
  const make = () => {
    const calls: string[] = [];
    const library = {
      getPermissionsAsync: async (_writeOnly: boolean, _permissions: "photo"[]) => {
        calls.push("get");
        return granted;
      },
      requestPermissionsAsync: async (_writeOnly: boolean, _permissions: "photo"[]) => {
        calls.push("request");
        return granted;
      },
    };
    const side = libraryPermissions(
      () => library,
      ["photo"],
      async () => void calls.push("keyboard"),
    );
    return { side, calls };
  };

  it("reads the permission without asking the system", async () => {
    const { side, calls } = make();
    expect(await side.access()).toBe("granted");
    expect(calls).toEqual(["get"]);
  });

  it("asks the system only in ask, after the keyboard is down", async () => {
    const { side, calls } = make();
    expect(await side.ask()).toBe("granted");
    expect(calls).toEqual(["keyboard", "request"]);
  });
});

describe("the strip's tiles", () => {
  const photos = [
    { id: "a", uri: "file:///a.jpg" },
    { id: "b", uri: "file:///b.jpg" },
  ] as unknown as RecentPhoto[];
  const kinds = (items: ReturnType<typeof rollItems>) => items.map((i) => (i.kind === "allow" ? `allow:${i.how}` : i.kind === "photo" ? i.id : i.kind));

  it("leads with the camera, then the photos, when all are allowed", () => {
    expect(kinds(rollItems(true, "granted", photos))).toEqual(["camera", "a", "b"]);
  });

  it("has no camera tile on a device with no camera", () => {
    expect(kinds(rollItems(false, "granted", photos))).toEqual(["a", "b"]);
  });

  it("ends with a tile that asks before the system has been asked", () => {
    expect(kinds(rollItems(true, "undetermined", null))).toEqual(["camera", "allow:ask"]);
  });

  it("ends with a tile that opens Settings when refused or when only some photos are allowed", () => {
    expect(kinds(rollItems(true, "denied", null))).toEqual(["camera", "allow:settings"]);
    expect(kinds(rollItems(true, "limited", photos))).toEqual(["camera", "a", "b", "allow:settings"]);
  });
});
