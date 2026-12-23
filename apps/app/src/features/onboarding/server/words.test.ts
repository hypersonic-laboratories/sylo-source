// The confirmation of leaving anyway (./words.ts `anywayLines`): a kept key rotation's stake is said wherever one is kept, whatever stopped
// the leave, since leaving anyway erases it. And whose words they are: a phone's as they always were, the desktop window's naming the computer.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_WORDS } from "./words.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Every word the server screens, the sign-in label and Settings say, each function with every argument it takes. */
function everyWord(): Record<string, string> {
  const all: Record<string, string> = {};
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(SERVER_WORDS))) {
    if (descriptor.get !== undefined) {
      all[key] = descriptor.get.call(SERVER_WORDS) as string;
    }
  }
  all.checking = SERVER_WORDS.checking("sylo.example.com");
  all.label = SERVER_WORDS.label("sylo.example.com", "K7MPQ");
  for (const problem of ["unreachable", "busy", "newer_app", "newer_server", "other_apps", "no_core", "not_a_server", "moved", "changed"] as const) {
    all[`problem:${problem}`] = SERVER_WORDS.problem(problem);
  }
  for (const why of ["rotation", "failed"] as const) {
    for (const where of ["sign-in", "stop"] as const) {
      all[`leaveStopped:${why}:${where}`] = SERVER_WORDS.leaveStopped(why, where);
    }
  }
  for (const stake of ["typed", "new_words", "no_wrap", "unknown"] as const) {
    all[`anywayRotation:${stake}`] = SERVER_WORDS.anywayRotation(stake);
  }
  return all;
}

/** A phone's words, byte for byte as they were before the desktop window could keep a server. */
const PHONE: Readonly<Record<string, string>> = {
  eyebrow: "Your server",
  title: "Use your own server",
  lede: "Type the address your server gave you when it started. Your Sylo will live on your server.",
  field: "Server address",
  placeholder: "sylo.example.com",
  go: "Continue",
  invalid: "That doesn’t look like a server address.",
  checkTitle: "Is this your server?",
  checkLede: "Your server shows the same code when it starts. Check that all four groups match.",
  address: "Address",
  fingerprint: "Code",
  before: "This address showed a different server before.",
  use: "Use this server",
  changedTitle: "This server isn’t the one you set up",
  setUp: "This phone set up",
  nowShows: "The server at this address now shows",
  nothingSent: "Nothing was sent to it.",
  again: "Try again",
  leave: "Leave this server",
  change: "Change",
  changeTitle: "Your server’s new address",
  changeLede: "Type the address your server is at now. It must be the same server: its code doesn’t change.",
  leaveHint: "Signs this phone in to Sylo again, as it was before you chose a server",
  printedCode: "Your server wrote a code in its log",
  printedHint: "Look in your server’s output for the 8‑letter code.",
  printedField: "Code from your server’s log, 8 letters",
  printedResting: "It shows a moment after you continue.",
  printedPrivacy: "Your server writes a code in its log. No password needed.",
  entry: "Use your own server",
  podTitle: "On your server",
  podLine: "Your Sylo lives on the server you run, and keeps everything there.",
  release: "Release",
  noPush: "Your server can’t notify this phone yet. Open the app to see what’s new.",
  leaveStoppedTitle: "Still on your server",
  anywayOffer: "Leave anyway",
  anywayTitle: "Leave your server anyway?",
  anywayKeys: "This phone’s keys for your server are removed from this phone. They can’t be brought back here.",
  anywayAccount:
    "Your account stays on your server. To use it from this phone again, you’ll need your recovery words, or another of your devices signed in to it.",
  anywayGo: "Leave anyway",
  anywayFailed: "This phone couldn’t finish leaving your server. Try again.",
  leaveTitle: "Leave this server?",
  leaveWarning: "This phone forgets your server and its sign-in here. Your Sylo stays on the server, and you can set it up on this phone again.",
  cancel: "Cancel",
  leaveConfirm: "Leave",
  checking: "Checking sylo.example.com",
  label: "Your server, sylo.example.com, code starting K7MPQ",
  "problem:unreachable": "Can’t reach this address",
  "problem:busy": "This server is busy right now. Try again in a moment.",
  "problem:newer_app": "This server needs a newer app",
  "problem:newer_server": "This server needs updating",
  "problem:other_apps": "This server is set up for Sylo’s test apps",
  "problem:no_core": "This app can’t check a server yet. Update the app.",
  "problem:not_a_server": "This address doesn’t answer as a Sylo server",
  "leaveStopped:rotation:sign-in":
    "This phone started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. Sign in to your server to finish, then leave.",
  "leaveStopped:rotation:stop":
    "This phone started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. That can’t finish while this address answers as another server: leaving anyway removes this phone’s keys.",
  "leaveStopped:failed:sign-in": "This phone couldn’t leave your server. Nothing was erased. Try again.",
  "leaveStopped:failed:stop": "This phone couldn’t leave your server. Nothing was erased. Try again.",
  "anywayRotation:typed":
    "This phone was partway through locking out your other devices. If that had already reached your server, your account opens again only with the recovery words you typed for it.",
  "anywayRotation:new_words":
    "This phone was partway through locking out your other devices, and the new recovery words it made were never shown to you. If that had already reached your server, your account can’t be opened again, from any device.",
  "anywayRotation:no_wrap":
    "This phone was partway through locking out your other devices, on an account with no recovery words. If that had already reached your server, your account can’t be opened again, from any device.",
  "anywayRotation:unknown":
    "This phone was partway through locking out your other devices. If that had already reached your server and its recovery words weren’t saved, your account can’t be opened again, from any device.",
  "problem:moved": "This address doesn’t answer as a Sylo server",
  "problem:changed": "This address doesn’t answer as a Sylo server",
};

