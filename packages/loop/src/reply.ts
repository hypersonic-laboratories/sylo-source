// How a reply reaches the person: a model response's words become a message only when the response is an answer, one that calls no command and that no
// check sends back. The words of any other response are progress: one `step` shown while its commands run, never stored (the client protocol, rules 57
// to 60). They are held until that is known, up to `PROGRESS_HOLD_CHARS`; a response whose words outgrow the hold is content, and streams and commits as
// it always did. A blank line, a heading or a list never starts another message: what the model wrote whole arrives whole, so a file it was asked to
// quote stays one message (only a message longer than a frame continues as the next one). Each message
// streams as `delta` frames and is committed whole once it ends (docs/specs/client-protocol/v1.md, rules 20 to 23), a UI block in it repaired
// first (rule 271). Reasoning, tool calls and commands typed as text never reach the person.
import { type DeltaFrame, MAX_TEXT } from "@sylo/protocol/client/frames";
import { plainDashes } from "@sylo/protocol/client/plain-dashes";
import {
  connectCardBlock,
  connectCardsIn,
  findUiBlocks,
  holdsCodeRoot,
  normalizeUiText,
  relabelUiFences,
  scanUiBlocks,
  UI_LIMITS,
  UiFenceTracker,
  uiComponents,
  uiWithoutPins,
} from "@sylo/protocol/client/ui";
import { EchoHold, withoutInstructionEcho } from "./non-reply.ts";
import {
  CODE_SPAN,
  holdSources,
  MARKDOWN_LINK,
  type PageSeen,
  readSources,
  sourceBlockAt,
  sourcesTrailer,
  withoutSourceBlock,
  writtenAddresses,
} from "./reply-sources.ts";
import { restatedAt } from "./restated.ts";
import type { SyloMessage } from "./store.ts";
import { type CommandBook, commandBook, filterTyped, type Known, NOTHING_KNOWN, TypedFilter } from "./typed-command.ts";

/** How a delta of a reply is sent (never on the wire): `gated` marks one of a reply that may yet be taken back (`ReplyWriter.takeBack`), so only a connection that can take it back is sent it. */
export interface SendHow {
  readonly gated?: true;
}

/** How a message the writer commits ends. */
export interface CommitHow {
  /**
   * This message goes on with the words of the one before it, which ended only because a frame was full: the white space that stood between them, which neither
   * keeps (empty when the cut fell inside a word), however many chunks it came in. A target that gathers the messages into one text joins the two with it.
   */
  readonly runsOn?: string;
}

export interface ReplyTarget {
  /** Sends a delta to every open connection, at once. */
  send(frame: DeltaFrame, how?: SendHow): void;
  /**
   * The target can take back what it sent of a reply before the reply is committed (a `delta` that replaces, capability `delta_replace`): the writer then streams a reply
   * its host gates on a check (`ReplyWriterOptions.gated`) and holds its commit until the check has ruled. A target without it is never sent a gated reply's deltas.
   */
  takesBack?: true;
  /**
   * Commits a finished message and sends its `message` frame; resolves once both are done. The writer calls it for one message at a time, in the
   * order they were written, and does not wait for it while the model streams the next one, so it may take as long as it needs.
   */
  commit(message: SyloMessage, how?: CommitHow): Promise<void>;
  /** A fresh id for the next message, unique within the transcript. */
  newMessageId(): string;
  /**
   * Shows `text`, a response's words that are not an answer, as one line of what the turn is doing while its commands run: live, never stored, never
   * replayed. Returns what ends the line, called when the commands are done. A target without it has no such line: every response is written as a
   * message, as a task's is.
   */
  progress?(text: string): (() => void) | undefined;
  /**
   * Asked as a reply held whole (one whose words never outgrew `PROGRESS_HOLD_CHARS`) ends as the answer, with its words: true when they are out of date and are
   * not written at all, nothing sent and nothing committed, such as a turn's word on a task's progress after the task's own reply landed (`stale-status.ts`).
   * Only a target with `progress` holds a reply whole; one without it is never asked.
   */
  stale?(text: string): boolean;
  /**
   * Lab's one reply boundary (`ReplyWriterOptions.plainLinks`): asked when the first message of a reply is left with no words (an internal link, a control token or marks
   * only), for the line to commit in its place so the person is not left with nothing. Undefined for a turn that is no answer to them (a follow-up, a reaction, a greeting, a
   * turn whose first line was said): that reply is no message.
   */
  emptied?(afterCut?: boolean): string | undefined;
}

/** The most a response's words are held for before it is known whether they are progress or the answer, in UTF-16 units: past it they are content, and stream. */
export const PROGRESS_HOLD_CHARS = 400;
/**
 * The same hold for a gated reply (lab: it streams as written and only its commit waits for the claim check). A shorter hold is a faster first word (the 400 above is about 3.5 s of a
 * slow model's output); the narration a model writes before a command is a line, and one that outgrows this is content just as one that outgrows the hold above.
 */
export const GATED_HOLD_CHARS = 150;
/** The longest a progress line is, in UTF-16 units (a step's label). */
export const PROGRESS_LABEL_MAX = 120;

/**
 * `text` as one progress line: its first stretch of plain words on one line, cut at a word boundary within `PROGRESS_LABEL_MAX`. None when it holds no words.
 * A block or a code fence in it ends the line before it; nothing here reads what the words say.
 */
export function progressLabel(text: string): string | undefined {
  const fence = text.indexOf("```");
  const plain = plainDashes(fence === -1 ? text : text.slice(0, fence))
    .replace(/\s+/gu, " ")
    .trim();
  if (plain === "") {
    return undefined;
  }
  if (plain.length <= PROGRESS_LABEL_MAX) {
    return plain.toWellFormed();
  }
  const room = PROGRESS_LABEL_MAX - 1;
  const space = plain.lastIndexOf(" ", room);
  const cut = (space > 0 ? plain.slice(0, space) : plain.slice(0, room)).replace(HIGH_SURROGATE, "").replace(/[\s.,;:!?-]+$/u, "");
  return `${cut}\u2026`.toWellFormed();
}

/**
 * What became of a block a model wrote, as the host logs it: enums and counts only, never a word of a block (the client protocol, rule 276).
 * `repaired` is a block committed rewritten, `text` one committed as plain text, `relabelled` one written under another fence name and committed under
 * `sylo-ui`, `code` a reply with a block's lines left in a fence no block opens under, `list_owed` a travel task that ended with no list on screen.
 */
export interface UiBlockReport {
  readonly outcome: "repaired" | "text" | "relabelled" | "code" | "list_owed";
  /** The component the block was written for, when it is one of the catalogue's. */
  readonly component?: string;
  /** The flights or stays the block was written with, and how many it was committed with. */
  readonly written?: number;
  readonly kept?: number;
}

