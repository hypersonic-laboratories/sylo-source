// What code keeps out of a reply's words, a run's id or a session's, and what it reads of an ask for a draft alone (`asksDraftOnly`).

/** A run's id (`r` and 16 hex) or a session's UUID, with the space that follows it: neither is ever for the person (board ids such as `a3` and `c1` are real words too, so they stay). */
const RUN_OR_SESSION_ID = /\b(?:r[0-9a-f]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b[ \t]?/giu;

/** `text` without a run id or a session UUID. */
export function withoutRunIds(text: string): string {
  return text.replace(RUN_OR_SESSION_ID, "");
}

/**
 * Lab's model words as they stream, with no run id or UUID: whatever is pushed in whatever pieces, the pieces it returns join to `withoutRunIds` of the whole. It holds back
 * only the word still being written (from the last space on), so an id split across two pieces is never let out in part.
 */
export class IdStream {
  #held = "";

  /** The model's next words; what of them is now final. */
  push(delta: string): string {
    this.#held += delta;
    const at = Math.max(this.#held.lastIndexOf(" "), this.#held.lastIndexOf("\n"), this.#held.lastIndexOf("\t"));
    if (at < 0) {
      return "";
    }
    const ready = this.#held.slice(0, at + 1);
    this.#held = this.#held.slice(at + 1);
    return withoutRunIds(ready);
  }

  /** The reply is over: the rest of the words. */
  flush(): string {
    const rest = withoutRunIds(this.#held);
    this.#held = "";
    return rest;
  }
}

/**
 * The person's own words that ask for a draft and nothing with it: "just give me the text", "only the message", "wording only". Words only, and narrow: a draft asked
 * for without them is left to the prompt's rule.
 */
// biome-ignore lint/security/noSecrets: a pattern of words for a draft, not a secret
const DRAFT_KIND = "text|message|draft|wording|email|reply|caption";
const CLAUSE_END = String.raw`(?=\s*(?:$|[,.!?;]))`;
/** "just give me the text", "just the caption", "only the message", "wording only": the kind ends its clause, so "just show me the email from Dana" and "is this email only" are none. */
const DRAFT_ONLY = new RegExp(
  String.raw`\bjust\s+(?:(?:give|show|write)\s+(?:me\s+)?)?the\s+(?:${DRAFT_KIND})${CLAUSE_END}|\bonly\s+the\s+(?:${DRAFT_KIND})${CLAUSE_END}|(?<!\b(?:this|that|is|are|by)\s)\b(?:${DRAFT_KIND})\s+only(?=\s*(?:$|[.!]))`,
  "iu",
);

/** Whether `said` asks for a draft alone (`DRAFT_ONLY`). */
export function asksDraftOnly(said: string): boolean {
  return DRAFT_ONLY.test(said.replaceAll("’", "'"));
}
