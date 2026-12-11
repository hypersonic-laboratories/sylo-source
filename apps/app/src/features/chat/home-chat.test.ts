// Chat while your Sylo lives on your computer: the header's line, the one strip over the composer and the held messages' feet, from the
// chat's own view of the home, and nothing of it for a Sylo in the cloud.
import { type HomeState, homeStates } from "@sylo/protocol/client/home";
import { describe, expect, it } from "vitest";
import { PAIR_AGAIN, pairsAgain } from "../../core/companion/pair-again.ts";
import { homeStateLine } from "../../core/home/copy.ts";
import type { HomeProblem, HomeView } from "../../core/home/transport.ts";
import { type ChatHome, chatHome, computerName, homeFootLine, homeHeader, homeMark, homeStrip, SOME_COMPUTER, sameChatHome, THIS_MAC } from "./home-chat.ts";
import { sendFoot } from "./send-foot.ts";

const COMPUTER = "MacBook Air";

function view(over: Partial<HomeView> = {}): HomeView {
  return {
    where: "home",
    device: "mac",
    state: "online",
    since: 1_700_000_000_000,
    channel: "open",
    waiting: [],
    refused: new Map(),
    diskFull: false,
    ...over,
  };
}

function home(over: Partial<HomeView> = {}, isCompanion = false): ChatHome {
  const made = chatHome(view(over), isCompanion);
  if (made === null) throw new Error("no home");
  return made;
}

describe("chatHome", () => {
  it("is nothing for a Sylo in the cloud, so a cloud account's chat is as it was", () => {
    expect(chatHome(undefined, false)).toBeNull();
    expect(chatHome(view({ where: "cloud", device: undefined, state: "offline", since: 0, channel: "none" }), false)).toBeNull();
    // a full device's refusal in the cloud is mended from its own chain: nothing shows
    expect(chatHome(view({ where: "cloud", device: undefined, problem: { kind: "not_pinned" } }), false)).toBeNull();
  });

  it("maps the held and refused messages to their rows", () => {
    const made = home({ waiting: ["a"], refused: new Map([["b", "mailbox_full"]]) });
    expect(made.waiting).toEqual(["p:a"]);
    expect(made.kept).toEqual(["p:b"]);
  });

  it("counts a state as told once the relay said one, or a channel is open", () => {
    expect(home({ since: 0, channel: "none", state: "offline" }).told).toBe(false);
    expect(home({ since: 0, channel: "opening", state: "offline" }).told).toBe(false);
    expect(home({ since: 5, channel: "none", state: "asleep" }).told).toBe(true);
    expect(home({ since: 0, channel: "open" }).told).toBe(true);
  });

  it("is written again only when what it shows changed", () => {
    expect(sameChatHome(home(), home())).toBe(true);
    expect(sameChatHome(home(), home({ state: "asleep" }))).toBe(false);
    expect(sameChatHome(home(), home({ waiting: ["a"] }))).toBe(false);
    expect(sameChatHome(home({ refused: new Map([["a", "x"]]) }), home({ refused: new Map([["a", "y"]]) }))).toBe(true);
    expect(sameChatHome(null, null)).toBe(true);
    expect(sameChatHome(null, home())).toBe(false);
  });
});

describe("homeHeader", () => {
  it("gives the state in a word for the pill's status line, and where it lives for a screen reader, for every state", () => {
    const words: Record<HomeState, string> = {
      online: "Online",
      asleep: "Asleep",
      starting: "Starting",
      updating: "Updating",
      failing: "Not working",
      offline: "Offline",
      leaving: "Moving to the cloud",
    };
    for (const state of homeStates) {
      expect(homeHeader(home({ state }), COMPUTER)).toEqual({ word: words[state], said: `on MacBook Air, ${words[state].toLowerCase()}` });
    }
  });

  it("claims no state before the relay told one (the first seconds of a launch)", () => {
    expect(homeHeader(home({ since: 0, channel: "none", state: "offline" }), COMPUTER)).toEqual({ said: "on MacBook Air" });
  });

  it("is absent in the cloud", () => {
    expect(homeHeader(null, COMPUTER)).toBeUndefined();
    expect(homeHeader(home({ where: "cloud", problem: { kind: "not_pinned" } }, true), COMPUTER)).toBeUndefined();
  });
});