export interface ReplyWriterOptions {
  /** Told of each message whose block was committed changed or as text, so a block that is dropped or repaired is never silent. */
  readonly onBlock?: (report: UiBlockReport) => void;
  /**
   * Asked as each model reply starts: true where a reply with no words of its own (empty, or only links that are read away) is no message: its start is held back
   * until it is known to hold some. Which words it holds is never read.
   */
  readonly dropsNonReplies?: () => boolean;
  /**
   * Asked as each model reply starts: true for a reply that is held whole until it ends, so that one cut off part way writes nothing. A quiet
   * run's: nobody watches it write.
   */
  readonly holdsReplies?: () => boolean;
  /**
   * Asked as each model reply starts: the words the person has already been told for the messages this reply answers (the first line an intake call committed).
   * A reply that begins by saying one of them again, whole, is cut from its start and the rest passes: the same words are never shown twice in one reply. Its
   * start is held back while it may yet turn out to be one, as a possible non-reply is.
   */
  readonly said?: () => readonly string[];
  /**
   * Asked as each message streams and as it is committed: whether code is the one to confirm standing behaviour this turn (a receipt told, or a standing cue in the message); an
   * acknowledgement or a promise of it in the reply is cut (`withoutInstructionEcho`). A message's words wait while the cut may yet leave it with nothing (`EchoHold`), so
   * what streams is always ended by its message frame.
   */
  readonly instructed?: () => false | true | "claims";
  /** What the transcript shows (`transcriptKnown`): a command a reply names that the run ran, or that a tool result holds, is reporting or quoting, so it is shown as written. Asked as each message starts. */
  readonly known?: () => Known;
  /** What tells a command typed as text from words: the person's own command line's, which may hold more than the catalogue (their Hub apps). */
  readonly book?: CommandBook;
  /**
   * Asked as each model reply starts: true for a reply that streams as it is written but is checked before it is committed (the claim check). Its deltas are marked
   * `gated`, its messages are committed only when the response ends (`end`) and not when a later one begins, and a check that says no takes the whole reply back (`takeBack`).
   * Only a target that `takesBack` streams one; asking is a no for any other.
   */
  readonly gated?: () => boolean;
  /**
   * Asked as each model reply starts, for a gated one: true when the run may still cut an optional offer from its end (`offerEnd`). Its last paragraph, while it is short and not
   * the first, then waits for the paragraph after it or the reply's end, so the offer is cut before any of it shows.
   */
  readonly holdsOffer?: () => boolean;
  /**
   * True where a response's words beside a command are progress at any length (lab): a gated reply's words past the hold still stream, and a response that ends with a command takes
   * them back (`end`'s `calls`) and keeps them as progress, so the reply after the commands is the one message. A reply that cannot be taken back is held whole, never released by length.
   */
  readonly holdsProgress?: () => boolean;
  /**
   * Lab: true on a memory message (the turn's code settled what it asks before the model ran): the model's words beside a command are dropped, never shown as a progress line, since they
   * are written from a history that does not yet hold the outcome. Code's own step label (`how.line`) still shows.
   */
  readonly silentProgress?: () => boolean;
  /**
   * Lab's one reply boundary, asked as each model reply starts: true when a message is committed with its links and control token read by shape alone. A
   * link whose address is not http, https, mailto or tel is its visible text (an empty one is gone), and a message with no letter or digit, or only a control token, is no message.
   * Every other mode commits as it did.
   */
  readonly plainLinks?: () => boolean;
  /**
   * Lab's map blocks: given a committed message's text, the same text with the pins of its `Map` written in (client protocol, rule 1098). Run in the commit chain,
   * after the words went out and before the message is stored, so the block streams without pins and the committed message has them; where the turn's place search held places, it also draws their map (rule 1102). A failure or a text it changed nothing in commits the message as it is.
   * Absent in every other mode: nothing is placed, and a model's own coordinates are dropped all the same (`committedText`).
   */
  readonly placeBlock?: (text: string) => Promise<string>;
  /**
   * Lab's sources of a reply: the pages the work saw so far. Set, the reply boundary reads the words for sources (`readSources`: a web link is its words, a whole
   * citation parenthetical or a closing source block a model wrote goes) and adds one paragraph of only links from these pages under the last message of a reply. Absent in every other mode.
   */
  readonly pagesSeen?: () => readonly PageSeen[];
  /** Lab: the person's own words for this reply ask for a link, so the web links in the words stay links (`readSources`). Their pages still go to the sources. */
  readonly keepsLinks?: () => boolean;
}

/** The longest a reply's last paragraph is held back for an offer to be cut from it (`ReplyWriterOptions.holdsOffer`), in UTF-16 units: a longer one is content. */
export const OFFER_HOLD_CHARS = 240;
/** The step line that shows while a reply taken back is answered again (`ReplyWriter.takeBack`). */
export const TAKEN_BACK_LABEL = "Checking that";

/** The message being streamed, for the sync a connection gets when it opens mid-reply. */
export interface Streaming {
  readonly messageId: string;
  readonly text: string;
  /** Its reply may yet be taken back (`ReplyWriterOptions.gated`): a connection that cannot take it back is sent none of it, in a sync as live. */
  readonly gated?: true;
}

const HIGH_SURROGATE = /[\uD800-\uDBFF]$/;
// The start of a model's special-token markup, such as DeepSeek's `<｜DSML｜ calls>`, which a model whose tools are off may write out as text. Providers
// put zero-width characters inside it (`<\u200B｜DSML｜`), and 526 of the 538 opening tags in the 2026-11-04 live eval had them.
const MARKUP = /<[\u200B-\u200D\u2060\uFEFF]*｜/;
// A `<` at the end of a delta, with any zero-width characters after it, that the next delta may complete into markup.
const OPEN_ANGLE = /<[\u200B-\u200D\u2060\uFEFF]*$/;

/** `text` up to any special-token markup in it: what of a model's text may reach the person. */
export function withoutMarkup(text: string): string {
  const at = text.search(MARKUP);
  return at === -1 ? text : text.slice(0, at);
}
const LEADING_SPACE = /^\s+/;
const SPACE = /\s/;

/** A message being written. */
interface Writing {
  /** Given once something of it is sent. */
  messageId: string | undefined;
  /** What was sent of it. */
  text: string;
  /** Clean text not sent yet because its end may turn out to be a sentinel line; sent at the commit unless that is what it was. */
  unsent: string;
  /** Lab's sources: the clean words taken off `unsent` so far, which `readSources` reads whole each time so a citation is known by what follows it (`#sourcesHeld`). */
  consumed: string;
  /** All the model wrote of it so far; what of it is sent is `text`, which leaves out the commands typed as text and holds back what may yet be one. */
  raw: string;
  /** Reads `raw` for the commands typed in it, a line once, as it grows. */
  readonly typed: TypedFilter;
  /** Follows the fences in `raw` as it grows: where a block begins, and the fence it is inside. */
  readonly fences: UiFenceTracker;
  /** What the transcript showed when the message began. */
  readonly known: Known;
  /** Given with its first delta: whether its deltas are gated (it may yet be taken back). A message first sent as its reply ends cannot be, so it is not. */
  gated?: boolean;
  /** In a turn where code confirmed standing behaviour (`ReplyWriterOptions.instructed`), what reads the message's sentences for the instruction cut as they come. */
  echo?: EchoHold;
}

/**
 * The room a block that is just beginning is given: the most one may take (rule 267) and its fences. A block whose opening line leaves less than
 * this in the frame begins the next message, so a block is never cut across two.
 */
const BLOCK_ROOM = UI_LIMITS.blockCodePoints + 32;

/**
 * `text`, a whole model reply, without the `sylo` commands typed as text in it, and how many there were. What is left of the words keeps their
 * blank lines, less the ones a left-out command leaves behind.
 */
export function withoutTypedCommands(text: string, book?: CommandBook, known?: Known): { readonly text: string; readonly typed: number } {
  const { text: shown, commands } = filterTyped(text, true, book, known);
  return { text: commands === 0 ? text : shown.replace(/\n{3,}/g, "\n\n").trim(), typed: commands };
}

/**
 * Writes one run's replies. A message starts at its first character that isn't whitespace, so no message is empty or blank, and a message
 * longer than a frame allows continues as the next message. Deltas pass through as they come, except that a trailing high surrogate waits for
 * its pair, and trailing whitespace holding a line break waits for the words after it. A reply that would be dropped if
 * it said nothing waits too, from its start until it has said something. So does the end of a message that may be a `sylo` command typed as text,
 * until it is known not to be one: a command, alone on a line or after words, is never sent.
 */