describe("the confirmation of leaving anyway", () => {
  it("says the keys go and how the account is used again, and no rotation where none is kept", () => {
    expect(SERVER_WORDS.anywayLines("none")).toEqual([SERVER_WORDS.anywayKeys, SERVER_WORDS.anywayAccount]);
  });

  it("says a kept rotation's stake whatever stopped the leave: new words never shown, among the others", () => {
    const lines = SERVER_WORDS.anywayLines("new_words");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(SERVER_WORDS.anywayRotation("new_words"));
    expect(lines[2]).toMatch(/never shown to you\. .*can’t be opened again, from any device\./);
    for (const stake of ["typed", "no_wrap", "unknown"] as const) {
      expect(SERVER_WORDS.anywayLines(stake).at(-1)).toBe(SERVER_WORDS.anywayRotation(stake));
    }
  });
});

describe("whose words they are", () => {
  // Breaks if a phone's sentence changes with the window's: the phones keep every word they had
  it("are a phone's as they always were, and a browser tab's the same", () => {
    expect(everyWord()).toEqual(PHONE);
    vi.stubGlobal("location", { protocol: "https:", hostname: "app.example.com" });
    expect(everyWord()).toEqual(PHONE);
  });

  // Breaks if the desktop window says "phone": it names the computer it runs on, as the rest of the window's copy does
  it("name the computer in the desktop window, never a phone, and change nothing else", () => {
    for (const address of [
      { protocol: "https:", hostname: "tauri.localhost" },
      { protocol: "tauri:", hostname: "localhost" },
    ]) {
      vi.stubGlobal("location", address);
      const window = everyWord();
      expect(Object.entries(window).filter(([, words]) => /phone/i.test(words))).toEqual([]);
      for (const [key, words] of Object.entries(window)) {
        const phone = PHONE[key] ?? "";
        expect(words, key).toBe(/phone/i.test(phone) ? phone.replaceAll("This phone", "This computer").replaceAll("this phone", "this computer") : phone);
      }
    }
  });
});
