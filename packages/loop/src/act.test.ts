import { ALL_COMMAND_CAPS, browserCommandLine, syloCommandLine } from "@sylo/cli/catalog";
import type { ActionDefinition } from "@sylo/cli/definition";
import { tokenize } from "@sylo/cli/parse";
import { describe, expect, it } from "vitest";
import { type Act, actOf, decodeAct, encodeAct, likeness, pressOf } from "./act.ts";
import { ActsMade } from "./acts-made.ts";

const sylo = syloCommandLine({ testActions: true, hands: true, apps: ["remote", "slack"] });
const browser = browserCommandLine();
// Lab's `sylo mac do` (the capability `mac-state`), which no other catalogue has.
const labDo = syloCommandLine({ testActions: false, hands: true, caps: new Set(["mac-state"]) }).catalog.actions.filter(
  (each) => each.namespace === "mac" && each.action === "do",
);
const actions = [...sylo.catalog.actions, ...browser.catalog.actions, ...labDo];

/** The act a line makes, as the real catalogue reads it. */
function act(line: string): Act {
  const tokens = tokenize(line);
  const [program, namespace, action, ...rest] = tokens.ok ? tokens.words : [];
  const definition = actions.find((each) => each.namespace === namespace && each.action === action);
  expect(program).toBe("sylo");
  expect(definition, line).toBeDefined();
  const made = definition === undefined ? undefined : actOf(definition, rest);
  expect(made, line).toBeDefined();
  return made as Act;
}

function alike(first: string, second: string) {
  return likeness(act(first), act(second));
}

describe("the same act said another way is the same act", () => {
  it.each([
    [
      "an added cc",
      "sylo mail send --to ana@example.com --subject Hi --body Hello",
      "sylo mail send --to ana@example.com --cc me@example.com --subject Hi --body Hello",
    ],
    [
      "a name before the address",
      "sylo mail send --to ana@example.com --subject Hi --body Hello",
      'sylo mail send --to "Ana Lopez <Ana@Example.com>" --subject Hi --body Hello',
    ],
    ["a phone number written with spaces", "sylo mac messages-send --to '+1 555 0100' --text Hi", "sylo mac messages-send --to +15550100 --text Hi"],
    ["a phone number with dashes and brackets", "sylo mac messages-send --to '+1 (555) 0100' --text Hi", "sylo mac messages-send --to +1-555-0100 --text hi"],
    [
      "a date with a space for the T",
      "sylo calendar add --title Dinner --start 2026-11-05T19:00",
      "sylo calendar add --title Dinner --start '2026-11-05 19:00'",
    ],
    ["a date written month first", "sylo calendar add --title Dinner --start 2026-11-05T19:00", "sylo calendar add --title Dinner --start '11/05/2026 19:00'"],
    [
      "whitespace and case in the words",
      "sylo mail send --to ana@example.com --subject Hi --body 'See you  Friday'",
      "sylo mail send --to ana@example.com --subject Hi --body 'see you friday'",
    ],
    [
      "a number that writes its trunk 0 in brackets",
      "sylo mac messages-send --to '+44 (0)7700 900123' --text Hi",
      "sylo mac messages-send --to +447700900123 --text Hi",
    ],
    [
      "a mail sent from the Mac's Mail instead of the account",
      "sylo mail send --to ana@example.com --subject Hi --body Hello",
      "sylo mac mail-send --to ana@example.com --subject Hi --body Hello",
    ],
    [
      "recipients in another order",
      "sylo mail send --to ana@example.com,bob@example.com --subject Hi --body Hi",
      "sylo mail send --to bob@example.com,ana@example.com --subject Hi --body Hi",
    ],
  ])("%s", (_name, first, second) => {
    expect(alike(first, second)).toBe("same");
  });
});

describe("another thing is another act", () => {
  it.each([
    ["another recipient", "sylo mail send --to ana@example.com --subject Hi --body Hi", "sylo mail send --to bob@example.com --subject Hi --body Hi"],
    ["another phone number", "sylo mac messages-send --to +15550100 --text Hi", "sylo mac messages-send --to +15550199 --text Hi"],
    ["another session", "sylo remote send --session aaa --text go", "sylo remote send --session bbb --text go"],
    ["another app", "sylo app act --tool slack.post", "sylo app act --tool notion.create_page"],
    ["another time", "sylo calendar add --title Dinner --start 2026-11-05T19:00", "sylo calendar add --title Dinner --start 2026-11-06T19:00"],
    ["another action", "sylo mail send --to ana@example.com --subject Hi --body Hi", "sylo mac mail-draft --to ana@example.com --subject Hi --body Hi"],
    ["another note", "sylo mac notes-append --id n1 --text a", "sylo mac notes-append --id n2 --text a"],
    ["another path", "sylo mac files-write --path /tmp/a.txt --text x", "sylo mac files-write --path /tmp/b.txt --text x"],
  ])("%s", (_name, first, second) => {
    expect(alike(first, second)).toBe("different");
  });
});