export class ReplyWriter {
  readonly #target: ReplyTarget;
  /** The command catalogue, which tells a command typed as text from words about sylo. */
  readonly #book: CommandBook;
  #current: Writing | undefined;
  #held = "";
  #space = "";
  /** Whether the model reply being streamed has produced any text yet. */
  #streamed: boolean = false;
  /** Whether any of it reached the person: a reply that is all commands typed as text or markup has sent nothing. */
  #sent: boolean = false;
  /** A trailing "<" that may begin markup, held until the next delta shows. */
  #angle = "";
  /** The reply being streamed reached markup: nothing more of it is shown. */
  #muted: boolean = false;
  #committed = 0;
  /** The messages of this writer handed to the commit chain or waiting for the check: the line a reply left empty stands in only for the first. */
  #queued = 0;
  /** The web addresses the model wrote in the messages of this reply so far, in order: the pages it named come first among the sources. */
  readonly #cited: string[] = [];
  /** The reply being ended is code's failure outcome: it takes no sources trailer (`end`). */
  #noSources = false;
  /** Whether the reply being streamed is committed by the one reply boundary (`ReplyWriterOptions.plainLinks`); undefined until it starts. */
  #plain: boolean | undefined;
  /** The apps whose Connect card a message of this writer holds, so a card is never shown twice in a turn. */
  readonly #cards = new Set<string>();
  /**
   * The commits of finished messages, one after the other in the order the messages were written: the chain a message's commit joins, so the
   * words of the next message go out while the earlier ones are being stored, and no message is stored before the one written before it.
   */
  #commits: Promise<void> = Promise.resolve();
  /** The first commit that failed, until `end` raises it: the commits after it are not made, so the transcript never skips a message. */
  #failure: { readonly error: unknown } | undefined;
  readonly #options: ReplyWriterOptions;
  /** Whether the reply being streamed is dropped if it says nothing; undefined until it starts. */
  #drops: boolean | undefined;
  /** Whether it is held whole until it ends; undefined until it starts. */
  #holds: boolean | undefined;
  /** The start of such a reply, held back while it may yet say nothing. */
  #weighed = "";
  /** Such a reply has said something: the rest of it passes as it comes. */
  #said: boolean = false;
  /** Whether the response being streamed is held for the decision between progress and answer; undefined until it starts, false once it is released. */
  #deciding: boolean | undefined;
  /** Its words so far while they are held. */
  #undecided = "";
  /** What ends the progress line the last response became, until it does. */
  #progressEnd: (() => void) | undefined;
  /** Whether the reply being streamed is gated (`ReplyWriterOptions.gated`); undefined until it starts. */
  #gate: boolean | undefined;
  /** Whether its last short paragraph waits for an offer to be cut from it (`ReplyWriterOptions.holdsOffer`); undefined until it starts. */
  #offerTail: boolean | undefined;
  /** The response is ending (`end`): the check has ruled, so what is first sent now cannot be taken back. */
  #settling: boolean = false;
  /** The messages of a gated reply that ended and wait for the check to rule: committed when the response ends (`end`), forgotten when it is taken back. */
  #waiting: SyloMessage[] = [];
  /** The messages that go on from one a full frame ended, with the white space at that cut (`CommitHow.runsOn`). */
  readonly #ranOn = new WeakMap<SyloMessage, string>();
  /**
   * A full frame ended the last message: the white space at its cut so far, the end of that message's words and what `#open` drops before the next one
   * begins, across chunks. Set by `#continue`, taken by the next message `#commit` makes, and dropped when the reply ends or is taken back.
   */
  #carry: string | undefined;
  /** The id a taken-back reply streamed its first message under: the corrected reply starts under it, so it lands in the same place. */
  #reuse: string | undefined;
  /** The words already told that this reply may repeat; undefined until it starts. */
  #toldNow: readonly string[] | undefined;
  /** Which of those this reply has already been cut of, so each is cut once. */
  readonly #spent = new Set<number>();

  constructor(target: ReplyTarget, options: ReplyWriterOptions = {}) {
    this.#target = target;
    this.#options = options;
    this.#book = options.book ?? commandBook();
  }

  /** Whether the reply in progress is dropped if it says nothing: asked once, as the reply starts. */
  dropsNonReply(): boolean {
    this.#drops ??= this.#options.dropsNonReplies?.() === true;
    return this.#drops;
  }

  /** Whether the reply in progress is held whole: asked once, as the reply starts. */
  holdsReply(): boolean {
    this.#holds ??= this.dropsNonReply() && this.#options.holdsReplies?.() === true;
    return this.#holds;
  }

  /** Whether the reply in progress is committed by the one reply boundary: asked once, as the reply starts. */
  plainLinks(): boolean {
    this.#plain ??= this.#options.plainLinks?.() === true;
    return this.#plain;
  }

  /** Whether the reply in progress is gated: streamed as it is written, committed only once it is checked. Asked once, as the reply starts. */
  gated(): boolean {
    this.#gate ??= this.#target.takesBack === true && this.#options.gated?.() === true;
    return this.#gate;
  }

  /** Whether the target can take back what it sent of a reply (`ReplyTarget.takesBack`). */
  takesBack(): boolean {
    return this.#target.takesBack === true;
  }

  /** Whether a gated reply has sent or kept words that no commit has settled yet. */
  get gatedPending(): boolean {
    return this.#waiting.length > 0 || this.#current?.gated === true;
  }

  /** Messages committed so far. */
  get committed(): number {
    return this.#committed;
  }

  streaming(): Streaming | undefined {
    const current = this.#current;
    return current?.messageId === undefined
      ? undefined
      : { messageId: current.messageId, text: current.text, ...(current.gated === true ? { gated: true as const } : {}) };
  }

  /**
   * Text the model streamed for the reply in progress. Markup, and whatever follows it in the reply, is never shown. It is sent at once: a
   * message that ends here is stored behind it, so a slow store never holds the words that follow. A store that failed raises here.
   */
  async append(delta: string): Promise<void> {
    this.#check();
    this.#streamed ||= delta !== "";
    if (this.#muted) {
      return;
    }
    let visible = this.#angle + delta;
    this.#angle = "";
    const open: RegExpExecArray | null = OPEN_ANGLE.exec(visible);
    if (MARKUP.test(visible)) {
      visible = withoutMarkup(visible);
      this.#muted = true;
    } else if (open !== null) {
      this.#angle = open[0];
      visible = visible.slice(0, open.index);
    }
    this.#feed(visible);
  }

