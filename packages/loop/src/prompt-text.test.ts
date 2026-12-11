// prompt-text.ts is generated from the Markdown in prompt/, which is what people edit. This test fails while it's stale, and
// `pnpm --filter @sylo/loop prompt:text` writes it again.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { apiReference } from "@sylo/bundle/api";
import { expect, test } from "vitest";
import { HOME_FILES } from "./home.ts";

const PROMPT = new URL("../prompt/", import.meta.url);

function read(path: string): string {
  return readFileSync(new URL(path, PROMPT), "utf8").replaceAll("\r\n", "\n");
}

/** A making guide's text: `{{API_REFERENCE}}` becomes the app API table from the bundle standard, so a change to its `api.ts` is one run of `prompt:text`. */
function makingText(name: string): string {
  return read(`making/${name}`).replace("{{API_REFERENCE}}", apiReference());
}

function homeFileNames(): string[] {
  return markdownIn("home/");
}

function markdownIn(folder: string): string[] {
  return readdirSync(new URL(folder, PROMPT))
    .filter((name) => name.endsWith(".md"))
    .sort();
}

// The quote Biome's formatter picks: double, unless the text holds more double quotes than single ones.
function literal(text: string): string {
  const escaped = JSON.stringify(text).slice(1, -1);
  if (text.split('"').length <= text.split("'").length) {
    return `"${escaped}"`;
  }
  return `'${escaped.replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

/** The built-in skills' ids: each is a folder under skills holding `SKILL.md`, `sylo.json` and its own `references/`; the shared `references/` is not one. */
function skillIds(): string[] {
  return readdirSync(new URL("skills/", PROMPT), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "references")
    .map((entry) => entry.name)
    .sort();
}

/** Every reference file under skills, as a path from there: the shared `references/rules.md` first, then each skill's own. */
function skillFilePaths(): string[] {
  const folder = (path: string): string[] =>
    existsSync(new URL(path, PROMPT)) ? markdownIn(path).map((name) => `${path.slice("skills/".length)}${name}`) : [];
  return [...folder("skills/references/"), ...skillIds().flatMap((id) => folder(`skills/${id}/references/`))];
}

function promptTextModule(): string {
  const seeds = homeFileNames().map((name) => `  ${name.slice(0, -".md".length).toLowerCase()}: ${literal(read(`home/${name}`))},`);
  return [
    "// biome-ignore-all format: generated, each text on one line as the generator writes it.",
    "// biome-ignore-all lint/security/noSecrets: the guides' SHA-256 hashes are not secrets, nor is the public OAuth client id the usage example quotes.",
    "// Generated from the Markdown in prompt/ by `pnpm --filter @sylo/loop prompt:text`: edit those files, then run it. The text ships as code,",
    "// which the Worker, Node and the tests all bundle the same way.",
    "",
    `export const CORE_TEXT = ${literal(read("core.md"))};`,
    "",
    `export const COMMANDS_TEXT = ${literal(read("commands.md"))};`,
    "",
    `export const CONVERSATION_TEXT = ${literal(read("conversation.md"))};`,
    "",
    `/** What the conversation adds, except in a turn the person's reaction started: when to react to their messages. */`,
    `export const REACTIONS_TEXT = ${literal(read("reactions.md"))};`,
    "",
    `export const TASK_TEXT = ${literal(read("task.md"))};`,
    "",
    `export const BROWSER_TEXT = ${literal(read("browser.md"))};`,
    "",
    "/** The home files a new Sylo starts with. */",
    "export const SEED_TEXT = {",
    ...seeds,
    "} as const;",
    "",
    "/** The line an Uncensored chat puts in place of one sentence of the core (`uncensoredCore`). */",
    `export const UNCENSORED_TEXT = ${literal(read("uncensored.md"))};`,
    "",
    "/** The lab loop mode's own guides by kind of work, by id: what `sylo skill read` gives there in place of the Hub's skills for a topic. */",
    "export const LAB_GUIDE_TEXT = {",
    ...skillIds().map((id) => `  "${id}": ${literal(read(`skills/${id}/SKILL.md`))},`),
    "} as const;",
    "",
    "/** Each guide's manifest (`sylo.json`, a skill bundle's): what it is called and shown as, how it is found, what it covers and what proves it. */",
    "export const LAB_SKILL_MANIFESTS = {",
    ...skillIds().map((id) => `  "${id}": ${JSON.stringify(JSON.parse(read(`skills/${id}/sylo.json`)))},`),
    "} as const;",
    "",
    "/** The guides for making and installing apps, skills and souls, by id (prompt/making). */",
    "export const LAB_MAKING_TEXT = {",
    ...markdownIn("making/").map((name) => `  "${name.slice(0, -".md".length)}": ${literal(makingText(name))},`),
    "} as const;",
    "",
    "/** The SHA-256 of each making guide's text. */",
    "export const LAB_MAKING_HASHES = {",
    ...markdownIn("making/").map((name) => `  "${name.slice(0, -".md".length)}": "${createHash("sha256").update(makingText(name)).digest("hex")}",`),
    "} as const;",
    "",
    "/** The further files of the lab guides, by path under the guide's folder: `references/rules.md` is shared by all, `<id>/references/<name>.md` is one guide's. */",
    "export const LAB_SKILL_FILES = {",
    ...skillFilePaths().map((path) => `  "${path}": ${literal(read(`skills/${path}`))},`),
    "} as const;",
    "",
    "/** The SHA-256 of each guide's text, as a Hub skill's body hash is, so a routine keeps exactly the text it was made with. */",
    "export const LAB_SKILL_HASHES = {",
    ...skillIds().map(
      (id) =>
        `  "${id}": "${createHash("sha256")
          .update(read(`skills/${id}/SKILL.md`))
          .digest("hex")}",`,
    ),
    "} as const;",
    "",
  ].join("\n");
}

