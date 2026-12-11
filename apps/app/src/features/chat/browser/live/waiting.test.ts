// The wait over a live picture: connecting until a stream exists and its first frame played, as the phone's view or the web's video tells it,
// and unavailable once the view is turned down or over.
import { describe, expect, it } from "vitest";
import type { PeerStream } from "@/core/browser/neko";
import { KEPT_FRAME_MS } from "../../../../core/browser/last-frames";
// relative: the app's tests run this without the bundler's `@/` paths
import { refusalCode, SIGNED_IN_WITH_VAULT } from "../../../../core/browser/views";

import { SETTLE_MS } from "./pictureLayers";
import {
  BIOMETRIC_KEY_WAIT_TEXT,
  BIOMETRIC_WAIT_TEXT,
  CONNECTING_WAIT_TEXT,
  CONTROL_MOVED_TEXT,
  connectingWords,
  DEVICE_WAIT_TEXT,
  dimWords,
  HANDS_TAKE_LABEL,
  HANDS_WATCH_LABEL,
  handsWaitText,
  hasFrame,
  heldElsewhereText,
  heldElsewhereWord,
  holdOf,
  holdShown,
  holdTitle,
  holdWithoutView,
  INPUT_NOTE_MS,
  inputWords,
  isLive,
  KEPT_STILL_MS,
  keptStillUri,
  liveLayer,
  NO_STREAM_TEXT,
  needsCanReopen,
  needsPageText,
  needsYouText,
  noViewToTake,
  pictureDim,
  picturePlays,
  RECONNECT_LONG_MS,
  RECONNECTING_TEXT,
  reconnectingWords,
  SLOW_CONNECT_TEXT,
  STILL_RECONNECTING_HOLD_TEXT,
  signInAgainText,
  stagePicture,
  stageWait,
  statusFor,
  takeEnded,
  takeoverNote,
  takesTouches,
  tookBackText,
  unavailableText,
  VAULT_SIGNIN_TEXT,
  vaultOnPhone,
  viewOff,
  WAITING_PAGE_TEXT,
  waitWords,
  wordsShow,
} from "./waiting";

const first: PeerStream = {};
const second: PeerStream = {};

