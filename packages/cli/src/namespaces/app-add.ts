// `sylo app add --app` (commands spec, rules 272 and 273): the person asked for an app of the Composio catalogue that isn't connected, so the reply ends with its
// Connect card. Nothing is connected here: only the person's tap on the card connects, and only the app's own sign-in page gives access.
import { type Call, CommandError, defineCommand } from "../command.ts";
import type { CatalogueApp, SyloContext } from "../context.ts";

const NAMESPACE = "app";
const MAX_LISTED = 5;

/** The app the person's words name: the one whose id or name is exactly them, else the only one found, else none (several are asked about). */
function chosen(words: string, found: readonly CatalogueApp[]): CatalogueApp | undefined {
  const wanted = words.trim().toLowerCase();
  const exact = found.find((app) => app.id === wanted.replaceAll(/[\s_]+/g, "-") || app.name.toLowerCase() === wanted);
  return exact ?? (found.length === 1 ? found[0] : undefined);
}

export const appAddApp = defineCommand(
  {
    namespace: NAMESPACE,
    action: "add",
    summary: "Offer the person a Connect button for an app they asked for that sylo app search doesn't list.",
    description:
      "By the app's name, such as Ramp. Nothing is connected until the person taps the button that follows your words by itself; don't write a block, give a link or say where to tap.",
    gate: "write",
    hidden: true,
    flags: [{ name: "app", type: "string", description: "The app's name, such as Ramp or Linear.", required: true, maxLength: 80 }],
    output: { maxChars: 700 },
    examples: [{ command: "sylo app add --app Ramp", description: "Offer the Connect button of Ramp." }],
  },
  async (flags, call: Call<SyloContext>) => addByApp(flags.app, call),
);

/** The reply of `add --app` (also the `--app` half of the one `add` where a mode carries both capabilities). */
export async function addByApp(words: string, call: Call<SyloContext>): Promise<string> {
  {
    const { catalogued } = call.ctx.connectors;
    if (catalogued === undefined) {
      throw new CommandError({ code: "not_allowed", message: "The catalogue of apps isn't available here.", hint: "Tell the person plainly." });
    }
    const found = catalogued(words);
    const app = chosen(words, found);
    if (app === undefined) {
      if (found.length === 0) {
        throw new CommandError({ code: "not_found", message: "No app of that name is offered.", hint: "Say so plainly; the person may name it another way." });
      }
      return `Several apps fit: ${found
        .slice(0, MAX_LISTED)
        .map((each) => each.name)
        .join(", ")}. Ask which one they mean.`;
    }
    if (!app.connectable) {
      return `${app.name} can't be connected yet: it needs an account key or an app of ours that isn't there. Say so plainly once.`;
    }
    const connected = (await call.ctx.connectors.connected?.(NAMESPACE, call.signal)) ?? [];
    if (connected.some((each) => each.provider === app.id)) {
      return `${app.name} is already connected. sylo app search lists what it can do.`;
    }
    call.manuals?.owe(app.id);
    return `A Connect ${app.name} button follows your words by itself, and the person connects with one tap. Don't write a block, give a link or say where to tap.`;
  }
}

/** The line `sylo app search` ends with where the host's catalogue holds an app the words name that this deployment connects: `add` is hidden, so this is how the model learns of it. */
export function addHint(call: Call<SyloContext>, query: string | undefined): string | undefined {
  const found = query === undefined ? [] : (call.ctx.connectors.catalogued?.(query) ?? []).filter((app) => app.connectable);
  return found.length === 0
    ? undefined
    : `Not connected, but on offer: ${found
        .slice(0, MAX_LISTED)
        .map((app) => app.name)
        .join(", ")}. For one the person asked for, sylo app add --app "<name>" gives them its Connect button.`;
}
