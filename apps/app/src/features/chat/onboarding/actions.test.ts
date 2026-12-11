import { describe, expect, test, vi } from "vitest";

vi.mock("expo-linking", () => ({ canOpenURL: async () => false, openURL: async () => true }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("../../../../modules/sylo-apps", () => ({ SyloApps: null }));
vi.mock("../../../core/links/open-url", () => ({ openSystem: async () => true }));

import { connectorFor, providerFor } from "@sylo/connectors/providers";
import { EXPORT_PROMPT, MUSE_PROMPT } from "../../mepedia/assistants";

import { type CardPorts, CONNECT_SHEET, CONNECTORS, cardActions, chosenAssistant, EMAIL_PROVIDER, MEPEDIA, OTHER_ASSISTANTS, pickAssistant } from "./actions";
import { openAssistantLabel } from "./view";

function ports(patch: Partial<CardPorts> = {}) {
  const log: unknown[][] = [];
  const fake: CardPorts = {
    intend: (provider, again) => void log.push(again === undefined ? ["intend", provider] : ["intend", provider, again]),
    push: (href) => void log.push(["push", href]),
    copy: async (text) => {
      log.push(["copy", text]);
      return true;
    },
    installed: async () => [],
    openApp: async (word) => void log.push(["app", word]),
    openSite: async (url) => void log.push(["site", url]),
    noteSite: (from) => void log.push(["noted", from]),
    skip: (step) => {
      log.push(["skip", step]);
      return true;
    },
    tellPlace: (text) => {
      log.push(["place", text]);
      return true;
    },
    locatePlace: async () => void log.push(["locate"]),
    typePlace: (prefill) => void log.push(["type", prefill]),
    ...patch,
  };
  return { log, act: cardActions(fake) };
}

describe("the place card's taps", () => {
  test("tell your Sylo the place as words, once, and Not now skips the place step", () => {
    const { log, act } = ports();
    expect(act.setPlace("Oakland, California, United States")).toBe(true);
    expect(act.notNow("place")).toBe(true);
    expect(log).toEqual([
      ["place", "Oakland, California, United States"],
      ["skip", "place"],
    ]);
  });
});

describe("the cards' taps", () => {
  test("connect opens the connect sheet at Gmail, a provider this build lists, and nothing else", () => {
    const { log, act } = ports();
    act.connect();
    expect(log).toEqual([
      ["intend", "gmail"],
      ["push", CONNECT_SHEET],
    ]);
    expect(CONNECT_SHEET).toBe("/settings/connect-sheet");
    expect(providerFor(EMAIL_PROVIDER)).toBeDefined();
  });

  test("connect for an app opens the connect sheet at that app, a lapsed account connected again, and for an id this build does not list opens Connectors", () => {
    const { log, act } = ports();
    act.connectApp("slack", true);
    act.connectApp("slack", true, "conn-1");
    act.connectApp("evil-site", false);
    expect(log).toEqual([
      ["intend", "slack"],
      ["push", CONNECT_SHEET],
      ["intend", "slack", "conn-1"],
      ["push", CONNECT_SHEET],
      ["push", CONNECTORS],
    ]);
    expect(CONNECTORS).toBe("/settings/connectors");
    expect(connectorFor("slack")).toBeDefined();
  });

  test("copy prompt puts the app's own export prompt on the clipboard", async () => {
    const { log, act } = ports();
    await act.copyPrompt();
    expect(log).toEqual([["copy", EXPORT_PROMPT]]);
  });

  test("copy prompt for Muse puts Muse's own prompt there, and notes it as the assistant the reply will come from", async () => {
    const { log, act } = ports();
    await act.copyPrompt("Muse");
    expect(log).toEqual([
      ["noted", "Muse"],
      ["copy", MUSE_PROMPT],
    ]);
    expect(MUSE_PROMPT).not.toBe(EXPORT_PROMPT);
  });

  test("open assistant opens the installed one of the list, else ChatGPT, taking nothing from outside", async () => {
    const some = ports({ installed: async () => ["claude", "gemini"] });
    await some.act.openAssistant();
    expect(some.log).toEqual([["app", "claude"]]);
    const none = ports({ installed: async () => [] });
    await none.act.openAssistant();
    expect(none.log).toEqual([["app", "chatgpt"]]);
    const broken = ports({
      installed: async () => {
        throw new Error("no");
      },
    });
    await broken.act.openAssistant();
    expect(broken.log).toEqual([["app", "chatgpt"]]);
  });

  test("the row shows the installed app chosen until another is picked, and the chosen one is what Open names", () => {
    expect(chosenAssistant(undefined, "chatgpt")).toBe("ChatGPT");
    expect(chosenAssistant(undefined, "claude")).toBe("Claude");
    expect(chosenAssistant("Muse", "claude")).toBe("Muse");
    expect(openAssistantLabel(chosenAssistant(undefined, "gemini"))).toBe("Open Gemini");
    expect(openAssistantLabel(chosenAssistant("Muse", "chatgpt"))).toBe("Open Muse");
  });

  test("tapping the chosen app changes nothing; tapping another picks it, and the installed one again picks it by name", () => {
    expect(pickAssistant(undefined, "chatgpt", "ChatGPT")).toBeUndefined();
    expect(pickAssistant(undefined, "chatgpt", "Claude")).toBe("Claude");
    expect(pickAssistant("Claude", "chatgpt", "Claude")).toBe("Claude");
    expect(pickAssistant("Claude", "chatgpt", "ChatGPT")).toBe("ChatGPT");
  });

  test("the app picked in the row drives what Copy copies and what Open opens", async () => {
    const { log, act } = ports({ installed: async () => ["gemini"] });
    // nothing picked: the prompt every assistant answers, and the installed app
    let picked = pickAssistant(undefined, "gemini", "Gemini");
    await act.copyPrompt(picked);
    await act.openAssistant(picked);
    // Claude picked: its prompt, noted as from it, and its app
    picked = pickAssistant(picked, "gemini", "Claude");
    await act.openAssistant(picked);
    // Muse picked: its own prompt and its site
    picked = pickAssistant(picked, "gemini", "Muse");
    await act.copyPrompt(picked);
    await act.openAssistant(picked);
    expect(log).toEqual([
      ["copy", EXPORT_PROMPT],
      ["app", "gemini"],
      ["app", "claude"],
      ["noted", "Muse"],
      ["copy", MUSE_PROMPT],
      ["noted", "Muse"],
      ["site", "https://muse.ai"],
    ]);
  });

  test("another app picked opens that one's app, and the own site of Muse, noting a site", async () => {
    expect(OTHER_ASSISTANTS).toEqual(["ChatGPT", "Claude", "Gemini", "Muse"]);
    const { log, act } = ports();
    await act.openAssistant("Gemini");
    await act.openAssistant("Muse");
    await act.openAssistant("Another app");
    expect(log).toEqual([
      ["app", "gemini"],
      ["noted", "Muse"],
      ["site", "https://muse.ai"],
    ]);
  });

  test("Not now skips the one step it is for, and See in Mepedia opens Mepedia", () => {
    const { log, act } = ports();
    expect(act.notNow("import")).toBe(true);
    act.seeInMepedia();
    expect(log).toEqual([
      ["skip", "import"],
      ["push", MEPEDIA],
    ]);
  });

  test("the actions take no argument a block could fill: connect takes none, and copy only one of the app's own assistants, whose prompt it looks up", () => {
    const { act } = ports();
    expect(act.connect.length).toBe(0);
    expect(act.copyPrompt.length).toBe(1);
  });
});