describe("the wait over a live picture", () => {
  it("is connecting while the view is asked for, reached or live with no stream", () => {
    for (const phase of ["opening", "connecting", "live"] as const) {
      expect(stageWait({ phase, stream: undefined, firstFrame: false }, undefined), phase).toBe("connecting");
    }
  });

  it("stays connecting once the stream exists, until its first frame plays", () => {
    expect(stageWait({ phase: "live", stream: first, firstFrame: false }, undefined)).toBe("connecting");
    // On the web the video says which stream it showed a frame of; on phones the view's state says.
    expect(stageWait({ phase: "live", stream: first, firstFrame: false }, first)).toBeUndefined();
    expect(stageWait({ phase: "live", stream: first, firstFrame: true }, undefined)).toBeUndefined();
    expect(stageWait({ phase: "connecting", stream: first, firstFrame: true }, undefined)).toBeUndefined();
  });

  it("waits again for a stream that came since the one that played", () => {
    expect(stageWait({ phase: "live", stream: second, firstFrame: false }, first)).toBe("connecting");
  });

  it("is unavailable once the view is turned down, not for this connection, or over", () => {
    for (const phase of ["refused", "unsupported", "ended"] as const) {
      expect(stageWait({ phase, stream: undefined, firstFrame: false }, first), phase).toBe("unavailable");
    }
    expect(stageWait({ phase: "refused", code: "not_found", stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
  });

  it("offers no Take control again on a hold whose view is lost or opening, only while the stream is up", () => {
    expect(holdWithoutView({ phase: "ended" }, true)).toBe(true);
    expect(holdWithoutView({ phase: "connecting" }, true)).toBe(true);
    expect(holdWithoutView({ phase: "opening" }, true)).toBe(true);
    expect(holdWithoutView({ phase: "live" }, true)).toBe(false);
    // no hold: the plain Take control is offered as before
    expect(holdWithoutView({ phase: "ended" }, false)).toBe(false);
  });

  it("says a phone with no fingerprint or face unlock cannot watch Chrome, and offers no Take control to it or to a web login's refused view", () => {
    expect(stageWait({ phase: "ended", code: "no_biometric", stream: undefined, firstFrame: false }, undefined)).toBe("biometric");
    expect(BIOMETRIC_WAIT_TEXT()).toContain("fingerprint or face unlock");
    expect(noViewToTake({ phase: "ended", code: "no_biometric" })).toBe(true);
    expect(stageWait({ phase: "ended", code: "no_key", stream: undefined, firstFrame: false }, undefined)).toBe("biometric-key");
    expect(noViewToTake({ phase: "ended", code: "no_key" })).toBe(true);
    expect(BIOMETRIC_KEY_WAIT_TEXT()).toContain("sign in again");
    expect(noViewToTake({ phase: "refused", code: "device_required" })).toBe(true);
    // a view that is on its way, or turned down for another reason, may still be taken
    expect(noViewToTake({ phase: "live", code: undefined })).toBe(false);
    expect(noViewToTake({ phase: "refused", code: "unavailable" })).toBe(false);
    expect(noViewToTake({ phase: "ended", code: undefined })).toBe(false);
  });

  it('waits for the browser, never "isn\'t available", while the task is queued without one', () => {
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: false, stream: undefined, firstFrame: false }, undefined, true)).toBe("queued");
    // only the refusal a queued task is given: a view that ended, or another refusal, is what it says it is
    expect(stageWait({ phase: "ended", retrying: false, stream: undefined, firstFrame: false }, undefined, true)).toBe("unavailable");
    expect(stageWait({ phase: "refused", code: "not_found", stream: undefined, firstFrame: false }, undefined, true)).toBe("unavailable");
    // a picture or a playing stream is no wait at all
    expect(stageWait({ phase: "idle", stream: undefined, firstFrame: false }, undefined, true)).toBe("idle");
    expect(stageWait({ phase: "refused", code: "unavailable", stream: undefined, firstFrame: false }, undefined, false)).toBe("unavailable");
  });

  it("says a queued task waits for the browser whichever way its view stands, cold or warm, and connecting when it is not queued", () => {
    const none = { stream: undefined, firstFrame: false };
    // a view being asked for (a screen opened cold), reached, asked for again after a refusal, or turned down for good: the same words
    expect(stageWait({ phase: "opening", ...none }, undefined, true)).toBe("queued");
    expect(stageWait({ phase: "connecting", ...none }, undefined, true)).toBe("queued");
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: true, ...none }, undefined, true)).toBe("queued");
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: false, ...none }, undefined, true)).toBe("queued");
    // a task that is not queued reads as it did: connecting while asked for, unavailable once turned down
    expect(stageWait({ phase: "opening", ...none }, undefined, false)).toBe("connecting");
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: true, ...none }, undefined, false)).toBe("connecting");
    // a stream that exists is not waited for as a browser: the task has one
    expect(stageWait({ phase: "live", stream: first, firstFrame: false }, undefined, true)).toBe("connecting");
  });

  it("says a task that waits on the person needs them, with no spinner, whichever way its view stands, and never that it waits for a browser", () => {
    const none = { stream: undefined, firstFrame: false };
    for (const state of [
      { phase: "opening" as const, ...none },
      { phase: "connecting" as const, ...none },
      { phase: "refused" as const, code: "unavailable", retrying: true, ...none },
      { phase: "refused" as const, code: "unavailable", retrying: false, ...none },
      // through a dropped link: the view's end and the asks its offline Chrome turns down say the same, not "lost"
      { phase: "ended" as const, retrying: true, ...none },
      { phase: "refused" as const, code: "chrome_offline", retrying: true, ...none },
      // Chrome turned the view down as away and the host list says so: the task still needs the person, and the panel says what is needed rather than waiting for Chrome
      { phase: "refused" as const, code: "chrome_offline", retrying: false, ...none },
    ]) {
      expect(stageWait(state, undefined, false, true), state.phase).toBe("needs");
    }
    // the same view of a task that waits for nobody connects, and a task in line says it waits for the browser
    expect(stageWait({ phase: "opening", ...none }, undefined, false, false)).toBe("connecting");
    expect(stageWait({ phase: "opening", ...none }, undefined, true, false)).toBe("queued");
    // a picture, a playing stream, an idle stage and a view that ended are what they are
    expect(stageWait({ phase: "idle", ...none }, undefined, false, true)).toBe("idle");
    expect(stageWait({ phase: "ended", retrying: false, ...none }, undefined, false, true)).toBe("unavailable");
    expect(stageWait({ phase: "live", stream: first, firstFrame: true }, undefined, false, true)).toBeUndefined();
  });

  it("offers to reopen the page of a task that needs the person once its view is gone, and never presses on a view that is on its way", () => {
    const none = { stream: undefined, firstFrame: false };
    // the asks ran out, or the view ended: the way back is a press
    expect(needsCanReopen({ phase: "refused", code: "unavailable", retrying: false, ...none })).toBe(true);
    expect(needsCanReopen({ phase: "refused", code: "chrome_offline", retrying: false, ...none })).toBe(true);
    expect(needsCanReopen({ phase: "ended", retrying: false, ...none })).toBe(true);
    // asked for again by itself and not there yet (a Chrome that does not answer is asked for as long as the screen shows it): the press asks at once
    expect(needsCanReopen({ phase: "refused", code: "unavailable", retrying: true, ...none })).toBe(true);
    // a view turned down for a full device is turned down again by a press
    expect(needsCanReopen({ phase: "refused", code: "device_required", retrying: false, ...none })).toBe(false);
    // a request in flight, or playing: no button
    expect(needsCanReopen({ phase: "opening", ...none })).toBe(false);
    expect(needsCanReopen({ phase: "connecting", ...none })).toBe(false);
    expect(needsCanReopen({ phase: "live", stream: first, firstFrame: true })).toBe(false);
    // the words say which, and never "agent", "assistant" or a dash
    const words = [
      needsPageText({ phase: "refused", code: "unavailable", retrying: true, ...none }),
      needsPageText({ phase: "refused", code: "unavailable", retrying: false, ...none }),
      needsPageText({ phase: "refused", code: "chrome_offline", retrying: false, chrome: "Chrome on Bison", ...none }),
    ];
    expect(words[0]).toBe("Opening the page…");
    expect(words[1]).toBe("The page isn’t showing right now.");
    expect(words[2]).toContain("Chrome on Bison");
    for (const w of words) expect(w).not.toMatch(/agent|assistant|bot\b|worker|\u2014|\u2013/i);
  });

  it("words it as the chat card does", () => {
    expect(needsYouText("Sylo")).toBe("Sylo needs you");
    expect(needsYouText("Mo")).not.toMatch(/agent|assistant|bot|\u2014/i);
  });

  it("is connecting, not lost, while the person's Chrome is offline for the moments its link takes to come back; lost once the asks ran out", () => {
    expect(stageWait({ phase: "refused", code: "chrome_offline", retrying: true, stream: undefined, firstFrame: false }, undefined)).toBe("connecting");
    expect(stageWait({ phase: "refused", code: "chrome_offline", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    expect(stageWait({ phase: "refused", code: "chrome_refused", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
  });

  it("is connecting, whatever phase a view that is asked for again stands at; lost only when no ask is left", () => {
    const own = { stream: undefined, firstFrame: false, picture: undefined, chrome: "Chrome on Mac" } as const;
    // (the device's own connection dropped with the view: it is `unsupported` until the connection is back to ask on, which is not the person's loss)
    for (const phase of ["opening", "connecting", "ended", "refused", "unsupported"] as const) {
      expect(stageWait({ ...own, phase, code: undefined, retrying: true }, undefined)).toBe("connecting");
    }
    expect(stageWait({ ...own, phase: "unsupported", code: undefined, retrying: false }, undefined)).toBe("unavailable");
    expect(stageWait({ ...own, phase: "ended", code: undefined, retrying: false }, undefined)).toBe("unavailable");
    // the verdicts that no ask changes are never softened
    expect(stageWait({ ...own, phase: "refused", code: "device_required", retrying: true }, undefined)).toBe("chrome");
    expect(stageWait({ ...own, phase: "refused", code: "no_view", retrying: true }, undefined)).toBe("chrome");
  });

  it("is connecting, not unavailable, while a box that is still starting is asked again; unavailable once it no longer is", () => {
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: true, stream: undefined, firstFrame: false }, undefined)).toBe("connecting");
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    expect(stageWait({ phase: "refused", code: "unavailable", stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    expect(stageWait({ phase: "refused", code: "not_found", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    // a stream that dropped and is asked for again reads as connecting too; one that is over, or whose asks ran out, does not
    expect(stageWait({ phase: "ended", retrying: true, stream: undefined, firstFrame: false }, undefined)).toBe("connecting");
    expect(stageWait({ phase: "ended", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    expect(stageWait({ phase: "ended", stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
  });

  it("offers Take control only over a frame that arrived, never while connecting, after a lost connection or with no window", () => {
    expect(hasFrame({ phase: "live", stream: first, firstFrame: true }, undefined)).toBe(true);
    expect(hasFrame({ phase: "live", stream: first, firstFrame: false }, first)).toBe(true);
    expect(hasFrame({ phase: "live", stream: first, firstFrame: false }, undefined)).toBe(false);
    expect(hasFrame({ phase: "connecting", stream: undefined, firstFrame: false }, undefined)).toBe(false);
    expect(hasFrame({ phase: "refused", code: "chrome_offline", stream: undefined, firstFrame: false, chrome: "Chrome on Mac" }, undefined)).toBe(false);
    expect(hasFrame({ phase: "refused", code: "no_window", stream: undefined, firstFrame: false, chrome: "Chrome on Mac" }, undefined)).toBe(false);
    expect(hasFrame({ phase: "ended", stream: undefined, firstFrame: false }, undefined)).toBe(false);
    // a sealed view's first picture is its first frame
    expect(hasFrame({ phase: "live", stream: undefined, firstFrame: true, picture: {} as never }, undefined)).toBe(true);
  });

  it("is idle while another task streams, whatever stream or frame this one last had", () => {
    expect(stageWait({ phase: "idle", stream: undefined, firstFrame: false }, undefined)).toBe("idle");
  });

  it("tells a browser's web login that a step waiting on the Vault is watched here and finished on a device that holds the Vault, and no one else (rule 915)", () => {
    const waiting = { asks: [{ id: "handover-run-1-1", since: 1, vault: true as const }] };
    expect(vaultOnPhone(waiting, true)).toBe(true);
    // a full device holds the Vault: it answers the request itself
    expect(vaultOnPhone(waiting, false)).toBe(false);
    // any other hand-over, a site's sign-in the person types themselves included, is a browser's to take
    expect(vaultOnPhone({ asks: [{ id: "handover-run-1-1", since: 1 }] }, true)).toBe(false);
    expect(vaultOnPhone({ asks: [{ ...waiting.asks[0], answer: { outcome: "done" as const, at: 2 } }] }, true)).toBe(false);
    expect(vaultOnPhone({ ...waiting, ended: { outcome: "done" as const, at: 3 } }, true)).toBe(false);
    expect(vaultOnPhone(undefined, true)).toBe(false);
  });

  it("says a Vault sign-in is going on in the cloud's browser, that nothing is asked of the person, and never to watch on a phone", () => {
    expect(stageWait({ phase: "refused", code: "device_required", stream: undefined, firstFrame: false }, undefined)).toBe("device");
    expect(DEVICE_WAIT_TEXT()).toBe("Signing in with your Vault. Nothing for you to do.");
    expect(DEVICE_WAIT_TEXT()).not.toMatch(/phone|\bhere\b/i);
  });

  it("never says there is nothing to do over a cloud browser whose task waits on the person (a check for people after the Vault's sign-in)", () => {
    const refused = { phase: "refused" as const, code: "device_required", stream: undefined, firstFrame: false };
    expect(stageWait(refused, undefined, false, true)).toBe("needs");
    // the person's own Chrome keeps its own words, needing them or not
    expect(stageWait({ ...refused, chrome: "Chrome on Bison" }, undefined, false, true)).toBe("chrome");
    // a task that needs no one still says the Vault is signing in
    expect(stageWait(refused, undefined, false, false)).toBe("device");
  });

  it("tells a browser whose login can't watch the person's own Chrome to sign in again, and never says a live view isn't available", () => {
    const refused = { phase: "refused" as const, code: "no_view", stream: undefined, firstFrame: false, chrome: "Chrome on Bison" };
    // refused for a login made before a browser could watch (its own grant carries no `view`): it says what fixes it, whether or not the task waits on the person
    expect(stageWait(refused, undefined)).toBe("chrome");
    expect(stageWait(refused, undefined, false, true)).toBe("chrome");
    const line = "Sign out and sign in again on this browser to watch Chrome on Bison.";
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "no_view" })).toBe(line);
    expect(unavailableText({ sealedTo: "Bison", code: "no_view" })).toBe(line);
    expect(signInAgainText("your Chrome")).not.toMatch(/phone|agent|assistant|bot|—|\bhere\b|isn.t available/i);
    // no Take control for it, and a Chrome that is only out of reach keeps its own words
    expect(noViewToTake({ phase: "refused", code: "device_required" })).toBe(true);
    expect(noViewToTake({ phase: "ended", code: "no_view" })).toBe(true);
    expect(stageWait({ ...refused, code: "unavailable" }, undefined)).toBe("unavailable");
    // (`unavailable` comes only from a Chrome that is linked: never "Lost the connection" nor "Check that Chrome is open there")
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "unavailable" })).toBe(
      "Chrome on Bison is connected, but the view didn’t start.",
    );
    expect(unavailableText({ sealedTo: "Bison", code: "unavailable" })).not.toMatch(/Lost the connection|Check that Chrome is open|agent|assistant|bot/i);
  });
});

describe("a task in the person's own Chrome that signed in with the Vault", () => {
  const refused = { phase: "refused" as const, code: SIGNED_IN_WITH_VAULT, stream: undefined, firstFrame: false, chrome: "Chrome on Bison" };

  it("says so in plain words to a browser, and never tells it to sign in again", () => {
    const line = "This page has a sign-in on it, so it isn't shown while Sylo signs in.";
    expect(VAULT_SIGNIN_TEXT()).toBe(line);
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: SIGNED_IN_WITH_VAULT })).toBe(line);
    expect(VAULT_SIGNIN_TEXT()).not.toMatch(/sign in again|sign out|agent|assistant|bot|phone|card|—|–/i);
    // no Watch again (the wait is not "unavailable") and no Take control: a press would do nothing
    expect(stageWait(refused, undefined)).toBe("chrome");
    expect(stageWait(refused, undefined, false, true)).toBe("chrome");
    expect(noViewToTake(refused)).toBe(true);
  });

  it("says what the edge's reason says: a page with a sign-in is not shown while Sylo signs in, a login with no right to watch signs in again, and no reason is neither", () => {
    const said = (reason?: string) =>
      unavailableText({
        sealedTo: undefined,
        chrome: "Chrome on Bison",
        code: refusalCode({ code: "device_required", ...(reason === undefined ? {} : { reason }) }),
      });
    expect(said("fill")).toBe("This page has a sign-in on it, so it isn't shown while Sylo signs in.");
    expect(said("fill")).not.toMatch(/sign out|sign in again/i);
    expect(said("no_view")).toBe("Sign out and sign in again on this browser to watch Chrome on Bison.");
    expect(said()).toBe("The live view isn’t available right now.");
    expect(said("a_reason_a_later_minor_adds")).toBe("The live view isn’t available right now.");
    // another code keeps its own words whatever reason rides on it
    expect(refusalCode({ code: "unavailable", reason: "fill" })).toBe("unavailable");
  });

  it("does not say to sign in again when the edge's refusal is all this browser knows", () => {
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "device_required" })).not.toMatch(/sign in again|Vault/i);
  });
});

describe("when the Live marker shows", () => {
  it("only while the view is live and its stream's first frame is on screen", () => {
    expect(isLive({ phase: "live", stream: first, firstFrame: true }, undefined)).toBe(true);
    // the web's video tells its own first frame
    expect(isLive({ phase: "live", stream: first, firstFrame: false }, first)).toBe(true);
  });

  it("not over a still, while connecting, or before the first frame", () => {
    expect(isLive({ phase: "live", stream: first, firstFrame: false }, undefined)).toBe(false);
    expect(isLive({ phase: "live", stream: undefined, firstFrame: false }, undefined)).toBe(false);
    for (const phase of ["opening", "connecting"] as const) {
      expect(isLive({ phase, stream: first, firstFrame: true }, undefined), phase).toBe(false);
    }
    // a frame of an earlier stream is not this one's
    expect(isLive({ phase: "live", stream: second, firstFrame: false }, first)).toBe(false);
  });

  it("not once the view is idle, refused or over, though its last frame is still drawn", () => {
    for (const phase of ["idle", "refused", "unsupported", "ended"] as const) {
      expect(isLive({ phase, stream: first, firstFrame: true }, first), phase).toBe(false);
    }
  });

  it("for a person's own Chrome's sealed pictures while they keep coming, the same word as the cloud's video", () => {
    expect(isLive({ phase: "live", stream: undefined, firstFrame: true, picture: {} as never }, undefined)).toBe(true);
  });

  it("not once a sealed picture went stale, or the view is not live", () => {
    expect(isLive({ phase: "live", stream: undefined, firstFrame: true, picture: {} as never, stale: true }, undefined)).toBe(false);
    for (const phase of ["connecting", "ended", "refused"] as const) {
      expect(isLive({ phase, stream: undefined, firstFrame: true, picture: {} as never }, undefined), phase).toBe(false);
    }
  });
});

describe("when a wait's words show", () => {
  it("a closed browser's last page shows with no words over it; without one the box says it closed", () => {
    expect(wordsShow("closed", true)).toBe(false);
    expect(wordsShow("closed", false)).toBe(true);
  });

  it("every other wait keeps its words, still or not, and a playing stage has none", () => {
    for (const wait of ["connecting", "unavailable", "device", "idle"] as const) {
      expect(wordsShow(wait, true), wait).toBe(true);
      expect(wordsShow(wait, false), wait).toBe(true);
    }
    expect(wordsShow(undefined, true)).toBe(false);
  });
});

describe("a view of the person's own Chrome that is gone", () => {
  it("is unavailable, with no picture standing, and says which Chrome it lost; a cloud view keeps the plain words", () => {
    expect(stageWait({ phase: "ended", stream: undefined, firstFrame: false, picture: undefined }, undefined)).toBe("unavailable");
    expect(stageWait({ phase: "refused", code: "unavailable", retrying: false, stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    // the same name as the header gives it ("Chrome on Bison"), and what to do about it
    expect(unavailableText({ sealedTo: "Bison" })).toBe("Lost the connection to Chrome on Bison. Check that Chrome is open there, then watch again.");
    expect(unavailableText({ sealedTo: "Bison", code: "update_extension" })).toBe(
      "Lost the connection to Chrome on Bison. Update Sylo in Chrome to watch here.",
    );
    expect(stageWait({ phase: "ended", code: "update_extension", stream: undefined, firstFrame: false }, undefined)).toBe("unavailable");
    expect(unavailableText({ sealedTo: undefined })).toBe("The live view isn’t available right now.");
  });

  it("gives the reconnect or update hint when the Chrome's link dropped before any sealed view began, and only for a person's own Chrome", () => {
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Mac" })).toBe(
      "Lost the connection to Chrome on Mac. Check that Chrome is open there, then watch again.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Mac", code: "update_extension" })).toBe(
      "Lost the connection to Chrome on Mac. Update Sylo in Chrome to watch here.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: "your Chrome" })).toBe(
      "Lost the connection to your Chrome. Check that Chrome is open there, then watch again.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: undefined })).toBe("The live view isn’t available right now.");
    for (const text of [unavailableText({ sealedTo: "Mac" }), unavailableText({ sealedTo: undefined, chrome: "your Chrome" })]) {
      expect(text).not.toMatch(/agent|assistant|bot\b|—|–/i);
    }
  });
});

describe("the words of a view their Chrome refused", () => {
  it("name the reason in one plain line, and the stage stays unavailable with its Watch again, never connecting", () => {
    const base = { stream: undefined, firstFrame: false, retrying: false } as const;
    for (const code of ["no_window", "chrome_offline", "chrome_refused"]) {
      expect(stageWait({ ...base, phase: "refused", code }, undefined), code).toBe("unavailable");
      // a queued task alone is waiting for a browser: their Chrome's refusals never read as that, or as connecting
      expect(stageWait({ ...base, phase: "refused", code }, undefined, false, false), code).not.toBe("connecting");
    }
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "no_window" })).toBe(
      "Sylo has no window open in Chrome on Bison right now.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "chrome_refused" })).toBe(
      "Couldn't open the task's page in Chrome on Bison.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Bison", code: "chrome_offline" })).toBe(
      "Waiting for Chrome on Bison. This opens by itself when Chrome is back.",
    );
    for (const code of ["no_window", "chrome_refused", "chrome_offline"]) {
      expect(unavailableText({ sealedTo: undefined, chrome: "your Chrome", code })).not.toMatch(/agent|assistant|bot\b|—|–/i);
    }
  });
});

