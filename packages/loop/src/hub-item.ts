// What a turn is told about a Hub item the person's message is about, and who writes it. A message sent over a Hub page's Audit or Edit carries only the person's
// plain words and the line a reference chip puts over any message ("About this hub item: Remote (app: remote)", the client protocol, rule 261). That line names an item by
// its name, as the person reads it, and after it by the kind and id the Hub writes (which every screen leaves out): the id is read, the item is looked up by it in the
// Hub's own catalogue (`TurnsHost.hubItem`), and what the item is, whether a copy of it can be made, and what to do when the person asks to audit it or to have a copy are written here, from this table, at the time the turn reads the message. No
// text a message carries, a paste, a model's draft or another client's, is ever read as the app's word or kept from the person: a quote that is no Hub reference
// for an item the catalogue holds is quoted content like any other (`personWords`).

import { isEditableHubItem, NOT_EDITABLE_LINE } from "@sylo/protocol/client/hub-item";
import { plainTitle } from "@sylo/protocol/client/plain-title";

import { quotedPlain } from "./prompt.ts";

/** An entry of the Hub's catalogue as the host finds it by id (`TurnsHost.hubItem`): the only source of what a turn is told about an item. */
export interface HubCatalogueEntry {
  readonly id: string;
  readonly kind: "skill" | "soul" | "app";
  readonly title: string;
  /** Present on an app that runs from a bundle the Hub holds. */
  readonly runtime?: "isolate" | undefined;
}

/** What a turn is told of an item. */
export interface HubItemFacts {
  readonly id: string;
  readonly kind: "skill" | "soul" | "app";
  readonly title: string;
  /** Whether a copy of it can be made the person's own: the protocol's one answer (`isEditableHubItem`), not a reading of anything the message says. */
  readonly editable: boolean;
}

/** The facts of a catalogue entry, with the answer to whether it can be copied given by the protocol. */
export function hubItemFacts(entry: HubCatalogueEntry): HubItemFacts {
  return { id: entry.id, kind: entry.kind, title: entry.title, editable: isEditableHubItem({ kind: entry.kind, runtime: entry.runtime }) };
}

/** How many Hub items one turn is told about: the people look at one at a time. */
export const HUB_ITEMS_MAX = 2;
const TITLE_POINTS = 80;

/** The line a reference chip puts over a message about a Hub item: "About this hub item: <title> (<kind>: <id>)", all on one line, the id as the Hub writes ids. */
const HUB_REFERENCE = /^About this hub item: .+ \((?:skill|soul|app): ([a-z0-9][a-z0-9-]{0,63})\)$/u;

/**
 * The Hub id a quote names, when the quote is exactly a Hub item's reference line; undefined for anything else, a quote of several lines included. This is
 * only a name to look up: the kind and the title in the line are not read, so they cannot tell the turn anything.
 */
export function hubItemIdOf(quote: string | undefined): string | undefined {
  const match = quote === undefined ? null : HUB_REFERENCE.exec(quote);
  return match?.[1];
}

/** The Hub ids the quotes of these messages name, the latest first, each once, at most `HUB_ITEMS_MAX`. */
export function hubItemIds(quotes: readonly (string | undefined)[]): readonly string[] {
  const ids: string[] = [];
  for (const quote of [...quotes].reverse()) {
    const id = hubItemIdOf(quote);
    if (id !== undefined && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids.slice(0, HUB_ITEMS_MAX);
}

const KIND_WORDS = { skill: "skill", soul: "soul", app: "app" } as const;

/** The command that asks how deep an audit goes, written out whole: the choices are fixed, and a call with its flags right the first time is not skipped or mistyped. */
const DEPTH_COMMAND = 'sylo chat ask --question "How detailed should the audit be?" --option "Quick look" --option "Standard" --option "Deep dive"';

/**
 * How an audit goes. The depth is the first thing done, before anything is read, and the answer to it is the only thing the audit waits for: asked as the
 * first step of the turn it cannot be skipped by a reading that has already started, and it is asked every time the person asks for an audit, however plainly.
 */
const AUDIT_LINE =
  "If they ask you to audit it, your first step, before you read anything, is to call the sylo tool with this command, as a tool call and not as words in your reply: " +
  `${DEPTH_COMMAND}. Then end your reply; ask it even when their message sounds sure, even when you audited this item earlier in this chat (each tap on Audit is a new audit; don't tell them you already gave the full read), and do not tell them a card is up before the command has run. ` +
  "Their pick comes as their next message. Only then read it with sylo skill inspect and tell them, at that depth, what it can do and anything that concerns you. An audit changes nothing.";

/**
 * What the turn is told after the person's message about `item`. It is the loop's own text: `item` is the catalogue's, the line holds nothing the message
 * wrote, and every instruction is conditional on what the person asks, so a message that only asks a question about the item is answered as one.
 */
export function hubItemLine(item: HubItemFacts): string {
  const title = quotedPlain(plainTitle(item.title), TITLE_POINTS);
  const copyTitle = plainTitle(`${title} (my copy)`);
  const copy = item.editable
    ? "If they ask for their own copy of it, or to change it, or after an audit when you suggest a fix, the only thing you can offer is a changed copy of their own. " +
      `First run sylo doc list and look for documents of theirs titled like "${copyTitle}", with or without a number after "copy". If there are any, make no other: say so, and offer to open the newest and to start a fresh one named with the next number ("${plainTitle(`${title} (my copy 2)`)}" after "(my copy)", "${plainTitle(`${title} (my copy 3)`)}" after "(my copy 2)"), and wait for their answer. ` +
      `Otherwise write it as a document only they can see with sylo doc write, never as notes, with a plain title and no dash in it, such as "${copyTitle}"; ` +
      `if the document says whose it is or what it is a copy of, it says it by the item's name ("${title}"), never by its id, its kind or its version; ` +
      "then ask what they want different, and make each change they ask for by revising that document with sylo doc write --doc. Nothing goes to the Hub. " +
      "Say a copy is made only after sylo doc write has returned without an error (its answer holds the document's id), and say only what you did: if the write failed, say so and that nothing was made; if you have not written it yet, say you are about to, not that it is done."
    : `It cannot be copied or changed: ${NOT_EDITABLE_LINE} If they ask to edit or copy it, say so in a line and make nothing: no document, no notes. After an audit, suggest no fix of it.`;
  return [
    `The message is about the Hub ${KIND_WORDS[item.kind]} "${title}" (id ${item.id}), as the Hub lists it; call it by its name, never by its id or kind. What you say about it, or copy of it, comes from reading it with sylo skill inspect --name ${item.id} (for an audit, after they have chosen the depth).`,
    AUDIT_LINE,
    copy,
  ].join(" ");
}
