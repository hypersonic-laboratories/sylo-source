// Which of the person's Macs a turn or run works on: addressed by the Mac's own stable id, never by a name. A name is the Mac's own word, so two
// Macs can go by one, a Mac that is away has none after a restart, and a name chosen with `sylo mac use` once blocked every choice while one linked
// Mac had not spoken. The model is shown each Mac's id, name, state and whether it is the computer the person is writing from, and picks by id (a name
// or "this" works when it is unambiguous). The choice is kept here, per work, and a call goes to the Mac chosen through `Hosts.callOn`, which holds every
// rule `call` does (the op listed, its arguments checked, the caps and the line); `Hosts` itself is not asked to choose.
import { CommandError } from "@sylo/cli/command";
import type { Hands, HostAnswer, HostCall, HostPicked, HostView } from "@sylo/cli/context";
import { type Hosts, hostName, MAX_WAIT_MINUTES, type Work } from "@sylo/loop/hosts";
import { type ComputerWord, computersWord, forComputer, isComputerPlatform, type ListedHost } from "@sylo/protocol/client/frames";
import type { KeptValues } from "./turn-names.ts";

const PICKS_KEY = "macPicks";
/** The id of the Mac a turn or run last worked on, kept beside the picks: ids only, content-free. */
const LAST_KEY = "macLast";
/** Works that keep a choice at once: a turn and six runs go at once, and each work's choice goes when it ends, so this is only a ceiling. */
const MAX_PICKS = 64;
const MINUTE_MS = 60_000;
/** The words that name the computer the person is writing from. */
const THIS_WORDS = Object.freeze(["this", "this mac", "this computer", "this one", "here", "my mac"]);
/** The words that name it as a PC, which mean the computer the person is writing from only where a computer that isn't a Mac is linked. */
const THIS_PC_WORDS = Object.freeze(["this pc", "my pc"]);

/** Whether `key` names the computer the person is writing from, among `rows`: a PC's words only where one of them isn't a Mac. */
function namesThis(rows: readonly MacRow[], key: string): boolean {
  return THIS_WORDS.includes(key) || (THIS_PC_WORDS.includes(key) && rows.some((row) => row.view.platform !== undefined));
}

/** The choice of a Mac each work made, kept in the object's own storage so it holds across a restart: ids only, content-free. */
export class MacPicks {
  readonly #kv: KeptValues;

  constructor(kv: KeptValues) {
    this.#kv = kv;
  }

  #all(): [string, string][] {
    const stored: unknown = this.#kv.get(PICKS_KEY);
    return Array.isArray(stored)
      ? stored.flatMap((entry: unknown): [string, string][] =>
          Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" ? [[entry[0], entry[1]]] : [],
        )
      : [];
  }

  /** The Mac `workId` chose, if it did. */
  of(workId: string): string | undefined {
    return this.#all().find(([by]) => by === workId)?.[1];
  }

  /** `workId` ended, so it calls no Mac again: its choice goes. */
  drop(workId: string): void {
    const rest = this.#all().filter(([by]) => by !== workId);
    if (rest.length !== this.#all().length) {
      this.#kv.put(PICKS_KEY, rest);
    }
  }

  /** The works that haven't ended, as your Sylo reads them when it starts: the choice of any other work goes (one whose end a restart cut off). */
  keepOnly(live: ReadonlySet<string>): void {
    const rest = this.#all().filter(([by]) => live.has(by));
    if (rest.length !== this.#all().length) {
      this.#kv.put(PICKS_KEY, rest);
    }
  }

  /** The Mac the person's own turns last worked on, when one was kept (`remember`). */
  last(): string | undefined {
    const stored: unknown = this.#kv.get(LAST_KEY);
    return typeof stored === "string" ? stored : undefined;
  }

  /** Records that a turn the person sent was last on `hostId`: the Mac a turn or run with several online goes to when it names none. */
  remember(hostId: string): void {
    if (this.last() !== hostId) {
      this.#kv.put(LAST_KEY, hostId);
    }
  }

  /** Records that `workId` works on `hostId` from here on, in place of an earlier choice of its own; `remember` also makes it the Mac used last. */
  choose(workId: string, hostId: string, remember = false): void {
    const others = this.#all().filter(([by]) => by !== workId);
    this.#kv.put(PICKS_KEY, [...others, [workId, hostId]].slice(-MAX_PICKS));
    if (remember) {
      this.remember(hostId);
    }
  }
}

