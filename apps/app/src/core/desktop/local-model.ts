// The model apps' commands on iOS and Android: none. No command is ever sent from a phone; the web build takes local-model.web.ts instead, which Metro
// picks for an import of "./local-model" without an extension.
import { type LocalModelBridge, type LocalModelInvoke, localModelOver } from "./local-model-commands.ts";

/**
 * `desktop` is whether the page is the desktop app's window, which no phone is; `standIn` is a host to try the page against, in development: only the sample-data
 * build passes one (model-sample.ts, `sampleLocalInvoke`), so that its sheet can be looked at on a phone. A phone build that is not the sample has none.
 */
export function windowLocalModel(_desktop: boolean, standIn?: LocalModelInvoke): LocalModelBridge {
  return localModelOver(standIn);
}