describe("a pair the forms leave open is for the model to judge", () => {
  it.each([
    ["a chat by name and by phone number", "sylo mac whatsapp-send --chat Ana --text Hi", "sylo mac whatsapp-send --phone +15550100 --text Hi"],
    [
      "a message reworded to the same person",
      "sylo mail send --to ana@example.com --subject Hi --body 'Dinner at 7?'",
      "sylo mail send --to ana@example.com --subject Hi --body 'Are we still on for dinner at seven?'",
    ],
    ["a name and a longer name", "sylo mac messages-send --to Ana --text Hi", "sylo mac messages-send --to 'Ana Lopez' --text Hi"],
    ["a number with a country code and without", "sylo mac messages-send --to +15550100123 --text Hi", "sylo mac messages-send --to 5550100123 --text Hi"],
    [
      "a national number with the trunk 0 and the international one (UK)",
      "sylo mac messages-send --to '+44 7700 900123' --text Hi",
      "sylo mac messages-send --to 07700900123 --text Hi",
    ],
    [
      "a national number with the trunk 0 and the international one (Korea)",
      "sylo mac messages-send --to '+82 10 1234 5678' --text Hi",
      "sylo mac messages-send --to 010-1234-5678 --text Hi",
    ],
    ["an app's action by another tool of the same app", "sylo app act --tool slack.post --arg a=1", "sylo app act --tool slack.chat_post_message --arg a=1"],
    [
      "an event added by the account and by the Mac, with other flags",
      "sylo calendar add --title Dinner --start 2026-11-05T19:00",
      "sylo mac calendar-add --title Dinner --start 2026-11-05T19:00 --calendar Home",
    ],
    ["a time in words", "sylo calendar add --title Dinner --start 2026-11-05T19:00", "sylo calendar add --title Dinner --start 'tomorrow evening'"],
    [
      "one recipient added",
      "sylo mail send --to ana@example.com --subject Hi --body Hi",
      "sylo mail send --to ana@example.com,bob@example.com --subject Hi --body Hi",
    ],
  ])("%s", (_name, first, second) => {
    expect(alike(first, second)).toBe("unsure");
  });
});

describe("what a job repeats as it goes on is no act to bar", () => {
  it.each([
    "sylo mac click --app Safari --x 10 --y 20",
    "sylo mac type --app Safari --text hello",
    "sylo mac key --app Safari --keys cmd+t",
    "sylo mac scroll --app Safari --direction down",
    "sylo mac open --app Safari",
    "sylo mac menu --app Safari --path 'File > New'",
    "sylo mac app-launch --app Safari",
    "sylo mac code-exec --language python --code 'print(1)'",
    `sylo mac do --app Safari --steps '[{"verb":"key","text":"cmd+t"}]'`,
  ])("%s", (line) => {
    const tokens = tokenize(line);
    const [, namespace, action, ...rest] = tokens.ok ? tokens.words : [];
    const definition = actions.find((each) => each.namespace === namespace && each.action === action);
    expect(definition).toBeDefined();
    expect(definition === undefined ? "none" : actOf(definition, rest)).toBeUndefined();
  });

  it("nor is a read, or a line that does not read", () => {
    const search = actions.find((each) => each.namespace === "mail" && each.action === "search");
    expect(search === undefined ? "none" : actOf(search, ["--query", "a"])).toBeUndefined();
    const send = actions.find((each) => each.namespace === "mail" && each.action === "send");
    expect(send === undefined ? "none" : actOf(send, ["--nonsense", "x"])).toBeUndefined();
  });
});

describe("an act as the run saves it", () => {
  it("reads back as written, and nothing else is read", () => {
    const first = act("sylo mail send --to ana@example.com --subject Hi --body Hi");
    expect(decodeAct(encodeAct(first))).toEqual(first);
    expect(decodeAct("sylo mail send @ to=ana@example.com")).toBeUndefined();
    expect(decodeAct("[1,2,3]")).toBeUndefined();
  });
});

