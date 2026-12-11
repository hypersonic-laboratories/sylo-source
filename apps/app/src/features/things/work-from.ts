/**
 * Where a task came from, said on its row: "from Code", "from a routine", "from Expenses". The conversation says nothing, since a task asked for in the
 * chat needs no line. A hub app is said by its name (`useHubAppName`), and as "an app" when its name is not known.
 */
import { t } from "@lingui/core/macro";
import { sourceOrLegacy } from "@sylo/protocol/client/work-source";

import type { Thing } from "./types";

/** The words for where `thing` came from, or none for the chat, an old record, a first step and a reminder. The protocol keeps the rule (`workSourceLabel`); the words are the app's. */
export function fromWords(thing: Pick<Thing, "source">, hubAppName?: string): string | undefined {
  switch (sourceOrLegacy(thing.source).app) {
    case "chat":
      return undefined;
    case "remote":
      return t`from Code`;
    case "routine":
      return t`from a routine`;
    case "tasks":
      return t`from a task`;
    case "import":
      return t`from an import`;
    case "call":
      return t`from a call`;
    case "memory":
      return t`from tidying memory`;
    default: {
      const name = hubAppName?.trim();
      return name === undefined || name === "" ? t`from an app` : t`from ${name}`;
    }
  }
}
