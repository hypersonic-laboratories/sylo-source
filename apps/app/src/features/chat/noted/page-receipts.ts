/**
 * A signed-in build's receipts for Mepedia pages: a page your Sylo made, wrote or forgot in a turn of the conversation, shown under that
 * turn's reply (client protocol, rules 201 to 203), as the notes' receipts are (./live). Your Sylo sends the receipt once, live, after the
 * `page` frame that told the change, and a sync tells it again as a `receipt` (rules 860 to 866); this file holds the ones it heard, places each under its turn's reply by the turn's name, and carries
 * out the one thing a receipt can do besides opening the page: removing the article it wrote, as the person's own `page_remove`, at the
 * version the receipt names. Nothing here opens a connection, keeps anything on the device, or holds a word of a page.
 *
 *   const receipts = new LivePageReceipts({ newId });   // ./page-receipts-link makes the app's one
 *   receipts.link(chat);                                // for as long as that chat is the session's
 *   receipts.place(chat.getSnapshot())                  // where each shows: the chat's mirror asks as it draws (../link.ts)
 *   receipts.act(id)                                    // Remove this article
 *
 * WHAT A RECEIPT OFFERS
 * No undo: no old words are kept anywhere (rule 202), so a receipt offers Open (the page) and, for a page made or written, removing its
 * article. A receipt whose page changed again since, or went, says so and offers no removal: the version it names is no longer the page's.
 * How many places the person's pins held the write is shown as a count; what was proposed there never reaches a device.
 *
 * WHAT IT HOLDS
 * Each receipt's page id, version, the marker of the store it came under, the turn and thread it names, and the page's title and address as
 * this device last heard them on a `page` frame (the receipt itself carries no word; a removal's `page` frame carries none either, so a
 * forgotten page's title is the one heard before, if any). In memory, for as long as the chat is linked.
 */
import { pageFrameSchema } from "@sylo/protocol/client/frames";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import type { ChatSnapshot, ChatStore, PageEvent, ReceiptEvent } from "@/core/chat/store";

import { isOffline } from "../thread-map";

/** What this file needs of the chat: src/core's chat store has it. */
export type PageReceiptsLink = Pick<ChatStore, "onPages" | "onReceipts" | "removePage" | "subscribe"> & {
  readonly pages: Pick<ChatStore["pages"], "store">;
  getSnapshot(): PageReceiptsSnapshot;
};

export type PageReceiptsSnapshot = Pick<ChatSnapshot, "items" | "isOpen" | "isSynced" | "isReplying" | "status">;

/** How a page receipt stands: as your Sylo left it, its removal on its way or done, or the page moved on since. */
export type PageReceiptStanding = "made" | "removing" | "removed" | "changed_since" | "gone_since" | "reread" | "unsure";

/** Why a removal asked from a receipt wasn't done. */
export type PageReceiptWhy = "offline" | "locked" | "busy" | "refused";

/** One page receipt, as the chat's row carries it. Plain data. */
export type PageReceipt = {
  id: string;
  change: "made" | "written" | "forgotten";
  standing: PageReceiptStanding;
  /** The page's title and address as last heard; absent where none was. */
  title?: string;
  address?: string;
  /** How many places the person's pins held the write. */
  held?: number;
  /** Removing the article can be pressed now. */
  can?: "remove";
  failed?: PageReceiptWhy;
};

/** Where every page receipt shows: under a message of your Sylo's by its key, or on a row of its own after the message it follows. */
export type PagePlaced = {
  under: ReadonlyMap<string, readonly PageReceipt[]>;
  loose: readonly { id: string; thread: string | null; after: string | null; at: number; receipts: readonly PageReceipt[] }[];
};

export const NO_PAGE_RECEIPTS: PagePlaced = { under: new Map(), loose: [] };

type Home = { kind: "waiting" } | { kind: "under"; key: string } | { kind: "loose"; row: string; after: string | null };