describe("the bar", () => {
  const signal = new AbortController().signal;
  const barred = (line: string) => new ActsMade({ barred: [encodeAct(act(line))] });

  it("refuses an act that is the same and lets another through, with no judge asked", async () => {
    const acts = barred("sylo mail send --to ana@example.com --subject Hi --body Hi");
    expect(await acts.refuses(act("sylo mail send --to 'Ana <ana@example.com>' --cc me@example.com --subject Hi --body Hi"), signal)).toBe(true);
    expect(await acts.refuses(act("sylo mail send --to bob@example.com --subject Hi --body Hi"), signal)).toBe(false);
  });

  it("asks the judge for a pair the forms leave open, and follows its answer", async () => {
    const asked: Array<[Act, Act]> = [];
    const answer = { same: true };
    const acts = new ActsMade({ barred: [encodeAct(act("sylo mac whatsapp-send --chat Ana --text Hi"))] }, async (first, second) => {
      asked.push([first, second]);
      return answer.same;
    });
    const again = act("sylo mac whatsapp-send --phone +15550100 --text Hi");
    expect(await acts.refuses(again, signal)).toBe(true);
    answer.same = false;
    expect(await acts.refuses(again, signal)).toBe(false);
    expect(asked).toHaveLength(2);
    // A pair that is plainly the same or plainly another never reaches the judge.
    await acts.refuses(act("sylo mac whatsapp-send --chat ana --text hi"), signal);
    await acts.refuses(act("sylo mac whatsapp-send --chat Bob --text hi"), signal);
    expect(asked).toHaveLength(2);
  });

  it("takes a pair as a repeat when there is no judge, it cannot tell, or it fails", async () => {
    const line = "sylo mac whatsapp-send --chat Ana --text Hi";
    const again = act("sylo mac whatsapp-send --phone +15550100 --text Hi");
    expect(await barred(line).refuses(again, signal)).toBe(true);
    expect(await new ActsMade({ barred: [encodeAct(act(line))] }, async () => undefined).refuses(again, signal)).toBe(true);
    const failing = new ActsMade({ barred: [encodeAct(act(line))] }, async () => {
      throw new Error("model down");
    });
    expect(await failing.refuses(again, signal)).toBe(true);
  });

  it("keeps what it was given as it was saved, and ignores what it cannot read", () => {
    const saved = encodeAct(act("sylo mail send --to ana@example.com --subject Hi --body Hi"));
    expect(new ActsMade({ barred: [saved, "sylo mail send @ to=ana@example.com"] }).checkpoint()).toEqual({ barred: [saved] });
  });
});

describe("a task started is an act", () => {
  const signal = new AbortController().signal;
  const search = 'sylo task start --title "Flights" --brief "Find the cheapest round trip from Denver to Madrid."';

  it("reads as one, with the ask for its words, and a read or a plain write does not", () => {
    expect(act(search)).toMatchObject({ action: "task start", target: [] });
    expect(act(search).says).toContain("denver to madrid");
    const note = sylo.catalog.actions.find((each) => each.namespace === "note" && each.action === "add");
    expect(note?.gate).toBe("write");
    expect(note === undefined ? undefined : actOf(note, ["--text", "eggs"])).toBeUndefined();
  });

  it("is the same ask whatever page it is pointed at: a start is done to its ask alone, so another --url never makes it another thing", () => {
    const flights = 'sylo task start --title "Flights" --browser --brief "Find flights to Lisbon." --url https://www.google.com/flights';
    const other = 'sylo task start --title "Flights" --browser --brief "Find flights to Lisbon." --url https://www.kayak.com';
    expect(act(flights).target).toEqual([]);
    expect(alike(flights, other)).toBe("unsure");
    expect(alike(flights, flights)).toBe("same");
  });

  it("is the same ask whatever page it is pointed at, asked of the judge, and the same words with nothing else changed are the same", async () => {
    const acts = new ActsMade({
      barred: [encodeAct(act('sylo task start --title "Flights" --browser --brief "Find flights." --url https://www.google.com/flights'))],
    });
    expect(await acts.refuses(act('sylo task start --title "Flights" --browser --brief "Find flights." --url https://www.kayak.com'), signal)).toBe(true);
  });

  it("is the same ask said again, and another ask only when the judge says so", async () => {
    const acts = new ActsMade({ barred: [encodeAct(act(search))] }, async (_first, second) => !second.says.includes("hotel"));
    expect(await acts.refuses(act(search), signal)).toBe(true);
    expect(await acts.refuses(act('sylo task start --title "Flight search" --brief "Cheapest Denver to Madrid round trip."'), signal)).toBe(true);
    expect(await acts.refuses(act('sylo task start --title "Hotels" --brief "Find a hotel in Madrid."'), signal)).toBe(false);
    // With no judge it cannot tell, and an ask that might be the same is not started twice.
    expect(await new ActsMade({ barred: [encodeAct(act(search))] }).refuses(act('sylo task start --title "Hotels" --brief "Find a hotel."'), signal)).toBe(
      true,
    );
  });
});

