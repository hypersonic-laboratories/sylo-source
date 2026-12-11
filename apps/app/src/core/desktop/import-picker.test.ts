// The computer's chooser for an export file, against a stand-in for the app's two commands: what the page sends, and what it makes of each answer.
import { describe, expect, it } from "vitest";
import { importPicked } from "../vault/import-file.ts";
import { desktopImportPlatform } from "./import-picker.ts";
import type { DeviceInvoke } from "./native-door.ts";

function app(answer: unknown): { readonly invoke: DeviceInvoke; readonly sent: { command: string; args: Readonly<Record<string, unknown>> }[] } {
  const sent: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
  return {
    sent,
    invoke: async (command, args) => {
      sent.push({ command, args });
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
}

describe("the computer's chooser for an export file", () => {
  it("asks the app to show its chooser and holds only the number of the pick, never a path", async () => {
    const side = app({ ok: true, token: 7 });
    const picked = await desktopImportPlatform(side.invoke).pick();
    expect(picked).toEqual({ uri: "pick:7", handle: "7" });
    expect(side.sent).toEqual([{ command: "crypto_import_pick", args: {} }]);
  });

  it("reads a closed chooser as no pick, and a computer with no chooser as none", async () => {
    expect(await desktopImportPlatform(app({ ok: true, token: null }).invoke).pick()).toBeUndefined();
    for (const answer of [{ ok: false, code: "ERR_UNAVAILABLE" }, undefined, "text", [], new Error("not granted")]) {
      expect(await desktopImportPlatform(app(answer).invoke).pick(), String(answer)).toEqual({ unavailable: true });
    }
  });

  it("reads a pick the app can't open, or one it names badly, as a file the Vault can't read", async () => {
    for (const answer of [{ ok: false, code: "ERR_FAILURE" }, { ok: true, token: "7" }, { ok: true, token: 0 }, { ok: true, token: 1.5 }, { ok: true }]) {
      expect(await desktopImportPlatform(app(answer).invoke).pick(), JSON.stringify(answer)).toEqual({ uri: "unreadable:" });
    }
  });

  it("leaves the person's file alone until they ask, then deletes that pick and no other", async () => {
    const side = app({ ok: true });
    const platform = desktopImportPlatform(side.invoke);
    await platform.discard("pick:7");
    expect(side.sent).toEqual([]);
    expect(await platform.erase?.({ uri: "pick:7", handle: "7" })).toBe(true);
    expect(side.sent).toEqual([{ command: "crypto_import_erase", args: { token: 7, delete: true } }]);
    expect(await platform.erase?.({ uri: "pick:x", handle: "x" })).toBe(false);
    expect(await platform.erase?.({ uri: "file:///etc/passwd" })).toBe(false);
    expect(side.sent).toHaveLength(1);
    expect(await desktopImportPlatform(app({ ok: false }).invoke).erase?.({ uri: "pick:7", handle: "7" })).toBe(false);
    expect(await desktopImportPlatform(app(new Error("gone")).invoke).erase?.({ uri: "pick:7", handle: "7" })).toBe(false);
  });

  it("says a system without a chooser can't import, so the button isn't silent", async () => {
    const vault = { importFile: async () => ({ ok: true as const, report: { counts: {} as never, unsaved: 0 } }) };
    const outcome = await importPicked(vault as never, desktopImportPlatform(app({ ok: false, code: "ERR_UNAVAILABLE" }).invoke));
    expect(outcome).toEqual({ ok: false, code: "unsupported" });
  });
});