  /**
   * Takes what the model wrote of the response in progress. Where the target shows progress, the words are held until the response ends and is known to be an
   * answer or not (`end`), or until they outgrow `PROGRESS_HOLD_CHARS`: then they are content and pass on as they come.
   */
  #feed(text: string): void {
    this.#deciding ??= this.#target.progress !== undefined;
    if (!this.#deciding) {
      this.#pass(text);
      return;
    }
    this.#undecided += text;
    if (!this.gated() && this.#options.holdsProgress?.() === true) {
      return;
    }
    if (this.#undecided.length > (this.gated() ? GATED_HOLD_CHARS : PROGRESS_HOLD_CHARS)) {
      this.#release();
    }
  }

  /** The held words of the response are its message: they pass on, and so does everything after them. */
  #release(): void {
    const held = this.#undecided;
    this.#undecided = "";
    this.#deciding = false;
    if (held !== "") {
      this.#pass(held);
    }
  }

  /** Whether the response's words outgrew the hold and streamed gated where words beside a command are progress at any length (`ReplyWriterOptions.holdsProgress`). */
  #streamedBesideCommands(): boolean {
    return this.#deciding === false && this.gated() && this.#options.holdsProgress?.() === true && this.#target.progress !== undefined;
  }

  /** The words already told that the reply in progress must not say again: asked once, as the reply starts. */
  #told(): readonly string[] {
    this.#toldNow ??= (this.#options.said?.() ?? []).filter((each) => each.trim() !== "");
    return this.#toldNow;
  }

  /** Shows `text`, unless the reply may yet say nothing or repeat what was told: then it waits with what came before it. */
  #pass(text: string): void {
    if (this.#said || (!this.dropsNonReply() && this.#told().length === 0)) {
      this.#show(text);
      return;
    }
    this.#weighed += text;
    const told = this.#told();
    let holding = false;
    if (told.length > 0) {
      const cut = withoutRepeat(this.#weighed, told, this.#spent, false);
      this.#weighed = cut.text;
      holding = cut.holding;
    }
    if (holding || this.#weighed.trim() === "") {
      return;
    }
    if (!this.holdsReply() && !(this.dropsNonReply() && this.plainLinks() && mayYetHaveNoWords(this.#weighed))) {
      this.#said = true;
      const held = this.#weighed;
      this.#weighed = "";
      this.#show(held);
    }
  }

  #show(delta: string): void {
    const joined = this.#held + delta;
    this.#held = HIGH_SURROGATE.test(joined) ? joined.slice(-1) : "";
    let text = this.#space + (this.#held === "" ? joined : joined.slice(0, -1)).toWellFormed();
    const trailing = trailingSpace(text);
    this.#space = trailing.includes("\n") ? trailing : "";
    text = text.slice(0, text.length - this.#space.length);
    this.#write(text);
  }

  /**
   * The model reply ended, finished or not. What was streamed is committed, so a stopped reply ends with what was already written. A reply
   * that streamed nothing but finished with text (a stream function that sends no deltas) is written whole first. What was held back of a
   * reply that may say nothing is shown only if the reply finished and said something after all.
   *
   * `answer: false` says the response is not the turn's answer (it called commands, or a check sent it back): where the target shows progress and the words
   * were held whole, `finalText`, the words the person may have of the response, become one progress line and nothing is written, committed or sent as a
   * delta. Words that outgrew the hold are content and are written as always. Returns whether the response became progress.
   */
  async end(
    finalText: string,
    finished: boolean,
    owed: readonly string[] = [],
    how: {
      readonly answer?: boolean;
      readonly cut?: string;
      readonly line?: string;
      readonly calls?: boolean;
      readonly tail?: string;
      /** Lab: the reply is code's failure outcome, and no source is named under it. */
      readonly noSources?: true;
    } = {},
  ): Promise<boolean> {
    this.#noSources = how.noSources === true;
    try {
      return await this.#end(finalText, finished, owed, how);
    } finally {
      this.#noSources = false;
    }
  }

  async #end(
    finalText: string,
    finished: boolean,
    owed: readonly string[],
    how: { readonly answer?: boolean; readonly cut?: string; readonly line?: string; readonly calls?: boolean; readonly tail?: string },
  ): Promise<boolean> {
    this.#settling = true;
    const decided = await this.#decide(finalText, finished, how.answer, how.calls === true);
    if (decided === "progress") {
      return await this.#becomeProgress(finalText, how.line, this.#options.silentProgress?.() === true);
    }
    if (decided === "stale") {
      this.#angle = "";
      this.#weighed = "";
      this.#said = false;
      this.#clearText();
      this.#clearFlags();
      await this.settled();
      return false;
    }
    const appended = decided === "appended";
    // Words that stand in place of a reply whose own words were all left out (a command typed as text, call markup) are a message of their own, never
    // joined to what was cut.
    // (A reply the repeat of a told line was cut from has left out nothing but that repeat, which must not be written again as the stand-in.)
    const leftOut = !appended && this.#streamed && !this.#sent && this.#spent.size === 0 && this.#weighed === "" && this.#angle === "" && this.#leavesNothing();
    if ((!this.#streamed || leftOut) && finished && finalText !== "") {
      if (leftOut) {
        this.#commit();
        this.#muted = false;
      }
      await this.append(finalText);
    }
    if (this.#angle !== "") {
      const angle = this.#angle;
      this.#angle = "";
      this.#pass(angle);
    }
    const told = this.#told();
    const held = finished && told.length > 0 ? withoutRepeat(this.#weighed, told, this.#spent, true).text : this.#weighed;
    this.#weighed = "";
    this.#said = false;
    if (finished && held.trim() !== "") {
      this.#show(held);
    }
    if (finished && owed.length > 0) {
      this.#owe(owed);
    }
    this.#clearText();
    // the flags stay until the last message is committed
    this.#commit(finished, how.cut, how.tail, how.calls !== true);
    // A reply that ended right after a full frame has no message that goes on from it.
    this.#carry = undefined;
    // A gated reply's messages wait for this: the check has ruled, and what it let stand is committed, in the order it was written.
    this.#releaseWaiting();
    this.#clearFlags();
    await this.settled();
    return false;
  }

  /**
   * A gated reply the check refused (`ReplyWriterOptions.gated`) is taken back: every message of it that streamed and is not committed is told so with a `delta` that replaces its
   * text with none (`replace`), and the writer forgets all of it, as if nothing of the reply had been written. The corrected reply that follows starts under the id the first message
   * streamed under, so it lands in the same bubble. Nothing is committed: `end` after it commits only what is written next (its `line`, `TAKEN_BACK_LABEL`, shows as the turn's step
   * line until that reply begins). Safe to call when nothing was sent: then nothing is told.
   */
  takeBack(): void {
    const ids = [...this.#waiting.map((message) => message.messageId), ...(this.#current?.messageId === undefined ? [] : [this.#current.messageId])];
    this.#waiting = [];
    for (const messageId of ids) {
      this.#target.send({ type: "delta", messageId, text: "", replace: true }, { gated: true });
    }
    this.#reuse = ids[0] ?? this.#reuse;
    this.#current = undefined;
    this.#carry = undefined;
    this.#undecided = "";
    this.#angle = "";
    this.#weighed = "";
    this.#said = false;
    this.#clearText();
    this.#clearFlags();
  }

  /** The gated reply's messages that waited for the check are handed to the commit chain, in the order they were written. */
  #releaseWaiting(): void {
    for (const message of this.#waiting.splice(0)) {
      this.#enqueue(message);
    }
  }

  /**
   * Where the target shows progress, what the response's end makes of the words held: `progress` (they are one progress line), `stale` (an answer the target
   * found out of date, dropped unsent), `appended` (a response that streamed nothing was written whole and released), or `plain` (released, as a target without
   * progress always does).
   */
  async #decide(finalText: string, finished: boolean, answer: boolean | undefined, calls: boolean): Promise<"progress" | "stale" | "appended" | "plain"> {
    if (this.#target.progress === undefined) {
      return "plain";
    }
    // Words that outgrew the hold and streamed gated, beside a command the response ended with: taken back, and kept as one progress line (`ReplyWriterOptions.holdsProgress`).
    if (finished && calls && this.#streamedBesideCommands()) {
      this.takeBack();
      return "progress";
    }
    let appended = false;
    if (!this.#streamed && finished && finalText !== "") {
      await this.append(finalText);
      appended = true;
    }
    if (finished && answer === false && this.#deciding !== false) {
      return "progress";
    }
    // An answer held whole whose words the target finds out of date is dropped before any of it is sent (`ReplyTarget.stale`).
    if (finished && this.#deciding === true && this.#target.stale?.(this.#undecided) === true) {
      this.#undecided = "";
      this.#deciding = false;
      return "stale";
    }
    this.#release();
    return appended ? "appended" : "plain";
  }

  /** What of the response's text is left over, forgotten as it ends. */
  #clearText(): void {
    this.#muted = false;
    this.#held = "";
    this.#space = "";
    this.#streamed = false;
    this.#sent = false;
  }

  /** What was asked of the host as the response began, forgotten as it ends. */
  #clearFlags(): void {
    this.#drops = undefined;
    this.#plain = undefined;
    this.#holds = undefined;
    this.#gate = undefined;
    this.#offerTail = undefined;
    this.#settling = false;
    this.#toldNow = undefined;
    this.#deciding = undefined;
    this.#spent.clear();
  }

  /** The progress line a response becomes: code's own step label, else its words cut short; on a memory message its words are never shown. */
  #progressText(words: string, line: string | undefined, silent: boolean): string | undefined {
    return silent ? line : (line ?? progressLabel(words));
  }

  /** The response was held whole and is not an answer: its words are one progress line, and the writer is ready for the next response. */
  async #becomeProgress(words: string, line?: string, silent = false): Promise<boolean> {
    const label = this.#target.progress === undefined ? undefined : this.#progressText(words, line, silent);
    this.#undecided = "";
    this.#angle = "";
    this.#weighed = "";
    this.#said = false;
    this.#clearText();
    this.#clearFlags();
    this.endProgress();
    if (label !== undefined) {
      this.#progressEnd = this.#target.progress?.(label);
    }
    await this.settled();
    return true;
  }

  /** Ends the progress line the last response became, if it is still shown: its commands are done, or the turn has something else to show. */
  endProgress(): void {
    const end = this.#progressEnd;
    this.#progressEnd = undefined;
    end?.();
  }

  /**
   * Whether the message being written has nothing left of its words once it is whole. A message that sent nothing while it streamed may have had its words held
   * back (a line that may be a command waits for its end) and not left out: a command the run ran, or one a tool result holds, is shown when its line is whole,
   * and that is this message and no other.
   */
  #leavesNothing(): boolean {
    const current = this.#current;
    return current === undefined || filterTyped(current.raw, true, this.#book, current.known).text.trim() === "";
  }

  /**
   * The Connect card of each app a command found not connected for what the person asked (client protocol, rule 291), as a message of its own after the
   * reply's last words, unless the reply already holds a card for it or an earlier message of this writer did: the card is written here and never left
   * to the model. Called as a reply that answers the person ends.
   */
  #owe(owed: readonly string[]): void {
    const held = this.#current === undefined ? [] : connectCardsIn(filterTyped(this.#current.raw, true, this.#book, this.#current.known).text);
    const missing = owed.filter((provider) => !this.#cards.has(provider) && !held.includes(provider));
    const block = connectCardBlock(missing);
    if (block === "") {
      return;
    }
    for (const provider of missing) {
      this.#cards.add(provider);
    }
    // the words end here, so the card is a message of its own
    this.#commit();
    this.#show(block);
  }

  /** The apps whose Connect card this writer has put in front of the person so far (by the model's own block or the loop's), in the order they came. */
  cards(): readonly string[] {
    return [...this.#cards];
  }

  /** Raises the failure of a commit made behind the words, if one failed. */
  #check(): void {
    if (this.#failure !== undefined) {
      throw this.#failure.error;
    }
  }

  /**
   * Waits for every message handed to the target to be committed: the end of a model reply, which the run saves next, and the end of a run,
   * where a reply that was cut off may have left some behind. Raises the failure of one that failed, once.
   */
  async settled(): Promise<void> {
    await this.#commits;
    const failure = this.#failure;
    this.#failure = undefined;
    if (failure !== undefined) {
      throw failure.error;
    }
  }

  #write(text: string): void {
    let rest = text;
    while (rest !== "") {
      rest = this.#current === undefined ? this.#open(rest) : this.#extend(this.#current, rest);
    }
  }

  /** Starts the next message at the first character of `text` that isn't whitespace; returns what's left to write. */
  #open(text: string): string {
    const rest = text.replace(LEADING_SPACE, "");
    if (this.#carry !== undefined) {
      this.#carry += text.slice(0, text.length - rest.length);
    }
    if (rest !== "") {
      const known = this.#options.known?.() ?? NOTHING_KNOWN;
      this.#current = {
        messageId: undefined,
        text: "",
        unsent: "",
        consumed: "",
        raw: "",
        typed: new TypedFilter(this.#book, known),
        fences: new UiFenceTracker(),
        known,
      };
    }
    return rest;
  }

  /** Streams what of `text` fits in `current`, continuing as the next message once it is full; returns the rest. */
  #extend(current: Writing, text: string): string {
    const piece = fitting(text, MAX_TEXT - current.raw.length);
    if (piece !== "") {
      this.#add(current, piece);
    }
    const rest = text.slice(piece.length);
    // a block that began in `piece` may have moved the words after it to a message of its own: that one has room
    if (rest !== "" && this.#current === current) {
      this.#continue(current);
    }
    return rest;
  }

  /**
   * Sends `text` as part of `current`, less the commands typed as text in it and the end of it that may yet be one, which waits. The words end
   * before a block that would be the message's second, or that would not fit in what is left of the frame: that block begins the next message
   * (the same cut the owed Connect card makes), so a block is whole in the message that holds it, and a message holds at most one (rule 270).
   */
  #add(current: Writing, text: string): void {
    current.raw += text;
    current.typed.feed(text);
    current.fences.feed(text);
    const at = blockCut(current);
    if (at !== undefined) {
      this.#split(current, { headEnd: at, restFrom: at });
      return;
    }
    this.#sendClean(current);
  }

  /**
   * The message is full. It ends here, unless the cut would fall inside a block (its start begins the next message instead: it was begun with
   * room for it, but its characters came to more units than its code points) or inside a code fence, which closes at a line break and opens
   * again, as written, in the next message, so each message shows its part as code.
   */
  #continue(current: Writing): void {
    const open = current.fences.open;
    if (open?.block && open.start > 0) {
      this.#split(current, { headEnd: open.start, restFrom: open.start });
      return;
    }
    if (open?.marker !== undefined) {
      const lineBreak = current.raw.lastIndexOf("\n", MAX_TEXT - open.marker.length - 1);
      if (lineBreak > open.start + open.line.length) {
        this.#split(current, { headEnd: lineBreak, restFrom: lineBreak + 1, close: `\n${open.marker}`, reopen: `${open.line}\n` });
        return;
      }
    }
    const space = current.raw.slice(current.raw.trimEnd().length);
    this.#commit();
    // What the next message drops before its first word (`#open`) is added on, so a paragraph break in a later chunk is kept.
    this.#carry = space;
  }

  /**
   * Ends `current` where `headEnd` says, and writes the rest of what it held, from `restFrom`, as the start of the next message. What was sent
   * of the part that moves is taken back by the message frame, which replaces whatever the deltas built.
   */
  #split(current: Writing, cut: { readonly headEnd: number; readonly restFrom: number; readonly close?: string; readonly reopen?: string }): void {
    const rest = `${cut.reopen ?? ""}${current.raw.slice(cut.restFrom)}`;
    current.raw = current.raw.slice(0, cut.headEnd) + (cut.close ?? "");
    this.#commit();
    this.#write(rest);
  }

  /** Sends what of `current` is clean and not yet sent. */
  #sendClean(current: Writing): void {
    const grown = current.typed.grown();
    // a message whose first words were a command that is left out starts at the words after it, not at the break the command leaves
    const added = current.messageId === undefined && current.unsent === "" ? grown.replace(LEADING_SPACE, "") : grown;
    current.unsent += added;
    if (current.unsent === "") {
      return;
    }
    // (lab's sources: what was sent is read, so the words taken off are what positions are counted in)
    const taken = this.#sources() ? current.consumed : current.text;
    const hold = this.#heldAt(current, taken, added);
    const send = hold === undefined ? current.unsent : current.unsent.slice(0, Math.max(0, hold - taken.length));
    if (send !== "") {
      // Lab's one reply boundary: the words go out with their links read, and a link not yet closed waits for its end (`LINK_OPEN_AT_END`), so no internal address is sent even as a delta.
      const waits = this.plainLinks() ? send.search(LINK_OPEN_AT_END) : -1;
      const linked = waits === -1 ? send : send.slice(0, waits);
      // Where the work's pages are named by code, an open parenthetical, the spaces before one and a closing source block a model may be writing wait for their end.
      const out = this.#sourcesHeld(current, linked);
      current.unsent = current.unsent.slice(out.length);
      this.#showMore(current, out);
    }
  }

  /** Sends what the words `out`, just taken off `current.unsent`, add to what is shown. */
  #showMore(current: Writing, out: string): void {
    if (this.#sources()) {
      // The whole of what was taken is read each time, never a part: a citation is told by the words around it, and what is shown is only ever added to.
      current.consumed += out;
      const read = this.#read(withoutInternalLinks(current.consumed));
      if (read.length > current.text.length && read.startsWith(current.text)) {
        this.#send(current, read.slice(current.text.length));
      }
      return;
    }
    const shown = this.plainLinks() ? this.#read(withoutInternalLinks(out)) : out;
    if (shown !== "") {
      this.#send(current, shown);
    }
  }

  /** Whether this reply's sources are the work's (`ReplyWriterOptions.pagesSeen`): lab's, where the words carry no citation. */
  #sources(): boolean {
    return this.plainLinks() && this.#options.pagesSeen !== undefined;
  }

  /** `text` read for sources when they are the work's: the one function the deltas and the message frame share. */
  #read(text: string): string {
    const pages = this.#options.pagesSeen;
    return this.plainLinks() && pages !== undefined ? readSources(text, pages(), this.#options.keepsLinks?.() === true) : text;
  }

  /**
   * `ending` without the closing source block a model wrote (taken out whole, before the words are read, on the reply's last message), noting the addresses it wrote so the pages it named
   * come first among the sources.
   */
  #withoutSourceBlock(ending: string, closing: boolean): string {
    if (!this.#sources()) {
      return ending;
    }
    this.#cited.push(...writtenAddresses(ending));
    // links the person asked for stay where the model wrote them, a closing list included; the one closing paragraph code adds after it is the pill
    return closing && this.#options.keepsLinks?.() !== true ? withoutSourceBlock(ending) : ending;
  }

  /** The committed message with the work's own pages named under it when it is the reply's last: the frame's alone, never a delta. */
  #withSources(body: string, closing: boolean): string {
    const pages = this.#options.pagesSeen;
    return this.#sources() && closing && !this.#noSources && body !== "" && pages !== undefined ? `${body}${sourcesTrailer(this.#cited, pages())}` : body;
  }

  /** The start of `linked` that can be sent now: what may yet be a citation or the closing source block of the reply waits. */
  #sourcesHeld(current: Writing, linked: string): string {
    if (!this.#sources()) {
      return linked;
    }
    const held = holdSources(current.consumed + linked, this.#options.pagesSeen?.() ?? []);
    let end = held === undefined ? linked.length : Math.max(0, held - current.consumed.length);
    const sofar = current.consumed + linked.slice(0, end);
    const block = sourceBlockAt(sofar, false);
    if (block !== undefined) {
      end = Math.min(end, Math.max(0, block - current.consumed.length));
    }
    return linked.slice(0, end);
  }

  /**
   * Where what of `current` is clean stops for now, in its whole text (`taken`, the words already taken off, then what is unsent), until more of it is known (`added` is what
   * just came of it); undefined when all of it may go.
   */
  #heldAt(current: Writing, taken: string, added: string): number | undefined {
    const offer = this.#offerHeldAt(taken + current.unsent);
    // a message the instruction cut may yet leave with nothing waits whole for the commit, which streams what the cut keeps (`#settled`)
    const echo = this.#echoHeld(current, taken, added) ? 0 : undefined;
    const holds = [offer, echo].filter((at): at is number => at !== undefined);
    return holds.length === 0 ? undefined : Math.min(...holds);
  }

  /**
   * Where the words of a gated reply stop for now so an optional offer can still be cut from its end (`ReplyWriterOptions.holdsOffer`): the start of its last paragraph, while that
   * paragraph is short and is not the first (an offer needs words before it). The paragraph shows when another begins, when it outgrows `OFFER_HOLD_CHARS`, or when the reply ends.
   */
  #offerHeldAt(all: string): number | undefined {
    this.#offerTail ??= this.gated() && this.#options.holdsOffer?.() === true;
    if (!this.#offerTail) {
      return undefined;
    }
    const start = all.lastIndexOf("\n\n");
    return start > 0 && all.length - start < OFFER_HOLD_CHARS ? start : undefined;
  }

  /**
   * Whether the message being written waits for the instruction cut (`ReplyWriterOptions.instructed`): in a turn where code confirmed standing behaviour, every sentence it has
   * finished is one the cut takes (`EchoHold`, which reads only what came since its last sentence end), so it may yet be cut to nothing and no delta of it may go out. Once a
   * sentence the cut keeps is written, the message streams as any other.
   */
  #echoHeld(current: Writing, taken: string, added: string): boolean {
    if (current.echo === undefined) {
      const mode = this.#options.instructed?.() ?? false;
      if (mode === false) {
        return false;
      }
      current.echo = new EchoHold(mode);
      // the first look reads all the message has so far
      return current.echo.held(taken + current.unsent);
    }
    return current.echo.held(added);
  }

  #sendThrough(current: Writing, clean: string): void {
    if (clean.length > current.text.length && clean.startsWith(current.text)) {
      current.unsent = "";
      this.#send(current, clean.slice(current.text.length));
    }
  }

  #send(current: Writing, text: string): void {
    if (current.messageId === undefined) {
      current.messageId = this.#reuse ?? this.#target.newMessageId();
      this.#reuse = undefined;
    }
    this.#sent = true;
    current.text += text;
    // The deltas are the model's words as they come: whether a dash is prose or code is known only once its fence or quote closes, so the
    // stream cannot be made plain in place. The message frame that commits the whole replaces them, and it is plain (`committedText`, and the store).
    current.gated ??= this.gated() && !this.#settling;
    this.#target.send({ type: "delta", messageId: current.messageId, text }, current.gated ? { gated: true } : undefined);
  }

  /**
   * Ends the message being written and hands it to the commit chain, without waiting for it. One whose reply was cut off (`finished` false)
   * leaves out the end that may yet have been a command.
   */
  #commit(finished = true, cut?: string, tail?: string, closing = false): void {
    const current = this.#current;
    if (current === undefined) {
      return;
    }
    // What the deltas sent is the start of it (`filterTyped` only grows), and the message frame replaces them with the whole.
    const filtered = filterTyped(current.raw, finished, this.#book, current.known);
    const whole = withoutInstructionEcho(filtered.text, this.#options.instructed?.() ?? false);
    // The reply's end the host cut (an optional offer: `end`'s `cut`) is not sent or committed, when what is kept is the start of the reply's last message and nothing was
    // written before it. Words that do not match are left as they are.
    const clean = cut !== undefined && cut.trim() !== "" && this.#waiting.length === 0 && cut.length < whole.length && whole.startsWith(cut) ? cut : whole;
    // A line code writes under the reply (`end`'s `tail`: an offer's), after the cut: the message frame carries it with the words, and a reply with no words has none.
    const ending = tail === undefined || tail.trim() === "" || clean.trim() === "" ? clean : `${clean.trimEnd()}\n\n${tail.trim()}`;
    const settled = this.#settled(current, ending, filtered.commands === 0, whole.trim() === "" && filtered.text.trim() !== "", closing);
    if (settled === undefined) {
      this.#current = undefined;
      return;
    }
    const { written, text, messageId } = settled;
    for (const provider of connectCardsIn(text)) {
      this.#cards.add(provider);
    }
    this.#current = undefined;
    const report = blockReport(written, text);
    if (report !== undefined) {
      this.#options.onBlock?.(report);
    }
    if (text === "") {
      return;
    }
    const message: SyloMessage = { from: "sylo", messageId, text };
    if (this.#carry !== undefined) {
      this.#ranOn.set(message, this.#carry);
      this.#carry = undefined;
    }
    if (this.gated() && !this.#settling) {
      // A gated reply is committed when its response ends, once the check has ruled (`end`); a message that ends before then waits for it.
      this.#queued += 1;
      this.#waiting.push(message);
      return;
    }
    this.#releaseWaiting();
    this.#queued += 1;
    this.#enqueue(message);
  }

  /**
   * What a finished message is committed as: the words sent ahead of the message frame (which replaces them), the text of the frame, and the id it has. Lab's one reply boundary
   * (`ReplyWriterOptions.plainLinks`) reads the words the same way for the deltas as for the frame, so an internal link never reaches a connection even as a delta; a reply it leaves with
   * no words, as the first message the person has of it, is code's line (`ReplyTarget.emptied`), so they are never left with nothing. A deliberate silence has no words to begin with and
   * is not that. Undefined when there is nothing to commit and nothing was sent.
   */
  #settled(
    current: Writing,
    ending: string,
    plainCommands: boolean,
    cutEmpty = false,
    closing = false,
  ): { readonly written: string; readonly text: string; readonly messageId: string } | undefined {
    const plain = this.plainLinks();
    const kept = this.#withoutSourceBlock(ending, closing);
    this.#sendThrough(current, plain ? this.#read(withoutInternalLinks(kept)) : kept);
    // The message frame replaces what the deltas built, so trailing whitespace the deltas carried can go, and a UI block is committed
    // repaired: one that reads cleanly, closed if the model never closed it, or its plain text (the client protocol, rule 271). A message
    // that was only a block with no words to show in it leaves nothing to commit.
    // the blank lines a left-out command leaves between two paragraphs are one
    const written = plainCommands ? kept : kept.replace(/\n{3,}/g, "\n\n").replace(/^(?:[ \t]*\n)+/, "");
    const text = this.#withSources(committedText(written, plain, this.#options.pagesSeen?.(), this.#options.keepsLinks?.() === true), closing);
    // A reply the instruction cut (`withoutInstructionEcho`) left with nothing is asked for its line too, with `afterCut`: only a turn that owes one says it.
    const emptied =
      plain && text === "" && (written.trim() !== "" || cutEmpty) && this.#queued === 0
        ? this.#target.emptied?.(written.trim() === "" ? true : undefined)
        : undefined;
    let messageId = current.messageId;
    if (messageId === undefined) {
      if (emptied === undefined) {
        return undefined;
      }
      messageId = this.#reuse ?? this.#target.newMessageId();
      current.messageId = messageId;
      this.#reuse = undefined;
      this.#sent = true;
    }
    return { written, text: emptied ?? text, messageId };
  }

  /** The message with its map's pins, where the mode places them; as it is when none can be placed (the pins are an addition, never a reason to lose the message). */
  async #placed(message: SyloMessage): Promise<SyloMessage> {
    const place = this.#options.placeBlock;
    // The hook decides what a message needs: a map a model wrote, or the one code draws from what the turn's search held (it returns the text as it is when it has neither).
    if (place === undefined) {
      return message;
    }
    try {
      const text = await place(message.text);
      return text === message.text ? message : { ...message, text };
    } catch {
      return message;
    }
  }

  /** Hands a message to the commit chain, behind the ones before it. */
  #enqueue(message: SyloMessage): void {
    this.#commits = this.#commits.then(async () => {
      if (this.#failure !== undefined) {
        return;
      }
      try {
        // With no hook (every mode but lab) the commit starts in the same turn as before, with no tick spent on placing.
        const runsOn = this.#ranOn.get(message);
        const placed = this.#options.placeBlock === undefined ? message : await this.#placed(message);
        await (runsOn === undefined ? this.#target.commit(placed) : this.#target.commit(placed, { runsOn }));
        this.#committed += 1;
      } catch (error) {
        this.#failure = { error };
      }
    });
  }
}