describe("the words of a view that is connecting", () => {
  it("say it is connecting, then, once it has taken longer than usual, that it is still trying: never `Preparing` for as long as it takes", () => {
    expect(connectingWords(false)).toBe(CONNECTING_WAIT_TEXT());
    expect(connectingWords(true)).toBe(SLOW_CONNECT_TEXT());
    // a window with no WebRTC says so only once the box has sent it no picture: until then it connects like any other
    expect(connectingWords(false, true)).toBe(NO_STREAM_TEXT());
    expect(connectingWords(true, true)).toBe(NO_STREAM_TEXT());
    // plain words: no word of the app's inside, no blame, nothing to do
    expect(SLOW_CONNECT_TEXT()).not.toMatch(/agent|assistant|bot|\u2014/i);
    expect(CONNECTING_WAIT_TEXT()).not.toMatch(/prepar/i);
  });
});

describe("what a view that stopped driving does", () => {
  const open = { live: true, closed: false, wantsControl: true, holdsControl: false, held: false };

  it("tells the person when the view never held the browser, and lets go of the press", () => {
    expect(takeEnded(open)).toEqual({ release: true, notice: true });
  });

  it("lets go of the press but says nothing when the view held the browser and was taken back from", () => {
    expect(takeEnded({ ...open, held: true })).toEqual({ release: true, notice: false });
  });

  it("does nothing after the person's own hand-back, which asks for no control", () => {
    expect(takeEnded({ ...open, wantsControl: false, held: true })).toEqual({ release: false, notice: false });
    expect(takeEnded({ ...open, wantsControl: false })).toEqual({ release: false, notice: false });
  });

  it("does nothing for a view that closed or is not live", () => {
    expect(takeEnded({ ...open, closed: true })).toEqual({ release: false, notice: false });
    expect(takeEnded({ ...open, live: false })).toEqual({ release: false, notice: false });
  });
});

