/**
 * Dev states for what Sylo makes (/chat?state=<name>, ?autoplay=<name> → "autoplay-<name>"), and their
 * lab entries. Seeded states land at once (cards backdated, sitting still); autoplays type the
 * errand's message, wait for its card, then press the card's own controls through its dev hook
 * (emailDev, diffDev, inviteDev), so the real paths run: the morph, the Undo window, Sylo going on.
 *
 *   /chat?state=email-sent-undo        the receipt with Undo, its window held open for the shot
 *   /chat?autoplay=email&pace=2        edit, save, send, Undo, send again, the window closes, Sylo goes on
 *   /chat?state=document-open          the reader over the chat
 *
 * Every state works with `&rm=1` (Reduce Motion) and on the web (http://localhost:8082/chat?state=…).
 */
import { type Href, router } from "expo-router";
import { usePictures } from "@/features/mepedia/pictures";
import { ARTIFACT_IDS, CODE_PROMPT, DIFF_PROMPT, DOCUMENT_PROMPT, EMAIL_PROMPT, INVITE_PROMPT, SCENARIOS } from "@/mock/cards/artifacts";
import type { Scenario } from "@/mock/events";
import { codeDev } from "../cards/artifacts/CodeCard";
import { copyDev } from "../cards/artifacts/CodeView";
import { diffDev } from "../cards/artifacts/DiffCard";
import { readerDev } from "../cards/artifacts/DocumentScreen";
import { openDocument } from "../cards/artifacts/dock";
import { emailDev } from "../cards/artifacts/EmailCard";
import { inviteDev } from "../cards/artifacts/InviteCard";
import { sampleDev } from "../cards/artifacts/sample";

import { type AssistantItem, useChat } from "../store";
import type { DevContext, DevStates, LabRoute } from "./types";

/**
 * Dev (headless): the picture the server keeps of a page's subject can be given from outside, as `globalThis.__syloSamplePictures = { [id]: <data address> }`
 * before the app loads (a render script's init script), so a page state shows the poster with its picture; none given, none is held.
 */
function givenPictures() {
  const given = (globalThis as { __syloSamplePictures?: Record<string, string> }).__syloSamplePictures;
  // after this render: a store is not set while a component renders
  setTimeout(() => {
    for (const [key, uri] of Object.entries(given ?? {})) usePictures.getState().hold(key, uri, 1);
  }, 0);
}

/** Held open for a still frame (a real window is 6 s, 30 s with VoiceOver: the autoplays show that). */
const HELD = 10 * 60_000;
/** A seeded draft's Edit waits past the moment its fields are laid out (EmailCard's STANDBY_AFTER). */
const EDIT_AFTER = 700;

const settle = (turnId: string, id: string, status: "sent" | "applied" | "added" | "declined", undo?: number) =>
  useChat.getState().settle(turnId, id, { status, undoUntil: undo ? Date.now() + undo : undefined });

/**
 * Once the errand's card is up, run the script: its turn has ended, and the card has mounted (it
 * mounts only when the ledger's fold lands) and set its dev hook (`live`).
 */
function whenCard(id: string, dev: { live: boolean }, run: (turnId: string) => void) {
  const unsub = useChat.subscribe((s) => {
    const turn = s.items.find((it): it is AssistantItem => it.kind === "assistant" && it.phase === "done" && !!it.artifacts?.some((a) => a.artifact.id === id));
    if (!turn) return;
    unsub();
    const poll = setInterval(() => {
      if (!dev.live) return;
      clearInterval(poll);
      run(turn.id);
    }, 100);
  });
}

/** Run as soon as a card's dev hook is live (a seeded card mounts a moment after the state runs). */
function whenLive(dev: { live: boolean }, run: () => void) {
  const poll = setInterval(() => {
    if (!dev.live) return;
    clearInterval(poll);
    run();
  }, 100);
}