/** A linked Mac as the model reads it. */
export interface MacRow {
  readonly id: string;
  /** The name the Mac said, kept to tell the person's choice of an away Mac from no match; the model reads none of an away Mac (rule 79). */
  readonly name?: string;
  readonly view: HostView;
}

/** What `rowsOf` reads the registry with: the linked hosts and what a host said of itself. */
export interface MacRegistry {
  listed(): ListedHost[];
  opsOf(hostId: string): ReadonlySet<string> | undefined;
  labelOf(hostId: string): string | undefined;
}

function nameKey(name: string): string {
  return hostName(name).normalize("NFC").toLowerCase();
}

/** The linked host that is the computer a message's machine mark (or an old stamp's host id) names, when it is a linked Mac or Windows PC. */
export function hostOfMachine(hosts: Pick<MacRegistry, "listed">, machine: string | undefined): string | undefined {
  if (machine === undefined) {
    return undefined;
  }
  const computers = hosts.listed().filter((host) => isComputerPlatform(host.platform));
  const exact = computers.find((host) => host.hostId === machine) ?? computers.find((host) => host.machine === machine);
  if (exact !== undefined) {
    return exact.hostId;
  }
  // A desktop app's hello names its computer by the first 12 characters of the id (rule 824): it counts only when one linked computer's id starts with them.
  const starting = computers.filter((host) => machine.length === 12 && host.machine?.startsWith(machine) === true);
  return starting.length === 1 ? starting[0]?.hostId : undefined;
}

/** The name a Mac gave, as the model reads it: none while it has given none since the object woke. */
function saidName(registry: MacRegistry, hostId: string): string | undefined {
  const label = registry.labelOf(hostId);
  const said = label === undefined ? undefined : hostName(label);
  return said === "" ? undefined : said;
}

/** `said` as the person sees it: told from another Mac that goes by the same name by the end of this one's id. */
function distinctName(said: string | undefined, hostId: string, others: readonly (string | undefined)[]): string | undefined {
  if (said === undefined) {
    return undefined;
  }
  const twin = others.some((other) => other !== undefined && nameKey(other) === nameKey(said));
  return twin ? `${said} (id ending ${hostId.slice(-4)})` : said;
}

/**
 * Every linked computer (a Mac or a Windows PC, the hosts `sylo mac` reaches), online ones first, each with its id. Names the person sees are distinct:
 * two that go by one name are told apart by the end of their id, so a name never stands for two. `thisHostId` is the one the person's message came from,
 * when it is known.
 */
export function rowsOf(registry: MacRegistry, chosen: string | undefined, thisHostId: string | undefined): MacRow[] {
  const computers = registry.listed().filter((host) => isComputerPlatform(host.platform));
  const said = computers.map((host) => saidName(registry, host.hostId));
  const rows = computers.map((host, index): MacRow => {
    const name = distinctName(
      said[index],
      host.hostId,
      said.filter((_, at) => at !== index),
    );
    const away = host.state === "offline";
    return {
      id: host.hostId,
      ...(name === undefined ? {} : { name }),
      view: {
        // An away Mac is listed as it always was, with neither its name nor an id: it can't be chosen until it is back.
        ...(away ? {} : { id: host.hostId }),
        ...(name === undefined || away ? {} : { name }),
        ...platformOf(host),
        state: host.state,
        since: host.since,
        ops: away ? [] : [...(registry.opsOf(host.hostId) ?? [])],
        ...(!away && host.acting !== undefined ? { acting: host.acting } : {}),
        chosen: chosen === host.hostId,
        ...(thisHostId === host.hostId ? { thisComputer: true } : {}),
      },
    };
  });
  return [...rows.filter((row) => row.view.state !== "offline"), ...rows.filter((row) => row.view.state === "offline")];
}