describe("the words of a view by why it ended", () => {
  const base = { stream: undefined, firstFrame: false, retrying: false, phase: "ended" } as const;

  it("say the task's page isn't open, blaming nobody, with the way to open it, and the stage stays unavailable with its Watch again", () => {
    expect(stageWait({ ...base }, undefined)).toBe("unavailable");
    expect(unavailableText({ sealedTo: "Mac", endedBecause: "window_gone" })).toBe("The task's page isn't open in Chrome on Mac now. Watch again to open it.");
    expect(unavailableText({ sealedTo: undefined, chrome: "your Chrome", endedBecause: "window_gone" })).toBe(
      "The task's page isn't open in your Chrome now. Watch again to open it.",
    );
  });

  // The edge opens the page again on Watch before it gives up; what it says after it could not is not the line that came before, and neither blames the person.
  it("word a page that could not be opened again differently from a window with no tab, and neither blames the person", () => {
    const gone = unavailableText({ sealedTo: undefined, chrome: "your Chrome", endedBecause: "window_gone" });
    const failed = unavailableText({ sealedTo: undefined, chrome: "your Chrome", code: "chrome_refused" });
    expect(failed).toBe("Couldn't open the task's page in your Chrome.");
    expect(failed).not.toBe(gone);
    for (const text of [gone, failed]) {
      expect(text).not.toMatch(/closed|you closed|your fault|agent|assistant|bot\b|worker|—|–/i);
    }
  });

  it("say Chrome was closed and that the view opens by itself when it is back", () => {
    expect(unavailableText({ sealedTo: "Mac", endedBecause: "chrome_exit" })).toBe("Chrome was closed on Mac. This opens by itself when Chrome is back.");
    expect(unavailableText({ sealedTo: undefined, chrome: "Chrome on Mac", endedBecause: "chrome_exit" })).toBe(
      "Chrome was closed on Mac. This opens by itself when Chrome is back.",
    );
    expect(unavailableText({ sealedTo: undefined, chrome: "your Chrome", endedBecause: "chrome_exit" })).toBe(
      "Chrome was closed. This opens by itself when Chrome is back.",
    );
    // while the view is asked for again the stage is calm, as for any retried end
    expect(stageWait({ ...base, retrying: true }, undefined)).toBe("connecting");
  });

  it("keep Lost the connection for a link that was lost, and never for the two reasons above", () => {
    for (const endedBecause of ["lost", "expired", undefined] as const) {
      expect(unavailableText({ sealedTo: "Mac", endedBecause }), String(endedBecause)).toBe(
        "Lost the connection to Chrome on Mac. Check that Chrome is open there, then watch again.",
      );
    }
    for (const endedBecause of ["window_gone", "chrome_exit"] as const) {
      expect(unavailableText({ sealedTo: "Mac", endedBecause })).not.toContain("Lost the connection");
    }
    // a refusal or a missing update says what it says, whatever ended the view before
    expect(unavailableText({ sealedTo: "Mac", code: "update_extension", endedBecause: "window_gone" })).toContain("Update Sylo in Chrome");
  });

  it("never say agent, assistant or bot, and use no dash", () => {
    for (const endedBecause of ["window_gone", "chrome_exit"] as const) {
      for (const state of [{ sealedTo: "Mac" }, { sealedTo: undefined, chrome: "your Chrome" }] as const) {
        expect(unavailableText({ ...state, endedBecause })).not.toMatch(/agent|assistant|bot\b|—|–/i);
      }
    }
  });
});

