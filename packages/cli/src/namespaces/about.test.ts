import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  ABILITY_TELLS,
  ABOUT_MAX_CHARS,
  ABOUT_TOPIC_NAMES,
  ABOUT_TOPICS,
  abilityOffered,
  abilitySay,
  aboutIndex,
  canDo,
  canSay,
  canSayWhole,
  limitsSay,
  TELL_VALUES,
  tellRouting,
  aboutTopic as topicOf,
} from "../about.ts";
import { CommandError, type Offered } from "../command.ts";
import { NO_CHAT, type SyloContext } from "../context.ts";
import { aboutShow, LEAD_ENDS_RESULT, TELL_FLAG, tellWhat } from "./about.ts";
import { ADDABLE, syloCommandLine } from "./catalog.ts";
import { session } from "./session.fixture.ts";

// The most a person's line offers (a linked Mac, Remote, a Hub app), where the list of what your Sylo can do is longest.
const EVERYTHING = syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true, apps: ADDABLE.map((each) => each.app) }).offered();
const FULL: Offered = { ...EVERYTHING, hubApps: ["Meeting notes", "Recipe box"] };
const aboutTopic = (name: Parameters<typeof topicOf>[0]): string => topicOf(name, FULL);

describe("sylo about", () => {
  test("has a topic for each part of the app and for what your Sylo can do", () => {
    expect(ABOUT_TOPIC_NAMES).toEqual([
      "sylo",
      "chat",
      "side-chats",
      "voice-and-files",
      "things",
      "feed",
      "ideas",
      "mepedia",
      "your-sylo",
      "routines",
      "approvals",
      "settings",
      "emergency-kit",
      "plan",
      "connectors",
      "browser",
      "what-i-can-do",
    ]);
  });

  test("keeps the index and every topic within what one result shows", () => {
    expect(Array.from(aboutIndex()).length).toBeLessThanOrEqual(ABOUT_MAX_CHARS);
    for (const name of ABOUT_TOPIC_NAMES) {
      expect(Array.from(aboutTopic(name)).length, name).toBeLessThanOrEqual(ABOUT_MAX_CHARS);
      expect(ABOUT_TOPICS[name].line.length, name).toBeLessThanOrEqual(50);
    }
  });

  test("lists the topics without one, and prints one with it", async () => {
    const run = session();
    const index = await run.run("sylo about show");
    for (const name of ABOUT_TOPIC_NAMES) {
      expect(index).toContain(`${name}: `);
    }
    expect(index.split("\n").at(-1)).toBe("Read one with sylo about show --topic <topic>.");
    // the model that reads only the index is sent to the words code writes, one value for each kind of ask, and to the page that answers any other one thing
    expect(index).toContain(tellRouting());
    expect(index).toContain("--topic what-i-can-do, yes first.");
    expect(await run.run("sylo about show --topic side-chats")).toBe(topicOf("side-chats", FULL));
    expect(await run.run("sylo about show --topic side-chats")).toContain("New side chat");
    expect(await run.run("sylo about show --topic nope")).toMatch(/^error invalid_flag_value:/);
  });

  // The routing line is made from the flag's values, so a value the flag takes is never left out of what the model reads, and one it lacks is never named.
  test("names every value of `--tell` in the index", () => {
    const full = aboutIndex(FULL);
    for (const value of TELL_FLAG.values) {
      expect(full, value).toContain(value);
    }
    expect(TELL_FLAG.values).toEqual(TELL_VALUES);
  });

  // Without it, "can you open my browser?" answered from this page was a no.
  test("says your Sylo works on sites in the person's browser, and opens it for them", () => {
    expect(aboutTopic("what-i-can-do")).toContain("- work in the background, and on sites in my browser or your Chrome");
    expect(aboutTopic("browser")).toContain("Ask me to open it and I'll open it for you to use.");
  });

  // At home the guide promised a browser of its own in the cloud, four tasks at once, and a Computers card for it: there is none there (rule 214).
  test("names the cloud's browser in the cloud, and the person's Chrome where your Sylo lives on their computer", async () => {
    const cloudBrowserLine =
      "For sites I use a browser of my own in the cloud. It works four tasks at once, each in its own window; a fifth waits its turn. While it's open, the task it belongs to shows the browser live, with Watch, which opens Sylo's browser full screen: watch live, Take control to drive it yourself, Hand back to Sylo, or Stop. Tap the task in Chat or in Tasks to see it. Ask me to open it and I'll open it for you to use.";
    const homeBrowserLine =
      "For sites I use your Chrome, through the Sylo extension: I have no browser of my own, so each task works in a window of its own there. While it's open, the task it belongs to shows that window live, with Watch, which opens it full screen: watch live, Take control to drive it yourself, Hand back to Sylo, or Stop. Tap the task in Chat or in Tasks to see it. Ask me to open a site and I'll open it there for you to use.";
    const cloudComputers = "Computers, a card for each computer I use (my browser in the cloud, your Mac) with the tasks open on it;";
    const homeComputers = "Computers, a card for each computer I use with the tasks open on it;";
    const cloud = session({ commandLine: syloCommandLine({ testActions: false }) });
    const home = session({ commandLine: syloCommandLine({ testActions: false, home: true }) });
    const cloudBrowser = await cloud.run("sylo about show --topic browser");
    const homeBrowser = await home.run("sylo about show --topic browser");
    expect(cloudBrowser.split("\n")[1]).toBe(cloudBrowserLine);
    expect(homeBrowser.split("\n")[1]).toBe(homeBrowserLine);
    // the lines around it are the guide's own, in both places
    expect(homeBrowser.split("\n")[0]).toBe(cloudBrowser.split("\n")[0]);
    expect(homeBrowser.split("\n")[2]).toBe(cloudBrowser.split("\n")[2]);
    expect(homeBrowser).not.toMatch(/cloud|four tasks|Sylo's browser/);
    expect(await cloud.run("sylo about show --topic your-sylo")).toContain(cloudComputers);
    const homeYours = await home.run("sylo about show --topic your-sylo");
    expect(homeYours).toContain(homeComputers);
    expect(homeYours).not.toContain("cloud");
    expect(await cloud.run("sylo about show")).toContain("browser: Background work and my browser.");
    expect(await home.run("sylo about show")).toContain("browser: Background work and your Chrome.");
    // every other written topic reads the same in both places (what-i-can-do is made from each place's own line)
    for (const name of ABOUT_TOPIC_NAMES.filter((each) => !["browser", "your-sylo", "what-i-can-do"].includes(each))) {
      expect(await home.run(`sylo about show --topic ${name}`), name).toBe(await cloud.run(`sylo about show --topic ${name}`));
    }
    expect(aboutTopic("browser")).toContain(cloudBrowserLine);
    expect(topicOf("browser", FULL, true)).toContain(homeBrowserLine);
    for (const name of ABOUT_TOPIC_NAMES) {
      expect(Array.from(topicOf(name, FULL, true)).length, name).toBeLessThanOrEqual(ABOUT_MAX_CHARS);
    }
  });

  test("defines its action exactly as the commands spec's vector does", () => {
    const vectors = JSON.parse(readFileSync(new URL("../../../../docs/specs/commands/v1.vectors.json", import.meta.url), "utf8")) as {
      readonly cases: readonly { readonly id: string; readonly inputs: { readonly definition?: unknown } }[];
    };
    const vector = vectors.cases.find((each) => each.id === "describe-about-show");
    expect(JSON.parse(JSON.stringify(aboutShow.definition))).toEqual(vector?.inputs.definition);
  });

  test("says Appearance as Settings has it, never the Look it replaced", () => {
    for (const name of ABOUT_TOPIC_NAMES) {
      expect(aboutTopic(name), name).not.toMatch(/Settings › Look|\bLook has\b|, Look,/);
    }
    expect(aboutTopic("settings")).toContain("Appearance has Mode (Light, Dark, Auto");
  });

  test("says what my look is today: six creatures to pick from, and no outfits", () => {
    expect(aboutTopic("your-sylo")).toContain("I can be a Hedgehog, Fox, Bunny, Bear, Penguin or Owl, changed in Customize or Settings › Appearance.");
    for (const name of ABOUT_TOPIC_NAMES) {
      expect(aboutTopic(name), name).not.toMatch(/outfit/i);
    }
  });

  test("defines `--tell` and its words as the commands spec's vector does, and the help page says what it shows", () => {
    expect(aboutShow.definition.description).toContain("--tell shows them the words as they are");
    expect(aboutShow.definition.flags.map((flag) => flag.name)).toEqual(["topic", "tell"]);
  });
});

// What the person is shown for "what can you do?": written by code from their own command line, so the model has nothing to retell.
describe("sylo about show --tell", () => {
  const cloud = syloCommandLine({ testActions: false });
  const withMac = syloCommandLine({ testActions: false, hands: true });
  const empty: Offered = { actions: new Set(), hubApps: [] };
  const shapes: readonly { readonly name: string; readonly offered: Offered }[] = [
    { name: "cloud", offered: cloud.offered() },
    { name: "a linked Mac", offered: withMac.offered() },
    { name: "everything, Hub apps too", offered: FULL },
    { name: "nothing", offered: empty },
  ];

  test("says the codes it keeps and what a send, a call and a payment wait for", () => {
    const keeps =
      "Codes you tell me in the chat, like a locker or gate code, I keep in your notes. Passwords go in Logins and card numbers in Wallet, where I never see them.";
    for (const said of [canSay(FULL), limitsSay(FULL), canSayWhole(FULL)]) {
      expect(said).toContain(keeps);
      expect(said).toContain(
        "An email or message you ask me to send goes; one you ask to see first shows on a card. A call you ask for goes, except at Conservative.",
      );
      expect(said).toContain("A payment always waits for your OK on your device.");
      expect(said).not.toContain("I never see your passwords, codes or card numbers");
    }
    expect(topicOf("what-i-can-do", FULL)).toContain(keeps);
    expect(topicOf("browser", FULL)).not.toContain("I never see your passwords, codes or card numbers");
  });

  test("`whole` is the overview, a blank line, then the list as the page has it", () => {
    const list = canDo(FULL).split("\n").slice(1).join("\n");
    expect(canSayWhole(FULL)).toBe(`${canSay(FULL)}\n\n${list}`);
    expect(list.startsWith("- buy things on sites")).toBe(true);
  });

  test("is refused off its topic, with a hint naming the topic, and means what-i-can-do with none", async () => {
    const run = session({ commandLine: cloud });
    for (const command of [
      "sylo about show --topic side-chats --tell short",
      "sylo about show --topic approvals --tell whole",
      "sylo about show --topic routines --tell limits",
    ]) {
      const refused = await run.run(command);
      expect(refused, command).toMatch(/^error invalid_flag_value:/);
      expect(refused, command).toContain("--topic what-i-can-do");
    }
    expect(await run.run("sylo about show --topic what-i-can-do --tell nope")).toMatch(/^error invalid_flag_value:/);
    // with no topic it is what-i-can-do's: one command fewer to fail
    for (const [bare, topical] of [
      ["sylo about show --tell limits", "sylo about show --topic what-i-can-do --tell limits"],
      ["sylo about show --tell short", "sylo about show --topic what-i-can-do --tell short"],
    ] as const) {
      expect(await run.run(bare)).toBe(await run.run(topical));
    }
  });

  test("leads the reply with exactly the words of the value: canSay (short), canSayWhole (whole), limitsSay (limits), or the ability's yes", async () => {
    const wordsOf = (offered: Offered): Readonly<Record<string, string>> => ({
      short: canSay(offered),
      whole: canSayWhole(offered),
      limits: limitsSay(offered),
      buying: abilitySay("buying", offered),
      "sign-ins": abilitySay("sign-ins", offered),
      contacts: abilitySay("contacts", offered),
      calls: abilitySay("calls", offered),
    });
    for (const tell of TELL_VALUES) {
      const led: string[] = [];
      const run = session({ commandLine: cloud, chat: { ...NO_CHAT, lead: async (said) => void led.push(said) } });
      const result = await run.run(`sylo about show --topic what-i-can-do --tell ${tell}`);
      expect(led, tell).toEqual([wordsOf(cloud.offered())[tell]]);
      // the words are not handed back: a model given them copies them into its own line
      expect(result, tell).not.toContain(led[0] ?? "");
      expect(result, tell).toBe(LEAD_ENDS_RESULT);
      expect(Array.from(result).length).toBeLessThanOrEqual(ABOUT_MAX_CHARS);
    }
  });

  test("the lead is the whole reply: every value of every shape sets one lead and its result only says so", async () => {
    for (const { name, offered } of shapes) {
      for (const tell of TELL_VALUES) {
        if ((ABILITY_TELLS as readonly string[]).includes(tell) && !abilityOffered(tell as (typeof ABILITY_TELLS)[number], offered)) {
          continue;
        }
        const led: string[] = [];
        const chat = { ...NO_CHAT, lead: async (said: string) => void led.push(said) };
        const ctx = { chat } as unknown as SyloContext;
        const result = await tellWhat(tell, { ctx, signal: new AbortController().signal, offered });
        expect(result, `${name} ${tell}`).toBe(LEAD_ENDS_RESULT);
        expect(result, `${name} ${tell}`).not.toMatch(/short line|as it is|as they are|never repeat/iu);
        expect(led, `${name} ${tell}`).toHaveLength(1);
      }
    }
  });

  test("a second, different lead is refused, and the result says nothing of the words", async () => {
    let standing: string | undefined;
    const chat = {
      ...NO_CHAT,
      lead: async (said: string) => {
        if (standing !== undefined && standing !== said) {
          throw new CommandError({ code: "not_allowed", message: "Their reply already starts with words shown to them as they are." });
        }
        standing = said;
      },
    };
    const first = await session({ commandLine: cloud, chat }).run("sylo about show --tell buying");
    expect(first).toBe(LEAD_ENDS_RESULT);
    const second = await session({ commandLine: cloud, chat }).run("sylo about show --tell limits");
    expect(second).toMatch(/^error not_allowed:/);
  });

  test("keeps the instruction in a result however long the list is, Hub apps and all", async () => {
    const hubApps = Array.from({ length: 9 }, (_, n) => `${n}`.padEnd(40, "x"));
    const led: string[] = [];
    const ctx = { chat: { ...NO_CHAT, lead: async (said: string) => void led.push(said) } } as unknown as SyloContext;
    const result = await tellWhat("whole", { ctx, signal: new AbortController().signal, offered: { ...EVERYTHING, hubApps } });
    expect(led).toHaveLength(1);
    expect(led[0]).toContain(" and 6 more)");
    expect(Array.from(result).length).toBeLessThanOrEqual(ABOUT_MAX_CHARS);
    expect(result).toBe(LEAD_ENDS_RESULT);
  });

  test("a host with no lead (a task) is given the words to send as they are, the instruction first", async () => {
    const result = await session({ commandLine: cloud }).run("sylo about show --topic what-i-can-do --tell short");
    expect(result).toBe(`Send these words to them as they are, then one short line of your own:\n${canSay(cloud.offered())}`);
    expect(await session({ commandLine: cloud }).run("sylo about show --tell limits")).toBe(
      `Send these words to them as they are, then one short line of your own:\n${limitsSay(cloud.offered())}`,
    );
  });

  test("without --tell, tells the model which value shows them what, and to answer any other one thing in a line", async () => {
    const said = await session({ commandLine: cloud }).run("sylo about show --topic what-i-can-do");
    expect(said.split("\n")[0]).toBe(tellRouting(true));
    for (const value of TELL_VALUES) {
      expect(said.split("\n")[0], value).toContain(value);
    }
    expect(said).toContain("- buy things on sites for you");
    expect(ABOUT_TOPICS["what-i-can-do"].line).toContain("--tell");
    // the overview ask's path is the first instruction and `short` the first value, with the ask that mixes what it can and can't do; the rest follow it
    for (const routing of [tellRouting(), tellRouting(true)]) {
      const first = routing.split(/(?<=[.!?:])\s+/u)[0] ?? "";
      expect(first, routing).toMatch(
        /^Asked what you can do in general( \(an overview, what you're good for, in any language\))?, or that and what you can't, (add|run this with) --tell short:$/u,
      );
      expect(routing.indexOf("short")).toBeLessThan(routing.indexOf("whole"));
      expect(routing.indexOf("whole")).toBeLessThan(routing.indexOf("limits"));
    }
  });
});

// One ability, or the limits, answered by code: a plain yes and what waits for their OK, or the limits that are true of the line and nothing else.
describe("abilitySay and limitsSay", () => {
  const cloud = syloCommandLine({ testActions: false });
  const withMac = syloCommandLine({ testActions: false, hands: true });
  const empty: Offered = { actions: new Set(), hubApps: [] };
  const shapes: readonly { readonly name: string; readonly offered: Offered }[] = [
    { name: "cloud", offered: cloud.offered() },
    { name: "a linked Mac", offered: withMac.offered() },
    { name: "everything", offered: FULL },
    { name: "nothing", offered: empty },
  ];
  const named = {
    buying: /buy things/u,
    "sign-ins": /sign in to sites/u,
    contacts: /contacts/u,
    calls: /phone businesses/u,
  } as const;
  const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+/u);

  test("each ability a line offers starts with a yes, names itself and its approval, and is not the overview, within two sentences and 260 code points", () => {
    for (const { name, offered } of shapes) {
      const first = canSay(offered).split(". ")[0] ?? "";
      for (const ability of ABILITY_TELLS) {
        if (!abilityOffered(ability, offered)) {
          continue;
        }
        const said = abilitySay(ability, offered);
        const label = `${name}: ${ability}`;
        expect(said.startsWith("Yes, I "), label).toBe(true);
        expect(said, label).toMatch(named[ability]);
        expect(said.includes(first), label).toBe(false);
        expect(said, label).not.toContain("In short");
        expect(sentencesOf(said).length, label).toBeLessThanOrEqual(2);
        expect(Array.from(said).length, label).toBeLessThanOrEqual(260);
        expect(said, label).not.toMatch(/—|\b(agent|assistant|bot|worker)\b/iu);
        expect(said, label).not.toMatch(/\b(can't|cannot|won't|not yet|until)\b/iu);
      }
    }
  });

  test("carries the approval the edge decides: a payment always, a call unless Transcendence, a sign-in once", () => {
    expect(abilitySay("buying", FULL)).toContain("A payment always waits for your OK on a card");
    expect(abilitySay("calls", FULL)).toContain("A call waits for your OK on a card, unless you let me call without asking at Transcendence.");
    expect(abilitySay("sign-ins", FULL)).toContain("A sign-in asks on a card once, unless you chose Transcendence.");
    expect(topicOf("what-i-can-do", FULL)).toContain("A sign-in asks on a card once, unless you chose Transcendence.");
    // nothing waits for contacts, so the yes names no approval
    for (const { offered } of shapes.filter((each) => abilityOffered("contacts", each.offered))) {
      expect(abilitySay("contacts", offered)).not.toMatch(/OK|approv|card/u);
    }
    expect(abilitySay("contacts", withMac.offered())).toBe(
      "Yes, I keep your contacts, with their numbers, emails and birthdays, and look anyone up in your Mac's Contacts to text, email or WhatsApp them.",
    );
    expect(abilitySay("contacts", cloud.offered())).toBe(
      "Yes, I keep your contacts, with their numbers, emails and birthdays, and fill them in on forms for you.",
    );
  });
});