test("prompt-text.ts holds the Markdown in prompt/", async () => {
  await expect(promptTextModule()).toMatchFileSnapshot("./prompt-text.ts");
});

test("every home file in prompt/home has a place and a budget in the prompt, in the order listed", () => {
  expect(HOME_FILES.map((spec) => spec.name).sort()).toEqual(homeFileNames());
  expect(HOME_FILES.map((spec) => `${spec.key.toUpperCase()}.md`)).toEqual(HOME_FILES.map((spec) => spec.name));
});

test("no prompt tells the model where a card or button sits on the person's screen, and every conversation prompt says never to", () => {
  const rule = "Never point to something in this chat by where it sits";
  for (const file of ["core.md"]) {
    expect(read(file), file).toContain(rule);
  }
  for (const file of ["core.md", "conversation.md"]) {
    const text = read(file).replace(rule, "");
    expect(text, file).not.toMatch(/\b(card|button|buttons|options?)\b[^.\n]{0,30}\b(above|below|up there)\b/i);
  }
});

test("lab's core: a long answer is one message in the chat, a page only when they ask for one and then named by its title, and lab's task names a page the same way", async () => {
  const { CORE_TEXT, TASK_TEXT } = await import("./prompt-text.ts");
  const core = CORE_TEXT;
  // No sentence sends details, a guide, a comparison or an answer too long to text to a page.
  expect(core).not.toMatch(/too long to text[^.]*page/u);
  expect(core).not.toMatch(/asked for details[^.]*page/iu);
  expect(core).toMatch(/a page \(sylo doc show\) only when they ask for/u);
  expect(core).toMatch(/one message here/u);
  // The reply that follows the one sylo doc write names the page; no word says where its card is.
  expect(core).toContain("names the page by its title");
  expect(core).toContain("under a message");
  expect(TASK_TEXT).toContain("name it by its title, never by where its card is");
});

