// How far a line of an account's own is borne out by the account's own chain, as that stands now or stood after one of its heads (the chats spec, rule 21;
// crypto objects spec, rule 358). The core checks a whole line against a whole chain, and the two may be apart: a device hears of a head before the
// statement made with it or after, and a line that started over ended with the chain as it stood then. So the line is held against the chain as it was
// before each head that moved it, newest first, up to the statement that says what the chain said then.
import type { BundleChain, KnownLine, LineState, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";

type LineCore = Pick<SyloCrypto, "openChain" | "decodeObject">;
/** The account's chain, open, and the heads it was opened from. */
interface OwnChain {
  readonly chain: BundleChain;
  readonly heads: readonly Uint8Array[];
}

/** How many lines are kept with what was said of them. */
const MOST_KEPT = 16;

/** Whether a statement, as decoded, says of the account what its chain says for a line now. */
function says(said: Readonly<Record<string, unknown>>, now: LineState): boolean {
  const { rotations, floor, head, identity, set } = said;
  const isSame = (one: unknown, two: Uint8Array): boolean =>
    one instanceof Uint8Array && one.length === two.length && one.every((byte, at) => byte === two[at]);
  const isSet = Array.isArray(set) && set.length === now.set.length && now.set.every((kid, at) => isSame(set[at], kid));
  return rotations === now.rotations && floor === now.floor && isSame(head, now.head) && isSame(identity, now.identity) && isSet;
}

/** The newest statement of `statements`, a line from its statement 0, that `chain` over `heads` bears out, with those that lead there; undefined for none. */
export function borneOut(core: LineCore, { chain, heads }: OwnChain, statements: readonly Uint8Array[]): KnownLine | undefined {
  const said = statements.map((statement) => core.decodeObject("peer-line", statement));
  const [first] = said;
  if (first?.ok !== true) {
    return;
  }
  for (let then = chain; ; ) {
    const state = then.lineState();
    for (let n = statements.length - 1; n >= 0; n -= 1) {
      const each = said[n];
      const line = statements.slice(0, n + 1);
      const checked = each?.ok === true && says(each.object, state) ? then.verifyOwnLine({ held: line, statements: [], now: null }) : undefined;
      if (checked?.ok === true) {
        return { account: then.last().account, id: first.id, statement: { n: checked.n, id: checked.line }, line };
      }
    }
    // the head at `seq` is the one that last moved the line: the chain as it stood before it is looked at next
    const opened = state.seq === 0 ? undefined : core.openChain({ heads: heads.slice(0, state.seq), pinned: null });
    if (opened?.ok !== true) {
      return;
    }
    then = opened.chain;
  }
}

/**
 * `borneOut`, which keeps what it said of the last few lines until the chain has another head: a chat asks for the same ones each time it looks at its log,
 * and the core would check every signature on them again.
 */
export function keptBorneOut(core: LineCore): (own: OwnChain, statements: readonly Uint8Array[]) => KnownLine | undefined {
  const kept = new Map<string, KnownLine | undefined>();
  let at: readonly Uint8Array[] | undefined;
  return (own, statements) => {
    if (at !== own.heads || kept.size >= MOST_KEPT) {
      kept.clear();
      at = own.heads;
    }
    const line = statements.map(encodeBase64url).join(".");
    if (!kept.has(line)) {
      kept.set(line, borneOut(core, own, statements));
    }
    return kept.get(line);
  };
}