// viewer-build-11: a view that drops on the phone's side after it was live is reconnecting, in the words of a link that went and comes back, never the first-start words.
describe("the words of a view the phone asks for again after it was live", () => {
  const drop = { phase: "opening", stream: undefined, firstFrame: false, retrying: true, reconnecting: true, holdsControl: true } as const;

  it("says Reconnecting, not Connecting, whichever way the view stands while it is asked for again", () => {
    for (const phase of ["ended", "opening", "connecting", "live"] as const) {
      const state = { ...drop, phase };
      expect(stageWait(state, undefined), phase).toBe("connecting");
      expect(waitWords(state, false, false), phase).toBe(RECONNECTING_TEXT());
      // a slow first start says the first-start line; a view that was live never does
      expect(waitWords(state, true, false), phase).toBe(RECONNECTING_TEXT());
    }
  });

  it("keeps the first-start words for a view that was never live", () => {
    expect(waitWords({ holdsControl: false }, false, false)).toBe(CONNECTING_WAIT_TEXT());
    expect(waitWords({ holdsControl: false }, true, false)).toBe(SLOW_CONNECT_TEXT());
    expect(waitWords({ holdsControl: false, noPictures: true }, false, false)).toBe(NO_STREAM_TEXT());
  });

  it("says after 20 s of reconnecting, while the person holds the browser, that they still have control", () => {
    expect(RECONNECT_LONG_MS).toBe(20_000);
    expect(STILL_RECONNECTING_HOLD_TEXT()).toBe("Still reconnecting. You still have control.");
    expect(waitWords(drop, false, true)).toBe(STILL_RECONNECTING_HOLD_TEXT());
    expect(reconnectingWords(true, false)).toBe(RECONNECTING_TEXT());
    expect(reconnectingWords(true, true)).toBe(STILL_RECONNECTING_HOLD_TEXT());
    // no hold, nothing to promise: the same words, however long
    expect(reconnectingWords(false, true)).toBe(RECONNECTING_TEXT());
    expect(waitWords({ ...drop, holdsControl: false }, false, true)).toBe(RECONNECTING_TEXT());
  });

  it("uses no em dash and none of the words copy keeps out", () => {
    for (const words of [RECONNECTING_TEXT(), STILL_RECONNECTING_HOLD_TEXT()]) {
      expect(words).not.toMatch(/\u2014|\bagent\b|\bassistant\b|\bbot\b/i);
    }
  });
});

