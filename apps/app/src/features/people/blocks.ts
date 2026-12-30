import { t } from "@lingui/core/macro";
/**
 * Settings › Privacy › Blocked people: the person's own blocks, read from the backend (core/people, `list_blocks`), and Unblock on each, which
 * waits for the backend (`delete_block`, signed by this device) before the row goes, so a row never comes back after it seemed gone. A store
 * made per screen (`createBlocks`), so nothing of one person's list outlives the page into the next session. The source the session gives
 * tells the person's own Sylo of an unblock once the backend took it (core/people/told-blocks.ts, client protocol rule 1113), where the build
 * keeps contacts; the row goes on the backend's word alone. Nobody is told of a block or an
 * unblock (people spec, rule 3); the same in lab and in the default mode, since a block protects the person who made it (rule 4).
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Block, PeopleBackend } from "@/core/people/backend";
import type { People } from "@/core/people/people";
import { groupsFollowPeople } from "@/features/people-chats/groups-follow-people";
import { i18n } from "@/i18n";

/**
 * Why the list can't be shown: no answer came; the session or this device can't ask just now; or this is a browser logged in through a phone,
 * which never can (each block is signed by a device on the account), so the list is kept on the phone and Try again wouldn't help.
 */
export type BlocksProblem = "offline" | "unavailable" | "on-phone";

/** The name and creature kept for a blocked account when it was a contact (core/people, `blocked-name`). */
export interface BlockedName {
  readonly name: string;
  readonly creature: string;
}

export interface BlocksState {
  readonly status: "loading" | "ready" | "problem";
  readonly blocks: readonly Block[];
  /** The names kept for blocked accounts that were contacts, by account: none in a build without people. */
  readonly names: ReadonlyMap<string, BlockedName>;
  readonly problem: BlocksProblem | undefined;
  /** The account whose unblock is on its way. */
  readonly unblocking: string | undefined;
  /** The account whose unblock didn't go through, so its row says so. */
  readonly unblockFailed: string | undefined;
  load(): Promise<void>;
  unblock(account: string): Promise<boolean>;
}

/** What the page draws: the first read, the list, nothing blocked, or why there is no list. */
export type BlocksView =
  | { readonly kind: "loading" }
  | { readonly kind: "empty" }
  | { readonly kind: "list"; readonly rows: readonly BlockRow[] }
  | { readonly kind: "problem"; readonly problem: BlocksProblem };

export interface BlockRow {
  readonly account: string;
  readonly title: string;
  readonly line: string;
  /** The creature their card showed, when a name was kept. */
  readonly creature?: string;
  /** What a screen reader says for Unblock: which account it unblocks. */
  readonly unblockName: string;
}

/**
 * The blocks store for one visit to the page, reading and writing through `people` (undefined: no session that can), on a browser logged in
 * through a phone when `companion` is set.
 */
export function createBlocks(
  people: () => PeopleBackend | undefined,
  { companion = false, links }: { readonly companion?: boolean; readonly links?: () => Pick<People, "blockedNames" | "forgetBlockedName"> | undefined } = {},
): StoreApi<BlocksState> {
  return createStore<BlocksState>()((set, get) => ({
    status: "loading",
    blocks: [],
    names: new Map(),
    problem: undefined,
    unblocking: undefined,
    unblockFailed: undefined,
    load: async () => {
      const source = people();
      if (source === undefined) {
        set({ status: "problem", problem: companion ? "on-phone" : "unavailable" });
        return;
      }
      // a list already read stays while it is read again
      if (get().status === "problem") set({ status: "loading", problem: undefined });
      const [answer, names] = await Promise.all([
        source.listBlocks(),
        links?.()
          ?.blockedNames()
          .catch(() => undefined),
      ]);
      if (answer.ok) {
        set({ status: "ready", blocks: newestFirst(answer.value), problem: undefined, ...(names === undefined ? {} : { names }) });
        // a name kept for someone no longer blocked (an Unblock whose forgetting didn't finish, or one made on another device) goes now
        const blocked = new Set(answer.value.map((block) => block.account));
        for (const account of names?.keys() ?? []) {
          if (!blocked.has(account)) {
            void links?.()
              ?.forgetBlockedName(account)
              .catch(() => undefined);
          }
        }
      } else if (get().status !== "ready") {
        set({ status: "problem", problem: answer.reason === "network" ? "offline" : "unavailable" });
      }
    },
    unblock: async (account) => {
      const source = people();
      if (source === undefined || get().unblocking !== undefined) return false;
      set({ unblocking: account, unblockFailed: undefined });
      const answer = await source.unblock(account);
      if (answer.ok) {
        set({ unblocking: undefined, blocks: get().blocks.filter((block) => block.account !== account) });
        // their messages in the person's groups unfold
        groupsFollowPeople();
        // the name kept for the list goes with the block: nothing of the person stays behind
        void links?.()
          ?.forgetBlockedName(account)
          .catch(() => undefined);
        return true;
      }
      set({ unblocking: undefined, unblockFailed: account });
      return false;
    },
  }));
}

function newestFirst(blocks: readonly Block[]): readonly Block[] {
  return [...blocks].sort((a, b) => b.at - a.at);
}

/** The page's view of the store's state, in the words on screen. */
export function blocksView(state: Pick<BlocksState, "status" | "blocks" | "problem"> & { readonly names?: ReadonlyMap<string, BlockedName> }): BlocksView {
  if (state.status === "loading") return { kind: "loading" };
  if (state.status === "problem") return { kind: "problem", problem: state.problem ?? "unavailable" };
  if (state.blocks.length === 0) return { kind: "empty" };
  return { kind: "list", rows: state.blocks.map((block) => blockRow(block, state.names?.get(block.account))) };
}

/**
 * A blocked account as a row: by the name their card gave when they were a contact and the name was kept, otherwise as someone you blocked;
 * and when it was blocked.
 */
export function blockRow(block: Block, kept?: BlockedName): BlockRow {
  const day = i18n.date(new Date(block.at), { year: "numeric", month: "short", day: "numeric" });
  if (kept !== undefined && kept.name.length > 0) {
    const name = kept.name;
    return { account: block.account, title: name, line: t`Blocked ${day}`, unblockName: t`Unblock ${name}`, creature: kept.creature };
  }
  // no account id is ever shown (people spec, rule 32): someone with no name kept is named by the day alone
  return { account: block.account, title: t`Someone you blocked`, line: t`Blocked ${day}`, unblockName: t`Unblock someone you blocked on ${day}` };
}

export const BLOCKED_WORDS = {
  title: (): string => t`Blocked people`,
  note: (): string => t`Someone you block can’t reach you with an invite, and is never told.`,
  unblock: (): string => t`Unblock`,
  unblocked: (): string => t`Unblocked`,
  unblockFailed: (): string => t`That didn’t go through. Try again in a moment.`,
  offline: (): string => t`Can’t reach Sylo. Check your connection and try again.`,
  unavailable: (): string => t`Your blocked people can’t be shown right now. Try again in a moment.`,
  onPhone: (): string => t`Your blocked people are kept in the Sylo app on your phone. Open it there to see or unblock them.`,
  again: (): string => t`Try again`,
  loading: (): string => t`Loading your blocked people`,
};