/** A variant's errand, live, as if typed: your words go up under the header and the card lands below them. */
function arrive(ctx: DevContext, scenario: Scenario) {
  setTimeout(() => {
    if (scenario.prompt) ctx.user(scenario.prompt);
    ctx.play(scenario);
  }, 1200 / ctx.pace);
}

/**
 * A script of [delay since the previous step (ms at pace 1), action], run in order. Each wait starts
 * when the step before it has run (chained, not all timed from the start): timed from the start, a
 * slow render let a later step catch up, and Undo landed 0.35 s after Send, mid-morph, a press no
 * finger can make (the receipt's Undo takes touches only once it has landed).
 */
function script(pace: number, steps: [number, () => void][]) {
  const run = (i: number) => {
    const step = steps[i];
    if (!step) return;
    setTimeout(() => {
      step[1]();
      run(i + 1);
    }, step[0] / pace);
  };
  run(0);
}

const EDITED = "Thanks a lot. I’m around all afternoon if anything needs a second look.";

export const DEV: DevStates = {
  // ── the email draft
  email: (ctx) => {
    ctx.seed(SCENARIOS.email());
  },
  "email-long": (ctx) => {
    ctx.seed(SCENARIOS["email-long"]());
    whenLive(emailDev, () => emailDev.showAll());
  },
  "email-edit": (ctx) => {
    // Edit as a tap makes it: once the card has waited a moment (its fields are laid out by then)
    ctx.seed(SCENARIOS.email());
    whenLive(emailDev, () => setTimeout(() => emailDev.edit(), EDIT_AFTER));
  },
  "email-typing": (ctx) => {
    // the edit with the keyboard up: Chat lifts its list so the field stays in view
    ctx.seed(SCENARIOS.email());
    whenLive(emailDev, () =>
      setTimeout(() => {
        emailDev.edit();
        setTimeout(() => emailDev.focus(), 600);
      }, EDIT_AFTER),
    );
  },
  "email-sent-undo": (ctx) => {
    settle(ctx.seed(SCENARIOS.email()), ARTIFACT_IDS.email, "sent", HELD);
  },
  "email-undone": (ctx) => {
    // sent, then Undo pressed: the draft comes back, waiting, as it was
    settle(ctx.seed(SCENARIOS.email()), ARTIFACT_IDS.email, "sent", HELD);
    whenLive(emailDev, () => setTimeout(() => emailDev.undo(), 1500));
  },
  "email-sent": (ctx) => {
    // the window has closed: the receipt for good, and Sylo goes on
    settle(ctx.seed(SCENARIOS.email()), ARTIFACT_IDS.email, "sent");
  },
  "email-declined": (ctx) => {
    settle(ctx.seed(SCENARIOS.email()), ARTIFACT_IDS.email, "declined");
  },
  "autoplay-email-arrive": (ctx) => {
    setTimeout(() => ctx.send(EMAIL_PROMPT), 1200 / ctx.pace);
  },
  "autoplay-email-edit": (ctx) => {
    setTimeout(() => ctx.send(EMAIL_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.email, emailDev, () => script(ctx.pace, [[1800, () => emailDev.edit()]]));
  },
  "autoplay-email-long": (ctx) => {
    arrive(ctx, SCENARIOS["email-long"]());
  },
  "autoplay-email": (ctx) => {
    setTimeout(() => ctx.send(EMAIL_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.email, emailDev, () =>
      script(ctx.pace, [
        [2600, () => emailDev.edit()],
        [1600, () => emailDev.type(EMAIL_BODY_EDITED)],
        [1800, () => emailDev.save()],
        [1800, () => emailDev.send()],
        [2200, () => emailDev.undo()],
        [2000, () => emailDev.send()],
      ]),
    );
  },

  // ── code
  code: (ctx) => {
    ctx.seed(SCENARIOS["code-unrun"]());
  },
  "code-ran": (ctx) => {
    ctx.seed(SCENARIOS.code());
  },
  "code-long": (ctx) => {
    ctx.seed(SCENARIOS["code-long"]());
    whenLive(codeDev, () => codeDev.showAll());
  },
  "code-failed": (ctx) => {
    ctx.seed(SCENARIOS["code-failed"]());
  },
  "autoplay-code": (ctx) => {
    setTimeout(() => ctx.send(CODE_PROMPT), 1200 / ctx.pace);
  },
  "autoplay-code-failed": (ctx) => {
    arrive(ctx, SCENARIOS["code-failed"]());
  },
  "autoplay-code-copy": (ctx) => {
    // the errand, then Copy: the label swaps to Copied for 1.5 s and the code is on the pasteboard
    setTimeout(() => ctx.send(CODE_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.code, codeDev, () => script(ctx.pace, [[1600, () => copyDev.copy()]]));
  },
  "autoplay-code-open": (ctx) => {
    setTimeout(() => ctx.send(CODE_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.code, codeDev, () => script(ctx.pace, [[1800, () => codeDev.showAll()]]));
  },

  // ── a fix
  diff: (ctx) => {
    ctx.seed(SCENARIOS.diff());
  },
  "diff-all": (ctx) => {
    ctx.seed(SCENARIOS.diff());
    whenLive(diffDev, () => diffDev.showAll());
  },
  "diff-failing": (ctx) => {
    ctx.seed(SCENARIOS["diff-failing"]());
  },
  "diff-applied-undo": (ctx) => {
    settle(ctx.seed(SCENARIOS.diff()), ARTIFACT_IDS.diff, "applied", HELD);
  },
  "diff-applied": (ctx) => {
    settle(ctx.seed(SCENARIOS.diff()), ARTIFACT_IDS.diff, "applied");
  },
  "diff-declined": (ctx) => {
    settle(ctx.seed(SCENARIOS.diff()), ARTIFACT_IDS.diff, "declined");
  },
  "autoplay-diff-arrive": (ctx) => {
    setTimeout(() => ctx.send(DIFF_PROMPT), 1200 / ctx.pace);
  },
  "autoplay-diff-failing": (ctx) => {
    arrive(ctx, SCENARIOS["diff-failing"]());
  },
  "autoplay-diff": (ctx) => {
    setTimeout(() => ctx.send(DIFF_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.diff, diffDev, () =>
      script(ctx.pace, [
        [2600, () => diffDev.showAll()],
        [2400, () => diffDev.apply()],
      ]),
    );
  },

  // ── a document
  document: (ctx) => {
    ctx.seed(SCENARIOS.document());
  },
  "autoplay-document": (ctx) => {
    setTimeout(() => ctx.send(DOCUMENT_PROMPT), 1200 / ctx.pace);
  },
  "document-open": (ctx) => {
    const turn = ctx.seed(SCENARIOS.document());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.document), 900);
  },

  // ── written documents (the reader's Markdown, its switcher, its dock and its states)
  documents: (ctx) => {
    // three documents in one chat: the title switches between them
    ctx.seed(SCENARIOS.notes());
    ctx.seed(SCENARIOS.plan());
    ctx.seed(SCENARIOS.report());
  },
  "document-states": (ctx) => {
    // a whole one, one that did not finish, one no longer kept, and one still being written
    ctx.seed(SCENARIOS.report());
    ctx.seed(SCENARIOS["doc-failed"]());
    ctx.seed(SCENARIOS["doc-gone"]());
    ctx.seed(SCENARIOS["doc-writing"]());
  },
  // ── pages: a document that opens with a head, as a card and in the reader
  "page-cards": (ctx) => {
    givenPictures();
    ctx.seed(SCENARIOS["doc-page-story"]());
    ctx.seed(SCENARIOS["doc-page-explain"]());
  },
  "page-explain-open": (ctx) => {
    givenPictures();
    const turn = ctx.seed(SCENARIOS["doc-page-explain"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.pageExplain), 900);
  },
  "page-story-open": (ctx) => {
    givenPictures();
    const turn = ctx.seed(SCENARIOS["doc-page-story"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.pageStory), 900);
  },
  // ── a web page (format html): its card, and the page in the reader
  "html-card": (ctx) => {
    ctx.seed(SCENARIOS["doc-html"]());
  },
  "html-open": (ctx) => {
    const turn = ctx.seed(SCENARIOS["doc-html"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.html), 900);
  },
  // ── pictures Sylo made: the card in its own proportions, and its viewer
  pictures: (ctx) => {
    ctx.seed(SCENARIOS["picture-landscape"]());
    ctx.seed(SCENARIOS["picture-portrait"]());
  },
  "pictures-one": (ctx) => {
    ctx.seed(SCENARIOS["picture-landscape"]());
  },
  // a prompt past the title's limit, as an earlier Sylo kept it: the caption ends at a word, with an ellipsis
  "picture-long-caption": (ctx) => {
    ctx.seed(SCENARIOS["picture-long-caption"]());
  },
  // a long numbered list: markers of one and two digits in one column
  "list-markers": (ctx) => {
    ctx.seed(SCENARIOS["list-markers"]());
  },
  "pictures-loading": (ctx) => {
    // the pictures on their way: the frames are there already, in their proportions
    sampleDev.slow(120_000);
    ctx.seed(SCENARIOS["picture-landscape"]());
    ctx.seed(SCENARIOS["picture-portrait"]());
  },
  // a picture being made, live: its place with the dots and the percent, then the picture in the same card (`&rm=1`: the dots stand still, the percent counts)
  "picture-making": (ctx) => arrive(ctx, SCENARIOS["picture-making"]()),
  "picture-making-tall": (ctx) => arrive(ctx, SCENARIOS["picture-making-tall"]()),
  // held on the place, part way (a still frame for a render)
  "picture-making-held": (ctx) => {
    ctx.user(SCENARIOS["picture-making"]().prompt ?? "");
    ctx.play(SCENARIOS["picture-making"](), { seek: 4000, freeze: true });
  },
  // made, and its bytes slow to come: the dots stay at 100% in the place until the picture is here
  "picture-making-slow": (ctx) => {
    sampleDev.slow(120_000);
    arrive(ctx, SCENARIOS["picture-making"]());
  },
  "pictures-failed": (ctx) => {
    sampleDev.failOnce(ARTIFACT_IDS.pictureLandscape);
    ctx.seed(SCENARIOS["picture-landscape"]());
  },
  "report-open": (ctx) => {
    // the reader on the long report, with two more documents in the chat
    ctx.seed(SCENARIOS.notes());
    ctx.seed(SCENARIOS.plan());
    const turn = ctx.seed(SCENARIOS.report());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.report), 900);
  },
  "report-loading": (ctx) => {
    // the report's words on their way (the source is slow)
    sampleDev.slow(120_000);
    const turn = ctx.seed(SCENARIOS.report());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.report), 900);
  },
  "report-failed": (ctx) => {
    // the first ask for the report's words is refused: "Couldn't open this document", then Try again
    sampleDev.failOnce(ARTIFACT_IDS.report);
    const turn = ctx.seed(SCENARIOS.report());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.report), 900);
  },
  "report-gone": (ctx) => {
    // a card whose document has been released: "No longer kept"
    const turn = ctx.seed(SCENARIOS["doc-gone"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.gone), 900);
  },
  "report-unfinished": (ctx) => {
    const turn = ctx.seed(SCENARIOS["doc-failed"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.failed), 900);
  },
  "report-writing": (ctx) => {
    const turn = ctx.seed(SCENARIOS["doc-writing"]());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.writing), 900);
  },
  "report-from-task": () => {
    // opened from a task's timeline: no card in this chat holds it; a line says where it came from, and Back returns there
    setTimeout(() => openDocument("", ARTIFACT_IDS.plan, { from: { label: "Lisbon trip, 15 Oct", href: "/things" } }), 900);
  },

  "document-missing": () => {
    // the reader for a document that isn't in the chat any more (a cleared chat): it says so, with Close
    setTimeout(() => router.push("/document?turn=gone&id=gone" as Href), 900);
  },
  "document-share": (ctx) => {
    // the reader, then Share: the system share sheet with the letter's text
    const turn = ctx.seed(SCENARIOS.document());
    setTimeout(() => openDocument(turn, ARTIFACT_IDS.document), 900);
    whenLive(readerDev, () => setTimeout(() => readerDev.share(), 900));
  },

  // ── an invite
  invite: (ctx) => {
    ctx.seed(SCENARIOS.invite());
  },
  "invite-solo": (ctx) => {
    ctx.seed(SCENARIOS["invite-solo"]());
  },
  "invite-added-undo": (ctx) => {
    settle(ctx.seed(SCENARIOS.invite()), ARTIFACT_IDS.invite, "added", HELD);
  },
  "invite-added": (ctx) => {
    settle(ctx.seed(SCENARIOS.invite()), ARTIFACT_IDS.invite, "added");
  },
  "invite-declined": (ctx) => {
    settle(ctx.seed(SCENARIOS.invite()), ARTIFACT_IDS.invite, "declined");
  },
  "autoplay-invite-arrive": (ctx) => {
    setTimeout(() => ctx.send(INVITE_PROMPT), 1200 / ctx.pace);
  },
  "autoplay-invite-solo": (ctx) => {
    arrive(ctx, SCENARIOS["invite-solo"]());
  },
  "autoplay-invite": (ctx) => {
    setTimeout(() => ctx.send(INVITE_PROMPT), 1200 / ctx.pace);
    whenCard(ARTIFACT_IDS.invite, inviteDev, () => script(ctx.pace, [[2600, () => inviteDev.add()]]));
  },
};