/** The `placeBlock` option for a host's hook, or none where the host has none (every mode but lab's): so a mode with no map blocks builds no hook at all. */
export function placing(hook: ((text: string) => Promise<string>) | undefined): Pick<ReplyWriterOptions, "placeBlock"> {
  return hook === undefined ? {} : { placeBlock: hook };
}

/**
 * A message's text as it is committed: without trailing whitespace, and with a `sylo-ui` block in it repaired, so the transcript, Mepedia's
 * sources and the export only ever hold a block that reads cleanly or plain text, whatever the model wrote (the client protocol, rule 271).
 */
export function committedText(text: string, plain = false, seen?: readonly PageSeen[], keepsLinks = false): string {
  // A coordinate a model wrote is never a pin: code places them after this (rule 1098).
  const kept = uiWithoutPins(normalizeUiText(plainDashes(relabelUiFences(text.trimEnd())))).trimEnd();
  const read = plain ? withoutNoteReferences(withoutInternalLinks(kept)) : kept;
  return plain ? withoutNoWords((seen === undefined ? read : readSources(read, seen, keepsLinks)).trimEnd()) : kept;
}

/**
 * Lab: a note's number is bookkeeping, never what a person reads: "note #21", "(id 4)" and a "#19" right after a saved, kept or noted word are cut from a committed reply, and the spacing they leave is
 * tidied. A hashtag and a "#2" outside a note phrase ("Step #2 of the form") and a list line that opens "#1 pick" or "1." stay. The model is told no number either, so this rarely fires.
 */
