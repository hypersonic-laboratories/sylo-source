/**
 * The desktop app wraps the web build, so an app's frame (an opaque-origin `srcdoc` frame, ./AppHost.web.tsx) lives inside Tauri's window. What keeps it from
 * Tauri's commands is that every capability is for the window `main` at the app's own address, with no `remote` entry (a remote capability is what lets another
 * address call a command). This holds that: a capability that names a `remote` address, or a window other than `main`, is a new way for a frame to reach a command
 * and needs the frame's case argued again (and a device run of ./AppHost.web.tsx in the desktop window).
 */
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: URL): string[]; readFileSync(path: URL, encoding: "utf8"): string };

const dir = new URL("../../../../desktop/src-tauri/capabilities/", import.meta.url);

describe("the desktop app's capabilities, as they bear on an app's frame", () => {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));

  it("has capabilities to read", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s names the window main only and no remote address", (name) => {
    const capability = JSON.parse(fs.readFileSync(new URL(name, dir), "utf8")) as { windows?: string[]; webviews?: string[]; remote?: unknown };
    expect(capability.windows).toEqual(["main"]);
    expect(capability.webviews).toBeUndefined();
    expect(capability.remote).toBeUndefined();
  });
});
