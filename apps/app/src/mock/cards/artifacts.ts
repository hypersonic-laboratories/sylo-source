/**
 * Card scenarios (builder B): what Sylo makes. An email draft, a script, a fix, a letter, a dinner
 * invite: each errand works in the ledger, says what it made in a sentence or two, and hands over the
 * thing itself as a card. The draft, the fix and the invite wait on your yes; code and documents
 * never wait.
 *
 *   cardScenarioFor('Email Priya the travel expenses')   // → the email errand (ROUTES below)
 *   SCENARIOS.email()                                     // the same, by name (dev states, the lab)
 *
 * - The mock world (features/mepedia/mock, features/things/mock): Priya runs finance at Arbour Studio
 *   and wants receipts as one PDF (her page says so, so the draft does it); the Montreal trip was
 *   Sep 14–17 ($1,284.60, six receipts); Northside Plumbing came about the kitchen faucet; Sam doesn't
 *   eat shellfish; Casa Lume has a quiet back room.
 * - Accounts show masked (y···@arbourstudio.com); nobody here is a real person.
 * - Code is written so the copy check passes: no straight apostrophe between letters, even in code.
 */
import { ev, steps, stream } from "../build";
import type { Scenario } from "../events";
import { LAPTOPS_ID, NOTES_ID, PLAN_ID, SAMPLE_REFS, sampleCard } from "./documents";
import { SAMPLE_PICTURE_REFS, samplePictureCard } from "./pictures";
import type { CardRoute } from "./route";
import type { ChatArtifact, CodeArtifact, DiffArtifact, DocumentArtifact, EmailDraft, InviteArtifact } from "./types";

// ───────────────────────────────────────── shared shape: steps → words → the card

type Plan = {
  id: string;
  prompt: string;
  ledger: Parameters<typeof steps>[1];
  words: string;
  artifact: ChatArtifact;
  seed: number;
  continues?: Scenario["continues"];
};