/** A view's platform: a Mac's view is as it always was, and any other computer says what it is, so the words for it name it. */
function platformOf(host: ListedHost): { readonly platform?: string } {
  return host.platform === "macos" ? {} : { platform: host.platform };
}

/** A choice's refusal in the words of the person's computers (`forComputer`): a Mac's as written. */
function refused(code: string, message: string, hint: string, computer: ComputerWord): CommandError {
  return new CommandError({ code, message: forComputer(message, computer), hint: forComputer(hint, computer) });
}

function noMac(computer: ComputerWord): CommandError {
  return refused("not_found", "No Mac matches that.", "sylo mac status lists each Mac with its id: choose by id.", computer);
}

function severalMacs(computer: ComputerWord): CommandError {
  return refused("several_macs", "More than one of the person's Macs matches that.", "Choose by id: sylo mac status lists each Mac with its id.", computer);
}

function awayMac(computer: ComputerWord): CommandError {
  return refused("not_connected", "That Mac isn't connected right now.", "sylo mac status says which Macs are online.", computer);
}

function unknownHere(computer: ComputerWord): CommandError {
  return refused(
    "not_found",
    "It isn't known which Mac this conversation is coming from.",
    "Ask the person which Mac they mean, or choose one by its id from sylo mac status.",
    computer,
  );
}

/** The Macs whose names `key` matches whole, or the one `key` means by "this", or those a name of 3 or more letters is part of and that can be used now. */
function candidates(rows: readonly MacRow[], key: string): readonly MacRow[] {
  const named = rows.filter((row) => row.name !== undefined && nameKey(row.name) === key);
  if (named.length > 0) {
    return named;
  }
  if (namesThis(rows, key)) {
    return rows.filter((row) => row.view.thisComputer === true);
  }
  // "Bison" matches the one Mac whose name ends in "Bison", but only among Macs that can be used now.
  return key.length < 3 ? [] : rows.filter((row) => row.view.state !== "offline" && row.name !== undefined && nameKey(row.name).includes(key));
}

/** The Mac `ref` (an id, "this", or a name) means among `rows`; the error says why none or several do. Names never decide between Macs that share one. */
export function resolveMac(rows: readonly MacRow[], ref: string): MacRow {
  const computer = computersWord(rows.map((row) => row.view.platform));
  const wanted = ref.trim();
  const byId = rows.find((row) => row.id === wanted);
  if (byId !== undefined) {
    return online(byId, computer);
  }
  const key = nameKey(wanted);
  const found = candidates(rows, key);
  if (found.length === 0 && namesThis(rows, key)) {
    throw unknownHere(computer);
  }
  const up = found.filter((row) => row.view.state !== "offline");
  const [only, ...rest] = up.length > 0 ? up : found;
  if (only === undefined) {
    throw noMac(computer);
  }
  if (rest.length > 0) {
    throw severalMacs(computer);
  }
  return online(only, computer);
}

function online(row: MacRow, computer: ComputerWord): MacRow {
  if (row.view.state === "offline") {
    throw awayMac(computer);
  }
  return row;
}

/** Why a Mac is the one a call goes to without asking: the message was written from it (`here`), or the person used it last (`last`). */
export type UsualWhy = "here" | "last";

/**
 * The online Mac a call goes to when the work named none and several are online: the Mac the person's message was written from,
 * else the one the person used last, and with none kept, or the one kept being offline, the one that connected most recently. Only the person's
 * own Macs, where their message came from and their own past use decide it.
 */
