// What a home answers for each Cloudflare resource the edge's Worker has. A home binds only `HOME_BINDINGS`, so anything else is simply absent there, and
// that has to be a decision: `differences.test.ts` fails for a resource in `wrangler.jsonc` with no line here, and for a line the docs' table doesn't carry.

/**
 * - `same`: a home binds it too.
 * - `replaced`: a home does the same work some other way.
 * - `cloud-only`: nothing at a home needs it, as `why` says.
 * - `missing`: a home should do this work and can't yet, so what needs it is refused or left out.
 */
export type HomeAnswer = "same" | "replaced" | "cloud-only" | "missing";

export interface Difference {
  readonly home: HomeAnswer;
  readonly why: string;
}

export const HOME_DIFFERENCES: Readonly<Record<string, Difference>> = {
  SYLO: { home: "same", why: "The person's own object." },
  LOADER: { home: "same", why: "What an installed Hub app and the picture engine run under." },
  AI: { home: "replaced", why: "The gateway draws a picture, with the model it chooses." },
  KEYRELEASE: { home: "replaced", why: "The keeper asks for a release, with the computer's own proof." },
  IMAGES: {
    home: "replaced",
    why: "A library in a sandbox of the runtime's own, with no keys and no network, makes a picture again on the person's computer.",
  },
  NEWS_POOL: {
    home: "replaced",
    why: "A home reads the shared pool through the gateway's `news_pool` role: each read carries a time and a number, and your Sylo chooses on the person's computer.",
  },
  PHONE_CALL: { home: "replaced", why: "The relay runs a call's line and hands the record to the computer." },
  CHAT: { home: "cloud-only", why: "A chat between two people is neither's own object, so no computer holds it. A home refuses the chats' routes." },
  BOX_BACKUPS: { home: "cloud-only", why: "A home has no box, so nothing backs one up. The relay's side reads it for a move." },
  COUNTS: {
    home: "cloud-only",
    why: "The anonymous product counts go to the cloud's own Analytics Engine dataset; a self-hosted Sylo sends no count to anyone.",
  },
  HOME_LIMIT: { home: "cloud-only", why: "Limits who may open a tunnel, at the relay." },
  PLACE_LIMIT: { home: "cloud-only", why: "Limits a route only the edge has." },
  containers: { home: "cloud-only", why: "The person's own Chrome is the only browser at a home." },
  "triggers.crons": { home: "cloud-only", why: "Refreshes the shared news pool. A home's work runs from its object's own alarm." },
};