// viewer-build-11: the header's title and Hand back come from the hold alone, and when the hold really ends the viewer says so in one line and Hand back goes in the same render.
describe("the viewer when a hold ends", () => {
  it("shows the hold (title and Hand back) from the hold alone: this view driving, or the run held", () => {
    expect(holdShown({}, true, false)).toBe(true);
    expect(holdShown({}, false, true)).toBe(true);
    expect(holdShown({}, false, false)).toBe(false);
  });

  it("titles a hold this view is not driving (after a reload: Take control again) as it titles one it drives, so the second line can name the task once", () => {
    expect(holdTitle({ holdsControl: false }, false, true)).toBe("You have control");
    expect(holdTitle({ holdsControl: true }, true, true)).toBe("You have control");
    expect(holdTitle({ holdsControl: false }, true, true)).toBe("Taking control…");
    expect(holdTitle({ holdsControl: true, settling: true }, true, true)).toBe("Taking control…");
    expect(holdTitle({ holdsControl: false }, false, false)).toBeUndefined();
    expect(holdTitle({ holdsControl: false, tookBack: true }, false, true)).toBeUndefined();
  });

  it("takes Hand back and the held title away in the same render as the line that says the hold is over", () => {
    // the run's own record may still say held in the render where the view says the hold ended: Hand back does not wait for it
    expect(holdShown({ tookBack: true }, false, true)).toBe(false);
    expect(holdShown({ tookBack: true }, true, true)).toBe(false);
    expect(tookBackText("Dex")).toBe("Dex has the browser again.");
    expect(tookBackText("Dex")).not.toMatch(/\u2014/);
    expect(CONTROL_MOVED_TEXT()).toBe("Control moved to another screen.");
  });
});

// viewer-build-11 (pay run): a view that ended draws no frame of the page, whatever its state still holds; a view reconnecting with the last holder keeps its picture.
describe("the picture of a view that ended", () => {
  const picture = { uri: "p", host: "", at: 1, w: 1, h: 1 } as never;
  const base = { stream: undefined, firstFrame: true, picture } as const;

  it("is drawn while the view is live, or reconnecting with the last holder, and not once it ended or was turned down", () => {
    expect(picturePlays({ ...base, phase: "live" })).toBe(true);
    expect(picturePlays({ ...base, phase: "ended", reconnecting: true })).toBe(true);
    expect(picturePlays({ ...base, phase: "ended" })).toBe(false);
    expect(picturePlays({ ...base, phase: "refused" })).toBe(false);
    expect(picturePlays({ phase: "live", picture: undefined })).toBe(false);
  });

  it("leaves an ended view on the words of its reason, with no frame, and a reconnecting one on its picture", () => {
    expect(stageWait({ ...base, phase: "ended" }, undefined)).toBe("unavailable");
    expect(stageWait({ ...base, phase: "ended", retrying: true }, undefined)).toBe("connecting");
    expect(stageWait({ ...base, phase: "ended", reconnecting: true, retrying: true }, undefined)).toBeUndefined();
    expect(isLive({ ...base, phase: "ended" }, undefined)).toBe(false);
  });
});

// viewer-build-13: the dim over a sealed picture is one pure function of the view's current evidence. A flag set by one connection and cleared only by an event of
// that same connection stood forever once a new connection took over (the owner's D1: dimmed under "Waiting for the page…" for minutes while the page moved).
describe("the dim over a sealed picture", () => {
  const picture = {} as never;
  const playing = { phase: "live", picture, firstFrame: true, holdsControl: true } as const;

  it("is none while the pictures come, whatever the view went through before", () => {
    expect(pictureDim(playing)).toBeUndefined();
    expect(pictureDim({ ...playing, reconnecting: undefined, away: undefined, stale: undefined })).toBeUndefined();
    expect(isLive({ ...playing, stream: undefined }, undefined)).toBe(true);
    expect(viewOff(playing)).toBe(false);
  });

  it("says reconnecting while the link is down or served again, and waiting while the pictures stop with the link thought alive", () => {
    expect(pictureDim({ ...playing, phase: "ended", reconnecting: true })).toBe("reconnecting");
    expect(pictureDim({ ...playing, away: true })).toBe("reconnecting");
    expect(pictureDim({ ...playing, stale: true })).toBe("waiting");
    expect(isLive({ ...playing, stream: undefined, stale: true }, undefined)).toBe(false);
    expect(isLive({ ...playing, stream: undefined, away: true }, undefined)).toBe(false);
    for (const dim of [{ reconnecting: true }, { away: true }, { stale: true }] as const) {
      expect(viewOff({ ...playing, ...dim })).toBe(true);
    }
  });

  it("has no picture to dim for a view that ended, or none yet", () => {
    expect(pictureDim({ phase: "ended", picture, stale: true })).toBeUndefined();
    expect(pictureDim({ phase: "live", picture: undefined, stale: true })).toBeUndefined();
  });

  it("says the plain words of its cause, and after a long while under the person's hold that they still have control", () => {
    expect(dimWords("waiting", true, false)).toBe(WAITING_PAGE_TEXT());
    expect(dimWords("reconnecting", true, false)).toBe(RECONNECTING_TEXT());
    expect(dimWords("waiting", true, true)).toBe(WAITING_PAGE_TEXT());
    expect(dimWords("reconnecting", true, true)).toBe(STILL_RECONNECTING_HOLD_TEXT());
    expect(dimWords("reconnecting", false, true)).toBe(RECONNECTING_TEXT());
    expect(dimWords("waiting", false, true)).toBe(WAITING_PAGE_TEXT());
  });

  it("takes the person's touches only over a live picture they hold, so a tap made after it says Live is never dropped on its way", () => {
    expect(takesTouches({ ...playing, stream: undefined }, undefined)).toBe(true);
    expect(takesTouches({ ...playing, stream: undefined, holdsControl: false }, undefined)).toBe(false);
    // (the hold's first picture has not come: the extension would drop a touch that names the stretch before)
    for (const off of [{ reconnecting: true }, { away: true }, { stale: true }, { settling: true }, { phase: "connecting" }, { phase: "ended" }] as const) {
      expect(takesTouches({ ...playing, stream: undefined, ...off }, undefined), JSON.stringify(off)).toBe(false);
    }
    // the cloud's own browser: a stream whose first frame played
    expect(takesTouches({ phase: "live", stream: first, firstFrame: true, holdsControl: true }, undefined)).toBe(true);
    expect(takesTouches({ phase: "live", stream: first, firstFrame: false, holdsControl: true }, undefined)).toBe(false);
  });
});

