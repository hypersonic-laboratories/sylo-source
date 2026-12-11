// What a run reads of the windows lab's `sylo mac` showed (the lab capability `mac-state`, the commands spec, rule 258): the Mac numbers an app's elements again at
// each look, so a window older than the latest of the same app holds numbers that no longer hold, and costs up to 20,000 characters. Each such window is cut to one
// line that says so (`earlierWindow`); the latest of each app is read whole. A window is known only by the form its command set on the result
// (`SyloToolDetails.window`), never by the result's text, which can hold anything a page, a mail or a note says; the run reads this only where its command line is
// lab's (`mac-state`). A window is cut once a later one of its app is in view, and the cut only moves forward.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { earlierWindow, type WindowForm } from "@sylo/cli/mac-window";
import { isCut, standIn } from "./browser-context.ts";

/** The window a result's form says it shows (`SyloToolDetails.window`), when it says one. */
function windowOf(message: AgentMessage): WindowForm | undefined {
  const details: unknown = message.role === "toolResult" ? message.details : undefined;
  const window: unknown = typeof details === "object" && details !== null ? Reflect.get(details, "window") : undefined;
  if (typeof window !== "object" || window === null) {
    return undefined;
  }
  const app: unknown = Reflect.get(window, "app");
  const head: unknown = Reflect.get(window, "head");
  return typeof app === "string" && typeof head === "string" ? { app, head } : undefined;
}

/** `messages` with every window of a Mac app but the latest cut to what came before it and the line that says its numbers no longer hold. */
export function latestWindowsOnly<M extends AgentMessage>(messages: readonly M[]): M[] {
  const later = new Set<string>();
  const read = [...messages];
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    const window = message === undefined || isCut(message) ? undefined : windowOf(message);
    if (message === undefined || window === undefined) {
      continue;
    }
    if (later.has(window.app)) {
      read[at] = standIn(message, `${window.head}${earlierWindow(window.app)}`);
    } else {
      later.add(window.app);
    }
  }
  return read;
}
