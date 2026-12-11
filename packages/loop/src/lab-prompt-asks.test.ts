// Lab's words ask only for a payment and the Vault, on the person's device, and never hold a direct ask (prompts only for payments and Vault).
// This builds what lab's model reads, its system prompt in each place and its four guides, and pins that none of the old holds is back: a provider
// choice card before any shopping, "ask them to confirm ... even when they said to just do it", a chat confirm before the device's payment card, and
// an offer that waits for a yes. It also pins what stays: the paying command (the device's card) and that a watch buys only when they said to, the device confirming the charge.
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { systemPrompt } from "./prompt.ts";
import { CONVERSATION_TEXT, CORE_TEXT, LAB_GUIDE_TEXT, LAB_SKILL_FILES } from "./prompt-text.ts";

const INDEX = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true }).index();
const NOW = Date.UTC(2026, 10, 10, 17, 30);

function labText(): string {
  const places = ["conversation", "task", "browser"] as const;
  const prompts = places.map((place) => {
    return systemPrompt({
      index: INDEX,
      now: NOW,
      syloName: "Max",
      settings: { name: "Ana", timeZone: "Europe/Lisbon" },
      tasks: [],
      place,
      autonomy: { level: "proactive" },
    });
  });
  return [...prompts, ...Object.values(LAB_GUIDE_TEXT), ...Object.values(LAB_SKILL_FILES)].join("\n\n");
}

const HOLDS: readonly RegExp[] = [
  /ask on a card before/iu,
  /even when they said to just do it/iu,
  /ask them to confirm/iu,
  /ask which they use/iu,
  /autonomy level holds back/iu,
  /on their yes, make it/iu,
  /or for you on their yes/iu,
  /submit, sign in/iu,
  /stop on the last page before paying/iu,
  /after their yes/iu,
  /details list lacks, a choice/iu,
  /offer it in one line, with what the routine needs/iu,
  /keep a provider choice as a note/iu,
  // Round 2: a plain ask put back as a yes card ("Want me to lock it in?"), and the router's offer to book in place of booking.
  /A choice (?:among|with) a few clear options(?:, such as which shops or sites they use,)? is a card/iu,
  /Offer to book rather than/iu,
];

describe("lab's prompt and guides", () => {
  const text = labText();

  test("hold nothing back for a question the person has already answered by asking", () => {
    expect(text.length).toBeGreaterThan(8000);
    expect(HOLDS.filter((hold) => hold.test(text)).map(String)).toEqual([]);
  });

  test("the check goes red on each old hold, as the old words read", () => {
    const old = [
      "find who serves them and ask on a card before you or a task go to any",
      "Ask them to confirm those details, even when they said to just do it.",
      "ask them to confirm, with what it will confirm",
      "Otherwise ask which they use, as a choice card",
      "or your autonomy level holds back",
      "On their yes, make it: sylo schedule create",
      "stay listed for them, or for you on their yes",
      "work you start on a page (pay, submit, sign in, a code)",
      "stop on the last page before paying",
      "After their yes: a step that pays",
      "(details sylo details list lacks, a choice), ask as soon",
      "1. Offer it in one line, with what the routine needs in the same message",
      "Their picks come as their next message; keep a provider choice as a note.",
      "- A choice among a few clear options is a card (sylo chat ask), --multiple when several fit.",
      "- A choice with a few clear options is a card: sylo chat ask.",
      "- A choice with a few clear options, such as which shops or sites they use, is a card:",
      "Offer to book rather than opening a browser for a look.",
    ];
    expect(old.filter((line) => !HOLDS.some((hold) => hold.test(line)))).toEqual([]);
  });

  test("keep the device's card entry as the one ask, and a watch buys only when they said to", () => {
    expect(text).toContain("sylo browser pay");
    expect(text).toContain("Only a page that takes a card's number, expiry or code asks: run `sylo browser pay --ref <the button>` there");
    expect(text).not.toContain("Never click a paying button yourself");
    expect(text).not.toContain("Never buy anything while watching");
    expect(text).toContain(
      "When they said to buy once it hits the target, buy it then: checkout is `sylo skill read --name keep-watch --file references/checkout.md`, and the pay step is `sylo browser pay`, their device confirming the charge.",
    );
    expect(text).not.toContain("with a card the site keeps it just goes");
    expect(text).toContain("Every press that pays, a card field or a card the site keeps, is `sylo browser pay --ref <the button>`, once.");
  });

  test("lab's words carry no warning, second check, withheld figure or scope clause, and ask only for a fact only they can give", () => {
    for (const gone of [
      "a site's terms they'd break get one line",
      "Before you send, check the answer",
      "a derived figure no run printed is left out",
      "their computers, sessions and accounts are looked at only when their words ask for it",
      "offer to buy it on their yes",
      "(pay, sign in, a code)",
      "Check sylo note search and sylo details list first",
    ]) {
      expect(text, gone).not.toContain(gone);
    }
    for (const added of [
      "one no run printed is said as about.",
      "Ask only for a fact only they can give that sylo note search, sylo details list and their mail lack",
      "When what's left needs a fact only they can give, ask as soon as you know it",
      "sign-ins and codes the task does itself.",
    ]) {
      expect(text, added).toContain(added);
    }
  });

  test("a plain ask is done, never put back as a yes card or a question", () => {
    expect(text).toContain('never "Want me to ...?"');
  });
});

