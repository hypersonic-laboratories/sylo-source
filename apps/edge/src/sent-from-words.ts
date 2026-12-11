import type { VaultSender } from "./vault-requests.ts";

/**
 * Where the person's message came from, in the few words its text opens with for the model (`[from: ...]`, the client protocol's rule 824). Every
 * word is the object's own: the kind of connection the edge authenticated, the browser and system it read of that connection's `User-Agent` (names
 * from a fixed list), and for a desktop app the name of the computer it runs on, a Mac or a Windows PC (`computer`, already cut to a short name with
 * no bracket). Nothing here is the message's words or a string a client wrote, so none of it can pass for the person's own.
 *
 * Always "Sylo" and "their": it is the person's own app on the person's own device, so it reads as their metadata and never as a page, an email or
 * anything from outside. (A bare "web" made the model take the person's own message for a page's and refuse it, ask-diag-2.)
 */
export function senderWords(from: VaultSender, computer?: string): string | undefined {
  const { agent } = from;
  switch (from.kind) {
    case "phone":
      return agent?.system === undefined ? "Sylo app on their phone" : `Sylo app on their phone (${agent.system})`;
    case "computer": {
      if (computer !== undefined && computer !== "") {
        return `Sylo desktop app on ${computer}`;
      }
      const system = agent?.system;
      return system === undefined ? "Sylo desktop app" : `Sylo desktop app on ${system === "macOS" ? "a Mac" : system}`;
    }
    case "browser":
    case "web":
      return `Sylo web app in ${agent?.browser ?? "a browser"}${agent?.system === undefined ? "" : ` on ${agent.system}`}`;
    default:
      // a connection the edge named no kind for (one through the home channel, say) is told nothing it did not authenticate
      return undefined;
  }
}