export function usualMac(rows: readonly MacRow[], last: string | undefined): { readonly row: MacRow; readonly why: UsualWhy } | undefined {
  const up = rows.filter((row) => row.view.state !== "offline");
  const here = up.find((row) => row.view.thisComputer === true);
  if (here !== undefined) {
    return { row: here, why: "here" };
  }
  const used = up.find((row) => row.id === last);
  if (used !== undefined) {
    return { row: used, why: "last" };
  }
  const newest = up.reduce<MacRow | undefined>((best, row) => (best === undefined || row.view.since > best.view.since ? row : best), undefined);
  return newest === undefined ? undefined : { row: newest, why: "last" };
}

/**
 * The word for the computer a work's `sylo mac` calls are on or go to: the host one is out to, the one it chose, the only one online, or the pick
 * (`usualMac`); else the person's computers (`Hosts.computers`). With Macs alone linked it is a Mac's, from memory: picks and links are read only otherwise.
 */
export function computerFor(options: {
  readonly hosts: Hosts;
  readonly picks: MacPicks;
  /** The turn or run, as its calls name it; none for the person's computers. */
  readonly work: string | undefined;
  /** The machine mark of the computer the person's message came from, for a turn (`pickingHands`). */
  readonly thisMachine?: () => string | undefined;
}): ComputerWord {
  const { hosts, picks, work } = options;
  if (!hosts.othersLinked()) {
    return "Mac";
  }
  if (work === undefined) {
    return hosts.computers();
  }
  const meant = hosts.hostOf(work) ?? picks.of(work);
  if (meant !== undefined) {
    return hosts.computerOf(meant);
  }
  const rows = rowsOf(hosts, undefined, hostOfMachine(hosts, options.thisMachine?.()));
  const up = rows.filter((row) => row.view.state !== "offline");
  if (up.length === 1 && up[0] !== undefined) {
    return hosts.computerOf(up[0].id);
  }
  const picked = up.length > 1 ? usualMac(rows, picks.last()) : undefined;
  return picked === undefined ? hosts.computers() : hosts.computerOf(picked.row.id);
}

/** The computer `work` chose, where one that isn't a Mac is linked: none for Macs alone, from memory, nor for a work that chose none. */
export function chosenComputer(hosts: Hosts, picks: MacPicks, work: string): ComputerWord | undefined {
  if (!hosts.othersLinked()) {
    return undefined;
  }
  const chosen = picks.of(work);
  return chosen === undefined ? undefined : hosts.computerOf(chosen);
}

/** `view` as `macs` lists the Mac a call goes to without asking, and why. */
function shownAs(view: HostView, why: UsualWhy): HostView {
  return why === "here" ? { ...view, fromHere: true } : { ...view, lastUsed: true };
}

/** The `picked` field of an answer: the Mac chosen, its name while it is known, and `here` when the message came from it. */
function pickedOf(row: MacRow, why: UsualWhy): HostPicked {
  return { id: row.id, ...(row.name === undefined ? {} : { name: row.name }), ...(why === "here" ? { why } : {}) };
}

/**
 * The hands of one turn or run, with the Macs addressed by id: `macs` lists them with their ids and which is this computer, `use` takes an id (or "this",
 * or an unambiguous name), and a call goes to the Mac chosen. With no choice, a call is `inner`'s: the one Mac online, or the error that asks to choose.
 * With several online and no choice is not asked about: the call goes to the Mac used last (`usualMac`), which
 * becomes the work's choice, and the answer says which in `picked`, a field of its own beside the Mac's text, which stays exactly as the Mac said it.
 */
