// The Feed's model calls (the planner, the reader, the news writer, the daily choice) write the words a person reads, so in the lab loop mode each carries the
// one line the turn prompt carries about the language they read (`languageLine`). The line is a language's name; the sealed tag never reaches the prompt.
import { languageLine } from "@sylo/loop/prompt";

import type { Message } from "./model/contract.ts";
import type { ToolModel } from "./turn-host.ts";

/**
 * `model` with the language line added to the end of each call's first system message. `language` is read at each call and gives none outside the lab mode, for
 * English, for a tag that names no language and before an app has told one: then the call is `model` itself, with the messages untouched.
 */
export function modelInLanguage(model: ToolModel | undefined, language: () => string | undefined): ToolModel | undefined {
  if (model === undefined) {
    return undefined;
  }
  return (messages, options) => {
    const line = languageLine(language());
    if (line === undefined) {
      return model(messages, options);
    }
    const at = messages.findIndex((each) => each.role === "system");
    const first = messages[at];
    if (first === undefined || first.role !== "system" || typeof first.content !== "string") {
      return model(messages, options);
    }
    const told: Message[] = [...messages];
    told[at] = { ...first, content: `${first.content}\n\n${line}` };
    return model(told, options);
  };
}
