// The Settings row of a Sylo on a computer: one line, in the home's own words, only where a computer holds or takes the Sylo.
import { describe, expect, it } from "vitest";
import { dropWarning } from "../../../core/home/copy.ts";
import { computerNamed, HOME_WORDS, homePage, homeRowLine, SAMPLE_HOMES, sampleHomeRow, sampleSystem } from "./model.ts";

describe("homeRowLine", () => {
  const computer = "this Mac";

  it("is no row for a Sylo in the cloud that nothing moves", () => {
    expect(homeRowLine({ computer })).toBeUndefined();
    expect(homeRowLine({ computer, where: { place: "none", done: [] }, view: { where: "cloud", state: "offline" } })).toBeUndefined();
  });

  it("says the Sylo is moving in while the Mac takes it in, and when that stopped", () => {
    expect(homeRowLine({ computer, where: { place: "preparing", step: "keys", done: ["space"] } })).toBe("Moving in to this Mac");
    expect(homeRowLine({ computer, where: { place: "moving", step: "moving", done: ["space", "keys"] } })).toBe("Moving in to this Mac");
    expect(homeRowLine({ computer, where: { place: "failed", step: "keys", done: ["space"], code: "declined" } })).toBe("Moving in didn't finish");
    expect(homeRowLine({ computer, where: { place: "failed", done: [], code: "not_home" } })).toBe("No longer on this Mac");
  });

  it("says where it lives and the home's state in the home's own words", () => {
    const home = { place: "home", done: ["space", "keys", "moving", "checking"] } as const;
    expect(homeRowLine({ computer, where: home })).toBe("On this Mac · Online");
    expect(homeRowLine({ computer, where: home, view: { where: "home", state: "online" } })).toBe("On this Mac · Online");
    expect(homeRowLine({ computer, view: { where: "home", state: "starting" } })).toBe("This Mac is starting your Sylo.");
    expect(homeRowLine({ computer: "Studio", view: { where: "home", state: "asleep" } })).toBe("Studio is asleep. Your Sylo answers when it wakes.");
    expect(homeRowLine({ computer, view: { where: "home", state: "failing" } })).toBe("Your Sylo isn't working on this Mac right now.");
  });
});