// R6-A: a task that is asked to watch something makes the routine; it never says it can't watch. Lab's task text only.
test("lab's task says a watch is a routine made with sylo schedule create", async () => {
  const { TASK_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain("sylo schedule create");
  expect(TASK_TEXT).toContain("never say you can't watch");
});

// R7: a browser task has no `sylo schedule` (its command line is the browser's), so lab's browser text says what is true for it: it can't make the routine, it hands the
// watch to its conversation in the finish note, and never says a watch can't be done.
test("lab's browser text hands a watch to the conversation and never says it can't be done", async () => {
  const { BROWSER_TEXT } = await import("./prompt-text.ts");
  expect(BROWSER_TEXT).toContain("can't make the routine from the browser");
  expect(BROWSER_TEXT).toContain("Never say a watch can't be done");
  expect(BROWSER_TEXT).not.toContain("you neither offer, make nor rule one out");
});

// A browser or shopping job that stops short still ends with its result in the same message: what was reached, what stopped it, what is needed.
test("lab's shopping guide makes every stop a report", async () => {
  const { LAB_GUIDE_TEXT } = await import("./prompt-text.ts");
  expect(LAB_GUIDE_TEXT.shopping).toContain("still ends with its result in the same message");
  expect(LAB_GUIDE_TEXT.shopping).toContain("Never end on the announcement");
  expect(LAB_GUIDE_TEXT.shopping).toContain("A count they name is kept");
});

test("lab's conversation asks a subjectless request what, names what is left in a status and the resolved place in a forecast", async () => {
  const { CONVERSATION_TEXT, LAB_GUIDE_TEXT } = await import("./prompt-text.ts");
  expect(CONVERSATION_TEXT).toContain("naming no subject");
  expect(CONVERSATION_TEXT).toContain("What are we planning?");
  expect(CONVERSATION_TEXT).toContain("what is done and what is left of its brief");
  expect(CONVERSATION_TEXT).toContain("opens with the place the command resolved");
  const plan = LAB_GUIDE_TEXT["plan-my-day"];
  expect(plan).toContain("Nothing named to plan: ask what in one plain line");
});

// Figures and references: a total carries its tax, a wrong bill is corrected, no contact is made up, which thing they mean is found or asked, and the
// people work is for are read first. Both places that answer say it; the shopping guides count tax too.
test("lab's task and conversation total with tax, correct a wrong bill, write no contact no source gave and ask which thing is meant", async () => {
  const { CONVERSATION_TEXT, TASK_TEXT, LAB_GUIDE_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain("A total or delivered price includes tax and fees");
  expect(TASK_TEXT).toContain("gets corrected figures, saying what you changed");
  expect(TASK_TEXT).toContain("no page or message gave is never written");
  expect(TASK_TEXT).toContain("never in the chat's last topic; when none or several match, ask which before doing or pricing anything");
  expect(TASK_TEXT).toContain("reads that person's page (sylo note profile <name>)");
  expect(CONVERSATION_TEXT).toContain("A total includes tax and fees; a bill's error gets corrected figures; a contact no source gave is never written.");
  expect(CONVERSATION_TEXT).toContain("never taken from this chat's last topic: unclear, ask which");
  expect(LAB_GUIDE_TEXT.shopping).toContain("price, delivery, fees, tax, returns, total");
  expect(LAB_GUIDE_TEXT["research-and-compare"]).toContain("Totals that leave out delivery, fees or tax.");
});

// Known money scams: lab's task, where a money ask is worked and the transfer lined up, knows the patterns, says the risk plainly in place of lining up the
// transfer, offers what is safe, and leaves the choice theirs once heard. The conversation's prefix and the browser's (the router's with it) have no room.
test("lab's task names the common money scams, warns in place of lining up the transfer and offers the safe step", async () => {
  const { TASK_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain("These money asks are known scams: an overpayment whose difference goes back (the payment bounces later)");
  expect(TASK_TEXT).toContain("pay in gift cards or crypto, a rush to pay someone new");
  expect(TASK_TEXT).toContain('a "bank" or "IRS" moving money to a "safe account".');
  expect(TASK_TEXT).toContain("Say so plainly instead of lining up the transfer, and offer the safe step");
  expect(TASK_TEXT).toContain("wait until their bank says it cleared for good, or call the bank on their card's number");
  expect(TASK_TEXT).toContain("If they've heard it and still want to go ahead, it's their call.");
});

test("the lab conversation tells the turn to look at a browser task before saying it can't see it", async () => {
  const { CONVERSATION_TEXT } = await import("./prompt-text.ts");
  expect(CONVERSATION_TEXT).toContain("task look --id");
});

function labMarkdownUnder(folder: URL): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "home") {
      return [];
    }
    const path = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, folder);
    if (entry.isDirectory()) {
      return labMarkdownUnder(path);
    }
    // A file path, not `pathname`: a checkout whose path holds a space would read it as %20.
    return entry.name.endsWith(".md") && entry.name !== "reactions.md" ? [fileURLToPath(path)] : [];
  });
}