describe("homeStrip", () => {
  it("maps every state to the home's own line, or none while it is online", () => {
    for (const state of homeStates) {
      const strip = homeStrip(home({ state }), COMPUTER);
      const line = homeStateLine(state, COMPUTER);
      if (line === undefined) expect(strip).toBeUndefined();
      else expect(strip).toEqual({ kind: "state", line });
    }
    expect(homeStrip(home({ state: "asleep" }), COMPUTER)).toEqual({ kind: "state", line: "MacBook Air is asleep. Your Sylo answers when it wakes." });
  });

  it("starts the line with a capital when the computer's name doesn't", () => {
    expect(homeStrip(home({ state: "asleep" }), SOME_COMPUTER())).toEqual({ kind: "state", line: "Your computer is asleep. Your Sylo answers when it wakes." });
  });

  it("says your Sylo can't be reached while the computer is offline, never that it is off: a drive taken out reads the same to the relay", () => {
    expect(homeStrip(home({ state: "offline" }), SOME_COMPUTER())).toEqual({
      kind: "state",
      line: "Can't reach your Sylo on your computer. It answers when it's back.",
    });
  });

  it("says nothing before the relay told a state", () => {
    expect(homeStrip(home({ since: 0, channel: "none", state: "offline" }), COMPUTER)).toBeUndefined();
  });

  it("says the disk is nearly full, with its hint, while the computer is online", () => {
    expect(homeStrip(home({ diskFull: true }), COMPUTER)).toEqual({
      kind: "disk",
      line: "Your Sylo couldn't save this: MacBook Air is almost out of space.",
      hint: "Free up some space on MacBook Air, then try again.",
    });
    // away, the state comes first: nothing reaches the computer to be refused until it is back
    expect(homeStrip(home({ diskFull: true, state: "asleep" }), COMPUTER)?.kind).toBe("state");
  });

  it("offers a browser the way back in when only a new login mends it, and nothing else", () => {
    const strip = homeStrip(home({ state: "asleep", problem: { kind: "home_only" } }, true), COMPUTER);
    expect(strip).toEqual({ kind: "pair", line: PAIR_AGAIN.line, action: PAIR_AGAIN.action });
    // a companion with no pin meets a relay: its chain says the cloud, and still only a new login mends it
    expect(homeStrip(chatHome(view({ where: "cloud", device: undefined, problem: { kind: "not_pinned" } }), true), COMPUTER)?.kind).toBe("pair");
  });

  it("is none in the cloud", () => {
    expect(homeStrip(null, COMPUTER)).toBeUndefined();
  });
});

describe("pairsAgain", () => {
  it("is a companion's, for the problems no browser can mend by itself", () => {
    const kinds: readonly HomeProblem[] = [{ kind: "not_pinned" }, { kind: "home_only" }, { kind: "chain" }, { kind: "refused" }];
    for (const problem of kinds) {
      expect(pairsAgain({ isCompanion: true, problem })).toBe(true);
      expect(pairsAgain({ isCompanion: false, problem })).toBe(false);
    }
    expect(pairsAgain({ isCompanion: true, problem: { kind: "other_home" } })).toBe(false);
    expect(pairsAgain({ isCompanion: true, problem: { kind: "channel", code: "x" } })).toBe(false);
    expect(pairsAgain({ isCompanion: true, problem: undefined })).toBe(false);
  });
});

describe("a held message's foot", () => {
  it("is 'Waiting for' while the relay holds it, and the outbox's line once refused", () => {
    const made = home({ state: "asleep", waiting: ["a"], refused: new Map([["b", "mailbox_full"]]) });
    expect(homeMark(made, "p:a")).toBe("waiting");
    expect(homeMark(made, "p:b")).toBe("kept");
    expect(homeMark(made, "p:c")).toBeNull();
    expect(homeFootLine("waiting", COMPUTER)).toBe("Waiting for MacBook Air");
    expect(homeFootLine("kept", COMPUTER)).toBe("Kept here until MacBook Air is back");
  });

  it("clears once the computer took it: delivered, the relay's mark goes", () => {
    expect(homeMark(home({ waiting: [] }), "p:a")).toBeNull();
    expect(homeMark(null, "p:a")).toBeNull();
  });

  it("stands in for 'Still sending.' at once, with nothing to press, and gives way to a refusal or a sign-out", () => {
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 0, home: "waiting" })).toEqual({ kind: "home", mark: "waiting" });
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 60_000, home: "kept" })).toEqual({ kind: "home", mark: "kept" });
    expect(sendFoot({ delivery: "sending", signedOut: true, sendingFor: 0, home: "waiting" })).toEqual({ kind: "signed_out" });
    expect(sendFoot({ delivery: "not_sent", signedOut: false, sendingFor: 0, home: "waiting" })?.kind).toBe("again");
    expect(sendFoot({ delivery: undefined, signedOut: false, sendingFor: 0, home: "waiting" })).toBeNull();
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 0, home: null })).toBeNull();
  });
});

describe("computerName", () => {
  const devices = [
    { id: "phone", name: "iPhone", isThis: true },
    { id: "mac", name: "MacBook Air on macOS 27", isThis: false },
  ];

  it("names the computer as the device list does, up to what it runs on", () => {
    expect(computerName("mac", devices)).toBe("MacBook Air");
  });

  it("is 'this Mac' in the hosting Mac's own window, and 'this PC' in a PC's", () => {
    expect(computerName("phone", devices)).toBe(THIS_MAC());
    expect(computerName("phone", devices, "this PC")).toBe("this PC");
    expect(computerName("mac", devices, "this PC")).toBe("MacBook Air");
  });

  it("is 'your computer' while the list doesn't say", () => {
    expect(computerName("gone", devices)).toBe(SOME_COMPUTER());
    expect(computerName(undefined, devices)).toBe(SOME_COMPUTER());
    expect(computerName("mac", [])).toBe(SOME_COMPUTER());
  });
});

describe("the words", () => {
  it("never name the being a bot, agent or assistant", () => {
    const all = [
      ...homeStates.map((state) => `${homeHeader(home({ state }), COMPUTER)?.said} ${homeStrip(home({ state }), COMPUTER)?.line ?? ""}`),
      homeFootLine("waiting", COMPUTER),
      homeFootLine("kept", COMPUTER),
      PAIR_AGAIN.line,
      PAIR_AGAIN.action,
    ].join(" ");
    expect(all).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });
});
