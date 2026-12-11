import { describe, expect, test } from "vitest";
import { API, apiReference, CAPABILITIES, CAPABILITY_OF, methodAllowed, OWN_METHODS } from "./api.ts";
import { appManifest } from "./manifest.ts";

describe("the app API table", () => {
  test("names each method once", () => {
    expect(new Set(API.map((entry) => entry.method)).size).toBe(API.length);
  });

  test("the manifest accepts exactly the capabilities the table names", () => {
    const accepted = CAPABILITIES.filter((api) => appManifest.shape.app.shape.capabilities.unwrap().element.shape.api.safeParse(api).success);
    expect(accepted).toEqual([...CAPABILITIES]);
    for (const entry of API) {
      if (entry.need !== "own" && entry.need !== "ui" && entry.need !== "host.any") {
        expect(CAPABILITIES).toContain(entry.need);
      }
    }
  });

  test("a method needs its capability, an own method none, an unknown method is refused", () => {
    expect(methodAllowed("kv.get", [])).toBe(true);
    expect(methodAllowed("host.fetch", [])).toBe(false);
    expect(methodAllowed("host.fetch", ["host.fetch"])).toBe(true);
    expect(methodAllowed("host.list", ["host.files"])).toBe(true);
    expect(methodAllowed("host.list", ["ai"])).toBe(false);
    expect(methodAllowed("os.system", ["host.exec"])).toBe(false);
    expect(CAPABILITY_OF["ai.ask"]).toBe("ai");
    expect(OWN_METHODS).toContain("db.query");
  });

  test("each method of the personal-data, task, chat and Drive families needs its own capability", () => {
    const wanted: Record<string, string> = {
      "sylo.task": "task",
      "task.status": "task",
      "chat.post": "chat.post",
      "apps.call": "apps.call",
      "mepedia.get": "mepedia.read",
      "journal.list": "journal.read",
      "journal.write": "journal.write",
      "drive.list": "drive.read",
      "drive.read": "drive.read",
      "drive.search": "drive.read",
      "drive.write": "drive.write",
      "drive.mkdir": "drive.write",
      "drive.move": "drive.write",
    };
    for (const [method, capability] of Object.entries(wanted)) {
      expect(CAPABILITY_OF[method]).toBe(capability);
      expect(methodAllowed(method, [])).toBe(false);
      expect(methodAllowed(method, [capability])).toBe(true);
    }
    // Reading the Drive does not let an app write it, and the reverse.
    expect(methodAllowed("drive.write", ["drive.read"])).toBe(false);
    expect(methodAllowed("drive.list", ["drive.write"])).toBe(false);
  });

  test("the reference table lists every method", () => {
    const table = apiReference();
    for (const entry of API) {
      expect(table).toContain(`\`${entry.method}\``);
    }
  });
});