type Held = {
  id: string;
  page: string;
  version: number;
  store: string | undefined;
  change: PageReceipt["change"];
  turn?: string;
  thread: string | null;
  /** The person's message the turn answered, where a sync said (rule 864). */
  seq?: number;
  held?: number;
  at: number;
  standing: PageReceiptStanding;
  /** A sync told this receipt again (rules 860 to 866): its turn is not one this device heard in its order, so a turn that wrote nothing stands after `seq`. */
  replayed?: true;
  op?: string;
  failed?: PageReceiptWhy;
  home: Home;
};

export class LivePageReceipts {
  readonly #newId: () => string;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #chat: PageReceiptsLink | undefined;
  #unhear: (() => void) | undefined;
  #held: Held[] = [];
  readonly #made = new Set<string>();
  /** The pages' titles and addresses as last heard, by page id: what a receipt names its page by. */
  readonly #lines = new Map<string, { title: string; address: string }>();
  /** The newest version heard of each page, by its store and id, and whether it was gone: a receipt heard after the page moved on says so. */
  readonly #latest = new Map<string, { version: number; gone: boolean }>();
  #heardTurns: string[] = [];
  readonly #knownTurns = new Set<string>();
  #count = 0;
  #rows = 0;

  constructor(options: { newId: () => string; now?: () => number }) {
    this.#newId = options.newId;
    this.#now = options.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  link(chat: PageReceiptsLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    const unhear = chat.onPages((event) => this.#heard(event));
    const unreplay = chat.onReceipts((event) => this.#replayed(event));
    const unwatch = chat.subscribe(() => {
      if (this.#held.some((held) => held.home.kind === "waiting")) this.#tell();
    });
    this.#unhear = () => {
      unhear();
      unreplay();
      unwatch();
    };
  }

  /** Lets go of the chat linked, or of `chat` if it is the one, and of every receipt and title held. */
  unlink(chat?: PageReceiptsLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#held = [];
    this.#made.clear();
    this.#lines.clear();
    this.#latest.clear();
    this.#heardTurns = [];
    this.#knownTurns.clear();
    this.#tell();
  }

  isLinkedTo(chat: unknown): boolean {
    return this.#chat !== undefined && this.#chat === chat;
  }

  /** Remove this article: the person's own removal, at the version the receipt names, under the marker it came under. */
  act(id: string): void {
    const held = this.#held.find((each) => each.id === id);
    const chat = this.#chat;
    if (held === undefined || chat === undefined || !canRemove(held) || held.store === undefined) return;
    const opId = this.#newId();
    held.failed = undefined;
    // marked as on its way before it is sent: an answer can come back inside the send
    held.op = opId;
    held.standing = "removing";
    if (!chat.removePage(opId, held.store, held.page, held.version)) {
      held.op = undefined;
      held.standing = "made";
      held.failed = "offline";
    }
    this.#tell();
  }

  /** Places the receipts against the chat as `snapshot` shows it, and gives each as it reads now, by where it shows. */
  place(snapshot: PageReceiptsSnapshot): PagePlaced {
    if (this.#held.length === 0) return NO_PAGE_RECEIPTS;
    const messages: HeldMessage[] = [];
    const keys = new Set<string>();
    // the messages by their number and thread, for a card told again whose turn wrote nothing
    const numbered = new Map<string, string>();
    let last = new Map<string | null, string>();
    for (const item of snapshot.items) {
      if (item.kind === "gap") continue;
      if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
      if (item.seq !== undefined) numbered.set(`${item.thread ?? ""}\n${item.seq}`, item.key);
      const thread = item.thread === undefined ? {} : { thread: item.thread };
      const writing = item.kind === "sylo" && item.isStreaming;
      const placed = item.kind === "sylo" ? !writing : item.status === "sent";
      if (!placed && !writing) continue;
      keys.add(item.key);
      if (item.kind === "sylo" && placed) last = new Map(last).set(item.thread ?? null, item.key);
      messages.push(
        item.kind === "person"
          ? { id: item.key, from: "person", whole: true, ...thread }
          : {
              id: item.key,
              from: "sylo",
              whole: !writing,
              ...thread,
              ...(item.turn === undefined ? {} : { turn: item.turn }),
              ...(item.runId === undefined ? {} : { runId: item.runId }),
            },
      );
    }
    const isOver = (snapshot.isOpen && snapshot.isSynced && !snapshot.isReplying) || isOffline(snapshot);
    const unplaced = new Set<Held>();
    for (const held of this.#held) {
      if (held.home.kind === "under" && !keys.has(held.home.key)) held.home = { kind: "waiting" };
      if (held.home.kind !== "waiting") continue;
      if (held.turn !== undefined) {
        const where = replyOf(held.thread === null ? { turn: held.turn } : { turn: held.turn, thread: held.thread }, messages, this.#heardTurns, isOver);
        if (where.place === "under") held.home = { kind: "under", key: where.id };
        else if (where.place === "alone") {
          let after = where.after ?? null;
          if (held.replayed) {
            // a turn this device did not hear has no place in the order of turns: it stands after the message it answered, and where that
            // message is older than the replay there is nothing to stand beside
            const answered = held.seq === undefined ? undefined : numbered.get(`${held.thread ?? ""}\n${held.seq}`);
            if (answered === undefined) {
              unplaced.add(held);
              continue;
            }
            after = answered;
          }
          held.home = { kind: "loose", row: `paged:${++this.#rows}`, after };
        }
      } else if (isOver) {
        // a Sylo that names no turn: under the last reply in the thread once nothing is being written
        const key = last.get(held.thread);
        held.home = key === undefined ? { kind: "loose", row: `paged:${++this.#rows}`, after: null } : { kind: "under", key };
      }
    }
    if (unplaced.size > 0) this.#held = this.#held.filter((held) => !unplaced.has(held));
    const under = new Map<string, PageReceipt[]>();
    const loose = new Map<string, PagePlaced["loose"][number] & { receipts: PageReceipt[] }>();
    for (const held of this.#held) {
      const shown = this.#shown(held);
      if (held.home.kind === "under") under.set(held.home.key, [...(under.get(held.home.key) ?? []), shown]);
      else if (held.home.kind === "loose") {
        const row = loose.get(held.home.row) ?? { id: held.home.row, thread: held.thread, after: held.home.after, at: held.at, receipts: [] };
        row.receipts.push(shown);
        loose.set(held.home.row, row);
      }
    }
    return { under, loose: [...loose.values()] };
  }

  #shown(held: Held): PageReceipt {
    const line = this.#lines.get(held.page);
    return {
      id: held.id,
      change: held.change,
      standing: held.standing,
      ...(line === undefined ? {} : { title: line.title, address: line.address }),
      ...(held.held === undefined ? {} : { held: held.held }),
      ...(canRemove(held) && held.store !== undefined ? { can: "remove" as const } : {}),
      ...(held.failed === undefined ? {} : { failed: held.failed }),
    };
  }

  #hearTurn(turn: string): void {
    if (this.#knownTurns.has(turn)) return;
    this.#knownTurns.add(turn);
    this.#heardTurns.push(turn);
  }

  /**
   * A receipt a sync told again (client protocol, rules 860 to 866): the card that stood under a turn's reply when this device was away or began,
   * with how the page stands now and its line while it is kept. Not one this device made live (the same change under the same store is one
   * receipt), and none for a kind this build does not know. It offers removing the article only as a live one does, for a page as it was left.
   */
  #replayed({ receipt: told, store }: ReceiptEvent): void {
    if (told.kind !== "page" || told.version === undefined) return;
    const change = `${store ?? ""}\n${told.target}\n${told.version}`;
    if (this.#made.has(change)) return;
    if (told.change !== "made" && told.change !== "written" && told.change !== "forgotten") return;
    this.#made.add(change);
    const line = told.shown === undefined ? undefined : pageFrameSchema.safeParse({ type: "page", ...told.shown });
    if (line?.success === true && line.data.title !== undefined && line.data.address !== undefined) {
      this.#lines.set(told.target, { title: line.data.title, address: line.data.address });
    }
    this.#held.push({
      id: `paged-${++this.#count}`,
      page: told.target,
      version: told.version,
      store,
      change: told.change,
      turn: told.turn,
      thread: told.thread ?? null,
      ...(told.seq === undefined ? {} : { seq: told.seq }),
      ...(told.held === undefined ? {} : { held: told.held }),
      at: told.at,
      standing: told.standing === "current" ? "made" : told.standing === "gone" ? "gone_since" : "changed_since",
      replayed: true,
      home: { kind: "waiting" },
    });
    this.#tell();
  }

