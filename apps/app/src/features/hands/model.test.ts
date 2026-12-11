// Computer use, from what the Mac says to what the page shows: the folder list and the status card follow the Mac's status and nothing else,
// there is no list of apps at all, and a choice that would loosen shows as waiting and goes back when the Mac says no.
import { describe, expect, it } from "vitest";

import type { HandsState, Verdict } from "@/core/desktop/hands-commands";
import { readState } from "../../core/desktop/hands-commands";
import * as model from "./model";
import {
  changeOf,
  choices,
  controlKey,
  dataPermission,
  draftFor,
  FOLDER_CLASSES,
  FULL_KINDS,
  folderRows,
  isSetUp,
  lacks,
  lackTitle,
  loosens,
  permissionAction,
  refusalNote,
  rowAction,
  shown,
  standing,
  statusOf,
} from "./model";
import { NEVER, STATUS, verdictLine } from "./words";

const HOST = {
  supported: true,
  version: 7,
  paused: false,
  reset: false,
  linked: true,
  connection: "connected",
  wantsToken: false,
  acting: null,
  asking: false,
  confirming: false,
  permissions: { accessibility: "granted", screenRecording: "notGranted", fullDiskAccess: "unknown", calendars: "notAsked", contacts: "denied" },
  folders: [
    { folder: "~/Documents", sylo: false, see: "allow", change: "ask", delete: "ask" },
    { folder: "~/Sylo", sylo: true, see: "allow", change: "allow", delete: "allow" },
    { folder: "~/Taxes", sylo: false, see: "ask", change: "deny", delete: "deny" },
  ],
};

function state(over: Record<string, unknown> = {}): HandsState {
  const read = readState({ ...HOST, ...over });
  if (!read) throw new Error("the status didn't read");
  return read;
}

describe("the lists", () => {
  it("have no app list at all: any app can be used once macOS allows it, so the Mac chooses none and the page offers none", () => {
    const read = state();
    expect(read).not.toHaveProperty("apps");
    expect(read).not.toHaveProperty("suggested");
    // a host from before this build still lists apps: the page does not read them
    expect(state({ apps: [{ app: "com.apple.mail" }], suggested: [{ app: "com.apple.Notes" }] })).not.toHaveProperty("apps");
    for (const gone of ["appRows", "appSummary", "appQuestion", "automationAction", "isScripted", "APP_CLASSES", "warnsOfPages"]) {
      expect(model, gone).not.toHaveProperty(gone);
    }
  });

  it("show the Sylo folder first, then the folders the person added", () => {
    expect(folderRows(state()).map((row) => [row.title, row.line])).toEqual([
      ["~/Sylo", "Makes and changes files here"],
      ["~/Documents", "Reads · Asks to change · Asks before the Trash"],
      ["~/Taxes", "Asks to read · Can’t change · Never trashes"],
    ]);
  });

  it("show nothing the Mac didn't say", () => {
    const empty = state({ folders: [], linked: false });
    expect(folderRows(empty)).toEqual([]);
    expect(isSetUp(empty)).toBe(false);
    expect(isSetUp(state())).toBe(true);
  });
});

describe("the status card", () => {
  it("is never ahead of the Mac", () => {
    expect(statusOf(state())).toEqual({ kind: "on" });
    expect(statusOf(state({ acting: "com.apple.mail" }))).toEqual({ kind: "working", app: "Mail" });
    // the Mac names the app by its bundle id alone
    expect(statusOf(state({ acting: "com.example.other" }))).toEqual({ kind: "working", app: "Other" });
    expect(statusOf(state({ acting: "com.apple.mail", asking: true }))).toEqual({ kind: "asking" });
    expect(statusOf(state({ paused: true, acting: "com.apple.mail" }))).toEqual({ kind: "paused" });
    // set up, but this Mac doesn't work for the person's Sylo yet: not "on", whatever is chosen
    expect(statusOf(state({ linked: false }))).toEqual({ kind: "unlinked" });
    expect(statusOf(state({ linked: false, folders: [] }))).toEqual({ kind: "new" });
  });

  it("names what macOS has not allowed, from what it says now", () => {
    const granted = { ...HOST.permissions, accessibility: "granted" };
    expect(lacks(state({ permissions: granted }))).toEqual([]);
    // Accessibility is the one permission Sylo cannot work without; Screen Recording and Full Disk Access are not
    for (const status of ["notGranted", "denied", "unknown", "notAsked"]) {
      const none = state({ permissions: { ...granted, accessibility: status } });
      expect(lacks(none), status).toEqual([{ kind: "accessibility" }]);
      expect(statusOf(none), status).toEqual({ kind: "needs", lacks: [{ kind: "accessibility" }] });
    }
    expect(lacks(state({ permissions: { ...granted, screenRecording: "denied", fullDiskAccess: "notGranted" } }))).toEqual([]);
    // no control of any app is asked for up front, so none is ever missing
    expect(lacks(state())).toEqual([]);
    expect(lackTitle({ kind: "accessibility" })).toBe("Accessibility");
    // the other states keep their own words
    expect(statusOf(state({ permissions: { ...granted, accessibility: "denied" }, paused: true }))).toEqual({ kind: "paused" });
    expect(statusOf(state({ permissions: { ...granted, accessibility: "denied" }, linked: false }))).toEqual({ kind: "unlinked" });
  });
});

