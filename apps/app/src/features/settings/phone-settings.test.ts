import { type CallSettingsFrame, callSettingsSchema, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { describe, expect, test } from "vitest";

import {
  AUTO_DELETE_CHOICES,
  agreedTo,
  answered,
  canEdit,
  draftAllowed,
  edit,
  heard,
  numberWords,
  phoneNumber,
  settingsSync,
  shownSettings,
  stepped,
  VOICEMAIL_CHOICES,
  withoutAllowed,
} from "./phone-settings";

const AT = Date.UTC(2026, 9, 22, 12, 0, 0);
const frame = (version: number, settings = DEFAULT_CALL_SETTINGS): CallSettingsFrame => ({
  type: "call_settings",
  version,
  ...(version === 0 ? {} : { at: AT }),
  settings,
});

describe("the call settings", () => {
  test("show the defaults until your Sylo sends them, and take no change before", () => {
    const sync = settingsSync(undefined);
    expect(shownSettings(sync)).toEqual(DEFAULT_CALL_SETTINGS);
    expect(canEdit(sync)).toBe(false);
    expect(edit(sync, { hold: 7 }).send).toBeUndefined();
  });

  test("send a change at the version read, show it at once, and queue the next behind it", () => {
    let sync = settingsSync(frame(3));
    const first = edit(sync, { hold: 7 });
    expect(first.send).toEqual({ version: 3, settings: { ...DEFAULT_CALL_SETTINGS, hold: 7 } });
    sync = first.sync;
    const second = edit(sync, { record: false });
    expect(second.send).toBeUndefined();
    expect(shownSettings(second.sync)).toMatchObject({ hold: 7, record: false });
    // done: your Sylo sent the new settings first (rule 715), and the queued change goes at that version
    sync = heard(second.sync, frame(4, { ...DEFAULT_CALL_SETTINGS, hold: 7 }));
    const next = answered(sync, "done");
    expect(next.send).toEqual({ version: 4, settings: { ...DEFAULT_CALL_SETTINGS, hold: 7, record: false } });
    expect(callSettingsSchema.safeParse(next.send?.settings).success).toBe(true);
  });

  test("send nothing for a change to what is already held", () => {
    const sync = settingsSync(frame(2, { ...DEFAULT_CALL_SETTINGS, askWait: 4 }));
    expect(edit(sync, { askWait: 4 }).send).toBeUndefined();
  });

  test("a change made elsewhere first goes back to how it is, with one line why", () => {
    let sync = edit(settingsSync(frame(1)), { hold: 9 }).sync;
    sync = heard(sync, frame(2, { ...DEFAULT_CALL_SETTINGS, hold: 3 }));
    const after = answered(sync, "refused", "changed");
    expect(after.send).toBeUndefined();
    expect(shownSettings(after.sync).hold).toBe(3);
    expect(after.sync.problem).toBe("Changed on another device. This is how it is now.");
    expect(answered(edit(settingsSync(frame(1)), { voice: "own" }).sync, "refused", "no_voice").sync.problem).toBe("Your voice isn’t ready yet.");
    expect(answered(edit(settingsSync(frame(1)), { hold: 2 }).sync, "offline").sync.problem).toBe("Not connected, so nothing changed.");
  });

  test("settings your Sylo can't read are set again from the defaults", () => {
    const unread: CallSettingsFrame = { type: "call_settings", version: 6, unavailable: true };
    const step = edit(settingsSync(unread), { askWait: 3 });
    expect(step.send).toEqual({ version: 6, settings: { ...DEFAULT_CALL_SETTINGS, askWait: 3 } });
  });

  test("keep a custom voicemail only with its words, trimmed, and drop the words with another mode", () => {
    const sync = settingsSync(frame(1));
    expect(edit(sync, { voicemail: "custom" }).sync.problem).toBe("Write what the voicemail says.");
    const custom = edit(sync, { voicemail: "custom", vmText: "  Please call me back.  " });
    expect(custom.send?.settings).toMatchObject({ voicemail: "custom", vmText: "Please call me back." });
    const none = edit(heard({}, frame(2, custom.send?.settings)), { voicemail: "none" });
    expect(none.send?.settings.vmText).toBeUndefined();
    expect(edit(sync, { voicemail: "custom", vmText: "x".repeat(301) }).sync.problem).toBe("Keep it to 300 characters.");
  });

  test("share a number only once there is one, and keep it when sharing is off", () => {
    const sync = settingsSync(frame(1));
    expect(edit(sync, { shareCallback: true }).sync.problem).toBe("Add your number first.");
    const both = edit(sync, { callback: "+14165550118", shareCallback: true });
    expect(both.send?.settings).toMatchObject({ callback: "+14165550118", shareCallback: true });
    const off = edit(heard({}, frame(2, both.send?.settings)), { shareCallback: false });
    expect(off.send?.settings).toMatchObject({ callback: "+14165550118", shareCallback: false });
  });

  test("keep hold to 1 to 10 minutes and the ask's wait to 1 to 5", () => {
    expect(edit(settingsSync(frame(1)), { hold: 11 }).sync.problem).toBe("Between 1 and 10 minutes.");
    expect(edit(settingsSync(frame(1)), { askWait: 0 }).sync.problem).toBe("Between 1 and 5 minutes.");
    expect(stepped(10, 1, 1, 10)).toBe(10);
    expect(stepped(1, -1, 1, 5)).toBe(1);
    expect(stepped(4, 1, 1, 5)).toBe(5);
  });

  test("offer even rows: three voicemail choices and four for how long calls are kept", () => {
    expect(VOICEMAIL_CHOICES.map((choice) => choice.id)).toEqual(["standard", "custom", "none"]);
    expect(AUTO_DELETE_CHOICES.map((choice) => [choice.id, choice.title])).toEqual([
      ["0", "Keep"],
      ["30", "30 days"],
      ["90", "90 days"],
      ["365", "1 year"],
    ]);
  });

  test("read a typed number as E.164, North America without its +1 too", () => {
    expect(phoneNumber("(416) 555-0118")).toBe("+14165550118");
    expect(phoneNumber("1 416 555 0118")).toBe("+14165550118");
    expect(phoneNumber("+44 20 7946 0958")).toBe("+442079460958");
    expect(phoneNumber("555-0118")).toBeUndefined();
    expect(phoneNumber("call me")).toBeUndefined();
    expect(phoneNumber("+0 123 456 789")).toBeUndefined();
    expect(numberWords("+14165550118")).toBe("+1 (416) 555-0118");
  });
});

describe("the numbers Sylo may call", () => {
  const mum = { number: "+14165550118", label: "Mum", agreed: AT };

  test("are drafted from what was typed, checked, and changed nothing until the consent step's yes", () => {
    const sync = settingsSync(frame(2));
    const drafted = draftAllowed([], { number: "(647) 555-0142", label: "  Sam   (test phone) " });
    expect(drafted).toEqual({ ok: true, draft: { number: "+16475550142", label: "Sam (test phone)" } });
    // A draft is no change: the list is what your Sylo holds until agreedTo is applied.
    expect(shownSettings(sync).allowed).toBeUndefined();
    if (!drafted.ok) throw new Error("not drafted");
    const step = edit(sync, agreedTo(shownSettings(sync), drafted.draft, AT));
    expect(step.send?.settings.allowed).toEqual([{ number: "+16475550142", label: "Sam (test phone)", agreed: AT }]);
    expect(callSettingsSchema.safeParse(step.send?.settings).success).toBe(true);
  });

  test("refuse a number outside North America, one twice, a sixth, and a label empty or too long", () => {
    const five = Array.from({ length: 5 }, (_, at) => ({ ...mum, number: `+1416555011${at}` }));
    expect(draftAllowed(five, { number: "+16475550142", label: "Sam" })).toMatchObject({ ok: false });
    expect(draftAllowed([mum], { number: "416 555 0118", label: "Mum again" })).toEqual({ ok: false, problem: "That number is on the list already." });
    expect(draftAllowed([], { number: "+44 20 7946 0000", label: "Ana" })).toMatchObject({ ok: false });
    expect(draftAllowed([], { number: "+1 116 555 0118", label: "Ana" })).toMatchObject({ ok: false });
    expect(draftAllowed([], { number: "+1 416 555 0118", label: "   " })).toEqual({ ok: false, problem: "Say who it is." });
    expect(draftAllowed([], { number: "+1 416 555 0118", label: "a".repeat(41) })).toMatchObject({ ok: false });
    expect(draftAllowed([], { number: "+1 416 555 0118", label: "a".repeat(40) })).toMatchObject({ ok: true });
  });

  test("are removed at once, and the last one removed sends no list at all", () => {
    const listed = { ...DEFAULT_CALL_SETTINGS, allowed: [mum] };
    const sync = settingsSync(frame(3, listed));
    const step = edit(sync, withoutAllowed(listed, mum.number));
    expect(step.send).toEqual({ version: 3, settings: DEFAULT_CALL_SETTINGS });
    // The same list again is no change.
    expect(edit(sync, { allowed: [{ ...mum }] }).send).toBeUndefined();
  });
});