  #heard(event: PageEvent): void {
    switch (event.kind) {
      case "page": {
        const frame = event.page;
        if (frame.gone === undefined && frame.title !== undefined && frame.address !== undefined)
          this.#lines.set(frame.page, { title: frame.title, address: frame.address });
        const at = `${event.store ?? ""}\n${frame.page}`;
        if (frame.version > (this.#latest.get(at)?.version ?? -1)) this.#latest.set(at, { version: frame.version, gone: frame.gone !== undefined });
        for (const held of this.#held) {
          if (held.page !== frame.page || held.store !== event.store || frame.version <= held.version || held.op !== undefined) continue;
          if (held.standing === "made") held.standing = frame.gone === undefined ? "changed_since" : "gone_since";
        }
        break;
      }
      case "page_receipt": {
        const { receipt, store } = event;
        const change = `${store ?? ""}\n${receipt.page}\n${receipt.version}`;
        if (this.#made.has(change)) return;
        this.#made.add(change);
        if (this.#chat !== undefined)
          for (const item of this.#chat.getSnapshot().items) if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
        if (receipt.turn !== undefined) this.#hearTurn(receipt.turn);
        // the page moved on before its receipt came (another change told first): the version it names is no longer the page's
        const latest = this.#latest.get(`${store ?? ""}\n${receipt.page}`);
        const since: PageReceiptStanding = latest === undefined || latest.version <= receipt.version ? "made" : latest.gone ? "gone_since" : "changed_since";
        this.#held.push({
          id: `paged-${++this.#count}`,
          page: receipt.page,
          version: receipt.version,
          store,
          change: receipt.change,
          ...(receipt.turn === undefined ? {} : { turn: receipt.turn }),
          thread: receipt.thread ?? null,
          ...(receipt.held === undefined ? {} : { held: receipt.held }),
          at: this.#now(),
          standing: since,
          home: { kind: "waiting" },
        });
        break;
      }
      case "page_result": {
        const held = this.#held.find((each) => each.op === event.opId);
        if (held === undefined) return;
        held.op = undefined;
        if (event.outcome === "done") held.standing = "removed";
        else if (event.outcome === "unknown") held.standing = "unsure";
        else if (event.outcome === "offline") {
          held.standing = "made";
          held.failed = "offline";
        } else if (event.code === "changed") held.standing = "changed_since";
        else if (event.code === "gone") held.standing = "gone_since";
        else if (event.code === "stale") held.standing = "reread";
        else {
          held.standing = "made";
          held.failed = event.code === "no_keys" ? "locked" : event.code === "busy" ? "busy" : "refused";
        }
        break;
      }
      case "pages": {
        const store = this.#chat?.pages.store;
        for (const held of this.#held) if (store !== undefined && held.store !== store && held.standing === "made") held.standing = "reread";
        break;
      }
      default:
        return;
    }
    this.#tell();
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

/** A receipt's article can be removed from it: a page made or written, as your Sylo left it, with no removal on its way. */
function canRemove(held: Pick<Held, "change" | "standing" | "op">): boolean {
  return held.change !== "forgotten" && held.standing === "made" && held.op === undefined;
}