describe("the words for a tap, a word or a key that did not land in the person's own Chrome", () => {
  it("say nothing for one that landed, and in plain words why for each that did not", () => {
    expect(inputWords(undefined)).toBeUndefined();
    expect(inputWords({ result: "landed", n: 3 })).toBeUndefined();
    const words = (["not_held", "stale", "failed", "silent"] as const).map((result) => inputWords({ result, n: 1 }));
    expect(words.every((each) => typeof each === "string" && each.length > 0)).toBe(true);
    expect(new Set(words).size).toBe(4);
    // (the app's copy rules: no em dash, nothing about an agent or a bot)
    for (const each of words) {
      expect(each).not.toMatch(/\u2014|agent|assistant|bot\b/i);
    }
    // (an input that may still land, or that went in part, is never answered with "try again": obeying it could type a word or send a form twice)
    expect(inputWords({ result: "silent", n: 1 })).toBe("Chrome hasn't answered that yet.");
    for (const result of ["silent", "failed"] as const) {
      expect(inputWords({ result, n: 1 })).not.toMatch(/again|retry|re-?send/i);
    }
  });

  it("stay on screen for a few seconds, and no longer", () => {
    expect(INPUT_NOTE_MS).toBeGreaterThanOrEqual(3_000);
    expect(INPUT_NOTE_MS).toBeLessThanOrEqual(6_000);
  });
});

describe("the stage of a view that was live and is lost", () => {
  it("says it is reconnecting, never that the task needs the person, which is for a view that was not live", () => {
    const lost = { phase: "connecting", stream: undefined, firstFrame: false, reconnecting: true } as const;
    expect(stageWait(lost, undefined, false, true)).toBe("connecting");
    expect(stageWait({ ...lost, phase: "ended", retrying: true }, undefined, false, true)).toBe("connecting");
    expect(stageWait({ ...lost, phase: "unsupported" }, undefined, false, true)).toBe("connecting");
    // a view that never played still says what the task waits on
    expect(stageWait({ phase: "connecting", stream: undefined, firstFrame: false }, undefined, false, true)).toBe("needs");
  });

  it("stands on the kept frame, then the page's still, while it reconnects, so the stage is never the bones of a browser", () => {
    const lost = { stream: undefined, firstFrame: false, reconnecting: true } as const;
    const kept = { uri: "data:image/jpeg;base64,KEPT", at: 1_000 };
    const still = "data:image/jpeg;base64,STILL";
    expect(stagePicture(lost, { kept, still }, 2_000)).toEqual({ kind: "kept", uri: kept.uri });
    // never the skeleton while any picture of the page exists
    expect(stagePicture(lost, { still }, 2_000)).toEqual({ kind: "still", uri: still });
    expect(stagePicture(lost, { kept }, 2_000)).toEqual({ kind: "kept", uri: kept.uri });
    // a kept frame older than its time is no picture; the still stands in
    expect(stagePicture(lost, { kept, still }, kept.at + KEPT_FRAME_MS + 1)).toEqual({ kind: "still", uri: still });
    // a view that was live and has no picture at all is a plain box with its words, never the bones of a first start
    expect(stagePicture(lost, {}, 2_000)).toEqual({ kind: "none" });
    expect(stagePicture(lost, { kept }, kept.at + KEPT_FRAME_MS + 1)).toEqual({ kind: "none" });
  });

  it("stands on the kept picture of a view of pictures (no stream) that ended, dimmed under its words, not the bones", () => {
    const kept = { uri: "data:image/jpeg;base64,KEPT", at: 1_000 };
    expect(stagePicture({ stream: undefined, firstFrame: false, reconnecting: true }, { kept }, 2_000)).toEqual({ kind: "kept", uri: kept.uri });
  });

  it("shows the bones of a browser only for a view that never held a drawn picture on this device", () => {
    const first = { stream: undefined, firstFrame: false } as const;
    expect(stagePicture(first, {}, 1)).toEqual({ kind: "placeholder" });
    expect(stagePicture(first, { still: "data:image/jpeg;base64,STILL" }, 1)).toEqual({ kind: "still", uri: "data:image/jpeg;base64,STILL" });
  });

  it("stands on a fresh kept frame whichever way the stream stopped and whatever phase the view is in while it is asked for again, never the bones", () => {
    const kept = { uri: "data:image/jpeg;base64,KEPT", at: 1_000 };
    const still = "data:image/jpeg;base64,STILL";
    const stopped = { stream: undefined, firstFrame: false } as const;
    // (`reconnecting` is not the test: it is cleared on several paths that are not an end, and the view is still asked for)
    for (const reconnecting of [undefined, true, false]) {
      expect(stagePicture({ ...stopped, reconnecting }, { kept, still }, 2_000)).toEqual({ kind: "kept", uri: kept.uri });
      expect(stagePicture({ ...stopped, reconnecting }, { kept }, 2_000)).toEqual({ kind: "kept", uri: kept.uri });
    }
    // none held: the still, then the bones
    expect(stagePicture(stopped, { still }, 2_000)).toEqual({ kind: "still", uri: still });
    expect(stagePicture(stopped, {}, 2_000)).toEqual({ kind: "placeholder" });
    // a stale one is none
    expect(stagePicture(stopped, { kept, still }, kept.at + KEPT_FRAME_MS + 1)).toEqual({ kind: "still", uri: still });
    expect(stagePicture(stopped, { kept }, kept.at + KEPT_FRAME_MS + 1)).toEqual({ kind: "placeholder" });
  });

  it("is the video once a stream has drawn, and never the video without both", () => {
    const stream = {};
    expect(stagePicture({ stream, firstFrame: true }, {}, 1)).toEqual({ kind: "video" });
    expect(stagePicture({ stream, firstFrame: false, reconnecting: true }, { kept: { uri: "k", at: 1 } }, 2)).toEqual({ kind: "kept", uri: "k" });
    expect(stagePicture({ stream, firstFrame: false }, {}, 1)).toEqual({ kind: "placeholder" });
    expect(stagePicture({ stream: undefined, firstFrame: true }, {}, 1)).toEqual({ kind: "placeholder" });
  });

  it("keeps the picture taken at the background for ten minutes, and no longer", () => {
    const held = { uri: "data:image/jpeg;base64,AAAA", at: 1_000 };
    expect(keptStillUri(held, 1_000 + KEPT_STILL_MS)).toBe(held.uri);
    expect(keptStillUri(held, 1_000 + KEPT_STILL_MS + 1)).toBeUndefined();
    expect(keptStillUri("none", 1_000)).toBeUndefined();
    expect(keptStillUri(undefined, 1_000)).toBeUndefined();
  });
});