// `?autoplay=top-<card>`: the errand live without its words, so the card lands right under your
// message (the transcript is bottom-anchored: a seeded state shows a tall card's foot, an arrival
// its head); at the largest text sizes the words alone would fill the screen
const alone = (s: Scenario): Scenario => ({ ...s, events: s.events.filter((e) => e.event.type !== "text.delta") });
for (const card of ["email", "email-long", "code", "diff", "invite", "document"] as const) {
  DEV[`autoplay-top-${card}`] = (ctx) => arrive(ctx, alone(SCENARIOS[card]()));
}

/** The draft as the autoplay leaves it: one line changed at the end. */
const EMAIL_BODY_EDITED = `Hi Priya,

Here are my receipts from the Montreal trip, September 14 to 17. They come to $1,284.60:

Hotel, 3 nights: $687.45
Porter flights, there and back: $412.30
Client dinner: $128.90
Taxis: $55.95

All six are in one PDF this time, with the reimbursement form.

${EDITED}`;

const C = "/chat?state=";
export const LAB: LabRoute[] = [
  { href: `${C}email`, label: "Chat cards · email draft" },
  { href: `${C}email-long`, label: "Chat cards · email draft · long, Show all, cc" },
  { href: `${C}email-edit`, label: "Chat cards · email draft · editing" },
  { href: `${C}email-typing`, label: "Chat cards · email draft · editing, keyboard up" },
  { href: `${C}email-sent-undo`, label: "Chat cards · email · Sent, Undo window open" },
  { href: `${C}email-undone`, label: "Chat cards · email · Sent, then Undo: the draft back" },
  { href: `${C}email-sent`, label: "Chat cards · email · Sent (window closed), Sylo goes on" },
  { href: `${C}email-declined`, label: "Chat cards · email · Not now" },
  { href: "/chat?autoplay=email", label: "Chat cards · email · autoplay (edit, save, send, Undo, send, goes on)" },
  { href: "/chat?autoplay=email-arrive", label: "Chat cards · email · arrives live (its head in view)" },
  { href: "/chat?autoplay=email-edit", label: "Chat cards · email · arrives, then Edit" },
  { href: `${C}code`, label: "Chat cards · code" },
  { href: `${C}code-ran`, label: "Chat cards · code · ran in your pod" },
  { href: `${C}code-failed`, label: "Chat cards · code · didn’t finish" },
  { href: `${C}code-long`, label: "Chat cards · code · 49 lines, Show all" },
  { href: "/chat?autoplay=code", label: "Chat cards · code · autoplay (the errand)" },
  { href: "/chat?autoplay=code-copy", label: "Chat cards · code · autoplay Copy (Copied, the pasteboard)" },
  { href: "/chat?autoplay=code-failed", label: "Chat cards · code · didn’t finish, arrives live" },
  { href: `${C}diff`, label: "Chat cards · fix (diff)" },
  { href: `${C}diff-all`, label: "Chat cards · fix · all changes" },
  { href: `${C}diff-failing`, label: "Chat cards · fix · 46 of 48 tests pass" },
  { href: `${C}diff-applied-undo`, label: "Chat cards · fix · Applied, Undo window open" },
  { href: `${C}diff-applied`, label: "Chat cards · fix · Applied (window closed), Sylo goes on" },
  { href: `${C}diff-declined`, label: "Chat cards · fix · Not now" },
  { href: "/chat?autoplay=diff", label: "Chat cards · fix · autoplay (show all, apply, goes on)" },
  { href: "/chat?autoplay=diff-failing", label: "Chat cards · fix · 46 of 48, arrives live" },
  { href: `${C}document`, label: "Chat cards · document" },
  { href: `${C}document-open`, label: "Chat cards · document · the reader" },
  { href: `${C}documents`, label: "Chat cards · three documents in one chat" },
  { href: `${C}pictures`, label: "Chat cards · pictures Sylo made (a landscape and a tall one)" },
  { href: `${C}pictures-loading`, label: "Chat cards · pictures on their way (the frames, in their proportions)" },
  { href: `${C}picture-making`, label: "Chat cards · a picture being made (the dots and the percent, then the picture in its place)" },
  { href: `${C}pictures-failed`, label: "Chat cards · a picture that didn’t load (Try again)" },
  { href: `${C}document-states`, label: "Chat cards · a document's states (whole, unfinished, no longer kept)" },
  { href: `${C}page-cards`, label: "Chat cards · two pages (a story and an explainer)" },
  { href: `${C}page-explain-open`, label: "Chat cards · the explainer page in the reader" },
  { href: `${C}page-story-open`, label: "Chat cards · the story page in the reader" },
  { href: `${C}html-card`, label: "Chat cards · web page · card" },
  { href: `${C}html-open`, label: "Chat cards · web page · open in the reader" },
  { href: `${C}report-open`, label: "Chat cards · the long report in the reader (title switcher)" },
  { href: `${C}report-loading`, label: "Chat cards · the reader while its words come" },
  { href: `${C}report-failed`, label: "Chat cards · the reader that could not open it" },
  { href: `${C}report-gone`, label: "Chat cards · the reader on a document no longer kept" },
  { href: `${C}report-from-task`, label: "Chat cards · the reader opened from a task" },
  { href: `${C}document-share`, label: "Chat cards · document · the reader’s share sheet" },
  { href: `${C}document-missing`, label: "Chat cards · document · the reader, document gone" },
  { href: `${C}invite`, label: "Chat cards · invite" },
  { href: `${C}invite-solo`, label: "Chat cards · invite · no guests" },
  { href: `${C}invite-added-undo`, label: "Chat cards · invite · Added, Undo window open" },
  { href: `${C}invite-added`, label: "Chat cards · invite · On your calendar, Sylo goes on" },
  { href: `${C}invite-declined`, label: "Chat cards · invite · Not now" },
  { href: "/chat?autoplay=invite", label: "Chat cards · invite · autoplay (add, window, goes on)" },
  { href: "/chat?autoplay=top-email", label: "Chat cards · a card’s head at any text size (top-email, -diff, -invite, -code, -document)" },
];