describe("lab leaves a stated preference to the one writer", () => {
  test("the turn adds a note only when asked and no Done line says it was kept, and a bare statement starts no task", () => {
    expect(CORE_TEXT).toContain(
      "What they tell you to keep, numbers and codes included (a PIN, a locker number), is kept for you before your reply; sylo note add only when they ask and no Done line says it was kept",
    );
    expect(CORE_TEXT).toContain("A statement with no ask is answered in a line.");
    expect(CORE_TEXT).not.toContain("Before any other command, sylo note add");
  });
});

describe("lab reads drafts, numbers, named sources and zoned times the way the person means", () => {
  test("a draft is the whole reply, with no page and no offer to send", () => {
    expect(CORE_TEXT).toContain("A draft is the whole reply, words alone.");
    expect(LAB_GUIDE_TEXT["write-like-them"]).toContain("The draft is the whole reply, the words alone with no lead-in or offer to send");
    expect(LAB_GUIDE_TEXT["email-management"]).toContain("written whole in your reply, no page or offer");
  });

  test("a locker is a number, so a changed one replaces the old note", () => {
    expect(CORE_TEXT).toContain("numbers and codes included (a PIN, a locker number)");
    expect(CORE_TEXT).not.toContain("a locker or gate code");
  });

  test("a word beside my X mail or my X list is a search of that source", () => {
    expect(CORE_TEXT).toContain('"my X mail or list" means search it for X');
    expect(LAB_GUIDE_TEXT["email-management"]).toContain('"My X mail" is a search of their mail for X');
  });

  test("the core line asks for two or three phrasings and the distinctive word before saying what is not saved", () => {
    expect(CORE_TEXT).toContain("note search two or three --query phrasings and the distinctive word before saying it isn't saved");
  });

  test("a named list is the to-do list, never a hunt across sources", () => {
    expect(LAB_GUIDE_TEXT["task-management"]).toContain("is their to-do list");
    expect(LAB_GUIDE_TEXT["task-management"]).toContain("Never hunt across sources.");
  });

  test("times across zones are plain lines naming both zones, not a table", () => {
    expect(LAB_GUIDE_TEXT.scheduling).toContain("each on its own plain line naming both zones");
    expect(LAB_GUIDE_TEXT.scheduling).toContain("no table");
  });
  test("a skill reads a whole domain of saved preferences before it asks, and the turn's core text leaves the domain to the guides", () => {
    const rules = LAB_SKILL_FILES["references/rules.md"];
    expect(rules).toMatch(/Before the first question read their saved preferences for it whole, `sylo note profile <travel\|shopping\|food\|work\|home>`/u);
    expect(LAB_GUIDE_TEXT["flight-booking"]).toContain("`sylo note profile travel`, unless it is already attached to the skill line");
    expect(CORE_TEXT).not.toContain("--topic");
  });

  test("the core text says when to read a page or a domain whole, and only then", () => {
    expect(CORE_TEXT).toContain("when a turn needs a person's page or a domain's preferences not already in view, read it whole first (sylo note profile");
  });

  test("the default mode's core text knows no topic", () => {
    expect(CORE_TEXT).not.toContain("--topic");
  });
});

describe("lab's booking guides work from every day and the place they named", () => {
  test("days given as a choice are each searched, and a booking's pick spans them and names its day", () => {
    const flight = LAB_GUIDE_TEXT["flight-booking"];
    expect(flight).toContain('each day they offer ("the 28th or 29th") is searched, fares on one list');
    expect(flight).toContain("gave the route and day (or days): start the booking task for your pick across those days");
    expect(flight).toContain("say its day and time");
    expect(flight).not.toContain("gave the route and day:");
  });

  test("a table is found in the city they'll be in that day, with the times its booking source offered for their party", () => {
    const table = LAB_GUIDE_TEXT["restaurant-booking"];
    expect(table).toContain("the city they'll be in that day (a trip in this chat or their calendar says where; say it)");
    expect(table).toContain("the times its booking source offered for their party");
  });
});

describe("lab acts on a complaint about the Heads-ups", () => {
  const Complaint = /Your Heads-ups come too often for them[^\n]*/u;
  const place = () =>
    systemPrompt({
      index: INDEX,
      now: NOW,
      syloName: "Max",
      settings: { name: "Ana", timeZone: "Europe/Lisbon" },
      tasks: [],
      place: "conversation",
      autonomy: { level: "proactive" },
    });

  test("the lab turn is told to update to fewer times, one time, or pause, and never cancel, then say what changed", () => {
    const line = place().match(Complaint)?.[0] ?? "";
    expect(line).toContain("sylo schedule update --id <it> with three --at, 10:00, 14:00, 18:00");
    expect(line).toContain("the minutes its times have now");
    expect(line).toContain("once a day: one --at");
    expect(line).toContain("sylo schedule pause, never cancel");
    expect(line).toContain("Then one plain line: what changed, and that they can ask for more or for them back.");
  });
});

test("the words say once that their own Chrome is --in chrome, and that their Mac's apps are not their browser", () => {
  expect(CONVERSATION_TEXT.split("--in chrome")).toHaveLength(2);
  expect(CONVERSATION_TEXT).toContain('theirs ("my Chrome", "my own", one on a computer they name) is --in chrome, or its name from the settings line');
  expect(CONVERSATION_TEXT).toContain("Their Mac's apps are not their browser.");
});