export function withoutNoteReferences(text: string): string {
  if (!/#\d|\(id \d/u.test(text)) {
    return text;
  }
  return text
    .replaceAll(/[ \t]*\b(?:as |in )?notes? #\d+\b/giu, "")
    .replaceAll(/[ \t]*\(id \d+\)/gu, "")
    .replaceAll(/\b((?:saved|kept|noted|stored|remembered|added|filed)(?: it| that| this)?(?: as| under| in)?) #\d+\b/giu, "$1")
    .replaceAll(/[ \t]+([,.;:!?])/gu, "$1")
    .replaceAll(/[ \t]{2,}/gu, " ");
}

/** The addresses a message may link to; any other is an app's internal one, which the person has no use for in their words. */
const SHOWN_ADDRESS = /^(?:https?|mailto|tel):/iu;
/** A reference-style link or image, `[text][label]` or `[text][]`, whose address is a definition elsewhere in the message. */
const REFERENCE_USE = /(!?)\[([^\]\n]*)\]\[([^\]\n]*)\]/gu;
/** A link reference definition, a line of its own: `[label]: address "title"`. */
const REFERENCE_DEFINITION = /^[ ]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S*))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/gmu;
/** An autolink: its address is its text. */
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]*:[^\s<>]*)>/gu;

function referenceKey(label: string): string {
  return label.trim().replace(/\s+/gu, " ").toLowerCase();
}