describe("the acts a run made", () => {
  it("keeps each once, drops one whose call failed, and saves them beside the bar", () => {
    const acts = new ActsMade({ barred: [] });
    const ana = act("sylo mail send --to ana@example.com --subject Hi --body Hi");
    const bob = act("sylo mail send --to bob@example.com --subject Hi --body Hi");
    acts.begin(ana);
    acts.begin(ana);
    acts.begin(bob)();
    expect(acts.made()).toEqual([encodeAct(ana)]);
    expect(acts.checkpoint()).toEqual({ barred: [], made: [encodeAct(ana)] });
    // A restored run starts from what it saved, and what it saved but cannot read is left out.
    expect(new ActsMade({ made: [encodeAct(ana), "not an act"] }).made()).toEqual([encodeAct(ana)]);
    // An act made again late is kept at the place it was made last, so it is not the one cut when more than the most are kept.
    const later = new ActsMade();
    later.begin(ana);
    for (let each = 0; each < 250; each += 1) {
      later.begin(act(`sylo mail send --to p${each}@example.com --subject Hi --body Hi`));
    }
    later.begin(ana);
    expect(later.made()).toHaveLength(200);
    expect(later.made().at(-1)).toBe(encodeAct(ana));
    // One call of two for the same act failing leaves the act made by the other.
    const twice = new ActsMade();
    twice.begin(ana)();
    twice.begin(ana);
    expect(twice.made()).toEqual([encodeAct(ana)]);
  });
});

/**
 * Browser and Mac actions that change something yet are recorded neither as an act (`actOf`) nor as a press (`pressOf`), each with why: they move about a page, a tab
 * or the screen, or write only to the person's own things, and press or type nothing a site or an app could take as a send, a booking or a purchase.
 */
const NOT_PRESSES: Readonly<Record<string, string>> = {
  "browser open": "goes to a page, as typing its address does; presses nothing in one",
  "browser back": "goes to the page before; presses nothing in one",
  "browser forward": "goes to the page after; presses nothing in one",
  "browser tabs": "lists, switches to, opens or closes a tab; presses nothing in a page",
  "browser scroll": "moves the page; presses nothing",
  "browser hover": "moves the pointer over an element without pressing it",
  "browser keep": "copies what a page shows into a file on the computer; presses and types nothing in the page",
  "mac open": "brings an app to the front or shows a page; presses nothing in it",
  "mac app-launch": "opens an app; presses nothing in it",
  "mac scroll": "moves a window's view; presses nothing",
  "mac files-share": "copies a file of theirs into their own Files; nothing reaches anyone else",
  "mac obsidian-write": "writes a note in their own vault, as any write to their own things does",
};

describe("every browser or Mac action that changes something is in the record of what a task ran", () => {
  const lines = [
    syloCommandLine({ testActions: true, hands: true, inBrowser: true, caps: ALL_COMMAND_CAPS }),
    syloCommandLine({ testActions: true, hands: true }),
    syloCommandLine({ testActions: true, hands: true, home: true }),
    browserCommandLine(),
  ];
  const changing = lines
    .flatMap((line) => line.catalog.actions)
    .filter((each) => (each.namespace === "browser" || each.namespace === "mac") && each.gate !== "read");
  const nameOf = (definition: ActionDefinition) => `${definition.namespace} ${definition.action}`;

  // Recorded as a press by its name, or as an act when a line of it reads (each of its own examples is such a line).
  function recorded(definition: ActionDefinition): boolean {
    return (
      pressOf(definition) !== undefined ||
      definition.examples.some((example) => {
        const tokens = tokenize(example.command);
        return actOf(definition, tokens.ok ? tokens.words.slice(3) : []) !== undefined;
      })
    );
  }

  it("as an act, as a press, or on the list of those that are neither, with why", () => {
    expect(changing.length).toBeGreaterThan(40);
    const missing = [...new Set(changing.filter((each) => !recorded(each) && NOT_PRESSES[nameOf(each)] === undefined).map(nameOf))];
    expect(missing, "add each to PRESSES in act.ts when it presses or types in a page or on a screen, or to NOT_PRESSES here with why").toEqual([]);
  });

  it("and the list names only actions that change something and are recorded neither way", () => {
    for (const name of Object.keys(NOT_PRESSES)) {
      const named = changing.filter((each) => nameOf(each) === name);
      expect(named.length, name).toBeGreaterThan(0);
      expect(named.some(recorded), name).toBe(false);
    }
  });
});
