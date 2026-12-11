/**
 * A call's ask, shown once in the chat (client protocol, rule 704). Your Sylo asks with a message of its own and a choice card on the call's
 * run; the chat draws the two as one ask block where the card sits (at the foot of the chat, where the person is looking), and the call's
 * card above keeps to the call and its time; the block says who is waiting. The message is still there for the push and the history: the chat just doesn't draw it twice.
 *
 *   askFoldOf(row, calls)   // { callId, block, hideText, hideCard } for a row that carries or repeats an open ask; null for any other
 *
 * - The row whose choice card is the ask's (`cardId`) draws the block in place of that card, and in place of its words when they are the
 *   question.
 * - A row of words alone that are the question is the same message again: it isn't drawn.
 * - Once the ask is answered or its time runs out, the block goes: your Sylo's question shows as its message, and the person's answer as
 *   theirs. The choice card stays folded away (`asked`, the ask cards seen), so the question and its replies aren't drawn again.
 */
import type { HeldCall } from "@sylo/protocol/client/call-held";

/** The parts of a chat row an ask folds into. */
export type AskRow = {
  readonly text: string;
  readonly requests?: readonly { readonly request: { readonly kind: string; readonly id: string }; readonly answer?: unknown }[];
  readonly artifacts?: readonly unknown[];
  readonly phoneCall?: unknown;
};

export type AskFold = {
  readonly callId: string;
  /** The row draws the ask block. */
  readonly block: boolean;
  /** The row's words are the question: not drawn. */
  readonly hideText: boolean;
  /** The ask's choice card on the row: drawn as the block, not as a card. */
  readonly hideCard: string | null;
};

/** Whether two texts say the same, white space and a closing mark aside. */
export function sameWords(a: string, b: string): boolean {
  const plain = (text: string) =>
    text
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[.?!…]+$/, "")
      .toLowerCase();
  return plain(a) !== "" && plain(a) === plain(b);
}

/** The ask cards seen, by card id: the call each asked for. */
export type AskedCards = Readonly<Record<string, string>>;

/** `asked` with the ask each of `calls` waits on now. */
export function withAsked(asked: AskedCards, calls: Iterable<HeldCall>): AskedCards {
  let next = asked;
  for (const { call } of calls) {
    const cardId = call.state === "asking" ? call.ask?.cardId : undefined;
    if (cardId !== undefined && next[cardId] === undefined) next = { ...next, [cardId]: call.callId };
  }
  return next;
}

/** How `row` folds into an ask of `calls`, open or answered (`asked`), or null when it doesn't. */
export function askFoldOf(row: AskRow, calls: Readonly<Record<string, HeldCall>>, asked: AskedCards = {}): AskFold | null {
  for (const { call } of Object.values(calls)) {
    const ask = call.state === "asking" ? call.ask : undefined;
    if (ask === undefined) continue;
    const carries = row.requests?.some((entry) => entry.request.kind === "choice" && entry.request.id === ask.cardId && entry.answer === undefined) ?? false;
    if (carries) return { callId: call.callId, block: true, hideText: sameWords(row.text, ask.question), hideCard: ask.cardId };
    const wordsAlone = (row.requests?.length ?? 0) === 0 && (row.artifacts?.length ?? 0) === 0 && row.phoneCall === undefined;
    if (wordsAlone && sameWords(row.text, ask.question)) return { callId: call.callId, block: false, hideText: true, hideCard: null };
  }
  // an ask that is over: its card isn't drawn again, the question shows as your Sylo's message
  const over = row.requests?.find((entry) => entry.request.kind === "choice" && asked[entry.request.id] !== undefined);
  return over === undefined ? null : { callId: asked[over.request.id] as string, block: false, hideText: false, hideCard: over.request.id };
}

/** The fold as one string, for a store selector that must give the same value while nothing changed. */
export function askFoldKey(row: AskRow, calls: Readonly<Record<string, HeldCall>>, asked: AskedCards = {}): string {
  const fold = askFoldOf(row, calls, asked);
  return fold === null ? "" : JSON.stringify(fold);
}

export function foldOfKey(key: string): AskFold | null {
  return key === "" ? null : (JSON.parse(key) as AskFold);
}

/** The row that draws a call's ask block, by id: where a tap on the call's card scrolls to. */
export function askRowId(
  rows: readonly ({ readonly id: string; readonly kind: string } & Partial<AskRow>)[],
  calls: Readonly<Record<string, HeldCall>>,
  callId: string,
): string | null {
  for (const row of rows) {
    if (row.kind !== "assistant") continue;
    const fold = askFoldOf({ text: row.text ?? "", ...(row.requests ? { requests: row.requests } : {}) }, calls);
    if (fold?.block && fold.callId === callId) return row.id;
  }
  return null;
}