describe("a setting's choices", () => {
  it("offer Allow, Ask and Deny for seeing and changing", () => {
    expect(choices("see")).toEqual(["allow", "ask", "deny"]);
    expect(choices("change")).toEqual(["allow", "ask", "deny"]);
  });

  it("offer Allow, Ask and Deny for deleting, in a folder, and Ask and Deny for a send", () => {
    expect(choices("delete")).toEqual(["allow", "ask", "deny"]);
    expect(choices("send")).toEqual(["ask", "deny"]);
    expect(FOLDER_CLASSES).toEqual(["see", "change", "delete"]);
  });

  it("become a request for a delete, and never for a send in a folder", () => {
    expect(changeOf("folder", "~/Documents", "delete", "allow")).toEqual({ kind: "setFolder", folder: "~/Documents", class: "delete", verdict: "allow" });
    expect(changeOf("folder", "~/Documents", "send", "ask")).toBeNull();
    expect(changeOf("folder", "~/Documents", "change", "allow")).toEqual({ kind: "setFolder", folder: "~/Documents", class: "change", verdict: "allow" });
  });
});

describe("a choice that loosens", () => {
  it("is told from one that tightens", () => {
    const table: [Verdict, Verdict, boolean][] = [
      ["deny", "ask", true],
      ["ask", "allow", true],
      ["deny", "allow", true],
      ["allow", "ask", false],
      ["ask", "deny", false],
      ["allow", "deny", false],
      ["ask", "ask", false],
    ];
    for (const [from, to, loosening] of table) expect(loosens(from, to), `${from} to ${to}`).toBe(loosening);
  });

  it("shows as waiting while its request is out, and only what the Mac says once it answered", () => {
    const key = controlKey("folder", "~/Documents", "change");
    const draft = draftFor(key, "ask", "allow");
    expect(shown("ask", draft, key)).toEqual({ verdict: "allow", tentative: true });
    // answered: the choice is gone. A yes shows because the Mac's status says Allow; a no shows Ask again.
    expect(shown("allow", null, key)).toEqual({ verdict: "allow", tentative: false });
    expect(shown("ask", null, key)).toEqual({ verdict: "ask", tentative: false });
  });

  it("is never shown as waiting when it only tightens", () => {
    const key = controlKey("folder", "~/Documents", "change");
    expect(shown("allow", draftFor(key, "allow", "deny"), key)).toEqual({ verdict: "deny", tentative: false });
  });

  it("shows as waiting once the Mac's status says the choice is looser than its setting, whatever the page took it for", () => {
    const key = controlKey("folder", "~/Documents", "change");
    // the page had Allow and took Ask for a tightening; the Mac had gone to Deny meanwhile, so it asks the person first
    const draft = draftFor(key, "allow", "ask");
    expect(shown("allow", draft, key)).toEqual({ verdict: "ask", tentative: false });
    expect(shown("deny", draft, key)).toEqual({ verdict: "ask", tentative: true });
    expect(shown("ask", draft, key)).toEqual({ verdict: "ask", tentative: false });
  });

  it("leaves every other control showing what the Mac says", () => {
    const draft = draftFor(controlKey("folder", "~/Documents", "change"), "ask", "allow");
    expect(shown("ask", draft, controlKey("folder", "~/Documents", "see"))).toEqual({ verdict: "ask", tentative: false });
    expect(shown("ask", draft, controlKey("folder", "~/Sylo", "change"))).toEqual({ verdict: "ask", tentative: false });
  });
});

