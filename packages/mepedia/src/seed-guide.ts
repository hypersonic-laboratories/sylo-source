// The reference article every Mepedia starts with: what Sylo is, the product and the being, and how it works (autonomy, settings, personalization,
// privacy, Mepedia and the pod). It is written like the rest of the wiki (third person, a lead that says what the subject is and sums the page up,
// every sentence cited), and cited to one built-in source, the guide, so a reader sees "About Sylo" where another page shows a chat or a file. Each
// sentence is one kept note about the page's subject, so the gate holds every claim of them as it holds any other.
//
// Every claim says only what the shipped product and its architecture say (`docs/architecture`, the app's own help): when what is built changes,
// this changes with it. A page already made keeps the words it was made with: a change of words is a migration of its own (the notes replaced
// and the page written again, `apps/edge/src/mepedia-seed.ts`), and `GUIDE_REVISION` is the marker that migration moves.

import { formatAddress, slugify } from "./address.ts";
import { composeArticle } from "./article.ts";

/** The built-in source the guide's notes are cited to: a document, the same one for every note, so it reads as one source in Mepedia. */
export const GUIDE_SOURCE = { kind: "document", key: "sylo-guide", title: "About Sylo" } as const;
/** How much a guide note matters, in hundredths: a reference, not the person's own life. */
export const GUIDE_IMPORTANCE = 0.5;
/** The revision the guide is made at, kept for each person once made: a person with this revision kept gets no guide again, whatever became of it. Revision 1 had two pages (what a Sylo is, what a pod is); revision 2 has one, the pod a section of it; revision 3 is titled `Sylo`, rests on the store copy and the privacy policy, and is locked. */
export const GUIDE_REVISION = 3;

/** One sentence of a guide page: the note that holds it (`plain`), and the same words as the article writes them (`linked`, with a link). */
interface Claim {
  readonly key: string;
  readonly plain: string;
  readonly linked?: string;
}

/** A fact the person's own notes hold about the page's subject: shown below the canonical text, in the section that stays theirs. */
export interface PersonalFact {
  readonly id: number;
  readonly text: string;
}

interface Block {
  readonly heading?: string;
  readonly claims: readonly Claim[];
}

/** A guide page: the subject its notes are about, where its page lives, the notes it keeps by key, and its article from their ids. */
export interface GuidePage {
  readonly key: "sylo";
  readonly subject: { readonly name: string; readonly kind: "concept" };
  readonly address: string;
  /** The notes, by key: one per sentence, in the order the article says them. */
  readonly notes: Readonly<Record<string, string>>;
  /** The article, each sentence citing the note whose id `ids` gives for its key; undefined when an id is missing. */
  readonly article: (ids: Readonly<Record<string, number>>, personal?: readonly PersonalFact[]) => string | undefined;
}

function guidePage(key: GuidePage["key"], name: string, blocks: readonly Block[]): GuidePage {
  const claims = blocks.flatMap((block) => block.claims);
  return {
    key,
    subject: { name, kind: "concept" },
    address: formatAddress({ type: "concept", slug: slugify(name) }),
    notes: Object.fromEntries(claims.map((claim) => [claim.key, claim.plain])),
    article: (ids, personal = []) => {
      if (claims.some((claim) => ids[claim.key] === undefined)) {
        return undefined;
      }
      const prose = blocks.map((block) => {
        const text = block.claims.map((claim) => `${claim.linked ?? claim.plain}[^n${ids[claim.key]}]`).join(" ");
        return block.heading === undefined ? text : `## ${block.heading}\n\n${text}`;
      });
      if (personal.length > 0) {
        prose.push(`## ${PERSONAL_HEADING}\n\n${personal.map((fact) => `${fact.text.trim()}[^n${fact.id}]`).join(" ")}`);
      }
      return composeArticle([], prose.join("\n\n"));
    },
  };
}

/** The heading of the part of the Sylo page that is the person's own, below the canonical text. */
export const PERSONAL_HEADING = "You and Sylo";