export function pickingHands(options: {
  readonly hosts: Hosts;
  readonly work: Work;
  readonly inner: Hands;
  readonly picks: MacPicks;
  /** The machine mark (or host id) of the computer the person's message came from, while there is one to say. */
  readonly thisMachine: () => string | undefined;
  readonly now: () => number;
  /**
   * Whether the work is a turn the person sent (a message of theirs is in it). Only such a turn sets the Mac used last: a background
   * run or a task, and a turn nobody sent, use the last-used Mac and never move it. Absent is no.
   */
  readonly ownTurn?: () => boolean;
  /**
   * One row for every host call these hands make, its answer or the error that stopped it: the op ledger's seam on the path that goes through `Hosts.call`
   * rather than the desk (`RemoteDesk.noteCall`).
   */
  readonly noted?: (call: HostCall, answer: HostAnswer | undefined, error?: unknown) => void;
}): Hands {
  const { hosts, work, inner, picks, thisMachine, now, noted } = options;
  const ownTurn = options.ownTurn ?? (() => false);
  /** A call through `Hosts` is an op of this chat too: the same one row for its answer, and a failed row when it threw before one. */
  const sent = async (request: HostCall, go: () => Promise<HostAnswer>): Promise<HostAnswer> => {
    try {
      const answer = await go();
      noted?.(request, answer);
      return answer;
    } catch (error) {
      noted?.(request, undefined, error);
      throw error;
    }
  };
  /** What a work's choice of a Mac does to the Mac used last: only a turn the person sent moves it. */
  const moves = (): boolean => ownTurn();
  // (Not written as `use: async (ref) => ...`: the export map's guard reads every `use:` in the edge as a sealing context.)
  const choose = async (ref: string): Promise<HostView> => {
    const row = resolveMac(rows(), ref);
    picks.choose(work.id, row.id, moves());
    return { ...row.view, chosen: true };
  };
  const rows = (): MacRow[] => rowsOf(hosts, picks.of(work.id), hostOfMachine(hosts, thisMachine()));
  /** With several online and none chosen: the Mac a call goes to without asking. */
  const usual = (): { readonly row: MacRow; readonly why: UsualWhy } | undefined => {
    if (picks.of(work.id) !== undefined) {
      return undefined;
    }
    const all = rows();
    return all.filter((row) => row.view.state !== "offline").length > 1 ? usualMac(all, picks.last()) : undefined;
  };
  return {
    ...inner,
    macs: async () => {
      const marked = usual();
      return rows().map((row) => (marked !== undefined && row.id === marked.row.id ? shownAs(row.view, marked.why) : row.view));
    },
    use: (ref) => choose(ref),
    call: async (request, callOptions) => {
      const chosen = picks.of(work.id);
      if (chosen !== undefined) {
        return sent(request, () => hosts.callOn(chosen, work, request, callOptions));
      }
      const pick = usual();
      if (pick === undefined) {
        // At most one Mac is online: `inner` sends to it or says none is, and the person's use of it is kept.
        const only = rows().find((row) => row.view.state !== "offline");
        if (only !== undefined && moves()) {
          picks.remember(only.id);
        }
        return sent(request, () => inner.call(request, callOptions));
      }
      picks.choose(work.id, pick.row.id, moves());
      const answer = await sent(request, () => hosts.callOn(pick.row.id, work, request, callOptions));
      return answer.outcome === "done" ? { ...answer, picked: pickedOf(pick.row, pick.why) } : answer;
    },
    // A task waits for the Mac it chose, not for any Mac: with one chosen, another Mac coming online does not end the wait.
    waitForMac: async (minutes, signal) => {
      const chosen = picks.of(work.id);
      const wait = work.waitForHost;
      if (chosen === undefined || wait === undefined || !Number.isSafeInteger(minutes) || minutes < 1) {
        return inner.waitForMac(minutes, signal);
      }
      signal.throwIfAborted();
      if (hosts.opsOf(chosen) !== undefined) {
        return "online";
      }
      await wait(now() + Math.min(minutes, MAX_WAIT_MINUTES) * MINUTE_MS);
      return "waiting";
    },
  };
}