describe("macOS's permissions", () => {
  it("are asked for once, then point at System Settings", () => {
    expect(permissionAction("granted", false)).toBe("none");
    expect(permissionAction("notAsked", true)).toBe("ask");
    expect(permissionAction("denied", false)).toBe("settings");
    expect(permissionAction("notGranted", false)).toBe("ask");
    expect(permissionAction("notGranted", true)).toBe("settings");
    expect(permissionAction("unknown", true)).toBe("settings");
  });

  it("name Calendars and Contacts for the apps whose data sits behind them", () => {
    expect(dataPermission("com.apple.iCal")).toBe("calendars");
    expect(dataPermission("com.apple.AddressBook")).toBe("contacts");
    expect(dataPermission("COM.APPLE.ICAL")).toBe("calendars");
    expect(dataPermission("com.apple.mail")).toBeNull();
  });
});

describe("the words", () => {
  it("say what a delete setting means, as for any other", () => {
    expect(verdictLine("delete", "allow")).toBe("Without asking");
    expect(verdictLine("delete", "ask")).toBe("Asks you first");
    expect(verdictLine("delete", "deny")).toBe("Never");
  });

  it("say nothing after a No, a closed confirmation, a cancelled picker or a command the Mac doesn't have yet", () => {
    for (const code of ["declined", "closed", "cancelled", "unsupported"] as const) expect(refusalNote(code), code).toBeUndefined();
    for (const code of ["busy", "throttled", "changed", "not_saved", "protected", "not_installed", "not_chosen", "invalid", "unavailable"] as const) {
      expect(refusalNote(code), code).toBeTruthy();
    }
  });
});

describe("full permission's rows", () => {
  it("are three, with Screen Recording last; Automation is asked by the Apps row beside them, not read as a permission", () => {
    expect(FULL_KINDS).toEqual(["accessibility", "fullDiskAccess", "screenRecording"]);
  });

  it("say Allowed or Not allowed yet from the Mac's status, and stay neutral where macOS doesn't say", () => {
    const some = (permissions: Record<string, string>) => state({ permissions: { ...HOST.permissions, ...permissions } });
    expect(standing("accessibility", some({ accessibility: "granted" }))).toEqual({ text: "Allowed", ok: true });
    expect(standing("accessibility", some({ accessibility: "notGranted" }))).toEqual({ text: "Not allowed yet", ok: false });
    expect(standing("fullDiskAccess", some({ fullDiskAccess: "granted" }))).toEqual({ text: "Allowed", ok: true });
    expect(standing("fullDiskAccess", some({ fullDiskAccess: "notGranted" }))).toEqual({ text: "Not allowed yet", ok: false });
    expect(standing("fullDiskAccess", some({ fullDiskAccess: "unknown" }))).toEqual({ text: "Not confirmed yet", ok: false });
    expect(standing("screenRecording", some({ screenRecording: "denied" }))).toEqual({ text: "Not allowed", ok: false });
  });

  it("offer one way each: macOS's prompt once for Accessibility, the pane for Full Disk Access, nothing once allowed", () => {
    const base = state({
      permissions: { ...HOST.permissions, accessibility: "notGranted", fullDiskAccess: "notGranted" },
    });
    expect(rowAction("accessibility", base, false)).toBe("ask");
    expect(rowAction("accessibility", base, true)).toBe("settings");
    expect(rowAction("fullDiskAccess", base, false)).toBe("settings");
    expect(rowAction("fullDiskAccess", state({ permissions: { ...HOST.permissions, fullDiskAccess: "unknown" } }), false)).toBe("settings");
    expect(rowAction("fullDiskAccess", state({ permissions: { ...HOST.permissions, fullDiskAccess: "granted" } }), false)).toBe("none");
  });
});

describe("the page's words", () => {
  it("say any app will do, where it never works and when it asks, and offer no app to add or choose", () => {
    const text = NEVER("Max");
    expect(text).toMatch(/any app/);
    expect(text).toMatch(/System Settings, password managers and the Sylo app/);
    expect(text).toMatch(/before it pays/);
    expect(text).toMatch(/After reading a page, mail or message/);
    expect(text).toMatch(/checks with you in the chat before it sends or deletes anything/);
    expect(text).toMatch(/write and run a program on this Mac, as you/);
    expect(text).not.toMatch(/\bagent\b|assistant|\bbot\b|—/i);
    expect(STATUS.new.line("Max")).not.toMatch(/Choose the apps/);
  });
});