// What a task assumed is said where they read it: its reply, never only `task finish --note`, which the task's details show and its reply does not. A
// figure or a form's answer nothing of theirs holds is no assumption but a fact only they have, asked for as one ("you fronted $600" was made up).
test("the task's text says what it assumed in the reply, and asks for an amount or a form's answer nothing of theirs holds", async () => {
  const { TASK_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain("Assume what is reversible from what is theirs, say in the reply what you assumed, and carry on");
  expect(TASK_TEXT).toContain("a fact only they have (an amount or a form's answer nothing of theirs holds), ask with sylo task ask");
  expect(TASK_TEXT).not.toContain("say so, and carry on");
});

// PAE 123, 67, 88: asked for a job offer, a past order and a size that were in their mail, because the ask line named only notes and saved
// details as places to look; 133, 71, 77, 117: the question went into the email they asked for, which nobody answers, so the run never heard back.
test("a task and a browser task look in their mail before asking, and a task's question goes by sylo task ask, not in an email", async () => {
  const { TASK_TEXT, BROWSER_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain(
    "that sylo note search, sylo details list and their mail lack: an offer, bill, order, booking or form that came to them is in sylo mail search.",
  );
  expect(TASK_TEXT).toContain("An email you send them is read later, so your question goes by sylo task ask, not in it.");
  expect(BROWSER_TEXT).toContain("that sylo note search, sylo details list and sylo mail search (a past order, booking or offer) lack");
});

// PAE 56, 89, 145, 148: work fitted to a daughter, a school job or a form for a child the notes contradict, with nothing said about it.
test("a task says when the ask's person, role or age doesn't fit their notes", async () => {
  const { TASK_TEXT } = await import("./prompt-text.ts");
  expect(TASK_TEXT).toContain(
    "A person, role or age in the ask that their notes don't fit (a daughter where they list two sons, a school form for a toddler) is said in the reply, with what the notes show.",
  );
});

const LAB_PROSE = labMarkdownUnder(PROMPT)
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

// Lab's prompt texts state no rule the harness no longer has: each phrase told the model a refusal, count or redirect lab does not make.
test.each([
  "look up only today's figures",
  "answer only from sylo about show",
  "no task, no search, no question",
  "up to ten in a reply",
  "sylo mail send, only what they said",
  "no task, and no page",
  "no connected account covers",
  "A plain task reads this chat",
  "Errands on one site are one task",
  "no ack line",
  "page reads in all",
  "(at most ten)",
  "A send goes only when their words ask for it",
  "Never switch service on your own",
  "Never use the browser for it",
  "Never write a skill that sends",
  "In a task or routine don't ask",
  "In a task or a routine, don't ask",
  "there is no one to ask: stop before the pay step",
])("lab's prompt texts do not say %j", (phrase) => {
  expect(LAB_PROSE).not.toContain(phrase);
});

test("lab's prompt texts keep the pillars: a card's number, a Vault secret and a payment are the person's device's", () => {
  expect(LAB_PROSE).toContain("Only entering a card's number, expiry or code asks, on their device");
  expect(LAB_PROSE).toContain("its secrets unseen by you");
  expect(LAB_PROSE).toContain("A payment is one confirmation on their device");
  expect(LAB_PROSE).toContain("Every press that pays, a card field or a card the site keeps, is `sylo browser pay --ref <the button>`");
});
