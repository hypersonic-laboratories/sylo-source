/**
 * Where an item's full record lives: the thing it is about, one tap from the item (DECISIONS item 4: task, Remote session, chat turn, app). The item's
 * own source says which (client protocol, rule 1032), so nothing is guessed from its words:
 *
 *   targetOf(item)   // { kind: "href", href, label } | { kind: "message", seq, label } | undefined
 *
 * A task opens its detail, a Remote session its page, a routine its sheet, a turn of the conversation the message it answers, and a hub app its own page in the
 * Hub (`/hub/page?id=`, the catalogue entry's id, which `pages` says for an app); an app the catalogue does not know opens the Hub. Work with
 * no place of its own (an import, a call, a side chat's turn) has none: its record is what the item itself says.
 */

import { t } from "@lingui/core/macro";
import type { JournalItemWire } from "@sylo/protocol/client/journal-items";
import type { Href } from "expo-router";
import { taskHref } from "../../../background/task";

export type RecordTarget =
  | { readonly kind: "href"; readonly href: Href; readonly label: string }
  | { readonly kind: "message"; readonly seq: number; readonly label: string };

/** The Hub page of a hub app (`a-expenses`): the id of its catalogue entry, or undefined when the catalogue does not know it. */
export type AppPages = (app: string) => string | undefined;

export function targetOf(item: Pick<JournalItemWire, "source">, pages?: AppPages): RecordTarget | undefined {
  const source = item.source;
  const app = source?.app ?? "chat";
  switch (app) {
    case "chat":
      return source?.seq !== undefined && source.thread === undefined ? { kind: "message", seq: source.seq, label: t`Open this in the chat` } : undefined;
    case "tasks":
      return source?.run === undefined ? undefined : { kind: "href", href: taskHref(source.run), label: t`Open the task` };
    case "remote": {
      const key = source?.run ?? source?.session;
      return key === undefined ? undefined : { kind: "href", href: `/code/${encodeURIComponent(key)}` as Href, label: t`Open the Code session` };
    }
    case "routine":
      return source?.routine === undefined
        ? undefined
        : { kind: "href", href: `/routine/${encodeURIComponent(source.routine)}` as Href, label: t`Open the routine` };
    case "import":
    case "call":
    case "memory":
      return undefined;
    default: {
      const id = pages?.(app);
      return id === undefined
        ? { kind: "href", href: "/hub" as Href, label: t`Open the Hub` }
        : { kind: "href", href: `/hub/page?id=${encodeURIComponent(id)}` as Href, label: t`Open the app` };
    }
  }
}