/**
 * What Sylo is: the reference article, written like an encyclopedia's in a few plain sentences (what it is, its core features, its privacy and how it differs
 * from other AI apps), and no more. Its page is the subject `Sylo`, a concept, and a system page: imports and the article writer never rewrite it (`isLockedAddress`).
 * What a person's own notes say about Sylo is a section below it, "You and Sylo", which stays theirs. The pod is no longer a section of it.
 */
export const SYLO_GUIDE = guidePage("sylo", "Sylo", [
  {
    claims: [
      {
        key: "intro",
        plain:
          "Sylo is a privacy-focused personal AI that a person texts to keep track of things for them, as an app for iPhone, Android, Mac, Windows and the web.",
      },
      { key: "hosting", plain: "It can be self-hosted or run in the cloud." },
      {
        key: "companion",
        plain: "Each person has a Sylo of their own that they name and whose look they pick, and they talk to it in one conversation.",
      },
      { key: "main", plain: "A person's main Sylo is their primary Sylo, and it has a page of its own in their Mepedia." },
    ],
  },
  {
    heading: "Core features",
    claims: [
      { key: "chat", plain: "A person can chat with their Sylo by text, by voice message or with a photo." },
      { key: "answers", plain: "Their Sylo can answer questions using web search, the weather and the time." },
      { key: "reminders", plain: "It can set reminders and routines, such as a short note every morning." },
      { key: "tasks", plain: "A longer job can be handed over as a task that works in the background, and the person can stop it or reply to it at any time." },
      { key: "wiki", plain: "What a Sylo learns is kept in Mepedia, where each fact says where it was learned and the person can read, correct or remove it." },
    ],
  },
  {
    heading: "Privacy",
    claims: [
      { key: "stored", plain: "What a person writes, attaches or says to their Sylo is stored encrypted." },
      { key: "nottrained", plain: "Sylo shows no ads, uses no analytics or tracking tools, does not sell data and does not use chats to train models." },
    ],
  },
  {
    heading: "How it differs from other AI apps",
    claims: [
      {
        key: "d_conversation",
        plain:
          "Where many AI apps are a blank prompt, Sylo is one conversation with a Sylo of the person's own, which keeps working in the background and comes back with the result.",
      },
      {
        key: "d_memory",
        plain: "Where many AI apps keep a hidden memory, a Sylo keeps what it learns in Mepedia, in the open, for the person to correct.",
      },
      { key: "d_privacy", plain: "Where many AI apps use chats to train their models, Sylo does not." },
    ],
  },
]);

/**
 * The page that said what a Sylo is when it was titled `Sylo (Product)`, at `concept/sylo-product`: one of the pages a person's import overwrote. A
 * person who has it has it replaced by `SYLO_GUIDE`'s page, their own facts moved to its "You and Sylo" section (`GUIDE_REVISION` 3).
 */
export const LEGACY_PRODUCT_GUIDE = { name: "Sylo (Product)", kind: "concept", address: "concept/sylo-product" } as const;

/**
 * The page that said what a pod is, in revision 1: the subject `Pod`, a concept, at `concept/pod`. It is now a section of `SYLO_GUIDE`. A person who
 * has it and never changed it has it taken away when the migration rewrites the Sylo page; one who changed it keeps it, so a screen still draws it as a guide.
 */
export const LEGACY_POD_GUIDE = { name: "Pod", kind: "concept", address: "concept/pod" } as const;

/** Every address a guide page may be at: the page made now, and the ones made in earlier revisions (the product page's old title, the pod's). */
export const GUIDE_ADDRESSES: readonly string[] = [SYLO_GUIDE.address, LEGACY_PRODUCT_GUIDE.address, LEGACY_POD_GUIDE.address];

/** The guide pages made now: one. */
export const GUIDE_PAGES: readonly GuidePage[] = [SYLO_GUIDE];

/** The title the Sylo guide had in revision 1, with a small p: a page made then keeps it until the migration writes it again. */
export const LEGACY_SYLO_GUIDE_TITLE = "Sylo (product)";

/** Whether a page is a system page, which imports and the article writer never rewrite: the reference article about Sylo. */
export function isLockedAddress(address: string): boolean {
  return address === SYLO_GUIDE.address;
}