/**
 * A Markdown link, image or autolink, inline or by reference, whose address is not http, https, mailto or tel is replaced by its visible text (an image's alt), and
 * one with no text is removed. The text of an http(s) link stays. Only the shape of the link is read, never its words, and code is left as written.
 */
export function withoutInternalLinks(text: string): string {
  if (!text.includes("](") && !text.includes("<") && !text.includes("]:") && !text.includes("][")) {
    return text;
  }
  let changed = false;
  const parts = text.split(CODE_SPAN);
  // The labels whose definition (outside code) gives an address the person has no use for: their uses are read as text, and the definition is no line.
  const internal = new Set<string>();
  for (let at = 0; at < parts.length; at += 2) {
    for (const match of (parts[at] ?? "").matchAll(REFERENCE_DEFINITION)) {
      if (!SHOWN_ADDRESS.test((match[2] ?? match[3] ?? "").trim())) {
        internal.add(referenceKey(match[1] ?? ""));
      }
    }
  }
  const read = parts
    .map((part, at) => {
      if (at % 2 === 1) {
        return part;
      }
      let links = part;
      // A linked picture whose link is read as its text leaves the picture, which is read in turn.
      for (let pass = 0; pass < 2; pass += 1) {
        links = links.replace(MARKDOWN_LINK, (whole, _image: string, label: string, angled: string | undefined, bare: string | undefined) => {
          if (SHOWN_ADDRESS.test((angled ?? bare ?? "").trim())) {
            return whole;
          }
          changed = true;
          return label;
        });
      }
      if (internal.size > 0) {
        links = links.replace(REFERENCE_DEFINITION, (whole, label: string) => {
          if (!internal.has(referenceKey(label))) {
            return whole;
          }
          changed = true;
          return "";
        });
        links = links.replace(REFERENCE_USE, (whole, _image: string, label: string, key: string) => {
          if (!internal.has(referenceKey(key === "" ? label : key))) {
            return whole;
          }
          changed = true;
          return label;
        });
      }
      return links.replace(AUTOLINK, (whole, address: string) => {
        if (SHOWN_ADDRESS.test(address)) {
          return whole;
        }
        changed = true;
        return "";
      });
    })
    .join("");
  // a removed link leaves its two spaces as one
  return changed
    ? read
        .replace(/[ \t]{2,}/gu, " ")
        .replace(/[ \t]+$/gmu, "")
        .replace(/\n{3,}/gu, "\n\n")
    : read;
}

