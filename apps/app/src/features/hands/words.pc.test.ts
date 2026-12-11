// Computer use's words in a PC's window (WebView2 on https://tauri.localhost): every page there speaks of this PC, never of a Mac, macOS or its
// settings. The window is told by the address Tauri serves it at (core/desktop/system.ts); here it is a PC's.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/core/desktop/system", () => ({ desktopSystem: () => "windows" }));

const { emptyLine, liveRow } = await import("./activity");
const { LOGIN } = await import("./login");
const { VAULTS } = await import("./vaults");
const { FILES, folderClassTitle, folderPart, linkWhyLine, NEVER, notKept, offLimitsNote, RESET_NOTICE, refusalNote, SETUP, STATUS, THIS_MAC, waitingLine } =
  await import("./words");

// breaks if a word of these pages says Mac on a PC
describe("Computer use in a PC's window", () => {
  it("calls the computer this PC in the status card", () => {
    expect(STATUS.new.line("your Sylo")).toBe("Set up your Sylo on this PC. It can then use your apps and your files.");
    expect(STATUS.unlinked.line("your Sylo")).toBe("Your choices are kept on this PC. Your Sylo can use them once this PC is linked to it.");
    expect(STATUS.paused.line("your Sylo")).toBe("Your Sylo can’t do anything on this PC until you resume.");
    expect(STATUS.asking.line()).toBe("Your PC is asking you something in a panel of its own.");
  });

  it("says why this PC didn't link in a PC's words", () => {
    expect(linkWhyLine("wrong_env")).toBe("This PC is signed in to a different Sylo environment than this app. Sign in again with the right one.");
    expect(linkWhyLine("other_account")).toBe("This PC is linked to a different account. Sign in to that account here, or unlink the PC first.");
    expect(linkWhyLine("expired")).toBe("This PC’s clock and the sign-in don’t agree. Check the date and time, then try again.");
    expect(linkWhyLine("malformed")).toBe("This PC didn’t accept the sign-in. Sign out and in again.");
  });

  it("says what the PC answered in a PC's words", () => {
    const notes = refusalNote();
    expect(notes.busy).toBe("Answer the question on your PC first.");
    expect(notes.changed).toBe("Your settings changed while your PC asked, so nothing was changed. Try again.");
    expect(notes.not_saved).toBe("This PC couldn’t save that. Try again.");
    expect(notes.not_installed).toBe("That app isn’t on this PC.");
    expect(notKept()).toBe("In effect now, but this PC couldn’t save it, so it may not last a restart.");
    expect(RESET_NOTICE()).toBe("Computer use settings on this PC couldn’t be read, so they were reset.");
    expect(waitingLine()).toBe("Waiting for your OK on this PC…");
  });

  it("calls a folder's bin the Recycle Bin, as Windows does", () => {
    expect(folderClassTitle().delete).toBe("Move to the Recycle Bin");
    expect(folderPart().delete).toEqual({ allow: "Moves to the Recycle Bin", ask: "Asks before the Recycle Bin", deny: "Never moves to the Recycle Bin" });
  });

  it("names AppData, which a PC's host keeps out of every folder, where a Mac names its Library", () => {
    expect(offLimitsNote()).toBe("Hidden files and your AppData folder stay off limits, in every folder.");
  });

  it("names the sidebar's row and the page's group This PC", () => {
    expect(THIS_MAC.title).toBe("This PC");
  });

  it("tells where it never works without macOS, System Settings, the Keychain or Full Disk Access", () => {
    const foot = NEVER("Your Sylo");
    expect(foot).toContain("this PC");
    expect(foot).not.toMatch(/\bMac\b|macOS|System Settings|Keychain/);
    expect(FILES.line("Your Sylo", "unknown")).toBe("Your Sylo can work in the files in your home folder.");
  });

  it("sets up this PC", () => {
    expect(SETUP.intro.lede()).toBe("It can use any app on this PC.");
    expect(SETUP.done.title).toBe("All set on this PC");
    expect(SETUP.done.unlinked("your Sylo")).toBe("Your choices are kept on this PC. Your Sylo can use them once this PC is linked to it.");
  });

  it("says this PC in its activity, its vaults and its login item, which starts in the system tray", () => {
    expect(liveRow({ paused: true, acting: undefined, asking: false }, "your Sylo")).toMatchObject({
      line: "your Sylo does nothing on this PC until you resume.",
    });
    expect(emptyLine("all", "your Sylo")).toBe("Nothing yet. What your Sylo does on this PC shows here.");
    expect(VAULTS.addHint).toBe("Opens your PC’s own picker");
    expect(VAULTS.needsSetup).toBe("Finish setting up this PC first, then add a vault here.");
    expect(LOGIN.line).toBe("Sylo starts in the system tray when you log in, with its window closed.");
  });
});
