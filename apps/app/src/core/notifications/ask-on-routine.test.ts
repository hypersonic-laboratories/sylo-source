import { describe, expect, it, vi } from "vitest";
import { askWhenRoutineSigned, type SignedRoutines } from "./ask-on-routine.ts";
import type { PushPermission } from "./notifications-core.ts";

function routines() {
  const signed = new Map<string, unknown>([["before", {}]]);
  const listeners = new Set<() => void>();
  const core = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => ({ signed }),
  } as unknown as SignedRoutines;
  return {
    core,
    sign(cardId: string, here: { silent?: true } = {}) {
      signed.set(cardId, here);
      for (const listener of listeners) {
        listener();
      }
    },
    changed() {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function phone(permission: PushPermission | "unknown") {
  const ask = vi.fn(async () => "granted" as PushPermission);
  return { ask, getSnapshot: () => ({ permission }) };
}

describe("when the system asks about notifications", () => {
  it("asks once a routine is signed on this device, and not before: a card signed earlier, or any other change, asks nothing", () => {
    const r = routines();
    const p = phone("undetermined");
    const stop = askWhenRoutineSigned(r.core, () => p as never);
    r.changed();
    expect(p.ask).not.toHaveBeenCalled();
    r.sign("morning");
    expect(p.ask).toHaveBeenCalledTimes(1);
    r.changed();
    expect(p.ask).toHaveBeenCalledTimes(1);
    stop();
    r.sign("evening");
    expect(p.ask).toHaveBeenCalledTimes(1);
  });

  it("asks nothing for a routine this device signed by itself, with no tap: the person chose none", () => {
    const r = routines();
    const p = phone("undetermined");
    askWhenRoutineSigned(r.core, () => p as never);
    r.sign("heads-up", { silent: true });
    expect(p.ask).not.toHaveBeenCalled();
    r.sign("morning");
    expect(p.ask).toHaveBeenCalledTimes(1);
  });

  it("never shows the prompt where the phone already allowed or refused notifications, or has no notifications at all", () => {
    for (const permission of ["granted", "denied", "unknown"] as const) {
      const r = routines();
      const p = phone(permission);
      askWhenRoutineSigned(r.core, () => p as never);
      r.sign("morning");
      expect(p.ask).not.toHaveBeenCalled();
    }
    const r = routines();
    askWhenRoutineSigned(r.core, () => undefined);
    expect(() => r.sign("morning")).not.toThrow();
  });

  it("is the only moment: any `.ask(` or `.ask?.(`, and any other request of the OS's permission, outside the files listed here fails, so nothing asks on a timer, at start or at a screen", () => {
    // the app's tests have no Node types: the two calls this makes, typed here
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as {
      readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
      readFileSync(path: URL, encoding: "utf8"): string;
    };
    const sources: string[] = [];
    const walk = (dir: URL, prefix: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          walk(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          sources.push(`${prefix}${entry.name}`);
        }
      }
    };
    walk(new URL("../../", import.meta.url), "");
    const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    // a line that is known not to be the notification permission's does not count, so its file is held to the same rule as any other
    const found = sources.filter((file) => ASKS.test(read(file).replace(NOT_THE_PERMISSION, "")));
    // the OS's own request is made in one file; the web's `Notification.requestPermission` in none
    const os = sources.filter(
      (file) => OS_REQUEST.test(read(file)) || (/from "expo-notifications"/.test(read(file)) && /requestPermissionsAsync/.test(read(file))),
    );
    expect(os.sort()).toEqual(["core/notifications/push-module.native.ts"]);
    // a file asking that is not listed fails; a listed file that main has since renamed or dropped does not (the three moments below must all be there)
    expect(found.filter((file) => !ALLOWED_ASKS.includes(file))).toEqual([]);
    expect(NOTIFICATION_ASKS.filter((file) => !found.includes(file))).toEqual([]);
  });

  it("asks the notification permission only at a moment the person chose: signing a routine, a card's button, and the Settings row", () => {
    expect(ALLOWED_ASKS.filter((file) => NOTIFICATION_ASKS.includes(file))).toEqual(NOTIFICATION_ASKS);
  });
});

/** The files whose `.ask(` is the notification permission's: its own definition, and the three moments the person chose. */
const NOTIFICATION_ASKS = [
  "core/notifications/ask-on-routine.ts", // a routine card the person signed
  "core/notifications/notifications-core.ts", // the definition: it calls the OS's module, and nothing calls it on its own
  "core/notifications/settings-row.ts", // a press on Settings > Notifications
  "features/chat/notice/offer-actions.ts", // a press on the card's Turn on
  "features/chat/permission/PermissionCard.tsx", // a press on Turn on of a card the person asked their Sylo for, or the opening's, never on its own
];

/** Every other `.ask(` in the app is not the notification permission (a question, a read, another permission); a new file here is a review. */
const ALLOWED_ASKS = [
  ...NOTIFICATION_ASKS,
  "core/pairing/joiner.ts", // the joining device asking the account's devices to look
  "core/deletion/use-deletion.ts", // the account's deletion, with Face ID or the passcode
  "core/chats/live-socket.ts", // a chat's pass, asked of the person's own object as its socket opens: no permission of the OS
  "features/chat/attachments/use-roll.ts", // the photo library, from the attach button
  "features/chat/attachments/roll.ts", // the same, under its newer name
  "features/chat/paste/import-readings.ts", // a reading of another AI's export
  "features/pairing/device-list.ts", // the rename and remove questions
  "features/settings/device-items.ts", // the remove question
  "features/unlock-log/UnlockLogScreen.tsx", // reading the Unlock Log
  "features/voice/clips.ts", // a voice clip
].sort();

/** A call of an `ask`, plain or optional. */
const ASKS = /\.ask\??\.?\(/;

/** The web's own request for notifications. */
const OS_REQUEST = /Notification\.requestPermission/;

/** The one `.ask(` outside the list that is not a permission: the desktop's ask for a device waiting to join (SessionBridge.tsx). */
const NOT_THE_PERMISSION = /joinNoticeRoutes\(\{[^}]*\}\)\.ask\(\)/g;