/** A link being written whose end has not come: its address is not read until it has. */
const LINK_OPEN_AT_END = /(?<!!)\[[^\]\n]{0,200}(?:\](?:\([^)\n]{0,2000})?)?$|<[A-Za-z][^\s<>]{0,2000}$/u;

/** `text` with nothing in it but white space is no message. */
function withoutNoWords(text: string): string {
  return text.trim() === "" ? "" : text;
}

/** Whether the start of a reply, as far as it has come, may still turn out to have no words once its links are read: it has none yet, or a link at its end is not yet closed. */
function mayYetHaveNoWords(soFar: string): boolean {
  const read = withoutInternalLinks(soFar);
  return read.trim() === "" || (read.replace(LINK_OPEN_AT_END, "").trim() === "" && LINK_OPEN_AT_END.test(read));
}

const COMPONENTS: ReadonlySet<string> = new Set(uiComponents.map((entry) => entry.name));
const CALL = /=\s*([A-Z][A-Za-z]*)\(/gu;
const PICK = /(?<![A-Za-z0-9_])(?:Fare|Stay)\(/gu;

/** What became of the first block of `written` once committed as `committed`: undefined when it stands as written or there was none. */
export function blockReport(written: string, committed: string): UiBlockReport | undefined {
  const first = scanUiBlocks(written, true)[0];
  if (first === undefined) {
    return holdsCodeRoot(written) ? { outcome: "code" } : undefined;
  }
  const name = [...first.body.matchAll(CALL)].map((match) => match[1] ?? "").find((each) => each !== "Stack" && COMPONENTS.has(each));
  const picks = name === "Fares" || name === "Stays";
  const count = (body: string): number => (body.match(PICK) ?? []).length;
  const kept = findUiBlocks(committed)[0];
  const about = { ...(name === undefined ? {} : { component: name }), ...(picks ? { written: count(first.body) } : {}) };
  if (kept === undefined) {
    return { outcome: "text", ...about };
  }
  if (kept.body.trim() !== first.body.trim()) {
    return { outcome: "repaired", ...about, ...(picks ? { kept: count(kept.body) } : {}) };
  }
  return first.aliased === true ? { outcome: "relabelled", ...about } : undefined;
}

function trailingSpace(text: string): string {
  let start = text.length;
  while (start > 0 && SPACE.test(text.charAt(start - 1))) {
    start -= 1;
  }
  return text.slice(start);
}

/** The longest start of `text` within `room` UTF-16 units that doesn't split a surrogate pair. */
function fitting(text: string, room: number): string {
  if (text.length <= room) {
    return text;
  }
  const end = HIGH_SURROGATE.test(text.slice(0, room)) ? room - 1 : room;
  return text.slice(0, Math.max(0, end));
}

/**
 * Where a message's words must end, if a block in it needs the next message: before the second block it holds, or before a block that begins
 * with less room left in the frame than a block may take. Never at its very start, which is no cut.
 */
function blockCut(current: Writing): number | undefined {
  const [first, second] = current.fences.blockStarts;
  if (second !== undefined) {
    return second;
  }
  return first !== undefined && first > 0 && MAX_TEXT - first < BLOCK_ROOM ? first : undefined;
}

/** Quote marks, which a repeat of a line may add or change: left out when two texts are compared. */
const QUOTE_MARKS = /["'`\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u00AB\u00BB]/u;
const TERMINAL = /[.!?\u2026]/u;
const TRAILING_STOPS = /[\s.!?\u2026]+$/u;

/** `text` as two texts are compared: no quote marks, runs of white space as one space, lower case; `ends[i]` is where in `text` the character `folded[i]` ends. */
function folded(text: string): { readonly folded: string; readonly ends: readonly number[] } {
  let out = "";
  const ends: number[] = [];
  let at = 0;
  for (const character of text) {
    at += character.length;
    if (QUOTE_MARKS.test(character)) {
      continue;
    }
    if (/\s/u.test(character)) {
      if (out !== "" && out.endsWith(" ")) {
        ends[ends.length - 1] = at;
      } else if (out !== "") {
        out += " ";
        ends.push(at);
      }
      continue;
    }
    for (const unit of character.toLowerCase()) {
      out += unit;
      ends.push(at);
    }
  }
  return { folded: out, ends };
}

/**
 * `text`, the start of a model reply, without a leading repeat of one of the lines the person was already `told` (the first line of an intake call): the line
 * said again whole, with its own end (a full stop, or the reply's end), compared without case, quote marks or the shape of white space. Words that only resemble
 * the line are the model's own and stay. `spent` holds the lines already cut of this reply, which are cut once each. While the start of `text` may yet turn out to
 * repeat a line (it is no longer than the line and is the start of it, or it is the line without its end yet), `holding` is true and nothing is decided; `final`
 * says the reply is over, so a reply that is exactly the line is the repeat and the rest is the reply.
 */
export function withoutRepeat(text: string, told: readonly string[], spent: Set<number>, final: boolean): { readonly text: string; readonly holding: boolean } {
  let rest = text;
  for (;;) {
    const seen = folded(rest);
    if (seen.folded === "") {
      return { text: rest, holding: !final };
    }
    const exact = repeatOf(seen, told, spent, final);
    const found = exact.cut === undefined ? restatedLead(rest, told, spent, final, exact.maybe) : exact;
    if (found.cut === undefined) {
      return { text: rest, holding: found.maybe && !final };
    }
    let from = found.cut;
    while (from < rest.length && QUOTE_MARKS.test(rest.charAt(from))) {
      from += 1;
    }
    rest = rest.slice(from).replace(LEADING_SPACE, "");
  }
}

/**
 * Where the first sentence of `rest` ends when it only says again, in other words, a line of `told` not yet cut (`restatedAt`): the line's own words in another shape,
 * which `repeatOf` leaves. `maybe` carries what `repeatOf` already holds the start back for.
 */
function restatedLead(
  rest: string,
  told: readonly string[],
  spent: Set<number>,
  final: boolean,
  maybe: boolean,
): { readonly cut: number | undefined; readonly maybe: boolean } {
  let may = maybe;
  for (let i = 0; i < told.length; i++) {
    if (spent.has(i) || (told[i] as string).trim() === "") {
      continue;
    }
    const found = restatedAt(rest, told[i] as string, final);
    if (found.cut !== undefined) {
      spent.add(i);
      return { cut: found.cut, maybe: may };
    }
    may ||= found.maybe;
  }
  return { cut: undefined, maybe: may };
}

/** Where the first line of `told` not yet cut ends in `seen` (the offset in the reply's own text) when the reply begins with it, and whether it may yet turn out to. */
function repeatOf(
  seen: { readonly folded: string; readonly ends: readonly number[] },
  told: readonly string[],
  spent: Set<number>,
  final: boolean,
): { readonly cut: number | undefined; readonly maybe: boolean } {
  let maybe = false;
  for (let i = 0; i < told.length; i++) {
    const line = spent.has(i) ? "" : folded(told[i] as string).folded.replace(TRAILING_STOPS, "");
    if (line === "") {
      continue;
    }
    if (!seen.folded.startsWith(line)) {
      maybe ||= line.startsWith(seen.folded);
      continue;
    }
    const cut = endOfRepeat(seen, line.length, final);
    if (cut !== undefined) {
      spent.add(i);
      return { cut, maybe };
    }
    maybe ||= line.length === seen.folded.length;
  }
  return { cut: undefined, maybe };
}

/** Where a repeated line of `length` folded characters ends in the reply: with its stops, or at the reply's end when that is over; undefined while it may yet go on. */
function endOfRepeat(seen: { readonly folded: string; readonly ends: readonly number[] }, length: number, final: boolean): number | undefined {
  if (length === seen.folded.length) {
    return final ? seen.ends[length - 1] : undefined;
  }
  if (!TERMINAL.test(seen.folded.charAt(length))) {
    return undefined;
  }
  let end = length;
  while (end < seen.folded.length && TERMINAL.test(seen.folded.charAt(end))) {
    end += 1;
  }
  return seen.ends[end - 1];
}
