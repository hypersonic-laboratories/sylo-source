import { describe, expect, it } from "vitest";

import { PROBLEM_LINE } from "../../core/desktop/update.ts";
import { UPDATE, updateRowView } from "./update-words";

describe("the update row", () => {
  it("says a pressed restart is under way, or waits for your Sylo to finish first, with no button", () => {
    expect(updateRowView({ state: "restarting", version: "1.4.0" }, false)).toEqual({
      title: UPDATE.restartingTitle,
      line: UPDATE.restartingLine,
      downloading: true,
      action: undefined,
    });
    expect(updateRowView({ state: "waiting", version: "1.4.0", on: "sylo" }, false)).toEqual({
      title: UPDATE.readyTitle,
      line: UPDATE.finishingLine,
      downloading: true,
      action: undefined,
    });
    expect(updateRowView({ state: "waiting", version: "1.4.0" }, false)?.line, "the Mac's hands, as before").toBe(UPDATE.waitingLine);
  });

  it("says a press found nothing to install, and nothing once that has been said", () => {
    expect(updateRowView({ state: "current" }, false, true)).toEqual({
      title: UPDATE.nothingTitle,
      line: UPDATE.nothingLine,
      downloading: false,
      action: undefined,
    });
    expect(updateRowView({ state: "current" }, false, false)).toBeNull();
    for (const line of [UPDATE.restartingTitle, UPDATE.restartingLine, UPDATE.finishingLine, UPDATE.nothingTitle, UPDATE.nothingLine]) {
      expect(line).not.toMatch(/\b(agent|assistant|bot|machine)s?\b/i);
      expect(line).not.toContain("—");
    }
  });

  it("shows nothing where there is no update to speak of", () => {
    expect(updateRowView(undefined, false)).toBeNull();
    expect(updateRowView({ state: "current" }, false)).toBeNull();
    expect(updateRowView({ state: "current" }, true)).toBeNull();
  });

  it("says a build is downloading, how far once the app knows, with no button yet", () => {
    expect(updateRowView({ state: "downloading", version: "1.4.0", percent: undefined }, false)).toEqual({
      title: UPDATE.downloadingTitle,
      line: UPDATE.downloadingLine,
      downloading: true,
      action: undefined,
    });
    expect(updateRowView({ state: "downloading", version: "1.4.0", percent: 42 }, false)?.line).toBe("Downloading Sylo 1.4.0 · 42%");
  });

  it("offers Restart once it is downloaded, naming its version, and says when the restart failed", () => {
    const ready = updateRowView({ state: "ready", version: "1.4.0" }, false);
    expect(ready).toEqual({
      title: "Update ready",
      line: "Version 1.4.0 is downloaded. Restart Sylo to start using it.",
      downloading: false,
      action: "restart",
    });
    expect(updateRowView({ state: "ready", version: "1.4.0" }, true)?.line).toBe(UPDATE.failed);
  });

  it("says why a restart couldn't put the build in place, with what to press instead", () => {
    expect(updateRowView({ state: "ready", version: "1.4.0", problem: "permission" }, false)).toEqual({
      title: UPDATE.stoppedTitle,
      line: PROBLEM_LINE.permission,
      downloading: false,
      action: "download",
    });
    expect(updateRowView({ state: "ready", version: "1.4.0", problem: "space" }, true)?.action).toBe("restart");
    expect(updateRowView({ state: "ready", version: "1.4.0", problem: "moved" }, false)?.action).toBeUndefined();
  });

  it("says a restart waits for the Mac's hands, with nothing more to press", () => {
    expect(updateRowView({ state: "waiting", version: "1.4.0" }, false)).toEqual({
      title: UPDATE.readyTitle,
      line: UPDATE.waitingLine,
      downloading: true,
      action: undefined,
    });
  });

  it("tells a .deb that a new version is ready, with one button to the download page and a note that the AppImage updates itself", () => {
    expect(updateRowView({ state: "available", version: "1.4.0" }, false)).toEqual({
      title: "A new version is ready",
      line: "Version 1.4.0 is out. The AppImage version of Sylo updates itself.",
      downloading: false,
      action: "download",
    });
    expect(updateRowView({ state: "available", version: "1.4.0" }, true)?.line).toBe(UPDATE.downloadFailed);
  });

  it("asks a Mac running Sylo from its DMG to move it to Applications, and says when the move failed", () => {
    expect(updateRowView({ state: "move" }, false)).toEqual({ title: UPDATE.moveTitle, line: UPDATE.moveLine, downloading: false, action: "move" });
    expect(updateRowView({ state: "move" }, true)?.line).toBe(UPDATE.moveFailed);
  });

  it("says in a line why an update stopped, with nothing to press", () => {
    const refused = updateRowView({ state: "failed", code: "signature", version: "1.4.0" }, false);
    expect(refused).toEqual({
      title: UPDATE.stoppedTitle,
      line: "The new version didn’t pass its checks, so it wasn’t installed.",
      downloading: false,
      action: undefined,
    });
    expect(updateRowView({ state: "failed", code: "not_writable", version: undefined }, false)?.line).toContain("can’t update itself where it is");
  });

  it("never calls Sylo an agent, an assistant or a bot", () => {
    const words = [
      ...Object.values(UPDATE),
      updateRowView({ state: "ready", version: "1" }, false)?.line ?? "",
      updateRowView({ state: "available", version: "1" }, false)?.line ?? "",
    ].join(" ");
    expect(words).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
  });
});
