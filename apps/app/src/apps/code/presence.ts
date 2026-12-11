/**
 * Whether a computer is there, and what that means for the sessions of it the person already has. A session the person has seen does not vanish because its computer
 * is away: the thread, the composer and a row that is waiting stay, with a line that says the computer is off or not answering. A session leaves only when its own
 * computer answered a list that does not name it, or the computer is unlinked. This is the one place that rule is written; the live source, the thread and the rows read it.
 */
import type { Host, Sent, Session } from "./model";
import { readinessWords } from "./readiness";
import { isOpen } from "./send-row";

/** Why a computer did not list: the connection to it is down (`offline`), or it is linked and up and did not answer in time (`no_answer`). Your Sylo's `away` member says it. */
export type AwayWhy = "offline" | "no_answer";

/** A computer the list could not hear from, by its id, from the list frame's `away` member (`[{ hostId, why }]`). A frame without the member (an older Sylo) names none. */
export function awayHostsOf(frame: unknown): ReadonlyMap<string, AwayWhy> {
  const found = new Map<string, AwayWhy>();
  const away = (frame as { readonly away?: unknown } | undefined)?.away;
  if (!Array.isArray(away)) return found;
  for (const entry of away as readonly unknown[]) {
    const { hostId, why } = (entry ?? {}) as { readonly hostId?: unknown; readonly why?: unknown };
    if (typeof hostId === "string" && hostId !== "") found.set(hostId, why === "offline" ? "offline" : "no_answer");
  }
  return found;
}

/** Why a computer is away, or none: its connection is down, or the last list could not hear from it. */
export function awayOf(host: Pick<Host, "online" | "away" | "unheard"> | undefined): AwayWhy | undefined {
  // presence not heard yet is not "off": a kept row says nothing until the first hosts frame
  if (host === undefined || host.unheard === true) return undefined;
  return host.online ? host.away : "offline";
}

/** The thread's link to its computer: an unheard one (presence not known yet) is not offline. */
export function linkOf(host: Pick<Host, "online" | "unheard"> | undefined): "offline" | "online" {
  return host?.online === false && host.unheard !== true ? "offline" : "online";
}

/** The line that says so, with the computer's own name: the picker's own word for it (./readiness.ts), so a row and the picker never name one state two ways. */
export function awayWords(why: AwayWhy, computer: string, asleep = false): string {
  const kind = why === "offline" ? (asleep ? "asleep" : "offline") : "no_answer";
  return readinessWords(kind === "no_answer" ? { kind } : { kind, since: undefined }, computer, 0).title;
}

/**
 * The sessions after a list: the ones it names, and every earlier session whose computer did not answer it and is still linked. A session of a computer that answered and
 * does not name it is gone; one of a computer that is no longer linked is gone too. A kept one is the object it was, but it no longer claims to be working or asking: nothing
 * can be heard from its computer, so it reads as waiting (as the kept list from a past launch does), with no spinner, no needs-you dot and nothing to stop or answer.
 */
const quiet = (s: Session): Session => (s.state === "working" || s.state === "asking" || s.state === "needs_computer" ? { ...s, state: "waiting" } : s);

export function mergeSessions(
  was: readonly Session[],
  listed: readonly Session[],
  answered: (host: string) => boolean,
  linked: (host: string) => boolean,
): readonly Session[] {
  const named = new Set(listed.map((s) => s.key));
  const kept = was.filter((s) => !named.has(s.key) && linked(s.hostId) && !answered(s.hostId)).map(quiet);
  return kept.length === 0 ? listed : [...listed, ...kept];
}

/**
 * What the thread of a session the list does not name shows. `open` is a send of it that is not settled (sending, in doubt or being checked) and `host` is the
 * computer the session is known to be on (the open row's, else the cache's), `known` that computer's entry in the list.
 * - `here`: the list names it.
 * - `away`: its computer is away, or a send of it is open: the thread stays, with the line for the computer.
 * - `gone`: its own computer answered and does not name it, and nothing of it is open: the one case that says it is not here.
 * - `unknown`: nothing says which computer it is on, or that computer is not linked.
 */
export type Here = "here" | "away" | "gone" | "unknown";

export function hereOf({ listed, host, known, open }: { listed: boolean; host: string | undefined; known: Host | undefined; open: boolean }): Here {
  if (listed) return "here";
  if (host === undefined || known === undefined) return "unknown";
  if (open || awayOf(known) !== undefined) return "away";
  return "gone";
}

/**
 * A session the list does not name, as the thread and a send see it: what it is (`here`), and, while it stays, a stand-in made of where its words are going (the newest row's
 * `to`, else the computer the cache names for it), so the thread, its composer and a row that waits are still there. No stand-in for `gone` and `unknown`.
 */
export function unlistedOf({
  key,
  sent,
  keptHost,
  hosts,
}: {
  key: string;
  sent: readonly Pick<Sent, "to" | "state">[];
  keptHost: string | undefined;
  hosts: readonly Host[];
}): { readonly here: Here; readonly session?: Session } {
  const to = sent.at(-1)?.to;
  const host = to?.host ?? keptHost;
  const here = hereOf({ listed: false, host, known: hosts.find((h) => h.id === host), open: sent.some((m) => isOpen(m.state)) });
  if (here !== "away" || host === undefined) return { here };
  const run = to?.run;
  const session = to === undefined ? key : to.session;
  return { here, session: { key, hostId: host, run, session, folder: "", title: "", state: "waiting", at: 0, harness: "claude" } };
}