describe("who holds a task's browser, from one screen's side", () => {
  const none = { holdsControl: false, wantsControl: false, heldElsewhere: false, phase: "live" } as const;

  it("is this screen's own when its view holds the browser or asked to, whatever the run says", () => {
    for (const holder of ["none", "mine", "other", "unknown"] as const) {
      expect(holdOf({ ...none, holdsControl: true }, holder)).toBe("here");
      expect(holdOf({ ...none, wantsControl: true }, holder)).toBe("here");
    }
  });

  it("words a header's status by the hold: another screen's hold is never 'You have control' here", () => {
    expect(statusFor("You have control", "elsewhere")).toBe(heldElsewhereWord());
    expect(statusFor("You have control", "lost")).toBe("You have control");
    expect(statusFor("Working", "elsewhere")).toBe("Working");
  });

  it("is nobody's when the run says nobody holds it", () => {
    expect(holdOf(none, "none")).toBe("none");
  });

  it("is another screen's when the run names another screen as the holder, with no word from the box at all (a screen fresh after a reload, or once the holding view ended)", () => {
    // fails on revert: before the run named its holder this was 'lost' ("You have control" and "Take control again" of a task another screen holds)
    expect(holdOf(none, "other")).toBe("elsewhere");
    expect(holdOf({ ...none, phase: "ended" }, "other")).toBe("elsewhere");
    expect(holdOf({ ...none, phase: "refused" }, "other")).toBe("elsewhere");
    expect(holdOf({ ...none, phase: "opening" }, "other")).toBe("elsewhere");
  });

  it("is this screen's lost hold (Hand back, Take control again) when the run names this screen and no view of it drives", () => {
    expect(holdOf(none, "mine")).toBe("lost");
    expect(holdOf({ ...none, phase: "ended" }, "mine")).toBe("lost");
    // the box's word and the idle wait are about a view, never about whose hold the run names
    expect(holdOf({ ...none, heldElsewhere: true }, "mine")).toBe("lost");
    expect(holdOf({ ...none, phase: "idle" }, "mine")).toBe("lost");
  });

  it("says nothing of this screen's hold while the view is still on its way", () => {
    expect(holdOf({ ...none, phase: "opening" }, "mine")).toBe("none");
    expect(holdOf({ ...none, phase: "connecting" }, "mine")).toBe("none");
  });

  it("keeps the old evidence for a hold that does not name its screen: the box naming another session, or a view waiting behind this screen's hands", () => {
    expect(holdOf({ ...none, heldElsewhere: true }, "unknown")).toBe("elsewhere");
    expect(holdOf({ ...none, phase: "idle" }, "unknown")).toBe("elsewhere");
    expect(holdOf(none, "unknown")).toBe("lost");
    expect(holdOf({ ...none, phase: "opening" }, "unknown")).toBe("none");
  });
});

describe("the takeover's line of news, whole", () => {
  const sylo = "Sylo";
  const quiet = { notice: undefined, movedAway: undefined, tookBack: undefined, elsewhere: false, sylo };

  it("says nothing when there is no news", () => {
    expect(takeoverNote(quiet)).toBeUndefined();
  });

  it("says control moved to another screen, ahead of the line for a hold the edge ended", () => {
    expect(takeoverNote({ ...quiet, movedAway: true, tookBack: true })).toBe("Control moved to another screen.");
  });

  it("says Sylo has the browser again, then that another screen holds the task", () => {
    expect(takeoverNote({ ...quiet, tookBack: true })).toBe("Sylo has the browser again.");
    expect(takeoverNote({ ...quiet, elsewhere: true })).toBe(heldElsewhereText());
    expect(heldElsewhereText()).toBe(`${heldElsewhereWord()}.`);
  });

  it("puts the person's own notice first", () => {
    expect(takeoverNote({ ...quiet, notice: "Couldn’t take control.", movedAway: true })).toBe("Couldn’t take control.");
  });
});

describe("the words of a wait behind a task in the person's hands", () => {
  it("names that task and says the tap hands it back first", () => {
    expect(handsWaitText("Visit ten book category pages")).toBe(
      "You have control of “Visit ten book category pages”. Watching or taking this one hands it back first.",
    );
    expect(handsWaitText(undefined)).toContain("another task");
    expect(handsWaitText("  ")).toContain("another task");
  });

  it("has buttons that say what they do", () => {
    expect(HANDS_WATCH_LABEL()).toBe("Hand back and watch");
    expect(HANDS_TAKE_LABEL()).toBe("Hand back and take");
  });
});

describe("what a stage does with the live picture it was drawing when the view stops (liveLayer)", () => {
  const drawing = { plays: false, drawn: true, next: "kept" as const, nextLoaded: false, since: 1_000, now: 1_001 };

  it("draws the live picture while pictures play", () => {
    expect(liveLayer({ ...drawing, plays: true })).toBe("live");
    expect(liveLayer({ ...drawing, plays: true, drawn: false, next: "none" })).toBe("live");
  });

  it("freezes the picture that was drawn, only toward a kept frame that has not loaded yet, and only for SETTLE_MS", () => {
    expect(liveLayer(drawing)).toBe("frozen");
    expect(liveLayer({ ...drawing, now: drawing.since + SETTLE_MS - 1 })).toBe("frozen");
    expect(liveLayer({ ...drawing, now: drawing.since + SETTLE_MS })).toBe("none");
  });

  it("lets go once the kept frame has loaded", () => {
    expect(liveLayer({ ...drawing, nextLoaded: true })).toBe("none");
  });

  it("never keeps the last live picture toward anything but a kept frame (a pay run has none, a page that ended for good has none)", () => {
    for (const next of ["still", "placeholder", "none", "video"] as const) {
      expect(liveLayer({ ...drawing, next })).toBe("none");
    }
  });

  it("freezes nothing that never drew", () => {
    expect(liveLayer({ ...drawing, drawn: false })).toBe("none");
  });
});