describe("the sample-data build's seeds", () => {
  it("draw the row in every state, and nothing for no seed", () => {
    expect(sampleHomeRow({})).toBeUndefined();
    expect(sampleHomeRow({ home: "elsewhere" })).toBeUndefined();
    for (const home of SAMPLE_HOMES) {
      const input = sampleHomeRow({ home, where: "mac" });
      expect(input === undefined ? undefined : homeRowLine(input)).toMatch(/\S/);
    }
  });

  it("draw a PC's own window as a PC's, a Mac's as a Mac's, and any other device naming the computer", () => {
    expect(sampleSystem({ where: "pc" })).toBe("pc");
    expect(sampleSystem({ where: "mac" })).toBe("mac");
    expect(sampleSystem({})).toBeUndefined();
    for (const home of SAMPLE_HOMES) {
      const input = sampleHomeRow({ home, where: "pc" });
      const line = input === undefined ? undefined : homeRowLine(input);
      expect(line).toMatch(/\bthis PC\b|^Moving in didn't finish$/i);
      expect(line).not.toMatch(/\bMac\b/);
    }
    expect(sampleHomeRow({ home: "online" })?.computer).toBe("Studio");
  });
});

describe("how the computer is named", () => {
  it("is this window's own name where its take-in is under way or it holds the Sylo, and your computer anywhere else", () => {
    expect(computerNamed({ place: "home", done: [] }, "this PC")).toBe("this PC");
    expect(computerNamed({ place: "moving", step: "moving", done: [] }, "this Mac")).toBe("this Mac");
    // a desktop that doesn't hold the Sylo is no "this Mac" for another computer's Sylo
    expect(computerNamed({ place: "none", done: [] }, "this Mac")).toBe("your computer");
    expect(computerNamed(undefined, "this PC")).toBe("your computer");
  });

  it("says the move back removes it from this computer, a Mac or a PC", () => {
    expect(HOME_WORDS.leaveNote("this Mac")).toBe("Everything it keeps moves to Sylo's cloud, sealed with your keys. Then it's removed from this Mac.");
    expect(HOME_WORDS.leaveNote("this PC")).toBe("Everything it keeps moves to Sylo's cloud, sealed with your keys. Then it's removed from this PC.");
  });

  it("says the Sylo moves in to and is no longer on this PC in a PC's own window", () => {
    expect(homeRowLine({ computer: "this PC", where: { place: "moving", step: "moving", done: ["space", "keys"] } })).toBe("Moving in to this PC");
    expect(homeRowLine({ computer: "this PC", where: { place: "failed", done: [], code: "not_home" } })).toBe("No longer on this PC");
    expect(homeRowLine({ computer: "this PC", view: { where: "home", state: "asleep" } })).toBe("This PC is asleep. Your Sylo answers when it wakes.");
  });
});

describe("homePage", () => {
  const now = new Date(2026, 9, 29, 15, 0).getTime();
  const from = new Date(2026, 9, 29, 14, 5).getTime();

  it("offers the Mac that hosts the move back, and no other device a button while the Sylo is in the cloud", () => {
    expect(homePage({ computer: "this Mac", where: { place: "home", done: [] }, now }).action).toBe("leave");
    expect(homePage({ computer: "Studio", view: { where: "cloud", state: "offline" }, now }).action).toBe("none");
  });

  it("offers any other device the move without the computer, and its warning says what becomes of the computer's copy", () => {
    const asleep = homePage({ computer: "Studio", view: { where: "home", state: "asleep" }, now });
    expect(asleep).toMatchObject({ action: "drop", button: "Move to the cloud without Studio" });
    expect(asleep.warning).toEqual({
      title: "Move your Sylo to the cloud?",
      body: "Your Sylo starts in the cloud now, from what Sylo's servers hold. The next time Studio is online, it sends its copy back to the cloud.",
      risk: "If Studio never comes back online, what only it held is lost.",
      accept: "Move to the cloud",
      cancel: "Not now",
    });
    const online = homePage({ computer: "Studio", view: { where: "home", state: "online" }, chain: "elsewhere", now });
    expect(online.warning).toEqual({
      title: "Move your Sylo to the cloud?",
      body: "Studio is online, so it sends everything to the cloud first. It deletes its copy only once the cloud has it all.",
      accept: "Move to the cloud",
      cancel: "Not now",
    });
  });

  it("says nothing on the page any more that the warning now says, nor that moving from the computer is the only way to bring everything", () => {
    const page = homePage({ computer: "Studio", view: { where: "home", state: "online" }, now });
    expect(Object.keys(page).sort()).toEqual(["action", "button", "warning"]);
    expect(JSON.stringify(page)).not.toMatch(/Move it from there|There's no backup|starts with nothing/);
  });

  it("takes the warning's words from what this device knows: online only where the relay says so, else the words for a computer that is off", () => {
    for (const state of ["asleep", "starting", "updating", "failing", "offline", "leaving"] as const) {
      expect(dropWarning(state, "your computer")).toMatchObject({ risk: "If your computer never comes back online, what only it held is lost." });
    }
    expect(dropWarning(undefined, "your computer").body).toBe(
      "Your Sylo starts in the cloud now, from what Sylo's servers hold. The next time your computer is online, it sends its copy back to the cloud.",
    );
    // no view (the chat not connected) is a state this device can't tell: the safe words
    const unknown = homePage({ computer: "your computer", chain: "elsewhere", now });
    expect(unknown).toMatchObject({ action: "drop", warning: { risk: "If your computer never comes back online, what only it held is lost." } });
    expect(dropWarning("online", "your computer").body).toBe(
      "Your computer is online, so it sends everything to the cloud first. It deletes its copy only once the cloud has it all.",
    );
    expect(dropWarning("online", "your computer").risk).toBeUndefined();
  });

  it("says once the Sylo is back in the cloud, from when or starting fresh", () => {
    expect(homePage({ computer: "Studio", view: { where: "cloud", state: "offline" }, back: { at: now }, now }).back).toBe(
      "Your Sylo is back in the cloud. It starts fresh: nothing was kept off Studio.",
    );
    expect(homePage({ computer: "Studio", back: { from, at: now }, now }).back).toMatch(/^Your Sylo is back in the cloud, as it was at /);
  });

  it("says while the cloud still brings things over, and on the computer that left that it keeps its copy until then", () => {
    const bringing = { from, at: now, left: 18, aside: 0 };
    expect(homePage({ computer: "Studio", view: { where: "cloud", state: "offline" }, back: bringing, now }).back).toMatch(
      /^Your Sylo is back in the cloud, as it was at .*\. It's still bringing some things over\.$/,
    );
    expect(homePage({ computer: "this Mac", where: { place: "home", done: [] }, back: { ...bringing, left: 0, aside: 3 }, now }).back).toMatch(
      /\. It's still bringing some things over, so this Mac keeps its copy until it's done\.$/,
    );
    expect(homePage({ computer: "this Mac", where: { place: "home", done: [] }, back: { ...bringing, left: 0 }, now }).back).toMatch(/as it was at [^.]*\.$/);
  });
});

describe("the window of the computer that hosts", () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime();
  const online = { where: "home", state: "online" } as const;
  const none = { place: "none", done: [] } as const;

  it("never offers the drop while its own status hasn't answered, whatever its view says", () => {
    for (const state of ["online", "asleep", "offline"] as const) {
      const page = homePage({ computer: "your computer", view: { where: "home", state }, hostable: true, now });
      expect(page.action).not.toBe("drop");
      expect(page.warning).toBeUndefined();
    }
  });

  it("offers the move back from here wherever this device's chain names this very device, whatever its status says or doesn't", () => {
    expect(homePage({ computer: "this Mac", view: online, chain: "here", hostable: true, now }).action).toBe("leave");
    expect(homePage({ computer: "this Mac", view: online, chain: "here", hostable: true, where: none, now }).action).toBe("leave");
    expect(homePage({ computer: "this PC", view: online, chain: "here", now }).action).toBe("leave");
  });

  it("says it is checking, and offers nothing, while its status is missing and nothing proves another computer holds the Sylo", () => {
    expect(homePage({ computer: "your computer", view: online, hostable: true, now })).toEqual({ action: "checking", line: "Checking where your Sylo lives…" });
    expect(homePage({ computer: "your computer", chain: "elsewhere", hostable: true, now }).action).toBe("checking");
    // its status says it doesn't hold it, but its chain isn't read yet
    expect(homePage({ computer: "your computer", view: online, where: none, hostable: true, now }).action).toBe("checking");
  });

  it("offers a Mac or a PC that doesn't hold the Sylo the drop once its status answered and its chain names another computer", () => {
    expect(homePage({ computer: "your computer", view: online, where: none, chain: "elsewhere", hostable: true, now })).toMatchObject({
      action: "drop",
      button: "Move to the cloud without your computer",
    });
    const gone = { place: "failed", done: [], code: "not_home" } as const;
    expect(homePage({ computer: "your computer", view: online, where: gone, chain: "elsewhere", hostable: true, now }).action).toBe("drop");
  });

  it("leaves a phone's drop as it was: its chain names another computer, or it is still being read", () => {
    expect(homePage({ computer: "Studio", view: online, chain: "elsewhere", now }).action).toBe("drop");
    expect(homePage({ computer: "Studio", view: online, now }).action).toBe("drop");
    expect(homePage({ computer: "Studio", view: { where: "cloud", state: "offline" }, chain: "cloud", now }).action).toBe("none");
  });
});