/** Ledger, then the words, then the card (it rides with the words: wave 2 shows it once the ledger folds). */
function errand({ id, prompt, ledger, words, artifact, seed, continues }: Plan): Scenario {
  const work = steps(1200, ledger);
  const text = stream(work.end + 300, words, seed);
  return {
    id,
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...work.events,
      ...text.events,
      ev(text.end + 120, { type: "artifact", artifact }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
    continues,
  };
}

/** Sylo going on after you answered its card: a short line, no bubble of yours above it. */
function goesOn(id: string, words: string, seed: number): Scenario {
  const text = stream(300, words, seed);
  return { id, events: [ev(0, { type: "turn.started", trigger: "answer" }), ...text.events, ev(text.end + 160, { type: "turn.completed" })] };
}

// ───────────────────────────────────────── 1. the email draft

export const EMAIL_PROMPT = "Email Priya the travel expenses";

const PRIYA = { name: "Priya Desai", address: "priya.desai@arbourstudio.com" };
const ATTACHED = [
  { name: "Montreal receipts.pdf", size: "2.4 MB" },
  { name: "Reimbursement form.pdf", size: "184 KB" },
];

const EMAIL: EmailDraft = {
  id: "email-priya",
  kind: "email",
  from: "y···@arbourstudio.com",
  to: [PRIYA],
  subject: "Re: Q3 travel expenses",
  inReplyTo: { from: "Priya Desai", subject: "Q3 travel expenses" },
  body: `Hi Priya,

Here are my receipts from the Montreal trip, September 14 to 17. They come to $1,284.60:

Hotel, 3 nights: $687.45
Porter flights, there and back: $412.30
Client dinner: $128.90
Taxis: $55.95

All six are in one PDF this time, with the reimbursement form.

Thanks a lot.`,
  attachments: ATTACHED,
};

/** The long one (dev: Show all, a cc): every receipt by date, and what isn't in the total. */
const EMAIL_LONG: EmailDraft = {
  ...EMAIL,
  id: "email-priya-long",
  cc: [{ name: "Arbour accounts", address: "accounts@arbourstudio.com" }],
  body: `Hi Priya,

Here are my receipts from the Montreal trip for the offsite, September 14 to 17. Everything comes to $1,284.60, all in Canadian dollars:

Sep 14  Porter, Toronto to Montreal: $206.15
Sep 14  Taxi from the airport: $28.40
Sep 15  Client dinner with the Halden team: $128.90
Sep 17  Hotel, 3 nights: $687.45
Sep 17  Taxi to the airport: $27.55
Sep 17  Porter, Montreal to Toronto: $206.15

The hotel folio shows a $42 minibar charge that I paid myself, so it isn’t in the total. The client dinner was for four; their names are on the back of the receipt.

All six receipts are in one PDF, and the reimbursement form is filled in and signed. If anything’s missing, tell me and I’ll send it today.

Thanks a lot.`,
};

function emailScenario(draft: EmailDraft = EMAIL): Scenario {
  return errand({
    id: draft.id === EMAIL.id ? "email" : "email-long",
    prompt: EMAIL_PROMPT,
    seed: 21,
    ledger: [
      { id: "receipts", label: "Reading your receipts in Gmail", kind: "search", actions: ["Found 6 from the Montreal trip", "$1,284.60 in total"], ms: 3000 },
      { id: "priya", label: "Reading your facts on Priya", kind: "memory", actions: ["Receipts as one PDF"], ms: 2400 },
      { id: "write", label: "Writing to Priya", kind: "think", actions: ["A reply to “Q3 travel expenses”"], ms: 2400 },
    ],
    words: "Here’s a draft to Priya with the six receipts, in one PDF the way she asked. It goes out only when you send it.",
    artifact: draft,
    continues: {
      [draft.id]: (outcome) => (outcome === "sent" ? goesOn("email-sent", "Sent. I’ll tell you when Priya replies.", 22) : null),
    },
  });
}

// ───────────────────────────────────────── 2. code (a script, run in your pod)

export const CODE_PROMPT = "Write a script that renames my receipts by date";

const RENAME_PY = String.raw`#!/usr/bin/env python3
"""Rename receipt PDFs by the date printed on them: 2026-09-14 porter.pdf"""

import re
import sys
from datetime import datetime
from pathlib import Path

from pypdf import PdfReader

FOLDER = Path.home() / "Documents" / "Receipts"
DATE = re.compile(r"\b([A-Z][a-z]{2}) (\d{1,2}), (\d{4})\b")  # Sep 14, 2026


def receipt_date(path: Path) -> str | None:
    """The first date on the first page, as 2026-09-14."""
    text = PdfReader(path).pages[0].extract_text() or ""
    found = DATE.search(text)
    if not found:
        return None
    day = datetime.strptime(" ".join(found.groups()), "%b %d %Y")
    return day.strftime("%Y-%m-%d")


def main(folder: Path = FOLDER) -> int:
    renamed = 0
    for path in sorted(folder.glob("*.pdf")):
        date = receipt_date(path)
        if date is None or path.name.startswith(date):
            continue
        target = path.with_name(f"{date} {path.name}")
        path.rename(target)
        print(f"{path.name} -> {target.name}")
        renamed += 1
    print(f"Renamed {renamed} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;

const RENAMED = [
  "dinner-receipt.pdf -> 2026-09-15 dinner-receipt.pdf",
  "hotel-folio-4471.pdf -> 2026-09-17 hotel-folio-4471.pdf",
  "porter-booking-K7Q2.pdf -> 2026-09-14 porter-booking-K7Q2.pdf",
  "porter-booking-K7Q9.pdf -> 2026-09-17 porter-booking-K7Q9.pdf",
  "taxi-receipt-2.pdf -> 2026-09-17 taxi-receipt-2.pdf",
  "taxi-receipt.pdf -> 2026-09-14 taxi-receipt.pdf",
  "Renamed 6 files",
];

const CODE: CodeArtifact = {
  id: "code-rename",
  kind: "code",
  title: "A script that renames your receipts by date",
  language: "python",
  filename: "rename_receipts.py",
  code: RENAME_PY,
  ran: { output: RENAMED, ok: true, ms: 412 },
};

/** It didn't finish (dev: the error state): the pod has no PDF reader yet. */
const CODE_FAILED: CodeArtifact = {
  ...CODE,
  id: "code-rename-failed",
  ran: {
    ok: false,
    ms: 380,
    output: [
      "Traceback (most recent call last):",
      '  File "/pod/receipts/rename_receipts.py", line 9, in <module>',
      "    from pypdf import PdfReader",
      "ModuleNotFoundError: No module named 'pypdf'",
    ],
  },
};

/** A longer file in another language (dev: the fold, sideways scroll on a long line, TypeScript colours). */
const TRIPS_TS = `// Group receipts into trips and total each one, for the expense report.
import type { Receipt } from "./receipts";

export type Trip = { name: string; from: string; to: string; receipts: Receipt[]; total: number };

const DAY = 24 * 60 * 60 * 1000;
const GAP = 2 * DAY; // two quiet days end a trip

/** Receipts in date order, cut into trips wherever two days pass without one. */
export function tripsFrom(receipts: Receipt[]): Trip[] {
  const sorted = [...receipts].sort((a, b) => a.date.getTime() - b.date.getTime());
  const trips: Trip[] = [];
  for (const receipt of sorted) {
    const last = trips.at(-1);
    const lastDate = last?.receipts.at(-1)?.date;
    if (last && lastDate && receipt.date.getTime() - lastDate.getTime() <= GAP) {
      last.receipts.push(receipt);
      last.to = isoDay(receipt.date);
      last.total = round(last.total + receipt.amount);
      continue;
    }
    trips.push({
      name: receipt.city ?? "Trip",
      from: isoDay(receipt.date),
      to: isoDay(receipt.date),
      receipts: [receipt],
      total: receipt.amount,
    });
  }
  return trips;
}

/** One line per trip: "Montreal, 2026-09-14 to 2026-09-17: $1,284.60 (6 receipts)". */
export function summary(trips: Trip[], currency = "CAD"): string[] {
  const money = new Intl.NumberFormat("en-CA", { style: "currency", currency });
  return trips.map((trip) => {
    const count = trip.receipts.length;
    const what = count === 1 ? "1 receipt" : count + " receipts";
    return trip.name + ", " + trip.from + " to " + trip.to + ": " + money.format(trip.total) + " (" + what + ")";
  });
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function round(amount: number): number {
  return Math.round(amount * 100) / 100;
}
`;

const CODE_LONG: CodeArtifact = {
  id: "code-trips",
  kind: "code",
  title: "Receipts grouped into trips, with a total for each",
  language: "typescript",
  filename: "src/trips.ts",
  code: TRIPS_TS,
};

/** The script as written, before it ran anywhere (dev: the plain code card). */
const CODE_UNRUN: CodeArtifact = { ...CODE, id: "code-rename-unrun", ran: undefined };

type CodeVariant = { artifact: CodeArtifact; prompt: string; ledger: Plan["ledger"]; words: string };

const CODE_VARIANTS: Record<"ran" | "unrun" | "failed" | "long", CodeVariant> = {
  ran: {
    artifact: CODE,
    prompt: CODE_PROMPT,
    ledger: [
      { id: "write", label: "Writing the script", kind: "think", actions: ["Python, reads the date on each receipt"], ms: 2600 },
      { id: "run", label: "Trying it on a copy of your receipts", kind: "think", actions: ["Renamed 6 files"], ms: 2600 },
    ],
    words: "Here’s the script. I tried it on a copy of your receipts in your pod, and all six got their dates. Nothing in your own folder has changed.",
  },
  unrun: {
    artifact: CODE_UNRUN,
    prompt: CODE_PROMPT,
    ledger: [{ id: "write", label: "Writing the script", kind: "think", actions: ["Python, reads the date on each receipt"], ms: 2600 }],
    words: "Here’s the script. It reads the date printed on each receipt and puts it at the front of the file name, so they sort by day.",
  },
  failed: {
    artifact: CODE_FAILED,
    prompt: CODE_PROMPT,
    ledger: [
      { id: "write", label: "Writing the script", kind: "think", actions: ["Python, reads the date on each receipt"], ms: 2600 },
      { id: "run", label: "Trying it on a copy of your receipts", kind: "think", actions: ["It stopped: no PDF reader in your pod"], ms: 2600 },
    ],
    words: "Here’s the script, but it didn’t finish: your pod doesn’t have a PDF reader for Python yet. Say the word and I’ll add one and run it again.",
  },
  long: {
    artifact: CODE_LONG,
    prompt: "Write some code that groups my receipts into trips",
    ledger: [{ id: "write", label: "Writing the code", kind: "think", actions: ["TypeScript, 49 lines"], ms: 2600 }],
    words: "Here it is. It sorts your receipts by date, starts a new trip after two quiet days, and writes one line per trip for the report.",
  },
};

function codeScenario(variant: keyof typeof CODE_VARIANTS = "ran"): Scenario {
  const v = CODE_VARIANTS[variant];
  return errand({ id: `code-${variant}`, prompt: v.prompt, seed: 31, ledger: v.ledger, words: v.words, artifact: v.artifact });
}

// ───────────────────────────────────────── 3. a fix (a diff to apply)

export const DIFF_PROMPT = "The paginate test is failing in sylo-web, can you fix it?";

const DIFF: DiffArtifact = {
  id: "diff-paginate",
  kind: "diff",
  title: "Fix the off-by-one in paginate()",
  repo: "sylo-web",
  branch: "fix/paginate",
  tests: { passed: 48, total: 48, command: "bun test" },
  files: [
    {
      path: "src/paginate.ts",
      language: "typescript",
      hunks: [
        {
          header: "@@ -9,11 +9,11 @@ export function paginate<T>(items: T[], page: number, perPage = 20): Page<T> {",
          oldStart: 9,
          newStart: 9,
          lines: [
            { kind: "ctx", text: "  // pages count from 1: page 1 is the first perPage items" },
            { kind: "ctx", text: "  const pages = Math.max(1, Math.ceil(items.length / perPage));" },
            { kind: "ctx", text: "  const current = Math.min(Math.max(page, 1), pages);" },
            { kind: "del", text: "  const start = current * perPage;" },
            { kind: "add", text: "  const start = (current - 1) * perPage;" },
            { kind: "ctx", text: "  return {" },
            { kind: "ctx", text: "    items: items.slice(start, start + perPage)," },
            { kind: "ctx", text: "    page: current," },
            { kind: "ctx", text: "    pages," },
            { kind: "del", text: "    hasNext: current <= pages," },
            { kind: "add", text: "    hasNext: current < pages," },
            { kind: "ctx", text: "  };" },
            { kind: "ctx", text: "}" },
          ],
        },
      ],
    },
    {
      path: "src/paginate.test.ts",
      language: "typescript",
      hunks: [
        {
          header: "@@ -24,8 +24,11 @@ describe('paginate', () => {",
          oldStart: 24,
          newStart: 24,
          lines: [
            { kind: "ctx", text: "  it('returns the last page', () => {" },
            { kind: "ctx", text: "    const result = paginate(range(45), 3);" },
            { kind: "ctx", text: "    expect(result.items).toHaveLength(5);" },
            { kind: "ctx", text: "  });" },
            { kind: "ctx", text: "" },
            { kind: "del", text: "  it('has a next page', () => {" },
            { kind: "add", text: "  it('has a next page until the last one', () => {" },
            { kind: "ctx", text: "    expect(paginate(range(45), 2).hasNext).toBe(true);" },
            { kind: "add", text: "    expect(paginate(range(45), 3).hasNext).toBe(false);" },
            { kind: "add", text: "    expect(paginate(range(45), 3).items[0]).toBe(40);" },
            { kind: "add", text: "    expect(paginate(range(45), 1).items[0]).toBe(0);" },
            { kind: "ctx", text: "  });" },
          ],
        },
      ],
    },
  ],
};

/** Honesty is the card's job, not blocking (dev): two tests still fail, and the card says so. */
const DIFF_FAILING: DiffArtifact = { ...DIFF, id: "diff-paginate-failing", tests: { passed: 46, total: 48, command: "bun test" } };

function diffScenario(diff: DiffArtifact = DIFF): Scenario {
  const failing = !!diff.tests && diff.tests.passed < diff.tests.total;
  return errand({
    id: diff.id === DIFF.id ? "diff" : "diff-failing",
    prompt: DIFF_PROMPT,
    seed: 41,
    ledger: [
      {
        id: "read",
        label: "Reading sylo-web on GitHub",
        kind: "browser",
        site: { domain: "github.com" },
        actions: ["Opened src/paginate.ts", "Read the failing test"],
        ms: 3200,
      },
      { id: "test", label: "Running the tests", kind: "think", actions: ["1 failing: returns the last page"], ms: 2600 },
      { id: "fix", label: "Writing the fix", kind: "think", actions: ["start = (page − 1) × perPage"], ms: 2400 },
      { id: "again", label: "Running the tests again", kind: "think", actions: [failing ? "46 of 48 pass" : "48 of 48 pass"], ms: 2400 },
    ],
    words: failing
      ? "Found the bug: paginate() started every page one page late, so the last page came back empty. The fix is two lines, but 2 of the 48 tests still fail, in the search page. I’d look at those before applying it."
      : "Found it: paginate() started every page one page late, so the last page came back empty. The fix is two lines, and I added checks so it stays fixed. All 48 tests pass on fix/paginate.",
    artifact: diff,
    continues: {
      [diff.id]: (outcome) =>
        outcome === "applied"
          ? goesOn("diff-applied", `Applied to ${diff.branch}. ${failing ? "The search tests still need a look." : "The tests still pass."}`, 42)
          : null,
    },
  });
}

// ───────────────────────────────────────── 4. a document (a letter, read in its own page)

export const DOCUMENT_PROMPT = "Write a letter to my landlord about the leaky faucet";

const LETTER: DocumentArtifact = {
  id: "doc-faucet",
  kind: "document",
  title: "Letter to your landlord about the faucet",
  format: "PDF",
  pages: 1,
  excerpt: "Dear Ms. Chen, I’m writing about the kitchen faucet in our unit. It started dripping in late September.",
  body: `# Repair needed: the kitchen faucet

Dear Ms. Chen,

I’m writing about the kitchen faucet in our unit. It started dripping in late September, and it’s now steady enough that we leave a bowl under it overnight.

Northside Plumbing came on September 28 and replaced the washer, but the drip was back within a week. Their plumber told us the cartridge is worn and needs replacing, which is a repair for the building.

Could you arrange it within the next two weeks? Weekday mornings suit us best, and we’re happy to let the plumber in.

Thank you,`,
};

function documentScenario(): Scenario {
  return errand({
    id: "document",
    prompt: DOCUMENT_PROMPT,
    seed: 51,
    ledger: [
      {
        id: "notes",
        label: "Reading your facts on the faucet",
        kind: "memory",
        actions: ["Dripping since late September", "Northside Plumbing came Sep 28"],
        ms: 2600,
      },
      { id: "write", label: "Writing the letter", kind: "think", actions: ["One page, as a PDF"], ms: 2600 },
    ],
    words:
      "Here’s the letter as a one-page PDF: what happened, what Northside Plumbing found, and a two-week window for the repair. Sign it and it’s ready to send.",
    artifact: LETTER,
  });
}

/** A written document (Markdown, fetched by id when opened) as an errand's last card, for the reader's dev states. */
function writtenScenario(id: string, prompt: string, ref: keyof typeof SAMPLE_REFS, words: string, seed: number, gone = false, made = "Markdown"): Scenario {
  return errand({
    id,
    prompt,
    seed,
    ledger: [{ id: "write", label: "Writing it up", kind: "think", actions: [made], ms: 2200 }],
    words,
    artifact: { ...sampleCard(SAMPLE_REFS[ref]), ...(gone ? { state: "gone" as const } : null) },
  });
}

/** A picture Sylo made, as an errand's last card (fetched by id, drawn in its own proportions). */
function pictureScenario(id: string, prompt: string, ref: keyof typeof SAMPLE_PICTURE_REFS, words: string, seed: number): Scenario {
  return errand({
    id,
    prompt,
    seed,
    ledger: [{ id: "make", label: "Making the picture", kind: "think", actions: ["One picture"], ms: 2200 }],
    words,
    artifact: samplePictureCard(SAMPLE_PICTURE_REFS[ref]),
  });
}

/**
 * A picture being made, as a live turn draws it (dev): no ledger and no dots, only the picture's place, in its shape, with the dots and the percent (the place a turn's
 * picture step holds: features/chat/cards/artifacts/picture-making.ts); the maker finishes at `makeMs` (100%), the words come in above, and the picture takes the place
 * in the same card.
 */
function makingScenario(id: string, prompt: string, ref: keyof typeof SAMPLE_PICTURE_REFS, words: string, seed: number, makeMs: number): Scenario {
  const picture = samplePictureCard(SAMPLE_PICTURE_REFS[ref]);
  const place = { id: picture.id, kind: "picture", title: "", width: picture.width, height: picture.height, state: "making" } as const;
  const text = stream(makeMs + 400, words, seed);
  return {
    id,
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ev(500, { type: "artifact", artifact: place }),
      ev(makeMs, { type: "artifact", artifact: { ...place, made: true } }),
      ...text.events,
      ev(text.end + 120, { type: "artifact", artifact: picture }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
  };
}

/** A long numbered list (dev): markers of one and two digits in one reply, for the list-marker column. */
const FORTY_FACTS = Array.from(
  { length: 40 },
  (_, i) => `${i + 1}. Octopus fact number ${i + 1}: it has three hearts and blue blood, and it can squeeze through any gap its beak fits.`,
);
function listScenario(): Scenario {
  const text = stream(300, `Forty facts about octopuses:\n\n${FORTY_FACTS.join("\n")}\n\nWant more?`, 82, 8);
  return {
    id: "list-markers",
    prompt: "Give me forty facts about octopuses",
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 160, { type: "turn.completed" })],
  };
}

// ───────────────────────────────────────── 5. an invite (an event to add)

export const INVITE_PROMPT = "Set up dinner with Priya, Sam and Ana on Friday at 8";

const INVITE: InviteArtifact = {
  id: "invite-casa-lume",
  kind: "invite",
  title: "Dinner at Casa Lume",
  when: "Fri, Oct 9 · 8 – 10 PM",
  where: "Casa Lume, the back room",
  calendar: "Google Calendar · Personal",
  description: "Table for four in the quiet back room. Nothing on the menu is shellfish, so Sam’s all set.",
  guests: [PRIYA, { name: "Sam", address: "s···@icloud.com" }, { name: "Ana Costa", address: "a···@gmail.com" }],
};

/** Just you (dev): no guests, so the yes is "Add to calendar". */
const INVITE_SOLO: InviteArtifact = {
  id: "invite-dentist",
  kind: "invite",
  title: "Cleaning at Bloor Dental",
  when: "Thu, Oct 15 · 9:30 – 10:15 AM",
  where: "Bloor Dental",
  calendar: "Google Calendar · Personal",
  guests: [],
};

function inviteScenario(invite: InviteArtifact = INVITE): Scenario {
  const solo = !invite.guests.length;
  return errand({
    id: solo ? "invite-solo" : "invite",
    prompt: solo ? "Put my dental cleaning on my calendar" : INVITE_PROMPT,
    seed: 61,
    ledger: solo
      ? [{ id: "cal", label: "Checking your calendar for Thursday", kind: "search", actions: ["Free until 11 AM"], ms: 2400 }]
      : [
          { id: "cal", label: "Checking your calendar for Friday", kind: "search", actions: ["Free after 6 PM"], ms: 2400 },
          { id: "sam", label: "Reading your facts on Sam", kind: "memory", actions: ["Doesn’t eat shellfish"], ms: 2400 },
          { id: "write", label: "Writing the invite", kind: "think", actions: ["Casa Lume, 8 to 10 PM"], ms: 2400 },
        ],
    words: solo
      ? "Here’s your cleaning at Bloor Dental, Thursday at 9:30. It goes on your calendar when you add it."
      : "Here’s Friday’s dinner at Casa Lume, 8 to 10 PM, in the quiet back room. Priya, Sam and Ana get an invite once you add it.",
    artifact: invite,
    continues: {
      [invite.id]: (outcome) => (outcome === "added" ? goesOn("invite-added", solo ? "It’s on your calendar." : "Done. They have their invites.", 62) : null),
    },
  });
}

// ───────────────────────────────────────── registry

export const ROUTES: CardRoute[] = [
  { test: (t) => /\bemail\b|\bwrite to\b|\breply to\b/i.test(t), build: (t) => ({ ...emailScenario(), prompt: t }) },
  { test: (t) => /\bscript\b|\bwrite (me )?(a |some )?code\b/i.test(t), build: (t) => ({ ...codeScenario(), prompt: t }) },
  // why both orders: "The paginate test is failing…, can you fix it?" names the test before the verb
  {
    test: (t) => /\b(fix|failing)\b.*\b(test|bug|build)\b|\b(tests?|build)\b.*\b(fix|failing|broken)\b|\bbug\b/i.test(t),
    build: (t) => ({ ...diffScenario(), prompt: t }),
  },
  { test: (t) => /\bletter\b|\bwrite up\b/i.test(t), build: (t) => ({ ...documentScenario(), prompt: t }) },
  { test: (t) => /\bdinner with\b|\binvite\b/i.test(t), build: (t) => ({ ...inviteScenario(), prompt: t }) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  email: () => emailScenario(),
  "email-long": () => emailScenario(EMAIL_LONG),
  code: () => codeScenario("ran"),
  "code-unrun": () => codeScenario("unrun"),
  "code-failed": () => codeScenario("failed"),
  "code-long": () => codeScenario("long"),
  diff: () => diffScenario(),
  "diff-failing": () => diffScenario(DIFF_FAILING),
  document: () => documentScenario(),
  // written documents: the reader's long report, a plan, call notes, and the states a document can be in that is not simply whole
  report: () =>
    writtenScenario(
      "report",
      "Research the best laptops for AI work and write it up",
      "laptops",
      "Done. The full comparison is here, with the five I would look at and why.",
      71,
    ),
  plan: () => writtenScenario("plan", "Plan our Lisbon trip", "plan", "Here is the plan for Lisbon: days, what to do before you go, and the money.", 72),
  notes: () => writtenScenario("notes", "Write up my call with the plumber", "notes", "Notes from the call are here.", 73),
  "doc-failed": () => writtenScenario("doc-failed", "Summarize this quarter's expenses", "failed", "I started the summary but could not finish it.", 74),
  "doc-gone": () => writtenScenario("doc-gone", "Make a packing list for the cabin", "gone", "Here is a packing list for the cabin weekend.", 75, true),
  "doc-page-explain": () =>
    writtenScenario(
      "doc-page-explain",
      "How does a heat pump work?",
      "heatPump",
      "A heat pump moves heat instead of making it. Here is a page with the whole picture.",
      77,
    ),
  "doc-page-story": () =>
    writtenScenario(
      "doc-page-story",
      "Tell me about Semi-Charmed Life",
      "semiCharmed",
      "It is a happy-sounding song about a meth relationship. I wrote you a page.",
      78,
    ),
  "picture-landscape": () =>
    pictureScenario("picture-landscape", "Make me a picture of a purple sunset over hills", "wide", "Here it is: a purple sunset over rolling hills.", 79),
  "picture-long-caption": () =>
    pictureScenario("picture-long-caption", "Make me a picture of a hedgehog in autumn leaves", "long", "Here is your hedgehog, in autumn leaves.", 83),
  "list-markers": () => listScenario(),
  "picture-making": () =>
    makingScenario("picture-making", "Make me a picture of a purple sunset over hills", "wide", "Here it is: a purple sunset over rolling hills.", 79, 9000),
  "picture-making-tall": () =>
    makingScenario("picture-making-tall", "Now a tall one: a misty morning skyline", "tall", "Here is the misty skyline, in pale blue and peach.", 80, 9000),
  "picture-portrait": () =>
    pictureScenario("picture-portrait", "Now a tall one: a misty morning skyline", "tall", "Here is the misty skyline, in pale blue and peach.", 80),
  "doc-writing": () => writtenScenario("doc-writing", "Where should we stay in Porto?", "writing", "Writing this up now.", 76),
  "doc-html": () =>
    writtenScenario("doc-html", "Make me a little web page", "html", "Here is the page. Open it and it runs as a page.", 81, false, "A web page"),
  invite: () => inviteScenario(),
  "invite-solo": () => inviteScenario(INVITE_SOLO),
};

/** The ids the dev states settle and open (one source, so a renamed card can't strand a state). */
export const ARTIFACT_IDS = {
  email: EMAIL.id,
  emailLong: EMAIL_LONG.id,
  code: CODE.id,
  diff: DIFF.id,
  diffFailing: DIFF_FAILING.id,
  document: LETTER.id,
  report: LAPTOPS_ID,
  plan: PLAN_ID,
  notes: NOTES_ID,
  failed: SAMPLE_REFS.failed.id,
  gone: SAMPLE_REFS.gone.id,
  writing: SAMPLE_REFS.writing.id,
  pageExplain: SAMPLE_REFS.heatPump.id,
  pageStory: SAMPLE_REFS.semiCharmed.id,
  html: SAMPLE_REFS.html.id,
  pictureLandscape: SAMPLE_PICTURE_REFS.wide.id,
  pictureTall: SAMPLE_PICTURE_REFS.tall.id,
  invite: INVITE.id,
  inviteSolo: INVITE_SOLO.id,
};
